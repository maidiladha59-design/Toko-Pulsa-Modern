import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getGatewayTransactionDetail, isGatewayConfigured, verifyGatewayWebhookSignature, GATEWAY_PROVIDER, type GatewayError } from "@/lib/midtrans";
import { fulfillPpobOrder } from "@/lib/ppob/fulfill";
import { notifyUser } from "@/lib/notification-engine";

const ACTIVE_STATUSES = ["PENDING", "VERIFYING"];
const PAID_STATUSES = ["settlement", "capture"];

function errorCode(error: unknown) {
  const value = error as { code?: unknown; name?: unknown } | null;
  return String(value?.code || value?.name || "UNKNOWN");
}

function logFailure(context: string, reference: { topup_id?: string; order_id?: string }, error?: unknown) {
  const gateway = error as Partial<GatewayError> | null;
  console.error(context, JSON.stringify({
    ...reference,
    code: error ? errorCode(error) : null,
    http_status: gateway?.httpStatus ?? null,
    status_code: gateway?.statusCode ?? null,
    response_body: gateway?.responseBody ?? null,
  }));
}

function normalizedStatus(status: unknown) {
  const value = String(status || "").toLowerCase();
  if (value === "settlement" || value === "capture") return "completed";
  if (value === "expire") return "expired";
  if (value === "cancel") return "canceled";
  if (value === "deny" || value === "failure") return "failed";
  if (value === "refund" || value === "partial_refund" || value === "chargeback") return "refunded";
  return value || "pending";
}

