import { createAdminClient } from "@/lib/supabase/admin";
import {
  GATEWAY_PROVIDER,
  GatewayError,
  getGatewayConfigError,
  getGatewayEnvironment,
  getGatewayTransactionDetail,
  isGatewayEnvironmentForRedirectUrl,
  type GatewayTransactionStatus,
  type MidtransError,
} from "@/lib/midtrans";
import { notifyUser } from "@/lib/notification-engine";

export const ACTIVE_TOPUP_STATUSES = ["PENDING", "VERIFYING"] as const;
export const TERMINAL_TOPUP_STATUSES = ["EXPIRED", "CANCELLED", "REJECTED"] as const;

type AdminClient = ReturnType<typeof createAdminClient>;

export type TopupLifecycleRecord = {
  id: string;
  user_id: string;
  amount: number;
  payment_amount: number | null;
  status: string;
  provider: string | null;
  provider_order_id: string | null;
  provider_txn_id: string | null;
  payment_method: string | null;
  expires_at: string | null;
  paid_at: string | null;
  gateway_snap_redirect_url: string | null;
};

export type TopupProviderTransition = {
  topup: TopupLifecycleRecord;
  status: string;
  paid: boolean;
  confirmed: boolean;
  reviewRequired: boolean;
  provider: GatewayTransactionStatus | null;
};

const TOPUP_LIFECYCLE_COLUMNS = "id,user_id,amount,payment_amount,status,provider,provider_order_id,provider_txn_id,payment_method,expires_at,paid_at,gateway_snap_redirect_url";
const PROVIDER_STATUS_CACHE_MAX_ENTRIES = 500;
const CACHED_GATEWAY_ERROR = Symbol("cachedGatewayError");
type CachedGatewayError = GatewayError & { [CACHED_GATEWAY_ERROR]?: boolean };
type ProviderStatusCacheEntry = {
  expiresAt: number;
  detail?: GatewayTransactionStatus;
  error?: GatewayError;
};
const providerStatusCache = new Map<string, ProviderStatusCacheEntry>();

function cacheProviderStatus(key: string, entry: ProviderStatusCacheEntry) {
  const now = Date.now();
  for (const [cachedKey, cached] of providerStatusCache) {
    if (cached.expiresAt <= now) providerStatusCache.delete(cachedKey);
  }
  if (providerStatusCache.size >= PROVIDER_STATUS_CACHE_MAX_ENTRIES) {
    const oldestKey = providerStatusCache.keys().next().value as string | undefined;
    if (oldestKey) providerStatusCache.delete(oldestKey);
  }
  providerStatusCache.set(key, entry);
}

export function isCachedGatewayError(error: unknown) {
  return error instanceof GatewayError && Boolean((error as CachedGatewayError)[CACHED_GATEWAY_ERROR]);
}

function isActive(status: string) {
  return (ACTIVE_TOPUP_STATUSES as readonly string[]).includes(status);
}

function isDue(topup: TopupLifecycleRecord) {
  return Boolean(topup.expires_at && new Date(topup.expires_at).getTime() <= Date.now());
}

