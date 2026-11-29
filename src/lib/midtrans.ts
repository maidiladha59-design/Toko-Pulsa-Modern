// Integrasi Midtrans Snap dan Core Status API — dibangun ulang dari dokumentasi resmi.
// Referensi: https://docs.midtrans.com (Snap, Code 2xx/4xx, Webhook, Idempotency).
//
// Transaksi baru dibuat melalui Snap dengan enabled_payments satu kanal resmi.
// Status dan notifikasi tetap diverifikasi melalui Core Status API dan signature resmi.

import crypto from "node:crypto";
import {
  GATEWAY_METHODS,
  getActivePaymentMethod,
  isGatewayMethod,
  type GatewayMethod,
} from "./payment-methods";

export { GATEWAY_METHODS, isGatewayMethod };
export type { GatewayMethod };

const REQUEST_TIMEOUT_MS = 15000;
const STATUS_REQUEST_TIMEOUT_MS = 6000;
const STATUS_REQUEST_MAX_ATTEMPTS = 2;
const STATUS_RETRY_DELAY_MS = 300;
const DEFAULT_EXPIRY_MINUTES = 60;
// Default kedaluwarsa Virtual Account Midtrans adalah 24 jam.
const DEFAULT_VA_EXPIRY_MINUTES = 1440;
const MAX_RESPONSE_BODY_CHARS = 4000;
const SENSITIVE_RESPONSE_KEY = /authorization|credential|server.?key|client.?key|api.?key|token|signature|secret|password|customer|email|phone|msisdn|card|account|va.?number|payment.?number|qr.?string|bill.?key|biller|url/i;

export const GATEWAY_PROVIDER = "midtrans";

// =========================================================
// Konfigurasi (env only)
// =========================================================

type MidtransConfig = {
  serverKey: string;
  clientKey: string;
  isProduction: boolean;
  baseUrl: string;
  snapBaseUrl: string;
};

function keyEnvironment(key: string): "sandbox" | "production" | null {
  if (/^SB-Mid-(server|client)-/i.test(key)) return "sandbox";
  if (/^Mid-(server|client)-/i.test(key)) return "production";
  return null;
}

let lastEnvironmentWarning: string | null = null;

function warnEnvironmentMismatch(cfg: MidtransConfig) {
  const selected = cfg.isProduction ? "production" : "sandbox";
  const serverEnvironment = keyEnvironment(cfg.serverKey);
  const clientEnvironment = keyEnvironment(cfg.clientKey);
  const mismatched = Boolean(
    (serverEnvironment && serverEnvironment !== selected) ||
    (clientEnvironment && clientEnvironment !== selected) ||
    (serverEnvironment && clientEnvironment && serverEnvironment !== clientEnvironment)
  );
  if (!mismatched) {
    lastEnvironmentWarning = null;
    return;
  }
  const signature = `${selected}:${serverEnvironment || "unknown"}:${clientEnvironment || "unknown"}`;
  if (signature === lastEnvironmentWarning) return;
  lastEnvironmentWarning = signature;
  console.warn(`[midtrans] environment tidak konsisten ${JSON.stringify({
    selected,
    server_key_environment: serverEnvironment,
    client_key_environment: clientEnvironment,
  })}`);
}

function readConfig(): MidtransConfig {
  const serverKey = String(process.env.MIDTRANS_SERVER_KEY || "").trim();
  const clientKey = String(process.env.MIDTRANS_CLIENT_KEY || "").trim();
  const productionSetting = String(process.env.MIDTRANS_IS_PRODUCTION || "").trim().toLowerCase();
  const hasProductionSetting = ["true", "1", "yes", "false", "0", "no"].includes(productionSetting);
  const isProduction = hasProductionSetting
    ? ["true", "1", "yes"].includes(productionSetting)
    : keyEnvironment(serverKey) === "production";
  const cfg = {
    serverKey,
    clientKey,
    isProduction,
    baseUrl: isProduction ? "https://api.midtrans.com" : "https://api.sandbox.midtrans.com",
    snapBaseUrl: isProduction ? "https://app.midtrans.com" : "https://app.sandbox.midtrans.com",
  };
  warnEnvironmentMismatch(cfg);
  return cfg;
}

export function isGatewayConfigured() {
  return Boolean(readConfig().serverKey);
}

export function getGatewayEnvironment(): "sandbox" | "production" {
  return readConfig().isProduction ? "production" : "sandbox";
}

export function isGatewayEnvironmentForRedirectUrl(redirectUrl: string) {
  try {
    const hostname = new URL(redirectUrl).hostname.toLowerCase();
    const environment = getGatewayEnvironment();
    return environment === "production" ? hostname === "app.midtrans.com" : hostname === "app.sandbox.midtrans.com";
  } catch {
    return false;
  }
}