export async function POST(request: Request) {
  if (!isGatewayConfigured()) return NextResponse.json({ ok: false }, { status: 503 });

  const rawBody = await request.text();
  if (!verifyGatewayWebhookSignature(rawBody)) {
    console.warn("MIDTRANS webhook: signature tidak valid, payload ditolak.");
    return NextResponse.json({ ok: false, message: "Signature tidak valid." }, { status: 401 });
  }

  let body: any = null;
  try { body = JSON.parse(rawBody || "null"); } catch { return NextResponse.json({ ok: true }); }

  const orderId = String(body?.order_id || "").trim();
  const transactionId = String(body?.transaction_id || "").trim();
  const transactionStatus = String(body?.transaction_status || "").trim().toLowerCase();
  const grossAmount = Number(body?.gross_amount ?? 0);
  if (!orderId || !transactionId || !transactionStatus || !Number.isFinite(grossAmount) || grossAmount <= 0) {
    return NextResponse.json({ ok: true });
  }

  const admin = createAdminClient();

  try {
    const { data: topupByOrder, error: topupByOrderError } = await admin
      .from("topups")
      .select("id,user_id,amount,status,provider,provider_order_id,provider_txn_id,payment_method,payment_amount,paid_at")
      .eq("provider_order_id", orderId)
      .eq("provider", GATEWAY_PROVIDER)
      .maybeSingle();
    if (topupByOrderError) throw topupByOrderError;

    let topup = topupByOrder;
    if (!topup) {
      const { data: legacyTopup, error: legacyTopupError } = await admin
        .from("topups")
        .select("id,user_id,amount,status,provider,provider_order_id,provider_txn_id,payment_method,payment_amount,paid_at")
        .eq("provider_txn_id", transactionId)
        .eq("provider", GATEWAY_PROVIDER)
        .maybeSingle();
      if (legacyTopupError) throw legacyTopupError;
      topup = legacyTopup;
    }

    let order: any = null;
    if (!topup) {
      const { data: byReference, error: referenceError } = await admin
        .from("orders")
        .select("id,order_number,status,total_amount,gateway_reference,gateway_txn_id,user_id,payment_method,paid_at")
        .eq("gateway_reference", orderId)
        .in("payment_method", ["QRIS", "BANK_VA"])
        .maybeSingle();
      if (referenceError) throw referenceError;
      order = byReference;

      if (!order) {
        const { data: byNumber, error: numberError } = await admin
          .from("orders")
          .select("id,order_number,status,total_amount,gateway_reference,gateway_txn_id,user_id,payment_method,paid_at")
          .eq("order_number", orderId)
          .in("payment_method", ["QRIS", "BANK_VA"])
          .maybeSingle();
        if (numberError) throw numberError;
        order = byNumber;
      }
    }

    if (!topup && !order) return NextResponse.json({ ok: true, unmatched: true });
    if (topup && String(topup.status) === "APPROVED") {
      return NextResponse.json({ ok: true, [PAID_STATUSES.includes(transactionStatus) ? "duplicate" : "ignored"]: true });
    }
    if (topup && !ACTIVE_STATUSES.includes(String(topup.status)) && !PAID_STATUSES.includes(transactionStatus)) {
      return NextResponse.json({ ok: true, ignored: true });
    }
    if (order && ["PROCESSING", "COMPLETED"].includes(String(order.status))) {
      return NextResponse.json({ ok: true, [PAID_STATUSES.includes(transactionStatus) ? "duplicate" : "ignored"]: true });
    }
    if (order && !["PENDING", "REFUNDED"].includes(String(order.status)) && !PAID_STATUSES.includes(transactionStatus)) {
      return NextResponse.json({ ok: true, ignored: true });
    }

    const eventKey = crypto.createHash("sha256").update(`${transactionId}|${transactionStatus}|${orderId}`).digest("hex");
    const claimToken = crypto.randomUUID();
    const { data: eventId, error: claimError } = await admin.rpc("claim_gateway_webhook_event", {
      p_provider: GATEWAY_PROVIDER,
      p_event_key: eventKey,
      p_ref_id: orderId,
      p_payload: { transaction_id: transactionId, order_id: orderId, status: transactionStatus, gross_amount: grossAmount },
      p_claim_token: claimToken,
    });
    if (claimError) throw claimError;
    if (!eventId) return NextResponse.json({ ok: true, duplicate: true });

    const markIgnored = async (code: string) => {
      const { error } = await admin.from("ppob_webhook_events").update({
        status: "IGNORED",
        error_message: code,
        processed_at: new Date().toISOString(),
      }).eq("id", eventId).eq("claim_token", claimToken).eq("status", "RECEIVED");
      if (error) throw error;
    };

    try {
      const detail = await getGatewayTransactionDetail(transactionId);
      const localOrderId = String(topup?.provider_order_id || order?.gateway_reference || order?.order_number || "");
      const expectedAmount = Number(topup ? (topup.payment_amount || topup.amount) : order?.total_amount);
      const detailStatus = normalizedStatus(detail.status);

      if (!detail.txn_id || detail.txn_id !== transactionId || detail.order_id !== orderId || detail.order_id !== localOrderId ||
          Number(detail.amount) !== grossAmount || Number(detail.amount) !== expectedAmount) {
        logFailure("MIDTRANS webhook: respons status tidak cocok", topup ? { topup_id: topup.id } : { order_id: order.id });
        await markIgnored("STATUS_MISMATCH");
        return NextResponse.json({ ok: true });
      }

      if (PAID_STATUSES.includes(transactionStatus) && detailStatus === "pending") {
        throw Object.assign(new Error("STATUS_NOT_CONFIRMED"), { code: "STATUS_NOT_CONFIRMED" });
      }

      if (topup) {
        if (detail.txn_id && detail.txn_id !== topup.provider_txn_id) {
          const recovering = !ACTIVE_STATUSES.includes(String(topup.status)) && !topup.paid_at;
          const { error: saveError } = await admin.from("topups").update({
            provider_txn_id: detail.txn_id,
            ...(recovering ? { status: "PENDING" } : {}),
            updated_at: new Date().toISOString(),
          }).eq("id", topup.id).in("status", recovering ? ["EXPIRED", "CANCELLED", "REJECTED"] : ACTIVE_STATUSES);
          if (saveError) throw saveError;
        }

        if (detailStatus === "completed" && String(detail.fraud_status || "").toLowerCase() !== "deny" &&
            String(detail.fraud_status || "").toLowerCase() !== "challenge") {
          if (!ACTIVE_STATUSES.includes(String(topup.status)) && !topup.paid_at) {
            const { error: recoverError } = await admin.from("topups").update({ status: "PENDING", updated_at: new Date().toISOString() })
              .eq("id", topup.id).in("status", ["EXPIRED", "CANCELLED", "REJECTED"]).is("paid_at", null);
            if (recoverError) throw recoverError;
          }
          const { error: confirmError } = await admin.rpc("confirm_gateway_topup", {
            p_topup_id: topup.id,
            p_payment_method: topup.payment_method || "qris",
            p_completed_at: detail.completed_at || new Date().toISOString(),
          });
          if (confirmError) throw confirmError;
          try {
            await notifyUser({
              userId: topup.user_id,
              eventKey: "TOPUP_SUCCESS",
              variables: { amount: `Rp${Number(topup.amount).toLocaleString("id-ID")}`, reference: topup.provider_order_id },
              referenceType: "topup",
              referenceId: topup.id,
              url: "/wallet/topup",
            });
          } catch (notificationError) {
            logFailure("MIDTRANS topup: notifikasi gagal setelah saldo dikonfirmasi", { topup_id: topup.id }, notificationError);
          }
        } else if (["expired", "canceled", "failed"].includes(detailStatus) && ACTIVE_STATUSES.includes(String(topup.status))) {
          const status = detailStatus === "expired" ? "EXPIRED" : detailStatus === "failed" ? "REJECTED" : "CANCELLED";
          const { error: terminalError } = await admin.from("topups").update({ status, updated_at: new Date().toISOString() })
            .eq("id", topup.id).in("status", ACTIVE_STATUSES);
          if (terminalError) throw terminalError;
        } else if (detailStatus === "refunded") {
          await markIgnored("REFUND_REQUIRES_REVIEW");
          return NextResponse.json({ ok: true });
        }
      } else if (order) {
        if (detail.txn_id && detail.txn_id !== order.gateway_txn_id) {
          const recovering = ["FAILED", "CANCELLED"].includes(order.status) && !order.paid_at;
          const { error: saveError } = await admin.from("orders").update({
            gateway_txn_id: detail.txn_id,
            ...(recovering ? { status: "PENDING" } : {}),
            updated_at: new Date().toISOString(),
          }).eq("id", order.id).in("status", recovering ? ["FAILED", "CANCELLED"] : ["PENDING"]);
          if (saveError) throw saveError;
        }

        if (detailStatus === "completed" && String(detail.fraud_status || "").toLowerCase() !== "deny" &&
            String(detail.fraud_status || "").toLowerCase() !== "challenge") {
          if (["FAILED", "CANCELLED"].includes(order.status) && !order.paid_at) {
            const { error: recoverError } = await admin.from("orders").update({ status: "PENDING", updated_at: new Date().toISOString() })
              .eq("id", order.id).in("status", ["FAILED", "CANCELLED"]).is("paid_at", null);
            if (recoverError) throw recoverError;
          }
          const { error: confirmError } = await admin.rpc("confirm_gateway_payment", { p_order_id: order.id });
          if (confirmError) throw confirmError;
          const { data: confirmedOrder, error: confirmedOrderError } = await admin.from("orders")
            .select("status,paid_at").eq("id", order.id).maybeSingle();
          if (confirmedOrderError) throw confirmedOrderError;
          if (!confirmedOrder?.paid_at || !["PROCESSING", "COMPLETED"].includes(String(confirmedOrder.status))) {
            throw Object.assign(new Error("ORDER_NOT_CONFIRMED"), { code: "ORDER_NOT_CONFIRMED" });
          }
          try {
            const { data: ready } = await admin.from("ppob_transactions").select("id")
              .eq("order_id", order.id).neq("customer_no", "pending-target").limit(1);
            if (ready?.length) await fulfillPpobOrder(order.id);
          } catch (fulfillmentError) {
            logFailure("MIDTRANS order: fulfillment gagal setelah pembayaran dikonfirmasi", { order_id: order.id }, fulfillmentError);
          }
          try {
            await notifyUser({
              userId: order.user_id,
              eventKey: "TRANSACTION_SUCCESS",
              variables: { amount: `Rp${Number(order.total_amount).toLocaleString("id-ID")}`, reference: detail.txn_id },
              referenceType: "order",
              referenceId: order.id,
              url: `/orders/${order.id}`,
            });
          } catch (notificationError) {
            logFailure("MIDTRANS order: notifikasi gagal setelah pembayaran dikonfirmasi", { order_id: order.id }, notificationError);
          }
        } else if (["expired", "canceled", "failed"].includes(detailStatus) && order.status === "PENDING") {
          const { error: terminalError } = await admin.from("orders").update({ status: "FAILED", updated_at: new Date().toISOString() })
            .eq("id", order.id).eq("status", "PENDING");
          if (terminalError) throw terminalError;
        } else if (detailStatus === "refunded") {
          await markIgnored("REFUND_REQUIRES_REVIEW");
          return NextResponse.json({ ok: true });
        }
      }

      const { error: processedError } = await admin.from("ppob_webhook_events").update({
        status: "PROCESSED",
        processed_at: new Date().toISOString(),
      }).eq("id", eventId).eq("claim_token", claimToken).eq("status", "RECEIVED");
      if (processedError) throw processedError;
      return NextResponse.json({ ok: true });
    } catch (error) {
      const { error: eventError } = await admin.from("ppob_webhook_events").update({
        status: "ERROR",
        error_message: errorCode(error).slice(0, 100),
        processed_at: new Date().toISOString(),
      }).eq("id", eventId).eq("claim_token", claimToken).eq("status", "RECEIVED");
      if (eventError) throw eventError;
      logFailure("MIDTRANS WEBHOOK ERROR", topup ? { topup_id: topup.id } : { order_id: order.id }, error);
      return NextResponse.json({ ok: false }, { status: 503 });
    }
  } catch (error) {
    logFailure("MIDTRANS WEBHOOK DATABASE ERROR", {}, error);
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}
