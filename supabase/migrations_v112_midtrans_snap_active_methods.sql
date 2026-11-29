-- AIDIL STORE v112 — Midtrans Snap dan daftar metode aktif Production.
-- Jalankan manual di Supabase setelah v110. Migration lama tidak diubah.
-- Tidak mengubah ledger, RPC konfirmasi saldo, Top Up manual, atau Scan QRIS.

begin;

alter table public.topups
  add column if not exists gateway_snap_redirect_url text;

alter table public.orders
  add column if not exists gateway_snap_redirect_url text;

alter table public.topup_payment_methods
  drop constraint if exists topup_payment_methods_payment_type_check;
alter table public.topup_payment_methods
  add constraint topup_payment_methods_payment_type_check
  check (payment_type in ('QRIS', 'VA', 'EWALLET'));

insert into public.topup_payment_methods(
  provider_method, label, description, payment_type, sort_order
) values
  ('bsi_va', 'Virtual Account BSI', 'Bayar melalui Virtual Account BSI', 'VA', 10),
  ('cimb_va', 'Virtual Account CIMB Niaga', 'Bayar melalui Virtual Account CIMB Niaga', 'VA', 20),
  ('bni_va', 'Virtual Account BNI', 'Bayar melalui Virtual Account BNI', 'VA', 30),
  ('bri_va', 'Virtual Account BRI', 'Bayar melalui Virtual Account BRI', 'VA', 40),
  ('mandiri_bill', 'Mandiri Bill', 'Bayar melalui Mandiri Bill', 'VA', 50),
  ('permata_va', 'Virtual Account PermataBank', 'Bayar melalui PermataBank', 'VA', 60),
  ('gopay', 'GoPay', 'Bayar melalui aplikasi GoPay', 'EWALLET', 70),
  ('qris', 'GoPay Dynamic QRIS', 'Bayar dengan QRIS dari GoPay', 'QRIS', 80)
on conflict (provider_method) do update set
  label = excluded.label,
  description = excluded.description,
  payment_type = excluded.payment_type,
  sort_order = excluded.sort_order,
  updated_at = now();

update public.topup_payment_methods
set is_active = false, updated_at = now()
where provider_method not in (
  'bsi_va', 'cimb_va', 'bni_va', 'bri_va',
  'mandiri_bill', 'permata_va', 'gopay', 'qris'
);

-- Tarif baru mulai dari 0. Tarif channel lama yang masih aktif tidak ditimpa.
insert into public.payment_channel_fees(channel_code, label, channel_group, is_active) values
  ('bsi_va', 'Virtual Account BSI', 'Virtual Account', true),
  ('cimb_va', 'Virtual Account CIMB Niaga', 'Virtual Account', true),
  ('bni_va', 'Virtual Account BNI', 'Virtual Account', true),
  ('bri_va', 'Virtual Account BRI', 'Virtual Account', true),
  ('mandiri_bill', 'Mandiri Bill', 'Virtual Account', true),
  ('permata_va', 'Virtual Account PermataBank', 'Virtual Account', true),
  ('gopay', 'GoPay', 'QRIS', true),
  ('qris', 'GoPay Dynamic QRIS', 'QRIS', true)
on conflict (channel_code) do update set
  label = excluded.label,
  channel_group = excluded.channel_group,
  updated_at = now();

update public.payment_channel_fees
set is_active = false, updated_at = now()
where channel_code not in (
  'bsi_va', 'cimb_va', 'bni_va', 'bri_va',
  'mandiri_bill', 'permata_va', 'gopay', 'qris'
);