export function isGatewayNotFoundError(error: unknown) {
  if (!(error instanceof GatewayError)) return false;
  const code = error.httpStatus ?? error.statusCode;
  const response = `${error.statusMessage || ""} ${error.responseBody || ""}`;
  return error.code === "NOT_FOUND" || code === 404 || /transaction\s+doesn['’]?t\s+exist|transaction\s+not\s+found/i.test(response);
}

export function isGatewayContactError(error: unknown) {
  if (!(error instanceof GatewayError)) return false;
  const code = error.httpStatus ?? error.statusCode;
  return error.kind === "TIMEOUT" || error.kind === "UNREACHABLE" ||
    error.code === "NOT_CONFIGURED" || error.code === "AUTH_INVALID" ||
    error.code === "ENVIRONMENT_MISMATCH" || error.code === "UPSTREAM_ERROR" ||
    code === 401 || (code != null && code >= 500);
}

export function logTopupGatewayError(
  source: string,
  topup: Pick<TopupLifecycleRecord, "id" | "provider_order_id">,
  error: unknown
) {
  const gateway = error instanceof GatewayError ? error : null;
  const midtrans = error && typeof error === "object" && "success" in error && error.success === false
    ? error as MidtransError
    : null;
  const httpStatus = gateway?.httpStatus ?? midtrans?.httpStatus ?? null;
  const statusCode = gateway?.statusCode ?? midtrans?.statusCode ?? null;
  const numericStatus = Number(statusCode ?? httpStatus);
  const environment = gateway?.environment || getGatewayEnvironment();
  const authFailure = gateway?.code === "AUTH_INVALID" || midtrans?.code === "AUTH_INVALID" || numericStatus === 401;
  const upstreamFailure = gateway?.code === "UPSTREAM_ERROR" || midtrans?.code === "UPSTREAM_ERROR" ||
    (Number.isFinite(numericStatus) && numericStatus >= 500);
  console.error(JSON.stringify({
    event: "TOPUP_GATEWAY_FAILURE",
    source,
    topup_id: topup.id,
    order_id: topup.provider_order_id,
    code: gateway?.code || midtrans?.code || (error instanceof Error ? error.name : "STATUS_CHECK_FAILED"),
    http_status: httpStatus,
    status_code: statusCode,
    status_message: gateway?.statusMessage ?? midtrans?.statusMessage ?? null,
    environment,
    hint: authFailure
      ? "Kunci Midtrans atau MIDTRANS_IS_PRODUCTION tidak cocok dengan environment transaksi."
      : upstreamFailure
        ? "Layanan Midtrans gagal setelah retry terbatas."
        : null,
  }));
}

export async function getTopupLifecycleRecord(admin: AdminClient, id: string) {
  const { data } = await admin.from("topups").select(TOPUP_LIFECYCLE_COLUMNS).eq("id", id).maybeSingle();
  return (data || null) as TopupLifecycleRecord | null;
}

export function assertTopupGatewayEnvironment(topup: TopupLifecycleRecord) {
  const environment = getGatewayEnvironment();
  const configError = getGatewayConfigError();
  if (configError) {
    throw new GatewayError("HTTP", {
      code: configError.code,
      environment,
      statusMessage: configError.statusMessage || configError.message_debug,
      customerMessage: configError.message_id,
    });
  }
  if (topup.gateway_snap_redirect_url && !isGatewayEnvironmentForRedirectUrl(topup.gateway_snap_redirect_url)) {
    throw new GatewayError("HTTP", {
      code: "ENVIRONMENT_MISMATCH",
      environment,
      statusMessage: "Environment Snap tidak sama dengan environment saat transaksi dibuat.",
    });
  }
}

export function topupMatchesProvider(topup: TopupLifecycleRecord, detail: GatewayTransactionStatus) {
  const expectedAmount = Number(topup.payment_amount ?? topup.amount);
  return Boolean(detail.txn_id) &&
    detail.order_id === topup.provider_order_id &&
    Number(detail.amount) === expectedAmount &&
    (!topup.provider_txn_id || detail.txn_id === topup.provider_txn_id);
}

export async function getVerifiedTopupProviderDetail(
  topup: TopupLifecycleRecord,
  options: { cacheTtlMs?: number; cacheScope?: string } = {}
) {
  assertTopupGatewayEnvironment(topup);
  const lookupId = topup.provider_txn_id || topup.provider_order_id;
  if (!lookupId) throw new GatewayError("HTTP", { code: "PROVIDER_ID_MISSING" });
  const cacheTtlMs = Math.max(0, Number(options.cacheTtlMs) || 0);
  const cacheKey = cacheTtlMs > 0
    ? `${getGatewayEnvironment()}:${topup.id}:${lookupId}:${options.cacheScope || "active"}`
    : null;
  if (cacheKey) {
    const cached = providerStatusCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      if (cached.error) {
        (cached.error as CachedGatewayError)[CACHED_GATEWAY_ERROR] = true;
        throw cached.error;
      }
      if (cached.detail) return cached.detail;
    }
    if (cached) providerStatusCache.delete(cacheKey);
  }

  try {
    const detail = await getGatewayTransactionDetail(lookupId);
    if (!topupMatchesProvider(topup, detail)) {
      throw new GatewayError("HTTP", {
        code: "PROVIDER_STATUS_MISMATCH",
        environment: getGatewayEnvironment(),
        statusMessage: "Order ID, transaction ID, atau nominal respons Midtrans tidak cocok.",
      });
    }
    if (cacheKey) cacheProviderStatus(cacheKey, { detail, expiresAt: Date.now() + cacheTtlMs });
    return detail;
  } catch (error) {
    if (cacheKey && error instanceof GatewayError) {
      cacheProviderStatus(cacheKey, { error, expiresAt: Date.now() + cacheTtlMs });
    }
    throw error;
  }
}

async function notifyTopupExpired(topup: TopupLifecycleRecord) {
  if (!topup.user_id) return;
  try {
    await notifyUser({
      userId: topup.user_id,
      eventKey: "TOPUP_EXPIRED",
      variables: {
        amount: `Rp${Number(topup.amount).toLocaleString("id-ID")}`,
        reference: topup.provider_order_id || topup.id,
      },
      referenceType: "topup",
      referenceId: topup.id,
      url: "/wallet/topup",
    });
  } catch (error) {
    console.error("[topup/lifecycle] notifikasi kedaluwarsa gagal", JSON.stringify({
      topup_id: topup.id,
      error: error instanceof Error ? error.name : "NOTIFICATION_FAILED",
    }));
  }
}

