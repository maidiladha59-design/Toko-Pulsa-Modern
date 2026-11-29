"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Image from "next/image";
import { renderQrImage } from "@/lib/qr-image";
import { useToast } from "@/components/ToastProvider";
import { formatRupiah } from "@/lib/utils";
import { paymentMethodTitle, containsInternalTerm } from "@/lib/labels";
import ManualTopupForm from "./ManualTopupForm";
import Icon from "@/components/icons/Icon";

const NOMINALS = [10000, 20000, 50000, 100000, 200000, 500000];
const ACTIVE_STATUSES = ["PENDING", "VERIFYING"];
const TERMINAL_STATUSES = ["EXPIRED", "CANCELLED", "REJECTED"];
const STATUS_CHECK_ERROR = "Gagal menghubungi layanan pembayaran, coba lagi";
const TOPUP_HISTORY_POLL_MS = 30_000;
const TOPUP_REQUEST_TIMEOUT_MS = 25_000;

type Method = {
  provider_method: string;
  label: string;
  description: string | null;
  payment_type: "QRIS" | "VA" | "EWALLET";
  sort_order: number;
};
type FeeConfig = {
  enabled: boolean;
  fee_type: "FIXED" | "PERCENTAGE";
  fee_value: number;
  min_topup: number;
  max_topup: number;
  deadline_minutes: number;
};
type Tier = { min_amount: number; max_amount: number | null; fee_amount: number };
type Payment = {
  id: string;
  amount: number;
  admin_fee: number;
  payment_amount: number;
  order_id: string;
  payment_method: string;
  payment_number: string | null;
  redirect_url: string | null;
  fee: number;
  total_payment: number;
  expired_at: string;
  status: string;
  biaya_gateway: number | null;
  saldo_masuk: number | null;
  review_required?: boolean;
};
type PreviewData = {
  ok: true;
  channel_code: string;
  label: string;
  channel_group: string;
  customer_note: string | null;
  saldo_masuk: number;
  biaya_gateway: number;
  biaya_admin: number;
  total_biaya: number;
  total_bayar: number;
  formula_version: number;
};
type PreviewState = { status: "idle" | "loading" | "ok" | "legacy" | "error"; data?: PreviewData; message?: string };
type JsonResponse = { ok: boolean; data: any };

function isActive(status: string) {
  return ACTIVE_STATUSES.includes(status);
}

function isTerminal(status: string) {
  return TERMINAL_STATUSES.includes(status);
}

