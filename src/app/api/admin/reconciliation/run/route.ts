import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getGatewayTransactionDetail, isGatewayConfigured, GATEWAY_PROVIDER } from "@/lib/midtrans";
import { fulfillPpobOrder } from "@/lib/ppob/fulfill";

async function isAdmin() {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, status: 401 as const };
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  return { ok: Boolean(profile && ["ADMIN", "SUPER_ADMIN"].includes(profile.role)), status: 403 as const };
}

function errorCode(error: unknown) {
  const value = error as { code?: unknown; name?: unknown } | null;
  return String(value?.code || value?.name || "UNKNOWN");
}

export async function POST() {
  const auth = await isAdmin();
  if (!auth.ok) return NextResponse.json({ message: auth.status === 401 ? "Unauthorized" : "Forbidden" }, { status: auth.status });
  const admin = createAdminClient();
  const checked: any[] = [];
  const errors: any[] = [];
  const activeStatuses = ["PENDING", "VERIFYING"];
  const recoverableTopupStatuses = ["EXPIRED", "CANCELLED", "REJECTED"];
  const payableTopupStatuses = [...activeStatuses, ...recoverableTopupStatuses];

  const { data: topups } = await admin.from("topups")
    .select("id,amount,payment_amount,status,provider,provider_order_id,provider_txn_id,payment_method,expires_at,paid_at")
    .eq("provider", GATEWAY_PROVIDER)
    .order("created_at", { ascending: false }).limit(100);
  for (const t of topups || []) {
    try {
      const lookupId = t.provider_txn_id || t.provider_order_id;
      const provider = isGatewayConfigured() && lookupId && !t.paid_at && payableTopupStatuses.includes(t.status)
        ? await getGatewayTransactionDetail(lookupId)
        : null;
      let internalStatus = t.status;
      if (provider) {
        const internalAmount = Number(t.payment_amount || t.amount);
        const providerAmount = Number(provider.amount);
        const fraudStatus = String(provider.fraud_status || "").toLowerCase();
        const matches = Boolean(provider.txn_id) && provider.order_id === t.provider_order_id && providerAmount === internalAmount;
        let state = "REVIEW";
        let discrepancy: string | null = null;
        if (!matches) {
          state = "MISMATCH";
          discrepancy = "Order ID, transaction ID, atau nominal Midtrans berbeda dengan data internal.";
        } else if (fraudStatus === "deny" || fraudStatus === "challenge") {
          state = "MISMATCH";
          discrepancy = "Pembayaran memerlukan pemeriksaan fraud Midtrans.";
        } else {
          if (provider.txn_id && provider.txn_id !== t.provider_txn_id) {
            const { error: saveError } = await admin.from("topups").update({ provider_txn_id: provider.txn_id, updated_at: new Date().toISOString() })
              .eq("id", t.id).in("status", payableTopupStatuses).is("paid_at", null);
            if (saveError) throw saveError;
          }
          if (provider.status === "completed") {
            if (recoverableTopupStatuses.includes(t.status) && !t.paid_at) {
              const { error: recoverError } = await admin.from("topups").update({ status: "PENDING", updated_at: new Date().toISOString() })
                .eq("id", t.id).in("status", recoverableTopupStatuses).is("paid_at", null);
              if (recoverError) throw recoverError;
            }
            const { data: current, error: currentError } = await admin.from("topups").select("status,paid_at").eq("id", t.id).maybeSingle();
            if (currentError) throw currentError;
            if (current?.status === "APPROVED") {
              internalStatus = "APPROVED";
            } else if (current && activeStatuses.includes(current.status) && !current.paid_at) {
              const { error: confirmError } = await admin.rpc("confirm_gateway_topup", {
                p_topup_id: t.id,
                p_payment_method: t.payment_method || "qris",
                p_completed_at: provider.completed_at || new Date().toISOString(),
              });
              if (confirmError) throw confirmError;
              internalStatus = "APPROVED";
            } else {
              throw Object.assign(new Error("TOPUP_NOT_RECOVERED"), { code: "TOPUP_NOT_RECOVERED" });
            }
          } else if (["expired", "canceled", "failed"].includes(provider.status) && activeStatuses.includes(t.status)) {
            const status = provider.status === "expired" ? "EXPIRED" : provider.status === "failed" ? "REJECTED" : "CANCELLED";
            const { error: terminalError } = await admin.from("topups").update({ status, updated_at: new Date().toISOString() })
              .eq("id", t.id).in("status", activeStatuses);
            if (terminalError) throw terminalError;
            internalStatus = status;
          } else if (provider.status === "pending" && activeStatuses.includes(t.status) && t.expires_at &&
              new Date(t.expires_at).getTime() <= Date.now()) {
            const { error: expiryError } = await admin.from("topups").update({ status: "EXPIRED", updated_at: new Date().toISOString() })
              .eq("id", t.id).in("status", activeStatuses);
            if (expiryError) throw expiryError;
            internalStatus = "EXPIRED";
          }
        }
        const { data: internal } = await admin.rpc("reconcile_internal_financial_record", { p_source_type: "TOPUP", p_source_id: t.id });
        state = matches && fraudStatus !== "deny" && fraudStatus !== "challenge" ? internal?.state || "REVIEW" : state;
        discrepancy = matches && fraudStatus !== "deny" && fraudStatus !== "challenge" ? internal?.discrepancy || null : discrepancy;
        await admin.from("payment_reconciliation").upsert({
          source_type: "TOPUP", source_id: t.id, provider: GATEWAY_PROVIDER, internal_status: internalStatus,
          provider_status: provider.status, internal_amount: internalAmount, provider_amount: providerAmount,
          wallet_amount: internal?.wallet_amount ?? null, state, discrepancy,
          checked_at: new Date().toISOString(), metadata: { runner: "v112", payment_method: t.payment_method },
        }, { onConflict: "source_type,source_id" });
        checked.push({ source_type: "TOPUP", source_id: t.id, provider });
      } else {
        const { data: internal } = await admin.rpc("reconcile_internal_financial_record", { p_source_type: "TOPUP", p_source_id: t.id });
        checked.push({ source_type: "TOPUP", source_id: t.id, state: internal?.state });
      }
    } catch (error: unknown) {
      errors.push({ source_type: "TOPUP", source_id: t.id, message: errorCode(error) });
    }
  }

  const { data: orders } = await admin.from("orders")
    .select("id,order_number,total_amount,status,payment_method,gateway_method,gateway_reference,gateway_txn_id,paid_at")
    .in("payment_method", ["QRIS", "BANK_VA"])
    .order("created_at", { ascending: false }).limit(100);
  for (const o of orders || []) {
    try {
      const { data: internal } = await admin.rpc("reconcile_internal_financial_record", { p_source_type: "ORDER", p_source_id: o.id });
      let state = internal?.state;
      let internalStatus = o.status;
      const lookupId = o.gateway_txn_id || o.gateway_reference || o.order_number;
      const recoverable = ["FAILED", "CANCELLED"].includes(o.status) && !o.paid_at;
      if (isGatewayConfigured() && lookupId && !o.paid_at && (o.status === "PENDING" || recoverable)) {
        const provider = await getGatewayTransactionDetail(lookupId);
        const fraudStatus = String(provider.fraud_status || "").toLowerCase();
        const matches = Boolean(provider.txn_id) && provider.order_id === (o.gateway_reference || o.order_number) &&
          Number(provider.amount) === Number(o.total_amount);
        let discrepancy = internal?.discrepancy || null;
        state = internal?.state || "REVIEW";
        if (!matches) {
          state = "MISMATCH";
          discrepancy = "Order ID, transaction ID, atau nominal Midtrans berbeda dengan data order.";
        } else if (fraudStatus === "deny" || fraudStatus === "challenge") {
          state = "MISMATCH";
          discrepancy = "Pembayaran memerlukan pemeriksaan fraud Midtrans.";
        } else {
          if (provider.txn_id && provider.txn_id !== o.gateway_txn_id) {
            const { error: saveError } = await admin.from("orders").update({ gateway_txn_id: provider.txn_id, updated_at: new Date().toISOString() })
              .eq("id", o.id).in("status", recoverable ? ["FAILED", "CANCELLED"] : ["PENDING"]).is("paid_at", null);
            if (saveError) throw saveError;
          }
          if (provider.status === "completed") {
            if (recoverable) {
              const { error: recoverError } = await admin.from("orders").update({ status: "PENDING", updated_at: new Date().toISOString() })
                .eq("id", o.id).in("status", ["FAILED", "CANCELLED"]).is("paid_at", null);
              if (recoverError) throw recoverError;
            }
            const { data: current, error: currentError } = await admin.from("orders").select("status,paid_at").eq("id", o.id).maybeSingle();
            if (currentError) throw currentError;
            if (current?.paid_at && ["PROCESSING", "COMPLETED"].includes(String(current.status))) {
              internalStatus = String(current.status);
            } else if (current?.status === "PENDING" && !current.paid_at) {
              const { error: confirmError } = await admin.rpc("confirm_gateway_payment", { p_order_id: o.id });
              if (confirmError) throw confirmError;
              const { data: confirmed, error: confirmedError } = await admin.from("orders").select("status,paid_at").eq("id", o.id).maybeSingle();
              if (confirmedError) throw confirmedError;
              if (!confirmed?.paid_at || !["PROCESSING", "COMPLETED"].includes(String(confirmed.status))) {
                throw Object.assign(new Error("ORDER_NOT_CONFIRMED"), { code: "ORDER_NOT_CONFIRMED" });
              }
              internalStatus = String(confirmed.status);
              try { await fulfillPpobOrder(o.id); } catch (fulfillmentError: unknown) {
                console.error("[admin/reconciliation] fulfillment gagal setelah pembayaran dikonfirmasi", JSON.stringify({ order_id: o.id, code: errorCode(fulfillmentError) }));
              }
            } else {
              throw Object.assign(new Error("ORDER_NOT_RECOVERED"), { code: "ORDER_NOT_RECOVERED" });
            }
          } else if (["expired", "canceled", "failed"].includes(provider.status) && o.status === "PENDING") {
            const { error: terminalError } = await admin.from("orders").update({ status: "FAILED", updated_at: new Date().toISOString() })
              .eq("id", o.id).eq("status", "PENDING").is("paid_at", null);
            if (terminalError) throw terminalError;
            internalStatus = "FAILED";
            discrepancy = "Midtrans melaporkan pembayaran gagal, kedaluwarsa, atau dibatalkan.";
          }
        }
        const { data: latest } = await admin.rpc("reconcile_internal_financial_record", { p_source_type: "ORDER", p_source_id: o.id });
        if (matches && fraudStatus !== "deny" && fraudStatus !== "challenge") {
          state = latest?.state || state;
          discrepancy = latest?.discrepancy || discrepancy;
        }
        await admin.from("payment_reconciliation").upsert({
          source_type: "ORDER", source_id: o.id, provider: GATEWAY_PROVIDER,
          internal_status: internalStatus, provider_status: provider.status,
          internal_amount: Number(o.total_amount), provider_amount: Number(provider.amount),
          wallet_amount: latest?.wallet_amount ?? internal?.wallet_amount ?? null, state, discrepancy,
          checked_at: new Date().toISOString(), metadata: { runner: "v112", order_number: o.order_number, gateway_method: o.gateway_method },
        }, { onConflict: "source_type,source_id" });
      }
      checked.push({ source_type: "ORDER", source_id: o.id, state });
    } catch (error: unknown) {
      errors.push({ source_type: "ORDER", source_id: o.id, message: errorCode(error) });
    }
  }

  const { data: ppob } = await admin.from("ppob_transactions").select("id").in("status", ["WAITING", "PROCESSING", "SUCCESS", "FAILED", "REFUNDED"]).order("created_at", { ascending: false }).limit(200);
  for (const p of ppob || []) {
    try {
      await admin.rpc("reconcile_internal_financial_record", { p_source_type: "PPOB", p_source_id: p.id });
      checked.push({ source_type: "PPOB", source_id: p.id });
    } catch (error: unknown) {
      errors.push({ source_type: "PPOB", source_id: p.id, message: errorCode(error) });
    }
  }

  return NextResponse.json({ ok: true, checked_count: checked.length, error_count: errors.length, errors });
}
