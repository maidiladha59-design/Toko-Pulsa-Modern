import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { GATEWAY_PROVIDER } from "@/lib/midtrans";
import {
  ACTIVE_TOPUP_STATUSES,
  logTopupGatewayError,
  syncTopupWithProvider,
  type TopupLifecycleRecord,
} from "@/lib/topup-lifecycle";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET;
  return Boolean(secret) && request.headers.get("authorization") === `Bearer ${secret}`;
}

export async function GET(request: Request) {
  if (!authorized(request)) return NextResponse.json({ ok: false, message: "Unauthorized" }, { status: 401 });
  const admin = createAdminClient();
  const { data } = await admin.from("topups")
    .select("id,user_id,amount,payment_amount,status,provider,provider_order_id,provider_txn_id,payment_method,expires_at,paid_at,gateway_snap_redirect_url")
    .eq("provider", GATEWAY_PROVIDER)
    .in("status", ACTIVE_TOPUP_STATUSES)
    .not("expires_at", "is", null)
    .lte("expires_at", new Date().toISOString())
    .order("expires_at", { ascending: true })
    .limit(15);

  const rows = (data || []) as TopupLifecycleRecord[];
  const summary = { checked: rows.length, expired: 0, paid: 0, review: 0, unchanged: 0, errors: 0 };
  for (let index = 0; index < rows.length; index += 5) {
    const batch = rows.slice(index, index + 5);
    const results = await Promise.allSettled(batch.map((topup) => syncTopupWithProvider(admin, topup, {
      expireIfDue: true,
      source: "expiry-cron",
    })));
    results.forEach((result, batchIndex) => {
      const topup = batch[batchIndex];
      if (result.status === "rejected") {
        summary.errors++;
        logTopupGatewayError("expiry-cron", topup, result.reason);
      } else if (result.value.status === "EXPIRED") summary.expired++;
      else if (result.value.paid) summary.paid++;
      else if (result.value.reviewRequired) summary.review++;
      else summary.unchanged++;
    });
  }
  return NextResponse.json({ ok: true, ...summary, at: new Date().toISOString() });
}