function PaymentScreen({
  payment,
  balance,
  countdown,
  checkingStatus,
  statusError,
  cancelling,
  cancelError,
  copied,
  qr,
  onRetryStatus,
  onCancel,
  onCopy,
  onNewTopup,
  onWallet,
}: {
  payment: Payment;
  balance: number | null;
  countdown: string;
  checkingStatus: boolean;
  statusError: string | null;
  cancelling: boolean;
  cancelError: string | null;
  copied: boolean;
  qr: string | null;
  onRetryStatus: () => void;
  onCancel: () => void;
  onCopy: () => void;
  onNewTopup: () => void;
  onWallet: () => void;
}) {
  const approved = payment.status === "APPROVED";
  const expired = payment.status === "EXPIRED";
  const cancelled = payment.status === "CANCELLED";
  const reviewRequired = Boolean(payment.review_required);
  const inactive = isTerminal(payment.status) || approved;
  const showPaymentDetails = !inactive && countdown !== "00:00" && !checkingStatus && !statusError && !reviewRequired;
  const heading = approved ? "Pembayaran Berhasil" : expired ? "Pembayaran Kedaluwarsa" : cancelled ? "Top Up Dibatalkan" : reviewRequired ? "Pembayaran Perlu Ditinjau" : "Rincian Pembayaran";
  const statusMessage = approved
    ? "Pembayaran sudah diverifikasi dan saldo Anda sudah diperbarui."
    : expired || cancelled
      ? "Waktu pembayaran habis. Pesanan ini otomatis dibatalkan."
      : payment.status === "REJECTED"
        ? "Pembayaran tidak dapat diselesaikan. Silakan buat Top Up baru."
        : reviewRequired
          ? "Pembayaran diterima setelah batas waktu dan sedang menunggu tinjauan admin. Saldo belum ditambahkan."
          : checkingStatus
            ? "Sedang memeriksa status pembayaran terbaru..."
            : null;

  return (
    <div className="customer-shell">
      <div className="mx-auto w-full max-w-[480px] animate-page-in pb-6">
        <div className="overflow-hidden rounded-3xl border border-app-border bg-app-surface">
          <div className="border-b border-app-border p-6">
            <div className="flex items-center gap-3">
              <Image src="/aidil-logo.png" width={48} height={48} className="h-12 w-12 rounded-xl object-cover" alt="AIDIL STORE" />
              <div>
                <h1 className="text-2xl font-black text-app-text">{heading}</h1>
                {!inactive && <p className="mt-1 text-xs text-app-subtle">Nomor pesanan: {payment.order_id || "-"}</p>}
              </div>
            </div>
          </div>

          <div className="p-5 sm:p-7">
            {(statusMessage || statusError) && (
              <div
                role={statusError ? "alert" : "status"}
                className={`mb-5 rounded-2xl border p-5 text-center ${approved ? "border-success-500/30 bg-success-500/10" : expired || cancelled || payment.status === "REJECTED" ? "border-danger-500/30 bg-danger-500/10" : "border-gold-400/25 bg-app-accent-soft"}`}
              >
                <Icon
                  name={approved ? "check_circle" : expired ? "hourglass" : cancelled ? "ban" : payment.status === "REJECTED" ? "close_circle" : reviewRequired || checkingStatus ? "hourglass" : "close_circle"}
                  size={36}
                />
                <p className={`mt-3 text-base font-black ${approved ? "text-success-600 dark:text-success-400" : expired || cancelled || payment.status === "REJECTED" ? "text-danger-600 dark:text-danger-400" : "text-app-text"}`}>
                  {approved ? "Top Up Berhasil" : expired ? "Pembayaran kedaluwarsa" : cancelled ? "Top Up dibatalkan" : payment.status === "REJECTED" ? "Pembayaran gagal" : reviewRequired ? "Menunggu tinjauan admin" : statusError ? "Status belum dapat diperiksa" : "Memeriksa pembayaran"}
                </p>
                <p className="mt-2 text-sm leading-6 text-app-muted">{statusError || statusMessage}</p>
                {approved && balance != null && (
                  <p className="mt-3 text-lg font-black tabular-nums text-success-600 dark:text-success-400">Saldo saat ini: {formatRupiah(balance)}</p>
                )}
                {statusError && (
                  <button type="button" onClick={onRetryStatus} disabled={checkingStatus} className="btn-gold mt-4 inline-flex min-h-[44px] items-center justify-center rounded-xl px-5 py-3 text-sm font-black transition disabled:cursor-not-allowed disabled:opacity-50">
                    Coba Lagi
                  </button>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 gap-4 border-b border-app-border pb-5">
              <div>
                <p className="text-xs text-app-subtle">Saldo masuk</p>
                <p className="text-2xl font-black tabular-nums text-app-text">{formatRupiah(payment.amount)}</p>
              </div>
              <div className="text-right">
                <p className="text-xs text-app-subtle">Total bayar</p>
                <p className="text-2xl font-black tabular-nums text-app-kicker">{formatRupiah(payment.total_payment)}</p>
              </div>
            </div>

            <div className="mt-5 rounded-2xl border border-app-border bg-app-inset/60 p-4">
              <p className="text-xs font-black uppercase tracking-widest text-app-subtle">Metode Pembayaran</p>
              <p className="mt-1 text-lg font-black text-app-text">{paymentMethodTitle(payment.payment_method)}</p>
            </div>

            {showPaymentDetails && (
              <>
                {payment.redirect_url ? (
                  <div className="mt-5 rounded-2xl border border-app-border bg-app-accent-soft p-5 text-center">
                    <p className="font-black text-app-text">Lanjutkan pembayaran Anda</p>
                    <p className="mt-1 text-sm leading-6 text-app-muted">Selesaikan pembayaran di halaman aman pembayaran. Halaman ini akan terus memeriksa status secara otomatis.</p>
                    <a href={payment.redirect_url} target="_blank" rel="noopener noreferrer" className="btn-gold mt-4 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-black">
                      <Icon name="arrow_right" size={16} /> Lanjutkan Pembayaran
                    </a>
                  </div>
                ) : payment.payment_method.toLowerCase() === "qris" ? (
                  <div className="mt-5 text-center">
                    <p className="font-black text-app-text">Bayar dengan QRIS</p>
                    {qr ? (
                      <div className="mx-auto mt-3 w-fit rounded-2xl bg-white p-3">
                        <img src={qr} alt="QRIS pembayaran AIDIL STORE" className="h-64 w-64" />
                      </div>
                    ) : (
                      <div className="mx-auto mt-3 flex h-64 w-64 animate-pulse items-center justify-center rounded-2xl border border-app-border bg-app-inset p-4 text-xs text-app-subtle">Menyiapkan kode QRIS...</div>
                    )}
                    <p className="mt-3 text-xs text-app-subtle">Buka aplikasi pembayaran yang mendukung QRIS, lalu pindai kode ini.</p>
                  </div>
                ) : (
                  <div className="mt-5 rounded-2xl border border-app-border bg-app-inset p-5 text-center">
                    <p className="text-xs font-black text-app-kicker">NOMOR PEMBAYARAN</p>
                    <p className="mt-2 break-all text-2xl font-black tabular-nums tracking-wider text-app-text">{payment.payment_number || "Menyiapkan nomor pembayaran..."}</p>
                    {payment.payment_number && (
                      <button type="button" onClick={onCopy} className="mt-3 inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-app-border px-4 py-3 text-sm font-bold text-app-text transition hover:border-gold-400/60 hover:text-app-kicker">
                        {copied ? <><Icon name="check" size={16} /> Tersalin</> : "Salin Nomor Pembayaran"}
                      </button>
                    )}
                  </div>
                )}

                <div className="mt-5 rounded-2xl border border-gold-400/25 bg-app-accent-soft p-4">
                  <p className="text-xs font-black uppercase tracking-widest">Biaya Admin</p>
                  <p className="mt-1 text-lg font-black tabular-nums">{formatRupiah(payment.admin_fee)}</p>
                  {payment.biaya_gateway ? <p className="mt-1 text-xs">Biaya layanan: {formatRupiah(payment.biaya_gateway)}</p> : null}
                </div>

                <div className={`mt-5 rounded-2xl p-4 text-center ${countdown !== "00:00" ? "bg-app-accent-soft text-app-kicker" : "bg-danger-500/10 text-danger-600 dark:text-danger-400"}`}>
                  <p className="text-xs font-black uppercase tracking-widest">Batas pembayaran</p>
                  <p className="mt-1 text-2xl font-black tabular-nums">{countdown}</p>
                </div>

                <div className="mt-5 rounded-2xl border border-app-border bg-app-inset/60 p-4">
                  <p className="font-black text-app-text">Cara Pembayaran</p>
                  <ol className="mt-2 list-decimal space-y-2 pl-5 text-sm leading-6 text-app-muted">
                    <li>Gunakan metode pembayaran yang tertera.</li>
                    <li>Pastikan nominal pembayaran sesuai.</li>
                    <li>Selesaikan pembayaran sebelum batas waktu berakhir.</li>
                    <li>Saldo akan bertambah otomatis setelah pembayaran berhasil diverifikasi.</li>
                  </ol>
                </div>
              </>
            )}

            {cancelError && !inactive && !statusError && (
              <p role="alert" className="mt-5 rounded-xl border border-danger-500/30 bg-danger-500/10 px-4 py-3 text-sm font-bold text-danger-600 dark:text-danger-400">{cancelError}</p>
            )}

            {inactive ? (
              <div className="mt-6 grid gap-2">
                <button type="button" onClick={onNewTopup} className="btn-gold inline-flex min-h-[44px] items-center justify-center rounded-xl px-4 py-3 text-sm font-black transition">Buat Top Up Baru</button>
                <button type="button" onClick={onWallet} className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-app-border px-4 py-3 text-sm font-bold text-app-text transition hover:border-gold-400/60 hover:text-app-kicker">Kembali ke Saldo</button>
              </div>
            ) : (
              <div className="mt-5 grid gap-2">
                {checkingStatus || statusError ? (
                  <button type="button" onClick={onRetryStatus} disabled={checkingStatus} className="btn-gold inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-black transition disabled:cursor-not-allowed disabled:opacity-50">
                    {checkingStatus && <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />}
                    {checkingStatus ? "Memeriksa Status" : "Coba Lagi"}
                  </button>
                ) : (
                  <button type="button" onClick={onCancel} disabled={cancelling || reviewRequired} className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-danger-600 px-4 py-3 text-sm font-black text-white transition hover:bg-danger-700 disabled:cursor-not-allowed disabled:opacity-50">
                    {cancelling && <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />}
                    {cancelling ? "Membatalkan..." : "Batalkan Top Up"}
                  </button>
                )}
                <button type="button" onClick={onWallet} className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-app-border px-4 py-3 text-sm font-bold text-app-text transition hover:border-gold-400/60 hover:text-app-kicker">Kembali ke Saldo</button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function TopUpForm() {
  const router = useRouter();
  const params = useSearchParams();
  const toast = useToast();
  const [amount, setAmount] = useState<number | null>(null);
  const [custom, setCustom] = useState("");
  const [methods, setMethods] = useState<Method[]>([]);
  const [method, setMethod] = useState("");
  const [payment, setPayment] = useState<Payment | null>(null);
  const [feeConfig, setFeeConfig] = useState<FeeConfig | null>(null);
  const [tiers, setTiers] = useState<Tier[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [creating, setCreating] = useState(false);
  const [remaining, setRemaining] = useState(0);
  const [qr, setQr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [serverOffset, setServerOffset] = useState(0);
  const [balance, setBalance] = useState<number | null>(null);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState>({ status: "idle" });
  const paymentRef = useRef<Payment | null>(payment);
  paymentRef.current = payment;
  const statusCheckRef = useRef<Promise<void> | null>(null);
  const statusCheckIdRef = useRef<string | null>(null);
  const zeroStatusCheckRef = useRef<string | null>(null);
  const historyPollRef = useRef(false);
  const cancelRef = useRef(false);
  const paymentId = payment?.id;
  const paymentActive = payment ? isActive(payment.status) : false;
  const paymentCanPoll = paymentActive && !payment?.review_required;
  const countdownFinished = remaining === 0;

  async function fetchJson(url: string, options?: RequestInit): Promise<JsonResponse> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), TOPUP_REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(url, { cache: "no-store", ...options, signal: controller.signal });
      return { ok: response.ok, data: await response.json().catch(() => null) };
    } finally {
      clearTimeout(timeout);
    }
  }

  const paymentFromRow = useCallback((row: any): Payment => ({
    id: row.id,
    amount: Number(row.amount),
    admin_fee: Number(row.admin_fee || 0),
    payment_amount: Number(row.payment_amount || row.amount),
    order_id: row.provider_order_id || row.order_id || "",
    payment_method: row.payment_method || "",
    payment_number: row.payment_number || null,
    redirect_url: row.gateway_snap_redirect_url || row.redirect_url || null,
    fee: Number(row.gateway_fee || row.fee || 0),
    total_payment: Number(row.gateway_total_payment || row.payment_amount || row.amount),
    expired_at: row.expires_at || row.expired_at,
    status: row.status,
    biaya_gateway: row.fee_snapshot?.biaya_gateway != null ? Number(row.fee_snapshot.biaya_gateway) : row.biaya_gateway == null ? null : Number(row.biaya_gateway),
    saldo_masuk: row.fee_snapshot?.saldo_masuk != null ? Number(row.fee_snapshot.saldo_masuk) : row.saldo_masuk == null ? null : Number(row.saldo_masuk),
    review_required: Boolean(row.review_required),
  }), []);

  const applyServerClock = useCallback((value: unknown) => {
    const serverTime = new Date(String(value || "")).getTime();
    if (Number.isFinite(serverTime)) setServerOffset(serverTime - Date.now());
  }, []);

  const loadQr = useCallback(async (nextPayment: Payment) => {
    if (nextPayment.redirect_url || nextPayment.payment_method.toLowerCase() !== "qris" || !nextPayment.payment_number) {
      setQr(null);
      return;
    }
    try {
      setQr(await renderQrImage(nextPayment.payment_number, 360));
    } catch (error) {
      console.error("[topup] gagal render QRIS", error);
      setQr(null);
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const [methodsResult, feesResult, historyResult] = await Promise.all([
        fetchJson("/api/payment-methods"),
        fetchJson("/api/topup"),
        fetchJson("/api/topup/history"),
      ]);
      const methodsData = methodsResult.data || {};
      const feesData = feesResult.data || {};
      const historyData = historyResult.data || {};
      if (methodsResult.ok) {
        setMethods(methodsData.methods || []);
        setMethod((current) => current || methodsData.methods?.[0]?.provider_method || "");
      }
      if (feesResult.ok) {
        setFeeConfig(feesData);
        setTiers(Array.isArray(feesData.tiers) ? feesData.tiers : []);
      }
      if (!historyResult.ok) {
        setLoadFailed(true);
        return;
      }
      const historyServerTime = new Date(String(historyData.server_time || "")).getTime();
      const clockOffset = Number.isFinite(historyServerTime) ? historyServerTime - Date.now() : 0;
      setServerOffset(clockOffset);
      if (historyData.balance != null) setBalance(Number(historyData.balance));
      const rows = historyData.topups || [];
      const restored = rows.find((row: any) => isActive(String(row.status)) || ["APPROVED", ...TERMINAL_STATUSES].includes(String(row.status)));
      if (!restored) {
        setPayment(null);
        setQr(null);
        setStatusError(null);
        setRemaining(0);
        zeroStatusCheckRef.current = null;
        return;
      }
      const nextPayment = paymentFromRow(restored);
      zeroStatusCheckRef.current = null;
      setPayment(nextPayment);
      setStatusError(null);
      setCancelError(null);
      setCheckingStatus(false);
      setRemaining(nextPayment.expired_at ? Math.max(0, new Date(nextPayment.expired_at).getTime() - Date.now() - clockOffset) : 0);
      if (isActive(nextPayment.status)) {
        await loadQr(nextPayment);
      } else {
        setQr(null);
        setRemaining(0);
        if (nextPayment.status === "APPROVED") toast.show("Pembayaran berhasil. Saldo bertambah otomatis.", "success");
      }
    } catch (error) {
      console.error("[topup] gagal memuat data Top Up", error);
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  const checkPaymentStatus = useCallback(async () => {
    if (!payment) return;
    if (statusCheckRef.current) {
      if (statusCheckIdRef.current !== payment.id) await statusCheckRef.current;
      else return;
    }
    const topupId = payment.id;
    statusCheckIdRef.current = topupId;
    const task = (async () => {
      setCheckingStatus(true);
      setStatusError(null);
      try {
        const result = await fetchJson(`/api/topup/${encodeURIComponent(topupId)}/status`);
        applyServerClock(result.data?.server_time);
        if (!result.ok) {
          setStatusError(String(result.data?.message || STATUS_CHECK_ERROR));
          return;
        }
        const latest = paymentFromRow({ ...payment, ...result.data.topup });
        if (result.data.balance != null) setBalance(Number(result.data.balance));
        setPayment(latest);
        if (latest.status === "APPROVED") {
          toast.show("Pembayaran berhasil. Saldo bertambah otomatis.", "success");
          setQr(null);
        } else if (isTerminal(latest.status)) {
          setQr(null);
          if (latest.status === "EXPIRED") toast.show("Waktu pembayaran Top Up sudah habis.", "info");
        } else if (latest.review_required) {
          setQr(null);
        } else {
          await loadQr(latest);
        }
      } catch {
        setStatusError(STATUS_CHECK_ERROR);
      } finally {
        setCheckingStatus(false);
      }
    })();
    statusCheckRef.current = task;
    try {
      await task;
    } finally {
      statusCheckRef.current = null;
      statusCheckIdRef.current = null;
    }
  }, [applyServerClock, loadQr, payment, paymentFromRow, toast]);

  useEffect(() => {
    const amountParam = Number(params.get("amount") || 0);
    if (amountParam > 0) {
      setAmount(Math.max(1000, Math.round(amountParam)));
      setCustom(String(Math.max(1000, Math.round(amountParam))));
    }
  }, [params]);

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    if (!method) return;
    let cancelled = false;
    fetch(`/api/topup?method=${encodeURIComponent(method)}`, { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (response.ok && !cancelled) {
          setFeeConfig(data);
          setTiers(Array.isArray(data.tiers) ? data.tiers : []);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [method]);

  useEffect(() => {
    if (!amount || !method) {
      setPreview({ status: "idle" });
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      setPreview({ status: "loading" });
      fetch(`/api/topup/preview?channel_code=${encodeURIComponent(method)}&amount=${amount}`, { cache: "no-store", signal: controller.signal })
        .then(async (response) => {
          const data = await response.json().catch(() => null);
          if (cancelled) return;
          if (data?.ok) setPreview({ status: "ok", data });
          else if (data?.code === "CHANNEL_CONFIG_UNAVAILABLE") setPreview({ status: "legacy" });
          else setPreview({ status: "error", message: String(data?.message || data?.error || "Gagal menghitung rincian biaya.") });
        })
        .catch((error) => {
          if (cancelled || error?.name === "AbortError") return;
          setPreview({ status: "legacy" });
        });
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [amount, method]);

  useEffect(() => {
    if (!payment?.expired_at || !isActive(payment.status)) return;
    const deadline = new Date(payment.expired_at).getTime();
    const tick = () => setRemaining(Number.isFinite(deadline) ? Math.max(0, deadline - Date.now() - serverOffset) : 0);
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [payment?.expired_at, payment?.status, serverOffset]);

  useEffect(() => {
    if (!paymentId || !paymentActive || !countdownFinished || statusError) return;
    if (zeroStatusCheckRef.current === paymentId) return;
    zeroStatusCheckRef.current = paymentId;
    void checkPaymentStatus();
  }, [checkPaymentStatus, countdownFinished, paymentActive, paymentId, statusError]);

  useEffect(() => {
    if (!paymentId || !paymentCanPoll || countdownFinished) return;
    const timer = setInterval(async () => {
      if (historyPollRef.current) return;
      historyPollRef.current = true;
      try {
        const result = await fetchJson("/api/topup/history");
        if (!result.ok) return;
        applyServerClock(result.data?.server_time);
        if (result.data.balance != null) setBalance(Number(result.data.balance));
        const latest = (result.data.topups || []).find((row: any) => row.id === paymentId);
        if (!latest) return;
        const currentPayment = paymentRef.current;
        if (!currentPayment || currentPayment.id !== paymentId || !isActive(currentPayment.status) || currentPayment.review_required) return;
        const nextPayment = paymentFromRow(latest);
        setPayment(nextPayment);
        if (nextPayment.status === "APPROVED") {
          setQr(null);
          toast.show("Pembayaran berhasil. Saldo bertambah otomatis.", "success");
        } else if (isTerminal(nextPayment.status) || nextPayment.review_required) {
          setQr(null);
        }
      } catch {
        return;
      } finally {
        historyPollRef.current = false;
      }
    }, TOPUP_HISTORY_POLL_MS);
    return () => clearInterval(timer);
  }, [applyServerClock, countdownFinished, paymentCanPoll, paymentId, paymentFromRow, toast]);

  const countdown = useMemo(() => {
    const seconds = Math.floor(remaining / 1000);
    return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  }, [remaining]);
  const tier = amount ? tiers.find((item) => amount >= item.min_amount && (item.max_amount == null || amount <= item.max_amount)) : undefined;
  const adminFee = tier ? tier.fee_amount : amount && feeConfig && feeConfig.enabled
    ? feeConfig.fee_type === "PERCENTAGE" ? Math.round(amount * feeConfig.fee_value / 100) : Math.round(feeConfig.fee_value)
    : 0;

  function resetPayment() {
    setPayment(null);
    setQr(null);
    setRemaining(0);
    setStatusError(null);
    setCancelError(null);
    setCheckingStatus(false);
    zeroStatusCheckRef.current = null;
  }

  async function create() {
    if (!amount || !method || creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const result = await fetchJson("/api/topup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount, method, idempotency_key: crypto.randomUUID() }),
      });
      if (!result.ok) {
        const message = String(result.data?.error || result.data?.message || "Gagal membuat Top Up.");
        setCreateError(message);
        toast.show(message, "error");
        return;
      }
      const serverTime = new Date(String(result.data.server_time || "")).getTime();
      const clockOffset = Number.isFinite(serverTime) ? serverTime - Date.now() : serverOffset;
      if (Number.isFinite(serverTime)) setServerOffset(clockOffset);
      const nextPayment = paymentFromRow(result.data);
      setPayment(nextPayment);
      setStatusError(null);
      setCancelError(null);
      zeroStatusCheckRef.current = null;
      setRemaining(nextPayment.expired_at ? Math.max(0, new Date(nextPayment.expired_at).getTime() - Date.now() - clockOffset) : 0);
      await loadQr(nextPayment);
    } catch {
      const message = "Koneksi bermasalah. Periksa internet Anda lalu coba lagi.";
      setCreateError(message);
      toast.show(message, "error");
    } finally {
      setCreating(false);
    }
  }

  async function cancel() {
    if (!payment || cancelRef.current || cancelling || !isActive(payment.status)) return;
    if (!confirm("Batalkan Top Up ini?")) return;
    cancelRef.current = true;
    setCancelling(true);
    setCancelError(null);
    try {
      const result = await fetchJson(`/api/topup/${encodeURIComponent(payment.id)}/cancel`, { method: "POST" });
      const data = result.data || {};
      if (data.paid) {
        applyServerClock(data.server_time);
        if (data.balance != null) setBalance(Number(data.balance));
        setPayment(paymentFromRow({ ...payment, ...data.topup, status: "APPROVED" }));
        setQr(null);
        toast.show("Pembayaran sudah berhasil, tidak bisa dibatalkan.", "info");
        return;
      }
      if (!result.ok) {
        const message = String(data.message || "Gagal membatalkan Top Up.");
        setCancelError(message);
        toast.show(message, "error");
        return;
      }
      if (data.cancelled) {
        resetPayment();
        toast.show("Pesanan dibatalkan.", "success");
        if (window.history.length > 1) router.back();
        else router.push("/wallet");
        return;
      }
      if (data.topup) {
        const latest = paymentFromRow({ ...payment, ...data.topup });
        setPayment(latest);
        if (latest.status === "APPROVED") toast.show("Pembayaran sudah berhasil, tidak bisa dibatalkan.", "info");
        else if (isTerminal(latest.status)) toast.show("Status Top Up sudah diperbarui.", "info");
      }
    } catch {
      const message = "Gagal menghubungi layanan pembayaran, coba lagi";
      setCancelError(message);
      toast.show(message, "error");
    } finally {
      setCancelling(false);
      cancelRef.current = false;
    }
  }

  async function copy() {
    if (!payment?.payment_number) return;
    await navigator.clipboard.writeText(payment.payment_number);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  if (loading) {
    return (
      <div className="customer-shell">
        <div className="mx-auto w-full max-w-[480px] animate-pulse space-y-3 pb-6" aria-busy="true">
          <div className="h-20 rounded-3xl border border-app-border bg-app-surface" />
          <div className="grid grid-cols-3 gap-2">{[0, 1, 2].map((item) => <div key={item} className="h-12 rounded-xl bg-app-inset" />)}</div>
          <div className="h-28 rounded-3xl border border-app-border bg-app-surface" />
          <div className="h-14 rounded-xl bg-app-inset" />
        </div>
      </div>
    );
  }

  if (loadFailed) {
    return (
      <div className="customer-shell">
        <div className="mx-auto w-full max-w-[480px] rounded-3xl border border-app-border bg-app-surface p-6 text-center">
          <p className="text-sm font-black text-app-text">Gagal memuat.</p>
          <p className="mt-1 text-xs leading-5 text-app-muted">Periksa koneksi Anda lalu coba lagi.</p>
          <button type="button" onClick={load} className="btn-gold mt-4 inline-flex min-h-[44px] w-full items-center justify-center rounded-xl px-4 py-3 text-sm font-black">Coba Lagi</button>
        </div>
      </div>
    );
  }

  if (payment) {
    return (
      <PaymentScreen
        payment={payment}
        balance={balance}
        countdown={countdown}
        checkingStatus={checkingStatus}
        statusError={statusError}
        cancelling={cancelling}
        cancelError={cancelError}
        copied={copied}
        qr={qr}
        onRetryStatus={checkPaymentStatus}
        onCancel={cancel}
        onCopy={copy}
        onNewTopup={resetPayment}
        onWallet={() => router.push("/wallet")}
      />
    );
  }

  const valid = Boolean(amount && method && (preview.status === "ok" || (preview.status !== "error" && preview.status !== "loading" && (tier || (feeConfig && amount >= feeConfig.min_topup && amount <= feeConfig.max_topup)))));
  return (
    <div className="customer-shell">
      <div className="mx-auto w-full max-w-[480px] animate-page-in pb-6">
        <div className="overflow-hidden rounded-3xl border border-app-border bg-app-surface">
          <div className="border-b border-app-border p-6">
            <div className="flex items-center gap-3">
              <Image src="/aidil-logo.png" width={48} height={48} className="h-12 w-12 rounded-xl object-cover" alt="AIDIL STORE" />
              <div><h1 className="text-2xl font-black text-app-text">Top Up Saldo</h1></div>
            </div>
            <p className="mt-3 text-sm leading-6 text-app-muted">Pilih nominal, metode pembayaran, lalu selesaikan pembayaran sebelum batas waktu.</p>
          </div>
          <div className="p-5 sm:p-7">
            <p className="font-black text-app-text">1. Pilih nominal saldo</p>
            <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
              {NOMINALS.map((nominal) => (
                <button key={nominal} onClick={() => { setAmount(nominal); setCustom(String(nominal)); }} className={`flex min-h-[44px] items-center justify-center rounded-xl border px-3 py-3 text-sm font-black tabular-nums transition ${amount === nominal ? "border-gold-400 bg-app-accent-soft text-app-kicker" : "border-app-border bg-app-inset text-app-text hover:border-gold-400/50"}`}>
                  {formatRupiah(nominal)}
                </button>
              ))}
            </div>
            <div className="mt-3 flex gap-2">
              <input value={custom} onChange={(event) => setCustom(event.target.value.replace(/\D/g, ""))} inputMode="numeric" placeholder="Nominal lainnya" className="min-w-0 flex-1 rounded-xl border border-app-border bg-app-inset px-4 py-3 text-sm text-app-text outline-none transition placeholder:text-app-subtle focus:border-gold-400 focus:ring-4 focus:ring-gold-400/20" />
              <button type="button" onClick={() => { const value = Number(custom); if (value >= 1000) setAmount(value); else toast.show("Minimal Top Up Rp1.000.", "error"); }} className="btn-gold-metal inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-xl px-4 py-3 text-sm font-black transition">Pilih</button>
            </div>
            <p className="mt-2 text-xs text-app-subtle">Minimal Rp1.000. Batas maksimal mengikuti pengaturan AIDIL STORE.</p>
          </div>
          <div className="border-t border-app-border p-5 sm:p-7">
            <p className="font-black text-app-text">2. Pilih metode pembayaran</p>
            <div className="mt-3 grid gap-2">
              {methods.map((item) => (
                <button key={item.provider_method} onClick={() => setMethod(item.provider_method)} className={`rounded-2xl border p-4 text-left transition ${method === item.provider_method ? "border-gold-400 bg-app-accent-soft" : "border-app-border bg-app-inset hover:border-gold-400/50"}`}>
                  <div className="flex justify-between gap-3">
                    <div>
                      <p className="font-black text-app-text">{item.label || paymentMethodTitle(item.provider_method)}</p>
                      <p className="mt-1 text-xs text-app-subtle">{!containsInternalTerm(item.description) ? item.description : "Pembayaran diproses otomatis."}</p>
                    </div>
                    <Icon name={item.payment_type === "QRIS" ? "qris" : item.payment_type === "EWALLET" ? "ewallet" : "bank"} size={20} />
                  </div>
                </button>
              ))}
            </div>
          </div>
          {amount && method && (
            <div className="border-t border-app-border bg-app-inset/60 p-5 sm:p-7">
              <p className="font-black text-app-text">3. Ringkasan</p>
              {preview.status === "loading" && <div className="mt-3 animate-pulse space-y-2"><div className="h-4 w-2/3 rounded bg-app-inset" /><div className="h-4 w-1/2 rounded bg-app-inset" /><div className="h-5 w-3/4 rounded bg-app-inset" /></div>}
              {preview.status === "ok" && preview.data && (
                <div className="mt-3 space-y-2 text-sm">
                  <div className="flex justify-between"><span className="text-app-muted">Saldo masuk</span><b className="tabular-nums text-app-text">{formatRupiah(preview.data.saldo_masuk)}</b></div>
                  <div className="flex justify-between"><span className="text-app-muted">Biaya layanan</span><b className="tabular-nums text-app-text">{formatRupiah(preview.data.biaya_gateway)}</b></div>
                  <div className="flex justify-between"><span className="text-app-muted">Biaya Admin</span><b className="tabular-nums text-app-text">{formatRupiah(preview.data.biaya_admin)}</b></div>
                  <div className="flex justify-between border-t border-app-border pt-3 text-lg"><span className="font-black text-app-text">Total bayar</span><b className="tabular-nums text-app-kicker">{formatRupiah(preview.data.total_bayar)}</b></div>
                  {preview.data.customer_note && <p className="rounded-xl border border-app-border bg-app-surface px-3 py-2 text-xs leading-5 text-app-muted">{preview.data.customer_note}</p>}
                  <p className="text-xs leading-5 text-app-subtle">Total bayar persis sama dengan nominal yang Anda bayarkan.</p>
                </div>
              )}
              {preview.status === "legacy" && (
                <div className="mt-3 space-y-2 text-sm">
                  <div className="flex justify-between"><span className="text-app-muted">Saldo masuk</span><b className="tabular-nums text-app-text">{formatRupiah(amount)}</b></div>
                  <div className="flex justify-between"><span className="text-app-muted">Biaya Admin</span><b className="tabular-nums text-app-text">{formatRupiah(adminFee)}</b></div>
                  <div className="flex justify-between border-t border-app-border pt-3 text-lg"><span className="font-black text-app-text">Total bayar</span><b className="tabular-nums text-app-kicker">{formatRupiah(amount + adminFee)}</b></div>
                </div>
              )}
              {preview.status === "error" && <p role="alert" className="mt-3 rounded-xl border border-danger-500/30 bg-danger-500/10 px-4 py-3 text-sm font-bold text-danger-600 dark:text-danger-400">{preview.message}</p>}
            </div>
          )}
          <div className="p-5 sm:p-7">
            <button type="button" onClick={create} disabled={creating || !valid} className="btn-gold inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-black transition disabled:cursor-not-allowed disabled:opacity-50">
              {creating && <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />}
              Buat Instruksi Pembayaran
            </button>
            {createError && <p role="alert" className="mt-3 rounded-xl border border-danger-500/30 bg-danger-500/10 px-4 py-3 text-sm font-bold text-danger-600 dark:text-danger-400">{createError}</p>}
          </div>
        </div>
      </div>
    </div>
  );
}

function TopUpModeSwitch() {
  const [mode, setMode] = useState<"AUTO" | "MANUAL">("AUTO");
  return (
    <div className="mx-auto w-full max-w-[480px] px-4 pt-4">
      <div className="rounded-3xl border border-app-border bg-app-surface p-5">
        <h1 className="text-xl font-black text-app-text">Pilih cara Top Up</h1>
        <div className="mt-3 grid grid-cols-2 gap-2" role="group" aria-label="Metode Top Up">
          <button type="button" aria-pressed={mode === "AUTO"} onClick={() => setMode("AUTO")} className={`rounded-2xl border p-3 text-left transition ${mode === "AUTO" ? "border-gold-400 bg-app-accent-soft" : "border-app-border bg-app-inset hover:border-gold-400/50"}`}>
            <span className="block text-sm font-black text-app-text">Top Up Saldo Otomatis</span>
            <span className="mt-1 block text-xs text-app-subtle">Instan, saldo masuk otomatis</span>
          </button>
          <button type="button" aria-pressed={mode === "MANUAL"} onClick={() => setMode("MANUAL")} className={`rounded-2xl border p-3 text-left transition ${mode === "MANUAL" ? "border-gold-400 bg-app-accent-soft" : "border-app-border bg-app-inset hover:border-gold-400/50"}`}>
            <span className="block text-sm font-black text-app-text">Top Up Manual</span>
            <span className="mt-1 block text-xs text-app-subtle">Dicek admin, maksimal 1x24 jam</span>
          </button>
        </div>
      </div>
      {mode === "AUTO" ? <TopUpForm /> : <ManualTopupForm />}
    </div>
  );
}

export default function WalletTopupPage() {
  return <Suspense fallback={null}><TopUpModeSwitch /></Suspense>;
}
