import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  hasPendingTopupReview,
  isGatewayContactError,
  logTopupGatewayError,
  syncTopupWithProvider,
  type TopupLifecycleRecord,
} from "@/lib/topup-lifecycle";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CONTACT_ERROR = "Gagal menghubungi layanan pembayaran, coba lagi";

function publicTopup(topup: TopupLifecycleRecord, reviewRequired: boolean) {
  return {
    id: topup.id,
    amount: Number(topup.amount),
    payment_amount: Number(topup.payment_amount ?? topup.amount),
    status: topup.status,
    payment_method: topup.payment_method,
    order_id: topup.provider_order_id,
    expires_at: topup.expires_at,
    paid_at: topup.paid_at,
    review_required: reviewRequired,
  };
}

export async function GET(_: Request, { params }: { params: { id: string } }) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ message: "Silakan login terlebih dahulu." }, { status: 401 });

  const { data: owned } = await supabase.from("topups")
    .select("id,user_id,amount,payment_amount,status,provider,provider_order_id,provider_txn_id,payment_method,expires_at,paid_at,gateway_snap_redirect_url")
    .eq("id", params.id).eq("user_id", user.id).maybeSingle();
  if (!owned) return NextResponse.json({ message: "Top Up tidak ditemukan." }, { status: 404 });

  const admin = createAdminClient();
  let topup = owned as TopupLifecycleRecord;
  if (["PENDING", "VERIFYING"].includes(topup.status)) {
    try {
      const transition = await syncTopupWithProvider(admin, topup, { expireIfDue: true, source: "status-endpoint" });
      topup = transition.topup;
    } catch (error) {
      logTopupGatewayError("status-endpoint", topup, error);
      if (isGatewayContactError(error)) {
        return NextResponse.json({ message: CONTACT_ERROR, retryable: true }, { status: 502 });
      }
      return NextResponse.json({ message: "Status pembayaran belum dapat diverifikasi. Coba lagi sebentar lagi.", retryable: true }, { status: 409 });
    }
  }

  const reviewRequired = topup.status === "APPROVED" ? false : await hasPendingTopupReview(admin, topup.id);
  const { data: wallet } = await admin.from("wallets").select("balance").eq("user_id", user.id).maybeSingle();
  return NextResponse.json({
    topup: publicTopup(topup, reviewRequired),
    balance: wallet?.balance == null ? null : Number(wallet.balance),
    server_time: new Date().toISOString(),
  });
}