async function transitionActiveTopup(admin: AdminClient, topup: TopupLifecycleRecord, status: "EXPIRED" | "CANCELLED" | "REJECTED") {
  const { data, error } = await admin.from("topups")
    .update({ status, updated_at: new Date().toISOString() })
    .eq("id", topup.id)
    .in("status", ACTIVE_TOPUP_STATUSES)
    .is("paid_at", null)
    .select("id")
    .maybeSingle();
  if (error) throw error;
  if (data && status === "EXPIRED") await notifyTopupExpired(topup);
  return (await getTopupLifecycleRecord(admin, topup.id)) || topup;
}

export async function markTopupCancelled(admin: AdminClient, topup: TopupLifecycleRecord) {
  return transitionActiveTopup(admin, topup, "CANCELLED");
}

export async function markTopupExpired(admin: AdminClient, topup: TopupLifecycleRecord) {
  return transitionActiveTopup(admin, topup, "EXPIRED");
}

export async function recordLateSettlementReview(
  admin: AdminClient,
  topup: TopupLifecycleRecord,
  detail: GatewayTransactionStatus,
  source: string
) {
  const { error } = await admin.from("payment_reconciliation").upsert({
    source_type: "TOPUP",
    source_id: topup.id,
    provider: GATEWAY_PROVIDER,
    internal_status: topup.status,
    provider_status: detail.status,
    internal_amount: Number(topup.payment_amount ?? topup.amount),
    provider_amount: Number(detail.amount),
    wallet_amount: null,
    state: "REVIEW",
    discrepancy: "Pembayaran diterima setelah Top Up expired/cancelled. Saldo belum dikreditkan dan perlu ditinjau admin.",
    checked_at: new Date().toISOString(),
    metadata: {
      reason: "LATE_SETTLEMENT",
      detected_by: source,
      provider_order_id: topup.provider_order_id,
      provider_txn_id: detail.txn_id,
      admin_reviewed: false,
    },
  }, { onConflict: "source_type,source_id" });
  if (error) throw error;
  console.error("[topup/lifecycle] settlement setelah status terminal perlu review admin", JSON.stringify({
    topup_id: topup.id,
    order_id: topup.provider_order_id,
    internal_status: topup.status,
    provider_status: detail.status,
    source,
  }));
}

export async function hasPendingTopupReview(admin: AdminClient, topupId: string) {
  const { data } = await admin.from("payment_reconciliation")
    .select("state,metadata")
    .eq("source_type", "TOPUP")
    .eq("source_id", topupId)
    .maybeSingle();
  return data?.state === "REVIEW" && (data.metadata as Record<string, unknown> | null)?.reason === "LATE_SETTLEMENT";
}

export async function applyVerifiedTopupProviderStatus(
  admin: AdminClient,
  topup: TopupLifecycleRecord,
  detail: GatewayTransactionStatus,
  source: string
): Promise<TopupProviderTransition> {
  const current = (await getTopupLifecycleRecord(admin, topup.id)) || topup;
  if (current.status === "APPROVED") {
    return { topup: current, status: "APPROVED", paid: true, confirmed: false, reviewRequired: false, provider: detail };
  }

  if (detail.txn_id && detail.txn_id !== current.provider_txn_id) {
    const { error } = await admin.from("topups")
      .update({ provider_txn_id: detail.txn_id, updated_at: new Date().toISOString() })
      .eq("id", current.id)
      .in("status", [...ACTIVE_TOPUP_STATUSES, ...TERMINAL_TOPUP_STATUSES])
      .is("paid_at", null);
    if (error) throw error;
  }

  if (detail.status === "completed") {
    const fraudStatus = String(detail.fraud_status || "").toLowerCase();
    if (fraudStatus === "challenge") {
      return { topup: current, status: current.status, paid: false, confirmed: false, reviewRequired: false, provider: detail };
    }
    if (!isActive(current.status)) {
      await recordLateSettlementReview(admin, current, detail, source);
      return { topup: current, status: current.status, paid: false, confirmed: false, reviewRequired: true, provider: detail };
    }
    try {
      const { error } = await admin.rpc("confirm_gateway_topup", {
        p_topup_id: current.id,
        p_payment_method: current.payment_method || "qris",
        p_completed_at: detail.completed_at || new Date().toISOString(),
      });
      if (error) throw error;
      const confirmed = await getTopupLifecycleRecord(admin, current.id);
      return { topup: confirmed || current, status: "APPROVED", paid: true, confirmed: true, reviewRequired: false, provider: detail };
    } catch (error: any) {
      if (String(error?.message || "").includes("TOPUP_NOT_PAYABLE")) {
        const raced = await getTopupLifecycleRecord(admin, current.id);
        if (raced && !isActive(raced.status)) {
          await recordLateSettlementReview(admin, raced, detail, source);
          return { topup: raced, status: raced.status, paid: false, confirmed: false, reviewRequired: true, provider: detail };
        }
      }
      throw error;
    }
  }

  let latest = current;
  if (isActive(current.status) && ["expired", "canceled", "cancelled", "failed"].includes(detail.status)) {
    const status = detail.status === "expired" ? "EXPIRED" : detail.status === "failed" ? "REJECTED" : "CANCELLED";
    latest = status === "EXPIRED"
      ? await markTopupExpired(admin, current)
      : status === "CANCELLED"
        ? await markTopupCancelled(admin, current)
        : await transitionActiveTopup(admin, current, "REJECTED");
  } else if (isActive(current.status) && detail.status === "pending" && isDue(current)) {
    latest = await markTopupExpired(admin, current);
  }

  return {
    topup: latest,
    status: latest.status,
    paid: latest.status === "APPROVED",
    confirmed: false,
    reviewRequired: false,
    provider: detail,
  };
}

