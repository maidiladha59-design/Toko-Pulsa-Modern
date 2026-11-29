import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { cancelSnapTransaction, getSnapTokenFromRedirectUrl, GatewayError, type GatewayTransactionStatus } from "@/lib/midtrans";
import {
  applyVerifiedTopupProviderStatus,
  getTopupLifecycleRecord,
  getVerifiedTopupProviderDetail,
  isGatewayContactError,
  isGatewayNotFoundError,
  logTopupGatewayError,
  markTopupCancelled,
  type TopupLifecycleRecord,
} from "@/lib/topup-lifecycle";

const CONTACT_ERROR = "Gagal menghubungi layanan pembayaran, coba lagi";
const PAID_ERROR = "Pembayaran sudah berhasil, tidak bisa dibatalkan.";

async function balanceFor(admin: ReturnType<typeof createAdminClient>, userId: string) {
  const { data } = await admin.from("wallets").select("balance").eq("user_id", userId).maybeSingle();
  return data?.balance == null ? null : Number(data.balance);
}

function paidResponse(topup: TopupLifecycleRecord, balance: number | null, message = PAID_ERROR) {
  return NextResponse.json({ paid: true, topup, balance, message }, { status: 409 });
}

export async function POST(_: Request, { params }: { params: { id: string } }) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ message: "Silakan login terlebih dahulu." }, { status: 401 });

  const { data: owned } = await supabase.from("topups")
    .select("id,user_id,amount,payment_amount,status,provider,provider_order_id,provider_txn_id,payment_method,expires_at,paid_at,gateway_snap_redirect_url")
    .eq("id", params.id).eq("user_id", user.id).maybeSingle();
  if (!owned) return NextResponse.json({ message: "Top Up tidak ditemukan." }, { status: 404 });

  const admin = createAdminClient();
  const topup = owned as TopupLifecycleRecord;
  if (topup.status === "APPROVED") {
    return paidResponse(topup, await balanceFor(admin, user.id));
  }
  if (topup.status === "CANCELLED") {
    return NextResponse.json({ cancelled: true, topup });
  }
  if (["EXPIRED", "REJECTED"].includes(topup.status)) {
    return NextResponse.json({ cancelled: false, topup });
  }
  if (!["PENDING", "VERIFYING"].includes(topup.status)) {
    return NextResponse.json({ message: "Top Up ini sudah tidak bisa dibatalkan." }, { status: 409 });
  }

  try {
    const lookupId = topup.provider_txn_id || topup.provider_order_id;
    if (!lookupId) {
      const cancelled = await markTopupCancelled(admin, topup);
      if (cancelled.status === "APPROVED") return paidResponse(cancelled, await balanceFor(admin, user.id));
      return NextResponse.json({ cancelled: cancelled.status === "CANCELLED", topup: cancelled });
    }

    let detail: GatewayTransactionStatus;
    try {
      detail = await getVerifiedTopupProviderDetail(topup);
    } catch (error) {
      if (isGatewayNotFoundError(error)) {
        const cancelled = await markTopupCancelled(admin, topup);
        if (cancelled.status === "APPROVED") return paidResponse(cancelled, await balanceFor(admin, user.id));
        return NextResponse.json({ cancelled: cancelled.status === "CANCELLED", topup: cancelled });
      }
      logTopupGatewayError("cancel", topup, error);
      if (isGatewayContactError(error)) {
        return NextResponse.json({ message: CONTACT_ERROR, retryable: true }, { status: 502 });
      }
      if (error instanceof GatewayError && error.code === "PROVIDER_STATUS_MISMATCH") {
        return NextResponse.json({ message: "Status pembayaran belum dapat diverifikasi. Coba lagi sebentar lagi.", retryable: true }, { status: 409 });
      }
      return NextResponse.json({ message: "Status pembayaran belum dapat diverifikasi. Coba lagi sebentar lagi.", retryable: true }, { status: 502 });
    }

    if (detail.status === "completed") {
      if (String(detail.fraud_status || "").toLowerCase() === "challenge") {
        return NextResponse.json({ message: "Pembayaran sedang diperiksa. Silakan coba lagi sebentar lagi.", retryable: true }, { status: 409 });
      }
      const transition = await applyVerifiedTopupProviderStatus(admin, topup, detail, "cancel");
      if (transition.paid) {
        return paidResponse(transition.topup, await balanceFor(admin, user.id), "Pembayaran sudah berhasil, tidak bisa dibatalkan.");
      }
      return NextResponse.json({
        message: "Pembayaran sudah diterima dan perlu ditinjau admin.",
        review_required: true,
        topup: transition.topup,
      }, { status: 409 });
    }

    if (["expired", "canceled", "cancelled", "failed"].includes(detail.status)) {
      const transition = await applyVerifiedTopupProviderStatus(admin, topup, detail, "cancel");
      if (transition.paid) return paidResponse(transition.topup, await balanceFor(admin, user.id));
      return NextResponse.json({ cancelled: transition.status === "CANCELLED", topup: transition.topup });
    }

    const token = getSnapTokenFromRedirectUrl(topup.gateway_snap_redirect_url || "");
    if (!token) {
      console.error("[topup/cancel] token Snap tidak tersedia", JSON.stringify({ topup_id: topup.id, order_id: topup.provider_order_id }));
      return NextResponse.json({ message: "Sesi pembayaran belum dapat dibatalkan. Coba lagi sebentar lagi.", retryable: true }, { status: 409 });
    }

    const cancellation = await cancelSnapTransaction(token);
    if (cancellation.success) {
      const cancelled = await markTopupCancelled(admin, topup);
      if (cancelled.status === "APPROVED") {
        return paidResponse(cancelled, await balanceFor(admin, user.id));
      }
      return NextResponse.json({ cancelled: cancelled.status === "CANCELLED", topup: cancelled });
    }

    const latest = await getTopupLifecycleRecord(admin, topup.id);
    if (latest?.status === "CANCELLED") return NextResponse.json({ cancelled: true, topup: latest });
    if (latest?.status === "APPROVED") return paidResponse(latest, await balanceFor(admin, user.id));

    if (cancellation.code === "NOT_FOUND" || Number(cancellation.statusCode ?? cancellation.httpStatus) === 404) {
      const cancelled = await markTopupCancelled(admin, topup);
      if (cancelled.status === "APPROVED") return paidResponse(cancelled, await balanceFor(admin, user.id));
      return NextResponse.json({ cancelled: cancelled.status === "CANCELLED", topup: cancelled });
    }

    console.error("[topup/cancel] pembatalan Snap gagal", JSON.stringify({
      topup_id: topup.id,
      order_id: topup.provider_order_id,
      code: cancellation.code,
      http_status: cancellation.httpStatus,
      status_code: cancellation.statusCode,
      response_body: cancellation.responseBody,
    }));
    const contactFailure = ["TIMEOUT", "UNREACHABLE", "NOT_CONFIGURED", "ENVIRONMENT_MISMATCH"].includes(cancellation.code) ||
      Number(cancellation.statusCode ?? cancellation.httpStatus) === 401;
    return NextResponse.json({
      message: contactFailure ? CONTACT_ERROR : "Pembayaran belum dapat dibatalkan. Coba lagi sebentar lagi.",
      retryable: true,
    }, { status: 502 });
  } catch (error) {
    logTopupGatewayError("cancel", topup, error);
    return NextResponse.json({ message: "Gagal membatalkan Top Up.", retryable: true }, { status: 500 });
  }
}
