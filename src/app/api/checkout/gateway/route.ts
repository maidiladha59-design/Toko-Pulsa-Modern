import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { cancelSnapTransaction, createGatewayTransaction, extractGatewayPaymentNumber, getSnapTokenFromRedirectUrl, isGatewayConfigured, GatewayError, GATEWAY_METHODS } from "@/lib/midtrans";
import { renderQrImage } from "@/lib/qr-image";

const METHOD_UNAVAILABLE = "Metode ini sedang tidak tersedia. Silakan pilih metode lain.";

const bodySchema = z.object({
  items: z.array(z.object({
    product_id: z.string().uuid(),
    quantity: z.number().int().positive(),
  })).min(1),
  idempotency_key: z.string().min(10),
  voucher_code: z.string().trim().max(64).optional(),
  targets: z.record(z.object({ customer_no: z.string().min(3).max(64), target_data: z.record(z.unknown()).optional() })).optional(),
  method: z.enum(GATEWAY_METHODS),
});

export async function POST(request: Request) {
  if (!isGatewayConfigured()) {
    return NextResponse.json(
      { message: "Pembayaran otomatis belum dikonfigurasi. Tambahkan MIDTRANS_SERVER_KEY di environment server." },
      { status: 503 }
    );
  }

  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ message: "Silakan login terlebih dahulu." }, { status: 401 });
  const { data: profile } = await supabase.from("profiles").select("account_type").eq("id", user.id).single();
  if (profile?.account_type !== "RESELLER") return NextResponse.json({ message: "Layanan pembayaran gateway ini memerlukan verifikasi KYC. Silakan verifikasi akun terlebih dahulu." }, { status: 403 });

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ message: "Data pembayaran tidak valid." }, { status: 400 });

  const { items, idempotency_key, method, targets = {}, voucher_code } = parsed.data;
  const admin = createAdminClient();
  const [{ data: methodState, error: methodStateError }, { data: feeState, error: feeStateError }] = await Promise.all([
    admin.from("topup_payment_methods").select("is_active").eq("provider_method", method).maybeSingle(),
    admin.from("payment_channel_fees").select("is_active").eq("channel_code", method).maybeSingle(),
  ]);
  if (methodStateError || feeStateError) {
    return NextResponse.json({ message: "Status metode pembayaran belum dapat dimuat. Silakan coba lagi." }, { status: 503 });
  }
  if (methodState?.is_active === false || feeState?.is_active === false) {
    return NextResponse.json({ message: METHOD_UNAVAILABLE, code: "METHOD_UNAVAILABLE" }, { status: 400 });
  }

  const { data: order, error } = await supabase.rpc("create_gateway_order", {
    p_user_id: user.id,
    p_items: items,
    p_idempotency_key: idempotency_key,
    p_payment_method: ["qris", "gopay"].includes(method) ? "QRIS" : "BANK_VA",
    p_gateway_method: method,
  }).single();

  if (error || !order) {
    const m = error?.message || "";
    if (m.includes("METHOD_UNAVAILABLE")) return NextResponse.json({ message: METHOD_UNAVAILABLE, code: "METHOD_UNAVAILABLE" }, { status: 400 });
    if (m.includes("PRODUCT_NOT_FOUND")) return NextResponse.json({ message: "Produk tidak ditemukan atau sudah tidak tersedia." }, { status: 404 });
    if (m.includes("INVALID_ITEM") || m.includes("INVALID_QUANTITY") || m.includes("INVALID_ITEMS")) return NextResponse.json({ message: "Data produk atau jumlah tidak valid." }, { status: 400 });
    if (m.includes("ORDER_ALREADY_PAID")) return NextResponse.json({ message: "Pesanan ini sudah dibayar." }, { status: 409 });
    if (m.includes("IDEMPOTENCY_KEY_CONFLICT") || m.includes("IDEMPOTENCY_KEY_REUSED")) return NextResponse.json({ message: "Kunci pembayaran sudah digunakan untuk transaksi lain." }, { status: 409 });
    if (process.env.NODE_ENV !== "production") console.error("GATEWAY ORDER ERROR:", JSON.stringify({ code: error?.code || "UNKNOWN" }));
    return NextResponse.json({ message: "Gagal membuat pesanan pembayaran. Silakan coba lagi." }, { status: 500 });
  }

  const { order_id } = order as { order_id: string; order_number: string; total_amount: number };
  const { data: ownedOrder, error: ownerError } = await admin
    .from("orders")
    .select("id,order_number,total_amount,status,payment_method,gateway_method")
    .eq("id", order_id)
    .eq("user_id", user.id)
    .maybeSingle();
  if (ownerError || !ownedOrder) {
    return NextResponse.json({ message: "Pesanan pembayaran tidak ditemukan." }, { status: 404 });
  }
  if (ownedOrder.status !== "PENDING") {
    return NextResponse.json({ message: "Pesanan ini sudah tidak menunggu pembayaran." }, { status: 409 });
  }
  const o = {
    order_id: ownedOrder.id,
    order_number: ownedOrder.order_number,
    total_amount: Number(ownedOrder.total_amount),
  };

  // Simpan target PPOB sebelum pembayaran agar transaksi yang sudah dibayar
  // tidak pernah dikirim ke provider tanpa nomor tujuan.
  const { data: ppobItems } = await admin
    .from("order_items")
    .select("id, product_id, ppob_services(id, provider, provider_sku, service_kind)")
    .eq("order_id", o.order_id);
  for (const item of (ppobItems || []) as any[]) {
    const service = Array.isArray(item.ppob_services) ? item.ppob_services[0] : item.ppob_services;
    if (!service) continue;
    const target = (targets as any)[item.product_id] || (targets as any)[item.id];
    if (!target?.customer_no) {
      await admin.from("orders").update({ status: "FAILED", updated_at: new Date().toISOString() }).eq("id", o.order_id).eq("status", "PENDING");
      return NextResponse.json({ message: `Nomor tujuan untuk produk ${item.product_id} wajib diisi.` }, { status: 400 });
    }
    const providerRef = `AS-${o.order_id.replaceAll("-", "")}-${item.id.replaceAll("-", "")}`;
    const { error: targetError } = await admin.from("ppob_order_targets").upsert({ order_item_id: item.id, customer_no: target.customer_no, target_data: target.target_data || {}, updated_at: new Date().toISOString() }, { onConflict: "order_item_id" });
    if (targetError) {
      await admin.from("orders").update({ status: "FAILED", updated_at: new Date().toISOString() }).eq("id", o.order_id).eq("status", "PENDING");
      return NextResponse.json({ message: "Data tujuan PPOB tidak dapat disimpan." }, { status: 500 });
    }
    const { error: txError } = await admin.from("ppob_transactions").upsert({ order_id: o.order_id, order_item_id: item.id, service_id: service.id, provider: service.provider, provider_ref_id: providerRef, customer_no: target.customer_no, target_data: target.target_data || {}, status: "WAITING" }, { onConflict: "order_item_id", ignoreDuplicates: true });
    if (txError) {
      await admin.from("orders").update({ status: "FAILED", updated_at: new Date().toISOString() }).eq("id", o.order_id).eq("status", "PENDING");
      return NextResponse.json({ message: "Transaksi PPOB tidak dapat disiapkan." }, { status: 500 });
    }
  }

  if (voucher_code) {
    const { error: voucherError } = await supabase.rpc("apply_voucher_to_pending_order", { p_order_id: o.order_id, p_code: voucher_code });
    if (voucherError) {
      await admin.from("orders").update({ status: "FAILED", updated_at: new Date().toISOString() }).eq("id", o.order_id).eq("status", "PENDING");
      console.error("[checkout/gateway] voucher ditolak", JSON.stringify({ order_id: o.order_id, code: voucherError.code || "VOUCHER_REJECTED" }));
      return NextResponse.json({ message: "Voucher tidak dapat digunakan untuk pesanan ini." }, { status: 400 });
    }
  }

  // Retry aman: bila transaksi gateway sudah tersimpan, jangan membuat transaksi kedua.
  const { data: existing } = await admin
    .from("orders")
    .select("payment_number, qris_payload, qris_expired_at, gateway_snap_redirect_url, total_amount, status, payment_method")
    .eq("id", o.order_id)
    .single();

  if (existing?.gateway_snap_redirect_url && existing.status === "PENDING") {
    return NextResponse.json({
      order_id: o.order_id,
      order_number: o.order_number,
      amount: existing.total_amount,
      payment_method: existing.payment_method,
      gateway_method: method,
      payment_number: null,
      redirect_url: existing.gateway_snap_redirect_url,
      expired_at: existing.qris_expired_at,
      qris_image: null,
    }, { status: 201 });
  }

  const existingNumber = existing?.payment_number || existing?.qris_payload;
  if (existingNumber && existing?.status === "PENDING") {
    const isQris = existing.payment_method === "QRIS";
    return NextResponse.json({
      order_id: o.order_id,
      order_number: o.order_number,
      amount: existing.total_amount,
      payment_method: existing.payment_method,
      gateway_method: method,
      payment_number: existingNumber,
      redirect_url: null,
      expired_at: existing.qris_expired_at,
      qris_image: isQris ? await renderQrImage(existingNumber, 360) : null,
    }, { status: 201 });
  }

  let snapRedirectUrl: string | null = null;
  let snapExpiredAt: string | null = null;
  let snapTotalPayment: number | null = null;
  try {
    const payment = await createGatewayTransaction(o.order_number, Number(existing?.total_amount ?? o.total_amount), method);
    const isQris = ["qris", "gopay"].includes(method);
    const paymentNumber = extractGatewayPaymentNumber(payment);
    const totalPayment = payment.total_payment ?? Number(existing?.total_amount ?? o.total_amount);
    snapRedirectUrl = payment.redirect_url || null;
    snapExpiredAt = payment.expired_at || null;
    snapTotalPayment = payment.total_payment ?? Number(existing?.total_amount ?? o.total_amount);
    if (!snapRedirectUrl) throw new Error("GATEWAY_INVALID_RESPONSE");
    const updatePayload: Record<string, unknown> = {
      payment_method: isQris ? "QRIS" : "BANK_VA",
      gateway_reference: o.order_number,
      gateway_method: method,
      payment_number: paymentNumber || null,
      qris_payload: isQris && paymentNumber ? paymentNumber : null,
      qris_expired_at: payment.expired_at,
      gateway_snap_redirect_url: snapRedirectUrl,
      gateway_fee: payment.fee ?? 0,
      gateway_total_payment: totalPayment,
      updated_at: new Date().toISOString(),
    };
    if (payment.txn_id) updatePayload.gateway_txn_id = payment.txn_id;
    const { error: saveError } = await admin.from("orders").update(updatePayload).eq("id", o.order_id).eq("status", "PENDING");
    if (saveError) throw saveError;

    return NextResponse.json({
      order_id: o.order_id,
      order_number: o.order_number,
      amount: totalPayment,
      base_amount: payment.amount,
      fee: payment.fee ?? 0,
      payment_method: isQris ? "QRIS" : "BANK_VA",
      gateway_method: method,
      payment_number: paymentNumber || null,
      redirect_url: snapRedirectUrl,
      expired_at: payment.expired_at,
      qris_image: isQris && paymentNumber ? await renderQrImage(paymentNumber, 360) : null,
    }, { status: 201 });
  } catch (gatewayError) {
    const canFailLocally = !snapRedirectUrl;
    if (snapRedirectUrl) {
      const token = getSnapTokenFromRedirectUrl(snapRedirectUrl);
      const cancellation = token ? await cancelSnapTransaction(token) : null;
      if (cancellation?.success) {
        await admin.from("orders").update({ status: "FAILED", updated_at: new Date().toISOString() }).eq("id", o.order_id).eq("status", "PENDING");
      } else {
        console.error("[checkout/gateway] pembatalan Snap gagal", JSON.stringify({ order_id: o.order_id, code: cancellation && !cancellation.success ? cancellation.code : "SNAP_TOKEN_MISSING" }));
        const { error: resumeError } = await admin.from("orders").update({
          gateway_reference: o.order_number,
          gateway_method: method,
          gateway_snap_redirect_url: snapRedirectUrl,
          qris_expired_at: snapExpiredAt,
          gateway_total_payment: snapTotalPayment,
          updated_at: new Date().toISOString(),
        }).eq("id", o.order_id).eq("status", "PENDING");
        if (!resumeError) {
          return NextResponse.json({
            order_id: o.order_id,
            order_number: o.order_number,
            amount: snapTotalPayment ?? Number(existing?.total_amount ?? o.total_amount),
            payment_method: ["qris", "gopay"].includes(method) ? "QRIS" : "BANK_VA",
            gateway_method: method,
            payment_number: null,
            redirect_url: snapRedirectUrl,
            expired_at: snapExpiredAt,
            qris_image: null,
          }, { status: 201 });
        }
      }
    }
    if (canFailLocally) {
      await admin.from("orders").update({ status: "FAILED", updated_at: new Date().toISOString() }).eq("id", o.order_id).eq("status", "PENDING");
    }
    const gateway = gatewayError instanceof GatewayError ? gatewayError : null;
    console.error("[checkout/gateway] gagal membuat pembayaran", JSON.stringify({
      order_id: o.order_id,
      gateway_method: method,
      payment_channel: gateway?.paymentChannel ?? null,
      environment: gateway?.environment ?? null,
      endpoint: gateway?.endpoint ?? null,
      http_status: gateway?.httpStatus ?? null,
      status_code: gateway?.statusCode ?? null,
      status_message: gateway?.statusMessage ?? null,
      response_body: gateway?.responseBody ?? null,
      error: gateway ? null : gatewayError instanceof Error ? gatewayError.name : "UNKNOWN",
    }));
    return NextResponse.json({ message: gateway?.customerMessage || "Gagal membuat instruksi pembayaran. Silakan coba lagi." }, { status: 502 });
  }
}