export async function syncTopupWithProvider(
  admin: AdminClient,
  topup: TopupLifecycleRecord,
  options: { expireIfDue?: boolean; cancelIfMissing?: boolean; source?: string; cacheTtlMs?: number } = {}
): Promise<TopupProviderTransition> {
  const current = (await getTopupLifecycleRecord(admin, topup.id)) || topup;
  if (current.status === "APPROVED") {
    return { topup: current, status: "APPROVED", paid: true, confirmed: false, reviewRequired: false, provider: null };
  }

  const lookupId = current.provider_txn_id || current.provider_order_id;
  if (!lookupId) {
    if (isActive(current.status) && options.cancelIfMissing) {
      const cancelled = await markTopupCancelled(admin, current);
      return { topup: cancelled, status: cancelled.status, paid: false, confirmed: false, reviewRequired: false, provider: null };
    }
    if (isActive(current.status) && options.expireIfDue && isDue(current)) {
      const expired = await markTopupExpired(admin, current);
      return { topup: expired, status: expired.status, paid: false, confirmed: false, reviewRequired: false, provider: null };
    }
    return { topup: current, status: current.status, paid: false, confirmed: false, reviewRequired: false, provider: null };
  }

  let detail: GatewayTransactionStatus;
  try {
    detail = await getVerifiedTopupProviderDetail(current, {
      cacheTtlMs: options.cacheTtlMs,
      cacheScope: isDue(current) ? "due" : "active",
    });
  } catch (error) {
    if (isGatewayNotFoundError(error) && isActive(current.status)) {
      if (options.cancelIfMissing) {
        const cancelled = await markTopupCancelled(admin, current);
        return { topup: cancelled, status: cancelled.status, paid: false, confirmed: false, reviewRequired: false, provider: null };
      }
      if (options.expireIfDue && isDue(current)) {
        const expired = await markTopupExpired(admin, current);
        return { topup: expired, status: expired.status, paid: false, confirmed: false, reviewRequired: false, provider: null };
      }
      return { topup: current, status: current.status, paid: false, confirmed: false, reviewRequired: false, provider: null };
    }
    throw error;
  }

  return applyVerifiedTopupProviderStatus(admin, current, detail, options.source || "status-check");
}

export async function syncActiveTopupsForUser(
  admin: AdminClient,
  userId: string,
  options: { dueOnly?: boolean; source?: string; limit?: number; cacheTtlMs?: number } = {}
) {
  let query = admin.from("topups")
    .select(TOPUP_LIFECYCLE_COLUMNS)
    .eq("user_id", userId)
    .eq("provider", GATEWAY_PROVIDER)
    .in("status", ACTIVE_TOPUP_STATUSES)
    .order("expires_at", { ascending: true })
    .limit(options.limit || 5);
  if (options.dueOnly) query = query.lte("expires_at", new Date().toISOString());
  const { data } = await query;
  const results: TopupProviderTransition[] = [];
  for (const row of data || []) {
    const topup = row as TopupLifecycleRecord;
    try {
      results.push(await syncTopupWithProvider(admin, topup, {
        expireIfDue: true,
        source: options.source || "lazy-check",
        cacheTtlMs: options.cacheTtlMs,
      }));
    } catch (error) {
      if (!isCachedGatewayError(error)) logTopupGatewayError(options.source || "lazy-check", topup, error);
    }
  }
  return results;
}