// =========================================================
// Tipe inti (API baru)
// =========================================================

export type MidtransItemDetail = { id: string; name: string; price: number; quantity?: number };

export type MidtransSnapRequest = {
  orderId: string;
  grossAmount: number;
  method: GatewayMethod;
  expiryMinutes?: number;
  expiresAt?: string;
  itemDetails?: MidtransItemDetail[];
};

export type MidtransSnapResponse = {
  token?: string;
  redirect_url?: string;
};

export type MidtransStatusResponse = {
  status_code?: string;
  status_message?: string;
  transaction_id?: string;
  order_id?: string;
  transaction_status?: string;
  fraud_status?: string;
  gross_amount?: string;
  payment_type?: string;
  transaction_time?: string;
  settlement_time?: string;
  expiry_time?: string;
  refund_amount?: string;
  refunds?: Array<Record<string, unknown>>;
};

// Setiap pemanggilan API mengembalikan bentuk konsisten:
// { success: true, data } atau { success: false, code, message_id, message_debug }.
// message_id = pesan ramah bahasa Indonesia untuk pelanggan.
// message_debug = detail teknis untuk log server (tanpa kredensial).
export type MidtransError = {
  success: false;
  code: string;
  message_id: string;
  message_debug: string;
  statusMessage: string | null;
  httpStatus: number | null;
  statusCode: number | null;
  responseBody: string | null;
};

export type MidtransResult<T> = { success: true; data: T } | MidtransError;

// =========================================================
// Pemetaan error → pesan ramah pelanggan (message_id)
// =========================================================

type FriendlyError = { code: string; message_id: string };

const FRIENDLY: Record<string, FriendlyError> = {
  TIMEOUT: { code: "TIMEOUT", message_id: "Penyedia pembayaran tidak merespons dalam waktu yang ditentukan. Silakan coba lagi." },
  UNREACHABLE: { code: "UNREACHABLE", message_id: "Tidak dapat terhubung ke penyedia pembayaran. Periksa koneksi lalu coba lagi." },
  NOT_CONFIGURED: { code: "NOT_CONFIGURED", message_id: "Konfigurasi pembayaran belum lengkap. Hubungi admin." },
  VALIDATION: { code: "VALIDATION", message_id: "Data transaksi tidak valid. Periksa kembali nominal dan metode pembayaran." },
  AUTH_INVALID: { code: "AUTH_INVALID", message_id: "Kunci pembayaran tidak valid." },
  CHANNEL_NOT_ACTIVATED: { code: "CHANNEL_NOT_ACTIVATED", message_id: "Metode ini sedang tidak tersedia. Silakan pilih metode lain." },
  NOT_FOUND: { code: "NOT_FOUND", message_id: "Transaksi tidak ditemukan di penyedia pembayaran." },
  DUPLICATE_ORDER: { code: "DUPLICATE_ORDER", message_id: "Transaksi duplikat, coba lagi." },
  TRANSACTION_EXPIRED: { code: "TRANSACTION_EXPIRED", message_id: "Transaksi sudah kedaluwarsa." },
  ACCOUNT_BLOCKED: { code: "ACCOUNT_BLOCKED", message_id: "Pembayaran ditolak penyedia. Silakan coba metode lain." },
  RATE_LIMITED: { code: "RATE_LIMITED", message_id: "Terlalu banyak permintaan. Mohon tunggu sebentar lalu coba lagi." },
  DENIED: { code: "DENIED", message_id: "Pembayaran ditolak oleh penyedia pembayaran." },
  INVALID_RESPONSE: { code: "INVALID_RESPONSE", message_id: "Respons penyedia pembayaran tidak dikenal. Silakan coba lagi." },
  UPSTREAM_ERROR: { code: "UPSTREAM_ERROR", message_id: "Layanan pembayaran sedang bermasalah. Silakan coba lagi." },
  REJECTED: { code: "REJECTED", message_id: "Permintaan pembayaran ditolak, coba metode lain." },
};

// Pemetaan status_code Midtrans (body) → kunci pesan ramah. Sumber: dokumentasi
// resmi "Code 2xx" dan "Code 4xx" Midtrans.
const STATUS_CODE_KEY: Record<number, string> = {
  400: "VALIDATION",
  401: "AUTH_INVALID",
  402: "CHANNEL_NOT_ACTIVATED",
  404: "NOT_FOUND",
  406: "DUPLICATE_ORDER",
  407: "TRANSACTION_EXPIRED",
  410: "ACCOUNT_BLOCKED",
  429: "RATE_LIMITED",
};

