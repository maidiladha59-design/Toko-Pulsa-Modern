import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { cancelSnapTransaction, createGatewayTransaction, extractGatewayPaymentNumber, getSnapTokenFromRedirectUrl, isGatewayConfigured, GatewayError, GATEWAY_METHODS, type GatewayMethod } from '@/lib/midtrans';
import { renderQrImage } from '@/lib/qr-image';
import { fulfillPpobOrder } from '@/lib/ppob/fulfill';
import { verifyTransactionPin } from '@/lib/security/transaction-pin';
import { checkKycLimit } from '@/lib/kyc-limits-server';

const schema = z.object({
  inquiry_id: z.string().uuid(),
  idempotency_key: z.string().min(10),
  method: z.enum(['WALLET','QRIS','BANK']),
  gateway_method: z.string().optional(),
  pin: z.string().optional(),
});

const allowedGateway = new Set<string>(GATEWAY_METHODS);
const METHOD_UNAVAILABLE = 'Metode ini sedang tidak tersedia. Silakan pilih metode lain.';

export async function POST(request: Request) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ message: 'Silakan login terlebih dahulu.' }, { status: 401 });

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ message: 'Data pembayaran pascabayar tidak valid.' }, { status: 400 });

  const { inquiry_id, idempotency_key, method, pin } = parsed.data;
  const gatewayMethod = parsed.data.gateway_method || (method === 'QRIS' ? 'qris' : '');
  if (method !== 'WALLET' && !allowedGateway.has(gatewayMethod)) {
    return NextResponse.json({ message: 'Metode pembayaran tidak valid.' }, { status: 400 });
  }

  const admin = createAdminClient();
  const { data: inquiry } = await admin.from('ppob_inquiries')
    .select('id, status, expires_at, order_id, quote_amount')
    .eq('id', inquiry_id).eq('user_id', user.id).single();
  if (!inquiry) return NextResponse.json({ message: 'Inquiry tidak ditemukan.' }, { status: 404 });
  if (inquiry.status === 'ACTIVE' && new Date(inquiry.expires_at).getTime() <= Date.now()) {
    await admin.from('ppob_inquiries').update({ status: 'EXPIRED' }).eq('id', inquiry.id).eq('status', 'ACTIVE');
    return NextResponse.json({ message: 'Inquiry sudah kedaluwarsa. Silakan cek tagihan lagi.' }, { status: 410 });
  }

  const kyc = await checkKycLimit(user.id, 'purchase', Number(inquiry.quote_amount || 0));
  if (!kyc.ok) return NextResponse.json({ message: kyc.message }, { status: kyc.status });

  if (method === 'WALLET') {
    if (!pin) return NextResponse.json({ message: 'PIN transaksi wajib diisi.' }, { status: 400 });
    try { await verifyTransactionPin(user.id, pin); } catch (e: any) {
      if (e?.message === 'PIN_NOT_SET') return NextResponse.json({ message: 'Buat PIN transaksi terlebih dahulu di Pengaturan.' }, { status: 409 });
      if (e?.message === 'PIN_LOCKED') return NextResponse.json({ message: 'PIN terkunci sementara karena terlalu banyak percobaan gagal.' }, { status: 429 });
      return NextResponse.json({ message: 'PIN transaksi salah.' }, { status: 401 });
    }
    const { data: orderId, error } = await supabase.rpc('create_ppob_postpaid_wallet_order', {
      p_user_id: user.id, p_inquiry_id: inquiry.id, p_idempotency_key: idempotency_key,
    });
    if (error || !orderId) {
      const m = error?.message || '';
      if (m.includes('INSUFFICIENT_BALANCE')) return NextResponse.json({ message: 'Saldo tidak mencukupi.' }, { status: 402 });
      if (m.includes('INQUIRY_EXPIRED')) return NextResponse.json({ message: 'Inquiry sudah kedaluwarsa.' }, { status: 410 });
      if (m.includes('INQUIRY_NOT_FOUND')) return NextResponse.json({ message: 'Inquiry tidak ditemukan.' }, { status: 404 });
      return NextResponse.json({ message: 'Gagal membuat pembayaran pascabayar.' }, { status: 500 });
    }
    try { await fulfillPpobOrder(orderId as string); } catch (e) { console.error('POSTPAID WALLET FULFILL', e); }
    return NextResponse.json({ order_id: orderId, amount: inquiry.quote_amount, payment_method: 'WALLET', status: 'PROCESSING' }, { status: 201 });
  }

  const [{ data: methodState, error: methodStateError }, { data: feeState, error: feeStateError }] = await Promise.all([
    admin.from('topup_payment_methods').select('is_active').eq('provider_method', gatewayMethod).maybeSingle(),
    admin.from('payment_channel_fees').select('is_active').eq('channel_code', gatewayMethod).maybeSingle(),
  ]);
  if (methodStateError || feeStateError) {
    return NextResponse.json({ message: 'Status metode pembayaran belum dapat dimuat. Silakan coba lagi.' }, { status: 503 });
  }
  if (methodState?.is_active === false || feeState?.is_active === false) {
    return NextResponse.json({ message: METHOD_UNAVAILABLE, code: 'METHOD_UNAVAILABLE' }, { status: 400 });
  }
  if (!isGatewayConfigured()) return NextResponse.json({ message: 'Pembayaran otomatis belum dikonfigurasi.' }, { status: 503 });

  const { data: order, error } = await supabase.rpc('create_ppob_postpaid_gateway_order', {
    p_user_id: user.id,
    p_inquiry_id: inquiry.id,
    p_idempotency_key: idempotency_key,
    p_payment_method: ['qris', 'gopay'].includes(gatewayMethod) ? 'QRIS' : 'BANK_VA',
    p_gateway_method: gatewayMethod,
  }).single();
  if (error || !order) {
    const m = error?.message || '';
    if (m.includes('METHOD_UNAVAILABLE')) return NextResponse.json({ message: METHOD_UNAVAILABLE, code: 'METHOD_UNAVAILABLE' }, { status: 400 });
    if (m.includes('IDEMPOTENCY_KEY_CONFLICT') || m.includes('IDEMPOTENCY_KEY_REUSED')) return NextResponse.json({ message: 'Kunci pembayaran sudah digunakan untuk transaksi lain.' }, { status: 409 });
    if (m.includes('INQUIRY_EXPIRED')) return NextResponse.json({ message: 'Inquiry sudah kedaluwarsa.' }, { status: 410 });
    if (m.includes('INQUIRY_NOT_FOUND')) return NextResponse.json({ message: 'Inquiry tidak ditemukan.' }, { status: 404 });
    return NextResponse.json({ message: 'Gagal membuat order pascabayar.' }, { status: 500 });
  }

  const o = order as { order_id: string; order_number: string; total_amount: number };
  const { data: ownedOrder, error: ownerError } = await admin.from('orders')
    .select('id,order_number,total_amount,status').eq('id', o.order_id).eq('user_id', user.id).maybeSingle();
  if (ownerError || !ownedOrder) return NextResponse.json({ message: 'Pesanan pembayaran tidak ditemukan.' }, { status: 404 });
  if (ownedOrder.status !== 'PENDING') return NextResponse.json({ message: 'Pesanan ini sudah tidak menunggu pembayaran.' }, { status: 409 });
  o.order_number = ownedOrder.order_number;
  o.total_amount = Number(ownedOrder.total_amount);
  const { data: existing } = await admin.from('orders').select('payment_number,qris_payload,qris_expired_at,gateway_snap_redirect_url,payment_method,status,total_amount').eq('id', o.order_id).single();
  if (existing?.gateway_snap_redirect_url && existing.status === 'PENDING') {
    return NextResponse.json({ order_id:o.order_id, order_number:o.order_number, amount:existing.total_amount, payment_method:existing.payment_method, gateway_method:gatewayMethod, payment_number:null, redirect_url:existing.gateway_snap_redirect_url, expired_at:existing.qris_expired_at, qris_image:null }, { status:201 });
  }
  const existingNumber = existing?.payment_number || existing?.qris_payload;
  if (existingNumber && existing?.status === 'PENDING') {
    const isQris = existing.payment_method === 'QRIS';
    return NextResponse.json({ order_id:o.order_id, order_number:o.order_number, amount:existing.total_amount, payment_method:existing.payment_method, gateway_method:gatewayMethod, payment_number:existingNumber, redirect_url:null, expired_at:existing.qris_expired_at, qris_image:isQris ? await renderQrImage(existingNumber, 360) : null }, { status:201 });
  }

  let snapRedirectUrl: string | null = null;
  let snapExpiredAt: string | null = null;
  let snapTotalPayment: number | null = null;
  try {
    const payment = await createGatewayTransaction(o.order_number, o.total_amount, gatewayMethod as GatewayMethod);
    const isQris = ['qris', 'gopay'].includes(gatewayMethod);
    const paymentNumber = extractGatewayPaymentNumber(payment);
    const totalPayment = payment.total_payment ?? o.total_amount;
    snapRedirectUrl = payment.redirect_url || null;
    snapExpiredAt = payment.expired_at || null;
    snapTotalPayment = payment.total_payment ?? o.total_amount;
    if (!snapRedirectUrl) throw new Error('GATEWAY_INVALID_RESPONSE');
    const updatePayload: Record<string, unknown> = {
      payment_method:isQris?'QRIS':'BANK_VA', gateway_reference:o.order_number, gateway_method:gatewayMethod,
      payment_number:paymentNumber || null, qris_payload:isQris && paymentNumber ? paymentNumber : null,
      qris_expired_at:payment.expired_at, gateway_snap_redirect_url:snapRedirectUrl,
      gateway_fee:payment.fee ?? 0, gateway_total_payment:totalPayment, updated_at:new Date().toISOString()
    };
    if (payment.txn_id) updatePayload.gateway_txn_id = payment.txn_id;
    const { error: saveError } = await admin.from('orders').update(updatePayload).eq('id',o.order_id).eq('status','PENDING');
    if (saveError) throw saveError;
    return NextResponse.json({ order_id:o.order_id, order_number:o.order_number, amount:totalPayment, base_amount:payment.amount, fee:payment.fee ?? 0, payment_method:isQris?'QRIS':'BANK_VA', gateway_method:gatewayMethod, payment_number:paymentNumber || null, redirect_url:snapRedirectUrl, expired_at:payment.expired_at, qris_image:isQris && paymentNumber ? await renderQrImage(paymentNumber, 360) : null }, { status:201 });
  } catch (e) {
    if (snapRedirectUrl) {
      const token = getSnapTokenFromRedirectUrl(snapRedirectUrl);
      const cancellation = token ? await cancelSnapTransaction(token) : null;
      if (cancellation?.success) {
        await admin.from('orders').update({ status:'FAILED', updated_at:new Date().toISOString() }).eq('id',o.order_id).eq('status','PENDING');
      } else {
        console.error('[ppob/postpaid] pembatalan Snap gagal', JSON.stringify({ order_id:o.order_id, code:cancellation && !cancellation.success ? cancellation.code : 'SNAP_TOKEN_MISSING' }));
        const { error: resumeError } = await admin.from('orders').update({
          gateway_reference:o.order_number, gateway_method:gatewayMethod,
          payment_method:['qris','gopay'].includes(gatewayMethod)?'QRIS':'BANK_VA',
          gateway_snap_redirect_url:snapRedirectUrl, qris_expired_at:snapExpiredAt,
          gateway_total_payment:snapTotalPayment, updated_at:new Date().toISOString()
        }).eq('id',o.order_id).eq('status','PENDING');
        if (!resumeError) {
          return NextResponse.json({ order_id:o.order_id, order_number:o.order_number, amount:snapTotalPayment ?? o.total_amount, payment_method:['qris','gopay'].includes(gatewayMethod)?'QRIS':'BANK_VA', gateway_method:gatewayMethod, payment_number:null, redirect_url:snapRedirectUrl, expired_at:snapExpiredAt, qris_image:null }, { status:201 });
        }
      }
    } else {
      await admin.from('orders').update({ status:'FAILED', updated_at:new Date().toISOString() }).eq('id',o.order_id).eq('status','PENDING');
    }
    const gateway = e instanceof GatewayError ? e : null;
    console.error('[ppob/postpaid] gagal membuat pembayaran', JSON.stringify({
      order_id:o.order_id,
      gateway_method:gatewayMethod,
      payment_channel:gateway?.paymentChannel ?? null,
      environment:gateway?.environment ?? null,
      endpoint:gateway?.endpoint ?? null,
      http_status:gateway?.httpStatus ?? null,
      status_code:gateway?.statusCode ?? null,
      status_message:gateway?.statusMessage ?? null,
      response_body:gateway?.responseBody ?? null,
      error:gateway ? null : e instanceof Error ? e.name : 'UNKNOWN',
    }));
    return NextResponse.json({ message:gateway?.customerMessage || 'Gagal membuat instruksi pembayaran.' }, { status:502 });
  }
}