create or replace function public.validate_gateway_payment_method(
  p_gateway_method text,
  p_payment_method text
)
returns void
language plpgsql
security definer set search_path = public
as $$
begin
  if p_gateway_method not in (
    'bsi_va', 'cimb_va', 'bni_va', 'bri_va',
    'mandiri_bill', 'permata_va', 'gopay', 'qris'
  ) then
    raise exception 'INVALID_GATEWAY_METHOD';
  end if;

  if exists (
    select 1 from public.topup_payment_methods
    where provider_method = p_gateway_method and is_active = false
  ) or exists (
    select 1 from public.payment_channel_fees
    where channel_code = p_gateway_method and is_active = false
  ) then
    raise exception 'METHOD_UNAVAILABLE';
  end if;

  if p_gateway_method in ('gopay', 'qris') and p_payment_method <> 'QRIS' then
    raise exception 'INVALID_PAYMENT_METHOD';
  end if;

  if p_gateway_method in (
    'bsi_va', 'cimb_va', 'bni_va', 'bri_va', 'mandiri_bill', 'permata_va'
  ) and p_payment_method <> 'BANK_VA' then
    raise exception 'INVALID_PAYMENT_METHOD';
  end if;
end;
$$;

revoke all on function public.validate_gateway_payment_method(text, text) from public, anon, authenticated;
grant execute on function public.validate_gateway_payment_method(text, text) to authenticated, service_role;

create or replace function public.create_qris_order(
  p_user_id uuid,
  p_items jsonb,
  p_idempotency_key text
)
returns table (order_id uuid, order_number text, total_amount bigint)
language plpgsql
security definer set search_path = public, extensions
as $$
declare
  v_order_id uuid;
  v_order_number text;
  v_item jsonb;
  v_product products%rowtype;
  v_total bigint := 0;
  v_subtotal bigint;
  v_existing orders%rowtype;
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED'; end if;
  if p_user_id <> auth.uid() then raise exception 'USER_ID_MISMATCH'; end if;
  perform public.assert_account_active(p_user_id);
  perform public.validate_gateway_payment_method('qris', 'QRIS');
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) < 1 then
    raise exception 'INVALID_ITEMS';
  end if;

  select * into v_existing from orders where idempotency_key = p_idempotency_key;
  if found then
    if v_existing.user_id <> p_user_id then raise exception 'IDEMPOTENCY_KEY_CONFLICT'; end if;
    if v_existing.payment_method <> 'QRIS' or coalesce(v_existing.gateway_method, 'qris') <> 'qris' then
      raise exception 'IDEMPOTENCY_KEY_REUSED';
    end if;
    return query select v_existing.id, v_existing.order_number, v_existing.total_amount;
    return;
  end if;

  v_order_number := 'INV-' || to_char(now(), 'YYYYMMDD') || '-' ||
    substr(replace(extensions.uuid_generate_v4()::text, '-', ''), 1, 8);

  insert into orders (
    order_number, user_id, total_amount, status, idempotency_key,
    payment_method, gateway_reference, gateway_method
  )
  values (
    v_order_number, p_user_id, 0, 'PENDING', p_idempotency_key,
    'QRIS', v_order_number, 'qris'
  )
  returning id into v_order_id;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    if not (v_item ? 'product_id') or not (v_item ? 'quantity') then
      raise exception 'INVALID_ITEM';
    end if;
    if (v_item->>'quantity') !~ '^[1-9][0-9]*$' then
      raise exception 'INVALID_QUANTITY';
    end if;

    select * into v_product
      from products
      where id = (v_item->>'product_id')::uuid and is_active = true
      for update;
    if not found then raise exception 'PRODUCT_NOT_FOUND'; end if;

    v_subtotal := v_product.price * (v_item->>'quantity')::int;
    v_total := v_total + v_subtotal;

    insert into order_items (
      order_id, product_id, product_name, unit_price, quantity, subtotal
    )
    values (
      v_order_id, v_product.id, v_product.name, v_product.price,
      (v_item->>'quantity')::int, v_subtotal
    );
  end loop;

  update orders set total_amount = v_total, updated_at = now()
  where id = v_order_id;

  return query select v_order_id, v_order_number, v_total;
end;
$$;