function friendlyError(key: string): FriendlyError {
  return FRIENDLY[key] || FRIENDLY.REJECTED;
}

function buildError(
  key: string,
  debug: string,
  detail: { httpStatus?: number | null; statusCode?: number | null; statusMessage?: string | null; responseBody?: string | null } = {}
): MidtransError {
  const friendly = friendlyError(key);
  return {
    success: false,
    code: friendly.code,
    message_id: friendly.message_id,
    message_debug: debug,
    statusMessage: detail.statusMessage ?? null,
    httpStatus: detail.httpStatus ?? null,
    statusCode: detail.statusCode ?? null,
    responseBody: detail.responseBody ?? null,
  };
}

export function getGatewayConfigError(): MidtransError | null {
  const cfg = readConfig();
  const selected = cfg.isProduction ? "production" : "sandbox";
  const serverEnvironment = keyEnvironment(cfg.serverKey);
  const clientEnvironment = keyEnvironment(cfg.clientKey);
  if (serverEnvironment && serverEnvironment !== selected) {
    return buildError("AUTH_INVALID", `Server Key ${serverEnvironment} tidak cocok dengan environment ${selected}.`);
  }
  if (clientEnvironment && clientEnvironment !== selected) {
    return buildError("AUTH_INVALID", `Client Key ${clientEnvironment} tidak cocok dengan environment ${selected}.`);
  }
  if (serverEnvironment && clientEnvironment && serverEnvironment !== clientEnvironment) {
    return buildError("AUTH_INVALID", "Server Key dan Client Key berasal dari environment yang berbeda.");
  }
  return null;
}

// =========================================================
// HTTP inti
// =========================================================

// Server Key dipakai sebagai username Basic Auth dengan password kosong.
function basicAuth(cfg: MidtransConfig) {
  return `Basic ${Buffer.from(`${cfg.serverKey}:`).toString("base64")}`;
}

