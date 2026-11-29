"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { formatRupiah } from "@/lib/utils";
import { paymentMethodTitle } from "@/lib/labels";
import Icon from "@/components/icons/Icon";

type Props = {
  orderId: string;
  paymentMethod: "QRIS" | "BANK_VA";
  gatewayMethod: string;
  paymentNumber: string | null;
  qrisImage?: string | null;
  redirectUrl?: string | null;
  amount: number;
  expiredAt: string;
};

function countdown(expiredAt: string) {
  const seconds = Math.max(0, Math.floor((new Date(expiredAt).getTime() - Date.now()) / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

export default function GatewayPayment({
  orderId, paymentMethod, gatewayMethod, paymentNumber, qrisImage, redirectUrl, amount, expiredAt,
}: Props) {
  const router = useRouter();
  const [remaining, setRemaining] = useState(() => countdown(expiredAt));
  const [status, setStatus] = useState("PENDING");
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    const countdownTimer = setInterval(() => setRemaining(countdown(expiredAt)), 1000);

    async function poll() {
      try {
        const res = await fetch(`/api/orders/${orderId}/status`, { cache: "no-store" });
        const json = await res.json();
        if (json.status && json.status !== "PENDING") {
          setStatus(json.status);
          if (timer.current) clearInterval(timer.current);
          setTimeout(() => router.push(`/orders/${orderId}`), 900);
        }
      } catch {}
    }

    poll();
    timer.current = setInterval(poll, 4000);

    return () => {
      clearInterval(countdownTimer);
      if (timer.current) clearInterval(timer.current);
    };
  }, [orderId, expiredAt, router]);

  if (status === "COMPLETED" || status === "PROCESSING") {
    return (
      <div className="rounded-3xl border border-success-500/30 bg-success-500/10 p-8 text-center">
        <div><Icon name="check_circle" size={48} /></div>
        <p className="mt-3 text-xl font-black text-success-600 dark:text-success-400">Pembayaran terdeteksi</p>
        <p className="mt-1 text-sm text-success-600/80 dark:text-success-400/80">Pesanan sedang dibuka secara otomatis...</p>
      </div>
    );
  }

  if (status === "FAILED" || remaining === "00:00") {
    return (
      <div className="rounded-3xl border border-danger-500/30 bg-danger-500/10 p-8 text-center">
        <div><Icon name="hourglass" size={36} /></div>
        <p className="mt-3 text-lg font-black text-danger-600 dark:text-danger-400">Pembayaran kedaluwarsa</p>
        <p className="mt-1 text-sm text-danger-600/80 dark:text-danger-400/80">Buat pesanan baru untuk mendapatkan instruksi pembayaran baru.</p>
      </div>
    );
  }

  const isQris = paymentMethod === "QRIS";
  const title = paymentMethodTitle(gatewayMethod || paymentMethod);

  return (
    <div className="rounded-3xl border border-app-border bg-app-surface p-6 text-center sm:p-8">
      <span className="inline-flex rounded-full bg-app-accent-soft px-3 py-1 text-xs font-black uppercase tracking-widest text-app-kicker">
        Menunggu pembayaran
      </span>
      <h2 className="mt-3 text-2xl font-black text-app-text">{title}</h2>
      <p className="mt-1 text-sm text-app-muted">Nominal transaksi</p>
      <p className="mt-1 text-3xl font-black tabular-nums text-app-kicker">{formatRupiah(amount)}</p>

      {redirectUrl ? (
        <div className="mt-5 rounded-2xl border border-gold-400/30 bg-app-accent-soft p-5">
          <p className="font-black text-app-text">Lanjutkan pembayaran Anda</p>
          <p className="mt-2 text-sm leading-6 text-app-muted">Halaman pembayaran akan menampilkan instruksi sesuai metode yang Anda pilih. Status pesanan ini tetap diperiksa otomatis.</p>
          <a href={redirectUrl} target="_blank" rel="noopener noreferrer" className="btn-gold mt-4 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-black transition">
            <Icon name="arrow_right" size={16} />Lanjutkan Pembayaran
          </a>
        </div>
      ) : isQris && qrisImage ? (
        <>
          <div className="mx-auto mt-5 w-fit rounded-2xl bg-white p-3">
            <img src={qrisImage} alt="QRIS pembayaran Aidil Store" className="h-64 w-64 sm:h-72 sm:w-72" />
          </div>
          <p className="mt-4 text-xs leading-5 text-app-muted">
            Bisa dibayar dengan aplikasi yang mendukung QRIS, termasuk mobile banking dan e-wallet yang mendukung QRIS.
          </p>
        </>
      ) : paymentNumber ? (
        <div className="mt-5 rounded-2xl border border-gold-400/30 bg-app-accent-soft p-5">
          <p className="text-xs font-bold uppercase tracking-widest text-app-kicker">Nomor Pembayaran</p>
          <p className="mt-2 break-all text-2xl font-black tracking-widest text-app-text">{paymentNumber}</p>
          <p className="mt-2 text-xs leading-5 text-app-muted">Gunakan kode pembayaran di atas sesuai nominal. Sistem akan memeriksa status pembayaran secara otomatis.</p>
        </div>
      ) : (
        <div className="mt-5 rounded-2xl border border-app-border bg-app-inset p-5 text-sm text-app-muted">
          Instruksi pembayaran sedang disiapkan. Muat ulang halaman dalam beberapa saat.
        </div>
      )}

      <div className="mx-auto mt-5 flex w-fit items-center gap-2 rounded-full bg-app-accent-soft px-4 py-2 text-sm font-bold tabular-nums text-app-kicker">
        <span className="h-2 w-2 animate-pulse rounded-full bg-gold-400" />
        Cek otomatis · {remaining}
      </div>
      <p className="mt-3 text-xs text-app-subtle">Tidak perlu mengirim bukti transfer atau menunggu approve admin.</p>
    </div>
  );
}