revoke all on function public.create_qris_order(uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.create_qris_order(uuid, jsonb, text) to authenticated, service_role;

create or replace function public.create_gateway_order(
  p_user_id uuid,
  p_items jsonb,
  p_idempotency_key text,
  p_payment_method text,
  p_gateway_method text
)
returns table (order_id uuid, order_number text, total_amount bigint)
language plpgsql
security definer set search_path = public, extensions
as $$
declare
  v_order_id uuid;
  v_order_number text;
  v_item jsonb;
  v_product products%rowtype;
  v_total bigint := 0;
  v_subtotal bigint;
  v_existing orders%rowtype;
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED'; end if;
  if p_user_id <> auth.uid() then raise exception 'USER_ID_MISMATCH'; end if;
  perform public.assert_account_active(p_user_id);
  perform public.validate_gateway_payment_method(p_gateway_method, p_payment_method);
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) < 1 then
    raise exception 'INVALID_ITEMS';
  end if;

  select * into v_existing from orders where idempotency_key = p_idempotency_key;
  if found then
    if v_existing.user_id <> p_user_id then raise exception 'IDEMPOTENCY_KEY_CONFLICT'; end if;
    if v_existing.payment_method <> p_payment_method or v_existing.gateway_method <> p_gateway_method then
      raise exception 'IDEMPOTENCY_KEY_REUSED';
    end if;
    if v_existing.payment_method in ('QRIS', 'BANK_VA') then
      return query select v_existing.id, v_existing.order_number, v_existing.total_amount;
      return;
    end if;
    raise exception 'ORDER_ALREADY_PAID';
  end if;

  v_order_number := 'INV-' || to_char(now(), 'YYYYMMDD') || '-' ||
    substr(replace(extensions.uuid_generate_v4()::text, '-', ''), 1, 8);

  insert into orders (
    order_number, user_id, total_amount, status, idempotency_key,
    payment_method, gateway_reference, gateway_method
  )
  values (
    v_order_number, p_user_id, 0, 'PENDING', p_idempotency_key,
    p_payment_method, v_order_number, p_gateway_method
  )
  returning id into v_order_id;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    if not (v_item ? 'product_id') or not (v_item ? 'quantity') then
      raise exception 'INVALID_ITEM';
    end if;
    if (v_item->>'quantity') !~ '^[1-9][0-9]*$' then
      raise exception 'INVALID_QUANTITY';
    end if;

    select * into v_product
      from products
      where id = (v_item->>'product_id')::uuid and is_active = true
      for update;
    if not found then raise exception 'PRODUCT_NOT_FOUND'; end if;

    v_subtotal := v_product.price * (v_item->>'quantity')::int;
    v_total := v_total + v_subtotal;

    insert into order_items (
      order_id, product_id, product_name, unit_price, quantity, subtotal
    )
    values (
      v_order_id, v_product.id, v_product.name, v_product.price,
      (v_item->>'quantity')::int, v_subtotal
    );
  end loop;

  update orders set total_amount = v_total, updated_at = now()
  where id = v_order_id;

  return query select v_order_id, v_order_number, v_total;
end;
$$;