async function rawRequest(
  url: string,
  cfg: MidtransConfig,
  init: { method?: "GET" | "POST"; body?: unknown; accept?: string; idempotencyKey?: string; timeoutMs?: number } = {}
) {
  try {
    return await fetch(url, {
      method: init.method || "GET",
      cache: "no-store",
      signal: AbortSignal.timeout(init.timeoutMs ?? REQUEST_TIMEOUT_MS),
      headers: {
        Accept: init.accept || "application/json",
        Authorization: basicAuth(cfg),
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(init.idempotencyKey ? { "Idempotency-Key": init.idempotencyKey } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch (error: any) {
    // Jangan pernah membocorkan URL/kredensial ke pesan error.
    const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
    const err: MidtransError = buildError(
      timedOut ? "TIMEOUT" : "UNREACHABLE",
      timedOut ? "request timeout" : "network error",
    );
    throw Object.assign(new Error(err.code), err);
  }
}

type ParsedResponse = {
  httpStatus: number;
  json: any | null;
  bodyText: string;
};

async function parseResponse(res: Response): Promise<ParsedResponse> {
  const text = await res.text().catch(() => "");
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { httpStatus: res.status, json, bodyText: text };
}

function redactSensitiveText(value: string) {
  let text = String(value);
  for (const envName of ["MIDTRANS_SERVER_KEY", "MIDTRANS_CLIENT_KEY"]) {
    const secret = String(process.env[envName] || "").trim();
    if (secret.length >= 8) text = text.split(secret).join("[REDACTED]");
  }
  return text
    .replace(/\bBasic\s+[A-Za-z0-9+/=]+/gi, "Basic [REDACTED]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/\b(?:SB-)?Mid(?:trans)?-(?:server|client)-[A-Za-z0-9-]+/gi, "[REDACTED]")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[REDACTED]")
    .replace(/\b(?:\+?62|0)8\d{7,11}\b/g, "[REDACTED]");
}

function redactResponseValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[TRUNCATED]";
  if (Array.isArray(value)) return value.map((item) => redactResponseValue(item, depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key,
      SENSITIVE_RESPONSE_KEY.test(key) ? "[REDACTED]" : redactResponseValue(item, depth + 1),
    ]));
  }
  return typeof value === "string" ? redactSensitiveText(value) : value;
}

function redactResponseBody(bodyText: string): string | null {
  const text = String(bodyText || "").slice(0, MAX_RESPONSE_BODY_CHARS);
  if (!text) return null;
  try {
    return JSON.stringify(redactResponseValue(JSON.parse(text))).slice(0, MAX_RESPONSE_BODY_CHARS);
  } catch {
    return redactSensitiveText(text);
  }
}

function providerStatusMessage(parsed: ParsedResponse) {
  const value = parsed.json?.status_message;
  return value == null ? null : redactSensitiveText(String(value)).slice(0, 500);
}

// Rangkum detail teknis dari respons Midtrans untuk message_debug.
// Tidak memuat kredensial dan tidak memuat data pribadi pelanggan.
function debugSummary(context: string, parsed: ParsedResponse, extra?: string) {
  const json = parsed.json;
  const errorMessages = Array.isArray(json?.error_messages) && json.error_messages.length
    ? json.error_messages.join(", ")
    : "";
  const parts = [
    context,
    `http=${parsed.httpStatus}`,
    json?.status_code ? `status_code=${json.status_code}` : null,
    json?.status_message ? `status_message=${redactSensitiveText(String(json.status_message)).slice(0, 200)}` : null,
    errorMessages ? `error_messages=${redactSensitiveText(errorMessages).slice(0, 200)}` : null,
    extra || null,
  ].filter(Boolean);
  return parts.join(" ");
}

// =========================================================
// Snap — satu kanal aktif per transaksi
// =========================================================

export function getSnapEnabledPayments(method: GatewayMethod): [string] {
  const definition = getActivePaymentMethod(method);
  if (!definition) throw new Error("GATEWAY_METHOD_NOT_SUPPORTED");
  return [definition.snap_channel];
}

export async function createSnapTransaction(
  request: MidtransSnapRequest
): Promise<MidtransResult<MidtransSnapResponse>> {
  const cfg = readConfig();
  if (!cfg.serverKey) return buildError("NOT_CONFIGURED", "server key belum diset");
  const configError = getGatewayConfigError();
  if (configError) return configError;

  const orderId = String(request.orderId || "").trim();
  const grossAmount = Math.round(Number(request.grossAmount));
  if (!orderId || orderId.length > 50) return buildError("VALIDATION", "order_id Snap tidak valid");
  if (!Number.isFinite(grossAmount) || grossAmount <= 0) return buildError("VALIDATION", "gross_amount tidak valid");

  const definition = getActivePaymentMethod(request.method);
  if (!definition) return buildError("VALIDATION", "metode pembayaran tidak aktif");
  const expiryMinutes = resolveExpiryMinutes(definition.snap_channel, request.expiryMinutes);
  const body: Record<string, unknown> = {
    transaction_details: { order_id: orderId, gross_amount: grossAmount },
    enabled_payments: [definition.snap_channel],
    expiry: { unit: "minutes", duration: expiryMinutes },
  };
  const expiresAt = new Date(String(request.expiresAt || ""));
  if (Number.isFinite(expiresAt.getTime())) {
    const orderTime = new Date(expiresAt.getTime() - expiryMinutes * 60 * 1000);
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Jakarta",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).formatToParts(orderTime);
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value || "";
    body.custom_expiry = {
      order_time: `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}:${part("second")} +0700`,
      expiry_duration: expiryMinutes,
      unit: "minute",
    };
  }

  if (request.itemDetails?.length) {
    const items = request.itemDetails
      .map((item) => ({
        id: String(item.id).slice(0, 50),
        name: String(item.name).slice(0, 50),
        price: Math.round(Number(item.price)),
        quantity: Math.max(1, Math.round(Number(item.quantity ?? 1))),
      }))
      .filter((item) => item.price > 0 && item.name);
    const itemsTotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
    if (itemsTotal !== grossAmount) return buildError("VALIDATION", "total item_details tidak sama dengan gross_amount");
    if (items.length) body.item_details = items;
  }

  let parsed: ParsedResponse;
  try {
    const res = await rawRequest(`${cfg.snapBaseUrl}/snap/v1/transactions`, cfg, {
      method: "POST",
      body,
      idempotencyKey: `snap-${crypto.createHash("sha256").update(orderId).digest("hex").slice(0, 38)}`,
    });
    parsed = await parseResponse(res);
  } catch (error: any) {
    const err = error as MidtransError;
    if (err && err.success === false) return err;
    return buildError("UNREACHABLE", "Snap gagal dijalankan");
  }

  const bodyStatusCode = Number(parsed.json?.status_code);
  const numericBodyCode = Number.isFinite(bodyStatusCode) ? bodyStatusCode : null;
  const errorMessages = Array.isArray(parsed.json?.error_messages) ? parsed.json.error_messages.join(" ") : "";
  const responseMessage = `${String(parsed.json?.status_message || "")} ${errorMessages}`;
  const channelInactive = numericBodyCode === 402 || /payment channel[^\n]*not activated|channel[^\n]*not activated/i.test(responseMessage);
  const snapFailed =
    !parsed.httpStatus ||
    parsed.httpStatus < 200 ||
    parsed.httpStatus >= 300 ||
    (numericBodyCode !== null && numericBodyCode >= 400) ||
    Boolean(errorMessages.trim());

  if (snapFailed) {
    const key = channelInactive
      ? "CHANNEL_NOT_ACTIVATED"
      : STATUS_CODE_KEY[numericBodyCode ?? parsed.httpStatus ?? -1] || "REJECTED";
    return buildError(key, debugSummary(`Snap ${definition.snap_channel}`, parsed), {
      httpStatus: parsed.httpStatus,
      statusCode: numericBodyCode,
      statusMessage: providerStatusMessage(parsed),
      responseBody: redactResponseBody(parsed.bodyText),
    });
  }

  const token = String(parsed.json?.token || "").trim();
  const redirectUrl = String(parsed.json?.redirect_url || "").trim();
  let validRedirect = false;
  try {
    const url = new URL(redirectUrl);
    validRedirect = url.protocol === "https:" && url.hostname === new URL(cfg.snapBaseUrl).hostname;
  } catch {
    validRedirect = false;
  }
  if (!token || !validRedirect) {
    return buildError("INVALID_RESPONSE", debugSummary("Snap tanpa token atau redirect_url valid", parsed), {
      httpStatus: parsed.httpStatus,
      statusMessage: providerStatusMessage(parsed),
      responseBody: redactResponseBody(parsed.bodyText),
    });
  }
  return { success: true, data: { token, redirect_url: redirectUrl } };
}

export async function cancelSnapTransaction(
  snapToken: string
): Promise<MidtransResult<Record<string, unknown>>> {
  const cfg = readConfig();
  if (!cfg.serverKey) return buildError("NOT_CONFIGURED", "server key belum diset");
  const configError = getGatewayConfigError();
  if (configError) return configError;
  const token = String(snapToken || "").trim();
  if (!token) return buildError("VALIDATION", "token Snap kosong");

  let parsed: ParsedResponse;
  try {
    const res = await rawRequest(`${cfg.snapBaseUrl}/snap/v1/transactions/${encodeURIComponent(token)}/cancel`, cfg, {
      method: "POST",
    });
    parsed = await parseResponse(res);
  } catch (error: any) {
    const err = error as MidtransError;
    if (err && err.success === false) return err;
    return buildError("UNREACHABLE", "pembatalan Snap gagal dijalankan");
  }

  const bodyStatusCode = Number(parsed.json?.status_code);
  const numericBodyCode = Number.isFinite(bodyStatusCode) ? bodyStatusCode : null;
  if (!parsed.httpStatus || parsed.httpStatus < 200 || parsed.httpStatus >= 300 || (numericBodyCode !== null && numericBodyCode >= 400)) {
    const key = parsed.httpStatus >= 500
      ? "UPSTREAM_ERROR"
      : STATUS_CODE_KEY[numericBodyCode ?? parsed.httpStatus ?? -1] || "REJECTED";
    return buildError(key, debugSummary("Snap cancel", parsed), {
      httpStatus: parsed.httpStatus,
      statusCode: numericBodyCode,
      statusMessage: providerStatusMessage(parsed),
      responseBody: redactResponseBody(parsed.bodyText),
    });
  }
  return { success: true, data: parsed.json || {} };
}

export function getSnapTokenFromRedirectUrl(redirectUrl: string) {
  try {
    const url = new URL(String(redirectUrl || ""));
    return decodeURIComponent(url.pathname.split("/").filter(Boolean).at(-1) || "");
  } catch {
    return "";
  }
}

// =========================================================
// getTransactionStatus — cek status manual (rekonsiliasi)
// =========================================================

export async function getTransactionStatus(id: string): Promise<MidtransResult<MidtransStatusResponse>> {
  const cfg = readConfig();
  if (!cfg.serverKey) return buildError("NOT_CONFIGURED", "server key belum diset");
  const configError = getGatewayConfigError();
  if (configError) return configError;

  const txnId = String(id || "").trim();
  if (!txnId) return buildError("VALIDATION", "id transaksi kosong");

  for (let attempt = 1; attempt <= STATUS_REQUEST_MAX_ATTEMPTS; attempt += 1) {
    let parsed: ParsedResponse;
    try {
      const res = await rawRequest(`${cfg.baseUrl}/v2/${encodeURIComponent(txnId)}/status`, cfg, {
        method: "GET",
        timeoutMs: STATUS_REQUEST_TIMEOUT_MS,
      });
      parsed = await parseResponse(res);
    } catch (error: any) {
      const err = error as MidtransError;
      const retryable = err?.success === false && ["TIMEOUT", "UNREACHABLE"].includes(err.code);
      if (retryable && attempt < STATUS_REQUEST_MAX_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, STATUS_RETRY_DELAY_MS));
        continue;
      }
      if (err && err.success === false) return err;
      return buildError("UNREACHABLE", "status gagal dijalankan");
    }

    if (parsed.httpStatus >= 500 && attempt < STATUS_REQUEST_MAX_ATTEMPTS) {
      await new Promise((resolve) => setTimeout(resolve, STATUS_RETRY_DELAY_MS));
      continue;
    }

    const bodyStatusCode = Number(parsed.json?.status_code);
    const numericBodyCode = Number.isFinite(bodyStatusCode) ? bodyStatusCode : null;
    // 404 = transaksi tidak ditemukan di Midtrans (salah id / belum pernah dibuat).
    // 407/410 dipertahankan sebagai data (perilaku lama Get Status) lalu dinormalisasi
    // statusnya di mapMidtransStatus.
    const failed = parsed.httpStatus === 404 || (numericBodyCode !== null && numericBodyCode >= 400 && ![407, 410].includes(numericBodyCode));
    if (failed) {
      const key = parsed.httpStatus >= 500
        ? "UPSTREAM_ERROR"
        : STATUS_CODE_KEY[numericBodyCode ?? parsed.httpStatus] || "REJECTED";
      return buildError(key, debugSummary("status", parsed), {
        httpStatus: parsed.httpStatus,
        statusCode: numericBodyCode,
        statusMessage: providerStatusMessage(parsed),
        responseBody: redactResponseBody(parsed.bodyText),
      });
    }
    if (!parsed.json) {
      return buildError("INVALID_RESPONSE", debugSummary("status bukan JSON valid", parsed), {
        httpStatus: parsed.httpStatus,
        statusMessage: providerStatusMessage(parsed),
        responseBody: redactResponseBody(parsed.bodyText),
      });
    }
    return { success: true, data: parsed.json as MidtransStatusResponse };
  }

  return buildError("UPSTREAM_ERROR", "status gagal setelah retry terbatas");
}

