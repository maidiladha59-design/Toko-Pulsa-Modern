import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { cancelSnapTransaction, createGatewayTransaction, extractGatewayPaymentNumber, getSnapTokenFromRedirectUrl, isGatewayConfigured, GatewayError } from "@/lib/midtrans";
import { renderQrImage } from "@/lib/qr-image";

const METHOD_UNAVAILABLE = "Metode ini sedang tidak tersedia. Silakan pilih metode lain.";

const bodySchema = z.object({
  items: z.array(z.object({ product_id: z.string().uuid(), quantity: z.number().int().positive() })).min(1),
  idempotency_key: z.string().min(10),
  voucher_code: z.string().trim().max(64).optional(),
  targets: z.record(z.object({ customer_no: z.string().min(3).max(64), target_data: z.record(z.unknown()).optional() })).optional(),
});

// Membuat order QRIS: order & item disimpan dulu (status PENDING, saldo TIDAK
// disentuh), lalu transaksi dibuat di Midtrans untuk mendapatkan QR code.
export async function POST(request: Request) {
  if (!isGatewayConfigured()) {
    return NextResponse.json({ message: "Pembayaran QRIS belum dikonfigurasi. Silakan hubungi admin." }, { status: 503 });
  }

  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ message: "Silakan login terlebih dahulu." }, { status: 401 });
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ message: "Data checkout tidak valid." }, { status: 400 });
  }
  const { items, idempotency_key, targets = {}, voucher_code } = parsed.data;
  const admin = createAdminClient();
  const [{ data: methodState, error: methodStateError }, { data: feeState, error: feeStateError }] = await Promise.all([
    admin.from("topup_payment_methods").select("is_active").eq("provider_method", "qris").maybeSingle(),
    admin.from("payment_channel_fees").select("is_active").eq("channel_code", "qris").maybeSingle(),
  ]);
  if (methodStateError || feeStateError) {
    return NextResponse.json({ message: "Status metode pembayaran belum dapat dimuat. Silakan coba lagi." }, { status: 503 });
  }
  if (methodState?.is_active === false || feeState?.is_active === false) {
    return NextResponse.json({ message: METHOD_UNAVAILABLE, code: "METHOD_UNAVAILABLE" }, { status: 400 });
  }

  const { data: order, error } = await supabase
    .rpc("create_qris_order", { p_user_id: user.id, p_items: items, p_idempotency_key: idempotency_key })
    .single();

  if (error || !order) {
    const m = error?.message || "";
    if (m.includes("METHOD_UNAVAILABLE")) return NextResponse.json({ message: METHOD_UNAVAILABLE, code: "METHOD_UNAVAILABLE" }, { status: 400 });
    if (m.includes("PRODUCT_NOT_FOUND")) return NextResponse.json({ message: "Produk tidak ditemukan atau sudah tidak tersedia." }, { status: 404 });
    if (m.includes("INVALID_ITEM") || m.includes("INVALID_QUANTITY") || m.includes("INVALID_ITEMS")) return NextResponse.json({ message: "Data produk atau jumlah tidak valid." }, { status: 400 });
    if (m.includes("ORDER_ALREADY_PAID")) return NextResponse.json({ message: "Pesanan ini sudah diproses." }, { status: 409 });
    if (m.includes("IDEMPOTENCY_KEY_CONFLICT") || m.includes("IDEMPOTENCY_KEY_REUSED")) return NextResponse.json({ message: "Kunci pembayaran sudah digunakan untuk transaksi lain." }, { status: 409 });
    if (process.env.NODE_ENV !== "production") console.error("QRIS ORDER ERROR:", JSON.stringify({ code: error?.code || "UNKNOWN" }));
    return NextResponse.json({ message: "Gagal membuat order. Silakan coba lagi." }, { status: 500 });
  }

  const { order_id, order_number } = order as { order_id: string; order_number: string; total_amount: number };
  const { data: ownedOrder, error: ownerError } = await admin
    .from("orders")
    .select("id,status,total_amount")
    .eq("id", order_id)
    .eq("user_id", user.id)
    .maybeSingle();
  if (ownerError || !ownedOrder) {
    return NextResponse.json({ message: "Pesanan pembayaran tidak ditemukan." }, { status: 404 });
  }
  if (ownedOrder.status !== "PENDING") {
    return NextResponse.json({ message: "Pesanan ini sudah tidak menunggu pembayaran." }, { status: 409 });
  }

  // PPOB target data must be captured before any payment can be considered ready
  // for fulfillment. This prevents a paid order from being sent to a supplier
  // with a missing/placeholder destination.
  const { data: ppobItems } = await admin
    .from('order_items')
    .select('id, product_id, ppob_services(id, provider, provider_sku, service_kind)')
    .eq('order_id', order_id);

  for (const item of (ppobItems || []) as any[]) {
    const service = Array.isArray(item.ppob_services) ? item.ppob_services[0] : item.ppob_services;
    if (!service) continue;
    const target = (targets as any)[item.product_id] || (targets as any)[item.id];
    if (!target?.customer_no) {
      await admin.from('orders').update({ status: 'FAILED', updated_at: new Date().toISOString() }).eq('id', order_id).eq('status', 'PENDING');
      return NextResponse.json({ message: `Nomor tujuan untuk produk ${item.product_id} wajib diisi.` }, { status: 400 });
    }
    const providerRef = `AS-${order_id.replaceAll('-', '')}-${item.id.replaceAll('-', '')}`;
    const { error: targetError } = await admin.from('ppob_order_targets').upsert({
      order_item_id: item.id,
      customer_no: target.customer_no,
      target_data: target.target_data || {},
      updated_at: new Date().toISOString(),
    }, { onConflict: 'order_item_id' });
    if (targetError) {
      await admin.from('orders').update({ status: 'FAILED', updated_at: new Date().toISOString() }).eq('id', order_id).eq('status', 'PENDING');
      return NextResponse.json({ message: 'Data tujuan PPOB tidak dapat disimpan.' }, { status: 500 });
    }
    const { error: txError } = await admin.from('ppob_transactions').upsert({
      order_id,
      order_item_id: item.id,
      service_id: service.id,
      provider: service.provider,
      provider_ref_id: providerRef,
      customer_no: target.customer_no,
      target_data: target.target_data || {},
      status: 'WAITING',
    }, { onConflict: 'order_item_id', ignoreDuplicates: true });
    if (txError) {
      await admin.from('orders').update({ status: 'FAILED', updated_at: new Date().toISOString() }).eq('id', order_id).eq('status', 'PENDING');
      return NextResponse.json({ message: 'Transaksi PPOB tidak dapat disiapkan.' }, { status: 500 });
    }
  }

  if (voucher_code) {
    const { error: voucherError } = await supabase.rpc("apply_voucher_to_pending_order", { p_order_id: order_id, p_code: voucher_code });
    if (voucherError) {
      await admin.from("orders").update({ status: "FAILED", updated_at: new Date().toISOString() }).eq("id", order_id).eq("status", "PENDING");
      console.error("[checkout/qris] voucher ditolak", JSON.stringify({ order_id, code: voucherError.code || "VOUCHER_REJECTED" }));
      return NextResponse.json({ message: "Voucher tidak dapat digunakan untuk pesanan ini." }, { status: 400 });
    }
  }

  const { data: existingOrder } = await admin.from("orders").select("qris_payload, qris_expired_at, gateway_snap_redirect_url, status, total_amount").eq("id", order_id).single();
  const payableAmount = Number(existingOrder?.total_amount ?? ownedOrder.total_amount);

  if (existingOrder?.gateway_snap_redirect_url && existingOrder.status === "PENDING") {
    return NextResponse.json({ order_id, order_number, amount: payableAmount, payment_method: "QRIS", gateway_method: "qris", payment_number: null, redirect_url: existingOrder.gateway_snap_redirect_url, qris_image: null, expired_at: existingOrder.qris_expired_at }, { status: 201 });
  }

  if (existingOrder?.qris_payload && existingOrder.status === "PENDING") {
    const qrImage = await renderQrImage(existingOrder.qris_payload, 320);
    return NextResponse.json({ order_id, order_number, amount: payableAmount, payment_method: "QRIS", gateway_method: "qris", payment_number: existingOrder.qris_payload, redirect_url: null, qris_image: qrImage, expired_at: existingOrder.qris_expired_at }, { status: 201 });
  }

  let snapRedirectUrl: string | null = null;
  let snapExpiredAt: string | null = null;
  let snapTotalPayment: number | null = null;
  try {
    const payment = await createGatewayTransaction(order_number, payableAmount, "qris");
    const paymentNumber = extractGatewayPaymentNumber(payment);
    snapRedirectUrl = payment.redirect_url || null;
    snapExpiredAt = payment.expired_at || null;
    snapTotalPayment = payment.total_payment ?? payableAmount;
    if (!snapRedirectUrl) throw new Error("GATEWAY_INVALID_RESPONSE");
    const updatePayload: Record<string, unknown> = {
      gateway_reference: order_number,
      gateway_method: "qris",
      qris_payload: paymentNumber || null,
      payment_number: paymentNumber || null,
      qris_expired_at: payment.expired_at,
      gateway_snap_redirect_url: snapRedirectUrl,
      gateway_fee: payment.fee ?? 0,
      gateway_total_payment: payment.total_payment ?? payableAmount,
      updated_at: new Date().toISOString(),
    };
    if (payment.txn_id) updatePayload.gateway_txn_id = payment.txn_id;
    const { error: saveError } = await admin.from("orders").update(updatePayload).eq("id", order_id).eq("status", "PENDING");
    if (saveError) throw saveError;
    return NextResponse.json({ order_id, order_number, amount: payment.total_payment ?? payableAmount, payment_method: "QRIS", gateway_method: "qris", payment_number: paymentNumber || null, redirect_url: snapRedirectUrl, expired_at: payment.expired_at, qris_image: paymentNumber ? await renderQrImage(paymentNumber, 320) : null }, { status: 201 });
  } catch (gatewayError: any) {
    if (snapRedirectUrl) {
      const token = getSnapTokenFromRedirectUrl(snapRedirectUrl);
      const cancellation = token ? await cancelSnapTransaction(token) : null;
      if (cancellation?.success) {
        await admin.from("orders").update({ status: "FAILED", updated_at: new Date().toISOString() }).eq("id", order_id).eq("status", "PENDING");
      } else {
        console.error("[checkout/qris] pembatalan Snap gagal", JSON.stringify({ order_id, code: cancellation && !cancellation.success ? cancellation.code : "SNAP_TOKEN_MISSING" }));
        const { error: resumeError } = await admin.from("orders").update({
          gateway_reference: order_number,
          gateway_method: "qris",
          gateway_snap_redirect_url: snapRedirectUrl,
          qris_expired_at: snapExpiredAt,
          gateway_total_payment: snapTotalPayment,
          updated_at: new Date().toISOString(),
        }).eq("id", order_id).eq("status", "PENDING");
        if (!resumeError) {
          return NextResponse.json({ order_id, order_number, amount: snapTotalPayment ?? payableAmount, payment_method: "QRIS", gateway_method: "qris", payment_number: null, redirect_url: snapRedirectUrl, expired_at: snapExpiredAt, qris_image: null }, { status: 201 });
        }
      }
    } else {
      await admin.from("orders").update({ status: "FAILED", updated_at: new Date().toISOString() }).eq("id", order_id).eq("status", "PENDING");
    }
    const gateway = gatewayError instanceof GatewayError ? gatewayError : null;
    console.error("[checkout/qris] gagal membuat pembayaran", JSON.stringify({
      order_id,
      payment_channel: gateway?.paymentChannel ?? null,
      environment: gateway?.environment ?? null,
      endpoint: gateway?.endpoint ?? null,
      http_status: gateway?.httpStatus ?? null,
      status_code: gateway?.statusCode ?? null,
      status_message: gateway?.statusMessage ?? null,
      response_body: gateway?.responseBody ?? null,
      error: gateway ? null : gatewayError instanceof Error ? gatewayError.name : "UNKNOWN",
    }));
    return NextResponse.json({ message: gateway?.customerMessage || "Gagal membuat kode QRIS. Silakan coba lagi." }, { status: 502 });
  }
}
