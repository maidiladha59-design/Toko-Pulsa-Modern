import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getGatewayTransactionDetail, isGatewayConfigured, GATEWAY_PROVIDER } from "@/lib/midtrans";

async function isAdmin() {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, status: 401 as const };
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  return { ok: Boolean(profile && ["ADMIN", "SUPER_ADMIN"].includes(profile.role)), status: 403 as const };
}

export async function POST() {
  const auth = await isAdmin();
  if (!auth.ok) return NextResponse.json({ message: auth.status === 401 ? "Unauthorized" : "Forbidden" }, { status: auth.status });
  const admin = createAdminClient();
  const checked: any[] = [];
  const errors: any[] = [];

  const { data: topups } = await admin.from("topups").select("id,amount,payment_amount,status,provider,provider_order_id,provider_txn_id,payment_method").eq("provider",GATEWAY_PROVIDER).order("created_at", { ascending: false }).limit(100);
  for (const t of topups || []) {
    try {
      let provider: any = null;
      const lookupId = t.provider_txn_id || t.provider_order_id;
      if (isGatewayConfigured() && ["PENDING","VERIFYING"].includes(t.status) && lookupId && t.payment_amount) {
        provider = await getGatewayTransactionDetail(lookupId);
        if (provider.txn_id && provider.txn_id !== t.provider_txn_id) {
          await admin.from("topups").update({ provider_txn_id: provider.txn_id, updated_at: new Date().toISOString() })
            .eq("id", t.id).in("status", ["PENDING","VERIFYING"]);
        }
        const { data: internal } = await admin.rpc("reconcile_internal_financial_record", { p_source_type: "TOPUP", p_source_id: t.id });
        const mismatch = provider.order_id !== t.provider_order_id || Number(provider.amount) !== Number(t.payment_amount);
        await admin.from("payment_reconciliation").upsert({
          source_type: "TOPUP", source_id: t.id, provider: GATEWAY_PROVIDER, internal_status: t.status,
          provider_status: provider.status, internal_amount: Number(t.payment_amount), provider_amount: Number(provider.amount),
          state: mismatch ? "MISMATCH" : internal?.state || "REVIEW",
          discrepancy: mismatch ? "Order ID atau nominal Midtrans berbeda dari data internal." : internal?.discrepancy || (provider.status === "completed" && t.status !== "APPROVED" ? "Midtrans completed tetapi Top Up belum APPROVED" : null),
          wallet_amount: internal?.wallet_amount ?? null,
          checked_at: new Date().toISOString(), metadata: { runner: "v112", payment_method: t.payment_method }
        }, { onConflict: "source_type,source_id" });
      } else {
        const { data } = await admin.rpc("reconcile_internal_financial_record", { p_source_type: "TOPUP", p_source_id: t.id });
        provider = data;
      }
      checked.push({ source_type: "TOPUP", source_id: t.id, provider });
    } catch (e: any) { errors.push({ source_type: "TOPUP", source_id: t.id, message: String(e?.message || e) }); }
  }

  const { data: orders } = await admin.from("orders").select("id,order_number,total_amount,status,payment_method,gateway_method,gateway_reference,gateway_txn_id,paid_at").in("payment_method", ["QRIS","BANK_VA"]).order("created_at", { ascending: false }).limit(100);
  for (const o of orders || []) {
    try {
      const lookupId = o.gateway_txn_id || o.gateway_reference || o.order_number;
      if (isGatewayConfigured() && ["PENDING","PROCESSING"].includes(o.status) && lookupId) {
        const provider = await getGatewayTransactionDetail(lookupId);
        if (provider.txn_id && provider.txn_id !== o.gateway_txn_id) {
          await admin.from("orders").update({ gateway_txn_id: provider.txn_id, updated_at: new Date().toISOString() })
            .eq("id", o.id).eq("status", "PENDING");
        }
        const { data: internal } = await admin.rpc("reconcile_internal_financial_record", { p_source_type: "ORDER", p_source_id: o.id });
        const mismatch = provider.order_id !== (o.gateway_reference || o.order_number) || Number(provider.amount) !== Number(o.total_amount);
        await admin.from("payment_reconciliation").upsert({
          source_type: "ORDER", source_id: o.id, provider: GATEWAY_PROVIDER, internal_status: o.status, provider_status: provider.status,
          internal_amount: Number(o.total_amount), provider_amount: Number(provider.amount), state: mismatch ? "MISMATCH" : internal?.state || "REVIEW",
          wallet_amount: internal?.wallet_amount ?? null,
          discrepancy: mismatch ? "Order ID atau nominal Midtrans berbeda dari data order." : internal?.discrepancy || (provider.status === "completed" && o.status === "FAILED" ? "Midtrans completed tetapi order FAILED" : null),
          checked_at: new Date().toISOString(), metadata: { runner: "v112", order_number: o.order_number, gateway_method: o.gateway_method }
        }, { onConflict: "source_type,source_id" });
      } else await admin.rpc("reconcile_internal_financial_record", { p_source_type: "ORDER", p_source_id: o.id });
      checked.push({ source_type: "ORDER", source_id: o.id });
    } catch (e: any) { errors.push({ source_type: "ORDER", source_id: o.id, message: String(e?.message || e) }); }
  }

  const { data: ppob } = await admin.from("ppob_transactions").select("id").in("status", ["WAITING","PROCESSING","SUCCESS","FAILED","REFUNDED"]).order("created_at", { ascending: false }).limit(200);
  for (const p of ppob || []) {
    try {
      await admin.rpc("reconcile_internal_financial_record", { p_source_type: "PPOB", p_source_id: p.id });
      checked.push({ source_type: "PPOB", source_id: p.id });
    } catch (e: any) { errors.push({ source_type: "PPOB", source_id: p.id, message: String(e?.message || e) }); }
  }

  return NextResponse.json({ ok: true, checked_count: checked.length, error_count: errors.length, errors });
}