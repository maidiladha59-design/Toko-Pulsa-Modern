"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import Icon from "@/components/icons/Icon";
import Button from "@/components/ui/Button";

const STORAGE_KEY = "aidilstore_welcome_seen_v1";

const FEATURES = [
  {
    icon: "bag",
    title: "Belanja Produk Digital",
    desc: "Voucher, akun premium, dan produk digital lain — langsung dikirim otomatis.",
    tint: "bg-app-accent-soft text-app-kicker",
  },
  {
    icon: "bolt",
    title: "QRIS Otomatis",
    desc: "Bayar pakai QRIS — status terverifikasi real-time.",
    tint: "bg-success-100 text-success-700 dark:bg-success-500/15 dark:text-success-300",
  },
  {
    icon: "search",
    title: "Cek Status Transaksi",
    desc: "Pantau setiap pesanan dari menunggu sampai selesai, lengkap dengan riwayatnya.",
    tint: "bg-gold-100 text-gold-700 dark:bg-gold-400/15 dark:text-gold-300",
  },
  {
    icon: "wallet",
    title: "Saldo Real-time",
    desc: "Top up saldo kapan saja dan pantau mutasi saldo Anda secara langsung.",
    tint: "bg-mint-100 text-mint-800 dark:bg-mint-400/15 dark:text-mint-300",
  },
] as const;

type Step = "checking" | "welcome" | "done";

export default function WelcomeExperience() {
  const [step, setStep] = useState<Step>("checking");
  const pathname = usePathname();

  // Jangan tutupi halaman pemulihan password, onboarding /welcome, blokir,
  // maintenance, atau panel admin dengan dialog perkenalan.
  const isBypassPath =
    pathname === "/lupa-password" ||
    pathname === "/verifikasi-kode-reset" ||
    pathname === "/reset-password" ||
    pathname === "/welcome" ||
    pathname === "/akun-diblokir" ||
    pathname === "/maintenance" ||
    pathname.startsWith("/admin");

  useEffect(() => {
    if (isBypassPath) {
      setStep("done");
      return;
    }

    let seen = true;
    try {
      seen = localStorage.getItem(STORAGE_KEY) === "1";
    } catch {
      // localStorage tidak tersedia (mis. private mode) — anggap sudah pernah lihat.
    }
    if (seen) {
      setStep("done");
      return;
    }

    // Tunggu AppLoader selesai lebih dulu agar tidak ada dua layar penuh
    // bertumpuk dan tidak berebut mengunci scroll halaman.
    if (document.documentElement.dataset.aidilLoaderDone === "1") {
      setStep("welcome");
      return;
    }

    let opened = false;
    const open = () => {
      if (opened) return;
      opened = true;
      setStep("welcome");
    };

    const fallbackTimer = window.setTimeout(open, 1800);
    window.addEventListener("aidil:app-loader-done", open, { once: true });
    return () => {
      window.clearTimeout(fallbackTimer);
      window.removeEventListener("aidil:app-loader-done", open);
    };
  }, [isBypassPath]);

  const dismiss = useCallback(() => {
    try {
      localStorage.setItem(STORAGE_KEY, "1");
    } catch {
      /* abaikan */
    }
    setStep("done");
  }, []);

  useEffect(() => {
    if (step !== "welcome") return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [step, dismiss]);

  if (step !== "welcome") return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="welcome-experience-title"
      className="fixed inset-0 z-[100] flex items-end justify-center overflow-y-auto bg-black/60 p-4 backdrop-blur-sm sm:items-center"
      onClick={(event) => {
        if (event.target === event.currentTarget) dismiss();
      }}
    >
      <div className="relative my-auto w-full max-w-lg animate-page-in overflow-hidden rounded-3xl border border-app-border bg-app-surface text-app-text shadow-2xl">
        <div className="app-hero p-5 sm:p-7">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <Image
                src="/aidil-logo.png"
                alt="AIDIL STORE"
                width={44}
                height={44}
                className="h-11 w-11 shrink-0 rounded-xl bg-white object-cover p-0.5 shadow-sm"
              />
              <div className="min-w-0">
                <p className="truncate text-base font-black tracking-tight text-[color:var(--hero-text)]">
                  AIDIL STORE
                </p>
                <p className="text-[11px] font-bold uppercase tracking-widest text-[color:var(--hero-accent)]">
                  Solusi Digital
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={dismiss}
              aria-label="Tutup perkenalan"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[color:var(--hero-chip-border)] bg-[color:var(--hero-chip-bg)] text-[color:var(--hero-text)] transition hover:brightness-110"
            >
              <Icon name="close" size={18} />
            </button>
          </div>

          <h1
            id="welcome-experience-title"
            className="mt-5 text-2xl font-black leading-tight text-[color:var(--hero-text)] sm:text-3xl"
          >
            Selamat datang di{" "}
            <span className="text-[color:var(--hero-accent)]">AIDIL STORE</span>{" "}
            <Icon name="sparkle" size={20} className="inline-block align-middle text-[color:var(--hero-accent)]" />
          </h1>
          <p className="mt-2.5 text-sm leading-6 text-[color:var(--hero-text-muted)]">
            Marketplace digital dengan pembayaran QRIS otomatis, status transaksi real-time,
            dan saldo wallet yang bisa Anda pantau kapan saja.
          </p>
        </div>

        <div className="p-5 sm:p-7">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 sm:gap-3">
            {FEATURES.map((f) => (
              <div
                key={f.title}
                className="flex items-start gap-3 rounded-2xl border border-app-border bg-app-inset p-3.5 sm:block"
              >
                <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${f.tint}`}>
                  <Icon name={f.icon} size={18} />
                </div>
                <div className="min-w-0 sm:mt-3">
                  <p className="text-sm font-black text-app-text">{f.title}</p>
                  <p className="mt-0.5 text-xs leading-5 text-app-muted">{f.desc}</p>
                </div>
              </div>
            ))}
          </div>

          <div className="mt-6 flex flex-col gap-2.5 sm:flex-row">
            <Button variant="primary" size="lg" onClick={dismiss} className="min-h-[44px] w-full sm:flex-1">
              Mulai Belanja
            </Button>
            <Link
              href="/bantuan"
              onClick={dismiss}
              className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border border-app-border bg-app-surface px-4 py-3 text-sm font-bold text-app-text transition hover:border-gold-400 hover:bg-app-accent-soft sm:flex-1"
            >
              <Icon name="book" size={16} />
              Pusat Bantuan
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}