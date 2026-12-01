"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { formatRupiah } from "@/lib/utils";
import Icon from "@/components/icons/Icon";
import Button from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";

type PendingPayment = {
  raw: string;
  merchantName: string;
  amount: string;
  isStatic: boolean;
};

export default function QrisConfirmPage() {
  const router = useRouter();
  const [payment, setPayment] = useState<PendingPayment | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    const stored = sessionStorage.getItem("qris_payment");
    if (!stored) {
      router.replace("/scan-qris");
      return;
    }
    try {
      setPayment(JSON.parse(stored));
    } catch {
      router.replace("/scan-qris");
    }
  }, [router]);

  async function handleConfirmPayment() {
    if (!payment || loading) return;
    setLoading(true);
    setError("");

    try {
      const response = await fetch("/api/payment/qris", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rawQris: payment.raw,
          merchantName: payment.merchantName,
          amount: Number(payment.amount),
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.message || "Pembayaran gagal diproses.");
      }

      setSuccess(true);
      sessionStorage.removeItem("qris_payment");
    } catch (err: any) {
      setError(err?.message || "Pembayaran gagal diproses.");
    } finally {
      setLoading(false);
    }
  }

  if (!payment) return null;

  if (success) {
    return (
      <div className="customer-shell">
        <div className="mx-auto flex min-h-[70vh] w-full max-w-md items-center justify-center animate-page-in">
          <Card className="w-full p-6 text-center sm:p-8">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-success-100 text-success-700 dark:bg-success-500/15 dark:text-success-300">
              <Icon name="check_circle" size={32} />
            </div>
            <h1 className="mt-4 text-xl font-black text-app-text">Pembayaran Berhasil</h1>
            <p className="mt-2 text-sm leading-6 text-app-muted">
              Pembayaran ke <b className="text-app-text">{payment.merchantName}</b> sebesar{" "}
              <b className="tabular-nums text-app-text">{formatRupiah(Number(payment.amount))}</b> berhasil diproses.
            </p>
            <Button onClick={() => router.push("/")} className="mt-6 min-h-[44px] w-full">
              Kembali ke Beranda
            </Button>
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div className="customer-shell">
      <div className="mx-auto w-full max-w-[480px] animate-page-in space-y-5">
        <section className="app-hero rounded-3xl p-6">
          <p className="text-xs font-black uppercase tracking-widest text-[color:var(--hero-accent)]">QRIS</p>
          <h1 className="mt-1 text-2xl font-black text-[color:var(--hero-text)]">Konfirmasi Pembayaran</h1>
          <p className="mt-1 text-sm text-[color:var(--hero-text-muted)]">
            Periksa nama merchant dan nominal sebelum saldo dipotong.
          </p>
        </section>

        <Card className="space-y-4">
          <div className="rounded-2xl border border-app-border bg-app-inset p-4">
            <p className="text-xs font-bold uppercase tracking-wider text-app-subtle">Merchant</p>
            <p className="mt-1 break-words text-lg font-black text-app-text">{payment.merchantName}</p>

            <p className="mt-4 text-xs font-bold uppercase tracking-wider text-app-subtle">
              Total Pembayaran
            </p>
            <p className="mt-1 text-3xl font-black tabular-nums text-app-kicker">
              {formatRupiah(Number(payment.amount))}
            </p>

            {payment.isStatic && (
              <p className="mt-2 text-xs text-app-muted">
                Nominal ini Anda masukkan secara manual (QRIS statis).
              </p>
            )}
          </div>

          <div className="flex items-start gap-2.5 rounded-2xl border border-app-border bg-app-accent-soft p-3.5 text-xs leading-5 text-app-muted">
            <Icon name="wallet" size={16} className="mt-0.5 shrink-0 text-app-kicker" />
            <span>Pembayaran akan dipotong langsung dari saldo AIDIL STORE Anda.</span>
          </div>

          {error && (
            <div role="alert" className="rounded-xl border border-danger-500/30 bg-danger-500/10 p-3 text-sm font-medium text-danger-600 dark:text-danger-400">
              {error}
            </div>
          )}

          <div className="space-y-2 pt-1">
            <Button onClick={handleConfirmPayment} loading={loading} className="min-h-[44px] w-full">
              {loading ? "Memproses..." : "Bayar Sekarang"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={loading}
              onClick={() => router.push("/scan-qris")}
              className="min-h-[44px] w-full"
            >
              Batal
            </Button>
          </div>
        </Card>
      </div>
    </div>
  );
}