// =========================================================
// verifySignature — rumus resmi Midtrans
// =========================================================

// Verifikasi signature_key notifikasi Midtrans:
// SHA512(order_id + status_code + gross_amount + ServerKey) — nilai digabung apa adanya.
// Gunakan timingSafeEqual supaya perbandingan tidak bisa di-time.
export function verifySignature(input: {
  orderId: string;
  statusCode: string | number;
  grossAmount: string | number;
  signatureKey: string;
}): boolean {
  const cfg = readConfig();
  if (!cfg.serverKey) return false;
  const orderId = input.orderId == null ? "" : String(input.orderId);
  const statusCode = input.statusCode == null ? "" : String(input.statusCode);
  const grossAmount = input.grossAmount == null ? "" : String(input.grossAmount);
  const provided = String(input.signatureKey || "").trim().toLowerCase();
  if (!orderId || !statusCode || !grossAmount || !provided) return false;

  const expected = crypto
    .createHash("sha512")
    .update(`${orderId}${statusCode}${grossAmount}${cfg.serverKey}`)
    .digest("hex")
    .toLowerCase();

  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  if (a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

// =========================================================
// Lapisan kompatibilitas untuk route dan tampilan yang ada.
// =========================================================

// Bentuk dinormalisasi supaya route & komponen tampilan yang sudah ada tidak
// perlu dirombak: field-nya sama dengan modul gateway sebelumnya.
export type GatewayTransaction = {
  txn_id: string;
  order_id: string;
  amount: number;
  fee?: number;
  total_payment?: number;
  payment_method: GatewayMethod;
  payment_number?: string;
  qr_string?: string;
  snap_token?: string;
  redirect_url?: string;
  expired_at: string; // ISO 8601
  status: "pending" | "completed" | "canceled" | string;
  completed_at?: string | null;
};

export type GatewayTransactionStatus = {
  txn_id: string;
  order_id?: string;
  amount: number;
  fraud_status?: string;
  status: "pending" | "completed" | "canceled" | string;
  completed_at?: string | null;
};

// Error terstruktur lama — dipertahankan karena route (mis. /api/topup) memeriksa
// kind & statusCode untuk memilih pesan ramah. Dibangun dari MidtransError baru.
export class GatewayError extends Error {
  code: string;
  kind: "TIMEOUT" | "UNREACHABLE" | "HTTP";
  httpStatus: number | null;
  statusCode: number | null;
  statusMessage: string | null;
  responseBody: string | null;
  environment: "sandbox" | "production" | null;
  endpoint: string | null;
  paymentChannel: string | null;
  customerMessage: string | null;
  constructor(
    kind: GatewayError["kind"],
    detail: {
      code?: string;
      httpStatus?: number | null;
      statusCode?: number | string | null;
      statusMessage?: string | null;
      responseBody?: string | null;
      environment?: "sandbox" | "production" | null;
      endpoint?: string | null;
      paymentChannel?: string | null;
      customerMessage?: string | null;
    } = {}
  ) {
    super(kind === "TIMEOUT" ? "GATEWAY_TIMEOUT" : kind === "UNREACHABLE" ? "GATEWAY_UNREACHABLE" : `GATEWAY_HTTP_${detail.httpStatus ?? "?"}`);
    this.name = "GatewayError";
    this.code = detail.code || this.message;
    this.kind = kind;
    this.httpStatus = detail.httpStatus ?? null;
    const code = Number(detail.statusCode);
    this.statusCode = Number.isFinite(code) ? code : null;
    this.statusMessage = detail.statusMessage ? String(detail.statusMessage) : null;
    this.responseBody = detail.responseBody ?? null;
    this.environment = detail.environment ?? null;
    this.endpoint = detail.endpoint ?? null;
    this.paymentChannel = detail.paymentChannel ?? null;
    this.customerMessage = detail.customerMessage ?? null;
  }
}

function bridgeError(
  error: MidtransError,
  context: {
    environment?: "sandbox" | "production";
    endpoint?: string;
    paymentChannel?: string;
    customerMessage?: string | null;
  } = {}
): GatewayError {
  if (error.code === "TIMEOUT") return new GatewayError("TIMEOUT", { ...context, code: error.code, statusMessage: error.statusMessage || error.message_debug, customerMessage: error.message_id });
  if (error.code === "UNREACHABLE") return new GatewayError("UNREACHABLE", { ...context, code: error.code, statusMessage: error.statusMessage || error.message_debug, customerMessage: error.message_id });
  return new GatewayError("HTTP", {
    code: error.code,
    httpStatus: error.httpStatus,
    statusCode: error.statusCode,
    statusMessage: error.statusMessage || error.message_debug,
    responseBody: error.responseBody,
    ...context,
    customerMessage: error.message_id,
  });
}

// Timestamp Midtrans berbentuk "YYYY-MM-DD HH:mm:ss" dalam GMT+7.
function parseMidtransTime(value: unknown): Date | null {
  const raw = String(value || "").trim();
  if (!raw) return null;
  const withZone = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(raw) ? `${raw.replace(" ", "T")}+07:00` : raw;
  const date = new Date(withZone);
  return Number.isFinite(date.getTime()) ? date : null;
}

function resolveExpiryMinutes(paymentType: string, requested?: number) {
  const fallback = Number(process.env.MIDTRANS_EXPIRY_MINUTES);
  const base = Number.isFinite(fallback) && fallback > 0
    ? Math.round(fallback)
    : ["qris", "gopay"].includes(paymentType)
      ? DEFAULT_EXPIRY_MINUTES
      : DEFAULT_VA_EXPIRY_MINUTES;
  const wanted = Number(requested);
  if (!Number.isFinite(wanted) || wanted <= 0) return Math.min(1440, Math.max(1, base));
  return Math.min(1440, Math.max(1, Math.round(wanted)));
}

// Normalisasi transaction_status Midtrans ke status internal.
function mapMidtransStatus(
  transactionStatus: unknown,
  fraudStatus?: unknown,
  bodyStatusCode?: unknown
): GatewayTransaction["status"] {
  if (String(fraudStatus || "").toLowerCase() === "deny") return "failed";
  const raw = String(transactionStatus || "").toLowerCase();
  if (raw) {
    switch (raw) {
      case "settlement":
      case "capture":
        return "completed";
      case "deny":
      case "failure":
        return "failed";
      case "expire":
        return "expired";
      case "cancel":
        return "canceled";
      case "refund":
        return "refunded";
      case "partial_refund":
        return "partially_refunded";
      case "pending":
      case "authorize":
        return "pending";
      default:
        return "pending";
    }
  }
  // Body tanpa transaction_status (mis. respons 407/410 lama Get Status).
  const code = Number(bodyStatusCode);
  if (code === 407) return "expired";
  if (code === 410) return "failed";
  return "pending";
}

export type GatewayItemDetail = { id: string; name: string; price: number };

export type CreateGatewayTransactionOptions = {
  expiryMinutes?: number;
  expiresAt?: string;
  itemDetails?: GatewayItemDetail[];
};

export async function createGatewayTransaction(
  orderId: string,
  amount: number,
  method: GatewayMethod = "qris",
  options: CreateGatewayTransactionOptions = {}
): Promise<GatewayTransaction> {
  const cfg = readConfig();
  if (!cfg.serverKey) throw new Error("GATEWAY_NOT_CONFIGURED");
  const definition = getActivePaymentMethod(method);
  if (!definition) throw new Error("GATEWAY_METHOD_NOT_SUPPORTED");

  if (options.itemDetails?.length) {
    const itemsTotal = options.itemDetails
      .filter((item) => item.price > 0 && item.name)
      .reduce((sum, item) => sum + Math.round(item.price), 0);
    if (itemsTotal !== Math.round(amount)) throw new Error("GATEWAY_ITEM_TOTAL_MISMATCH");
  }

  const result = await createSnapTransaction({
    orderId,
    grossAmount: amount,
    method,
    expiryMinutes: options.expiryMinutes,
    expiresAt: options.expiresAt,
    itemDetails: options.itemDetails,
  });
  if (!result.success) {
    throw bridgeError(result, {
      environment: cfg.isProduction ? "production" : "sandbox",
      endpoint: `${cfg.snapBaseUrl}/snap/v1/transactions`,
      paymentChannel: definition.snap_channel,
    });
  }

  const grossAmount = Math.round(Number(amount));
  const snapToken = String(result.data.token || "").trim();
  const redirectUrl = String(result.data.redirect_url || "").trim();
  const requestedExpiry = new Date(String(options.expiresAt || ""));
  const expiredAt = Number.isFinite(requestedExpiry.getTime())
    ? requestedExpiry
    : new Date(Date.now() + resolveExpiryMinutes(definition.snap_channel, options.expiryMinutes) * 60 * 1000);
  return {
    txn_id: "",
    order_id: orderId,
    amount: grossAmount,
    fee: 0,
    total_payment: grossAmount,
    payment_method: method,
    snap_token: snapToken,
    redirect_url: redirectUrl,
    expired_at: expiredAt.toISOString(),
    status: "pending",
    completed_at: null,
  };
}

// Cross-check status langsung ke Midtrans. Endpoint menerima order_id maupun
// transaction_id; transaction_id hasil respons disimpan untuk pemeriksaan berikutnya.
export async function getGatewayTransactionDetail(id: string): Promise<GatewayTransactionStatus> {
  const cfg = readConfig();
  const result = await getTransactionStatus(id);
  if (!result.success) {
    throw bridgeError(result, {
      environment: cfg.isProduction ? "production" : "sandbox",
      endpoint: `${cfg.baseUrl}/v2/${encodeURIComponent(id)}/status`,
    });
  }
  const data = result.data;
  const status = mapMidtransStatus(data?.transaction_status, data?.fraud_status, data?.status_code);
  const completedAt =
    parseMidtransTime(data?.settlement_time) ||
    parseMidtransTime(data?.transaction_time) ||
    new Date();
  return {
    txn_id: String(data?.transaction_id || ""),
    order_id: data?.order_id ? String(data.order_id) : undefined,
    amount: Number(data?.gross_amount ?? 0),
    fraud_status: data?.fraud_status ? String(data.fraud_status) : undefined,
    status,
    completed_at: status === "completed" ? completedAt.toISOString() : null,
  };
}

// Verifikasi signature_key notifikasi Midtrans dari raw body.
// `signatureHeader` opsional — Midtrans mengirim signature_key di dalam body.
export function verifyGatewayWebhookSignature(rawBody: string, signatureHeader?: string | null): boolean {
  let payload: any = null;
  try { payload = JSON.parse(rawBody || "null"); } catch { return false; }
  if (!payload || typeof payload !== "object") return false;
  return verifySignature({
    orderId: payload.order_id,
    statusCode: payload.status_code,
    grossAmount: payload.gross_amount,
    signatureKey: String(signatureHeader || payload.signature_key || ""),
  });
}

// Nomor/gambar yang dirender ke pelanggan: nomor VA untuk bank_transfer/permata,
// data URL gambar QR untuk QRIS. String QR mentah tetap didukung sebagai cadangan.
export function extractGatewayPaymentNumber(
  payment: Pick<GatewayTransaction, "payment_number" | "qr_string">
) {
  return payment.payment_number || payment.qr_string || "";
}

export function isGatewayFailedStatus(status: string | null | undefined) {
  return ["canceled", "cancelled", "expired", "failed"].includes(String(status || "").toLowerCase());
}
