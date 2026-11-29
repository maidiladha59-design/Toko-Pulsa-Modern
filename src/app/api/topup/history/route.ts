import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isGatewayConfigured } from "@/lib/midtrans";
import { syncActiveTopupsForUser } from "@/lib/topup-lifecycle";

const ACTIVE_STATUSES = ["PENDING", "VERIFYING"];

export async function GET() {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ message: "Silakan login terlebih dahulu." }, { status: 401 });

  if (isGatewayConfigured()) {
    const admin = createAdminClient();
    await syncActiveTopupsForUser(admin, user.id, { source: "history", cacheTtlMs: 45_000 });
  }

  const [{ data, error }, { data: wallet }] = await Promise.all([
    supabase.from("topups")
      .select("id,provider,amount,admin_fee,payment_amount,status,provider_order_id,payment_method,payment_number,gateway_snap_redirect_url,gateway_fee,gateway_total_payment,fee_snapshot,expires_at,created_at,updated_at")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(100),
    supabase.from("wallets").select("balance").eq("user_id", user.id).maybeSingle(),
  ]);
  if (error) return NextResponse.json({ message: "Riwayat Top Up belum dapat dimuat. Silakan coba lagi." }, { status: 500 });

  const topups = (data || []).map((topup: any) => {
    const active = ACTIVE_STATUSES.includes(String(topup.status));
    return {
      ...topup,
      payment_number: active ? topup.payment_number : null,
      gateway_snap_redirect_url: active ? topup.gateway_snap_redirect_url : null,
    };
  });
  return NextResponse.json({
    topups,
    balance: wallet?.balance == null ? null : Number(wallet.balance),
    server_time: new Date().toISOString(),
  });
}
