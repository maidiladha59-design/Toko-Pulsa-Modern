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
  if (!isGatewayConfigured()) return NextResponse.json({ ok: true });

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
      .select("id,user_id,amount,status,provider,provider_order_id,provider_txn_id,payment_method,payment_amount")
      .eq("provider_order_id", orderId)
      .eq("provider", GATEWAY_PROVIDER)
      .maybeSingle();
    if (topupByOrderError) throw topupByOrderError;

    let topup = topupByOrder;
    if (!topup) {
      const { data: legacyTopup, error: legacyTopupError } = await admin
        .from("topups")
        .select("id,user_id,amount,status,provider,provider_order_id,provider_txn_id,payment_method,payment_amount")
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
        .select("id,order_number,status,total_amount,gateway_reference,gateway_txn_id,user_id,payment_method")
        .eq("gateway_reference", orderId)
        .in("payment_method", ["QRIS", "BANK_VA"])
        .maybeSingle();
      if (referenceError) throw referenceError;
      order = byReference;

      if (!order) {
        const { data: byNumber, error: numberError } = await admin
          .from("orders")
          .select("id,order_number,status,total_amount,gateway_reference,gateway_txn_id,user_id,payment_method")
          .eq("order_number", orderId)
          .in("payment_method", ["QRIS", "BANK_VA"])
          .maybeSingle();
        if (numberError) throw numberError;
        order = byNumber;
      }
    }

    if (!topup && !order) return NextResponse.json({ ok: true, unmatched: true });
    if (topup && ACTIVE_STATUSES.includes(String(topup.status)) === false && String(topup.status) !== "APPROVED") {
      return NextResponse.json({ ok: true, ignored: true });
    }
    if (order && String(order.status) !== "PENDING" && !["PROCESSING", "COMPLETED", "REFUNDED"].includes(String(order.status))) {
      return NextResponse.json({ ok: true, ignored: true });
    }
    if ((topup?.status === "APPROVED" || ["PROCESSING", "COMPLETED"].includes(String(order?.status))) && PAID_STATUSES.includes(transactionStatus)) {
      return NextResponse.json({ ok: true, duplicate: true });
    }

    const eventKey = crypto.createHash("sha256").update(`${transactionId}|${transactionStatus}|${orderId}`).digest("hex");
    const { data: existingEvent, error: existingEventError } = await admin
      .from("ppob_webhook_events")
      .select("id,status")
      .eq("provider", GATEWAY_PROVIDER)
      .eq("event_key", eventKey)
      .maybeSingle();
    if (existingEventError) throw existingEventError;
    if (existingEvent?.status === "PROCESSED" || existingEvent?.status === "IGNORED") {
      return NextResponse.json({ ok: true, duplicate: true });
    }

    let eventId = existingEvent?.id || "";
    if (existingEvent) {
      const { error: resetError } = await admin.from("ppob_webhook_events").update({
        status: "RECEIVED",
        error_message: null,
        processed_at: null,
      }).eq("id", existingEvent.id);
      if (resetError) throw resetError;
    } else {
      const { data: inserted, error: insertError } = await admin.from("ppob_webhook_events").insert({
        provider: GATEWAY_PROVIDER,
        event_key: eventKey,
        ref_id: orderId,
        payload: { transaction_id: transactionId, order_id: orderId, status: transactionStatus, gross_amount: grossAmount },
        status: "RECEIVED",
      }).select("id").maybeSingle();
      if (insertError) {
        const { data: raced } = await admin.from("ppob_webhook_events").select("id,status")
          .eq("provider", GATEWAY_PROVIDER).eq("event_key", eventKey).maybeSingle();
        if (raced?.status === "PROCESSED" || raced?.status === "IGNORED") return NextResponse.json({ ok: true, duplicate: true });
        if (!raced) throw insertError;
        eventId = raced.id;
        const { error: resetError } = await admin.from("ppob_webhook_events").update({ status: "RECEIVED", error_message: null, processed_at: null }).eq("id", raced.id);
        if (resetError) throw resetError;
      } else {
        eventId = inserted?.id || "";
      }
    }
    if (!eventId) throw new Error("WEBHOOK_EVENT_NOT_CLAIMED");

    const markIgnored = async (code: string) => {
      const { error } = await admin.from("ppob_webhook_events").update({
        status: "IGNORED",
        error_message: code,
        processed_at: new Date().toISOString(),
      }).eq("id", eventId);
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
          const { error: saveError } = await admin.from("topups").update({
            provider_txn_id: detail.txn_id,
            updated_at: new Date().toISOString(),
          }).eq("id", topup.id).in("status", ACTIVE_STATUSES);
          if (saveError) throw saveError;
        }

        if (detailStatus === "completed" && String(detail.fraud_status || "").toLowerCase() !== "deny" &&
            String(detail.fraud_status || "").toLowerCase() !== "challenge") {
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
          const { error: saveError } = await admin.from("orders").update({
            gateway_txn_id: detail.txn_id,
            updated_at: new Date().toISOString(),
          }).eq("id", order.id).eq("status", "PENDING");
          if (saveError) throw saveError;
        }

        if (detailStatus === "completed" && String(detail.fraud_status || "").toLowerCase() !== "deny" &&
            String(detail.fraud_status || "").toLowerCase() !== "challenge") {
          const { error: confirmError } = await admin.rpc("confirm_gateway_payment", { p_order_id: order.id });
          if (confirmError) throw confirmError;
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
      }).eq("id", eventId);
      if (processedError) throw processedError;
      return NextResponse.json({ ok: true });
    } catch (error) {
      const { error: eventError } = await admin.from("ppob_webhook_events").update({
        status: "ERROR",
        error_message: errorCode(error).slice(0, 100),
        processed_at: new Date().toISOString(),
      }).eq("id", eventId);
      if (eventError) throw eventError;
      logFailure("MIDTRANS WEBHOOK ERROR", topup ? { topup_id: topup.id } : { order_id: order.id }, error);
      return NextResponse.json({ ok: false }, { status: 503 });
    }
  } catch (error) {
    logFailure("MIDTRANS WEBHOOK DATABASE ERROR", {}, error);
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}