create or replace function public.create_ppob_postpaid_gateway_order(
  p_user_id uuid, p_inquiry_id uuid, p_idempotency_key text, p_payment_method text, p_gateway_method text
)
returns table(order_id uuid, order_number text, total_amount bigint)
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_i ppob_inquiries%rowtype;
  v_order_id uuid;
  v_order_number text;
  v_item_id uuid;
  v_ref text;
  v_existing orders%rowtype;
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED'; end if;
  if p_user_id <> auth.uid() then raise exception 'USER_ID_MISMATCH'; end if;
  perform public.assert_account_active(p_user_id);
  perform public.validate_gateway_payment_method(p_gateway_method, p_payment_method);

  select * into v_i from ppob_inquiries where id = p_inquiry_id for update;
  if not found or v_i.user_id <> p_user_id then raise exception 'INQUIRY_NOT_FOUND'; end if;
  if v_i.status <> 'ACTIVE' or v_i.expires_at <= now() then
    update ppob_inquiries set status = 'EXPIRED' where id = v_i.id and status = 'ACTIVE';
    raise exception 'INQUIRY_EXPIRED';
  end if;
  if v_i.order_id is not null then
    return query select o.id, o.order_number, o.total_amount
      from orders o where o.id = v_i.order_id and o.user_id = p_user_id;
    if not found then raise exception 'INQUIRY_NOT_FOUND'; end if;
    return;
  end if;

  select * into v_existing from orders where idempotency_key = p_idempotency_key;
  if found then
    if v_existing.user_id <> p_user_id then raise exception 'IDEMPOTENCY_KEY_CONFLICT'; end if;
    if v_existing.payment_method <> p_payment_method or v_existing.gateway_method <> p_gateway_method then
      raise exception 'IDEMPOTENCY_KEY_REUSED';
    end if;
    return query select v_existing.id, v_existing.order_number, v_existing.total_amount;
    return;
  end if;
  if not exists(select 1 from products where id = v_i.product_id and is_active = true) then
    raise exception 'PRODUCT_NOT_FOUND';
  end if;

  v_order_number := 'INV-' || to_char(now(), 'YYYYMMDD') || '-' ||
    substr(replace(extensions.uuid_generate_v4()::text, '-', ''), 1, 8);
  insert into orders(
    order_number, user_id, total_amount, status, idempotency_key,
    payment_method, gateway_reference, gateway_method
  )
  values(
    v_order_number, p_user_id, v_i.quote_amount, 'PENDING', p_idempotency_key,
    p_payment_method, v_order_number, p_gateway_method
  )
  returning id into v_order_id;

  insert into order_items(order_id, product_id, product_name, unit_price, quantity, subtotal)
  select v_order_id, p.id, p.name, v_i.quote_amount, 1, v_i.quote_amount
  from products p where p.id = v_i.product_id;
  select id into v_item_id from order_items where order_id = v_order_id limit 1;

  v_ref := 'AS-' || replace(v_order_id::text, '-', '') || '-' || replace(v_item_id::text, '-', '');
  insert into ppob_order_targets(order_item_id, customer_no, target_data)
  values(v_item_id, v_i.customer_no, v_i.payload);
  insert into ppob_transactions(
    order_id, order_item_id, service_id, provider, provider_ref_id, customer_no, target_data, status
  )
  select v_order_id, v_item_id, ps.id, ps.provider, v_ref, v_i.customer_no, v_i.payload, 'WAITING'
  from ppob_services ps where ps.id = v_i.service_id and ps.provider_active = true;
  if not found then raise exception 'PPOB_SERVICE_NOT_FOUND'; end if;

  update ppob_inquiries set status = 'USED', order_id = v_order_id, used_at = now() where id = v_i.id;
  return query select v_order_id, v_order_number, v_i.quote_amount;
end;
$$;

alter table public.ppob_webhook_events
  add column if not exists claim_token text;

create or replace function public.claim_gateway_webhook_event(
  p_provider text,
  p_event_key text,
  p_ref_id text,
  p_payload jsonb,
  p_claim_token text
)
returns uuid
language plpgsql
security definer set search_path = public
as $$
declare
  v_id uuid;
  v_status text;
  v_received_at timestamptz;
begin
  insert into public.ppob_webhook_events(provider, event_key, ref_id, payload, status, claim_token)
  values (p_provider, p_event_key, p_ref_id, p_payload, 'RECEIVED', p_claim_token)
  on conflict (provider, event_key) do nothing
  returning id into v_id;

  if v_id is not null then return v_id; end if;

  select id, status, received_at into v_id, v_status, v_received_at
  from public.ppob_webhook_events
  where provider = p_provider and event_key = p_event_key
  for update;

  if v_status in ('PROCESSED', 'IGNORED') then return null; end if;
  if v_status = 'RECEIVED' and v_received_at > now() - interval '5 minutes' then
    return null;
  end if;

  update public.ppob_webhook_events
  set status = 'RECEIVED', received_at = now(), processed_at = null, error_message = null, claim_token = p_claim_token
  where id = v_id
  returning id into v_id;

  return v_id;
end;
$$;

revoke all on function public.claim_gateway_webhook_event(text, text, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.claim_gateway_webhook_event(text, text, text, jsonb, text) to service_role;

commit;
