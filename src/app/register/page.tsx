"use client";

import Link from "next/link";
import Image from "next/image";
import { Suspense, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter, useSearchParams } from "next/navigation";
import Button from "@/components/ui/Button";
import Input from "@/components/ui/Input";
import LoadingSkeleton from "@/components/ui/LoadingSkeleton";
import { humanizeError } from "@/lib/utils";
import { useToast } from "@/components/ToastProvider";
import Icon from "@/components/icons/Icon";

const TERMS_SHORT =
  "AIDIL STORE menyediakan produk digital, PPOB, saldo, pembayaran dan layanan terkait. Pengguna wajib memberikan data yang benar, menjaga akun dan mengikuti ketentuan provider.";

const PRIV_SHORT =
  "Data akun, transaksi, kontak dan data yang diperlukan untuk keamanan diproses untuk menyediakan layanan. Dokumen KYC disimpan privat dan digunakan untuk verifikasi.";

const TERMS_FULL = `${TERMS_SHORT}

Dengan menggunakan layanan AIDIL STORE, pengguna dianggap telah membaca dan menyetujui seluruh ketentuan ini, termasuk namun tidak terbatas pada: kewajiban menjaga kerahasiaan akun, larangan penyalahgunaan layanan, serta mengikuti seluruh kebijakan yang berlaku dari penyedia layanan pihak ketiga (provider).`;

const PRIV_FULL = `${PRIV_SHORT}

Kami berkomitmen untuk menjaga kerahasiaan data pribadi pengguna. Data hanya digunakan untuk keperluan operasional layanan, verifikasi identitas (KYC), dan tidak akan dibagikan kepada pihak ketiga tanpa persetujuan, kecuali diwajibkan oleh peraturan perundang-undangan yang berlaku.`;

function formatTime(seconds: number) {
  const safe = Math.max(0, seconds);
  const minutes = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${minutes}:${secs.toString().padStart(2, "0")}`;
}

function InfoModal({
  title,
  content,
  onClose,
}: {
  title: string;
  content: string;
  onClose: () => void;
}) {
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[1000] flex items-center justify-center overflow-y-auto bg-black/60 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="register-info-modal-title"
        className="max-h-[85dvh] w-full max-w-lg overflow-y-auto rounded-3xl border border-app-border bg-app-surface p-6 text-app-text shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-4">
          <h3 id="register-info-modal-title" className="text-lg font-black text-app-text">
            {title}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-app-muted transition hover:bg-app-inset hover:text-app-text"
            aria-label="Tutup"
          >
            <Icon name="close" size={18} />
          </button>
        </div>
        <p className="mt-4 whitespace-pre-line text-sm leading-6 text-app-muted">
          {content}
        </p>
        <Button type="button" onClick={onClose} className="mt-6 min-h-[44px] w-full">
          Tutup
        </Button>
      </div>
    </div>,
    document.body
  );
}

function RegisterForm() {
  const router = useRouter();
  const toast = useToast();
  const searchParams = useSearchParams();

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [terms, setTerms] = useState(false);
  const [loading, setLoading] = useState(false);
  const [sendingOtp, setSendingOtp] = useState(false);
  const [verifyingOtp, setVerifyingOtp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [otp, setOtp] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [emailVerified, setEmailVerified] = useState(false);
  const [otpExpiresAt, setOtpExpiresAt] = useState<number | null>(null);
  const [resendAvailableAt, setResendAvailableAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [activeModal, setActiveModal] = useState<"terms" | "privacy" | null>(null);

  const referralCode = useMemo(
    () => searchParams.get("ref") || "",
    [searchParams]
  );

  useEffect(() => {
    if (!otpSent) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [otpSent]);

  const otpRemaining = otpExpiresAt
    ? Math.max(0, Math.ceil((otpExpiresAt - now) / 1000))
    : 0;
  const resendRemaining = resendAvailableAt
    ? Math.max(0, Math.ceil((resendAvailableAt - now) / 1000))
    : 0;

  useEffect(() => {
    if (otpSent && otpExpiresAt && otpRemaining === 0 && !emailVerified) {
      setOtpSent(false);
      setOtp("");
      setError("Kode OTP sudah kedaluwarsa. Silakan kirim OTP baru.");
    }
  }, [otpSent, otpExpiresAt, otpRemaining, emailVerified]);

  function resetEmailVerification() {
    setOtp("");
    setOtpSent(false);
    setEmailVerified(false);
    setOtpExpiresAt(null);
    setResendAvailableAt(null);
  }

  function handleEmailChange(value: string) {
    const next = value.toLowerCase();
    if (next !== email) resetEmailVerification();
    setEmail(next);
    setError(null);
  }

  async function sendOtp() {
    setError(null);
    const cleanEmail = email.trim().toLowerCase();

    if (!/^\S+@\S+\.\S+$/.test(cleanEmail)) {
      setError("Masukkan alamat email yang valid.");
      return;
    }

    setSendingOtp(true);

    try {
      const response = await fetch("/api/auth/register/send-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: cleanEmail }),
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        if (response.status === 429 && data.retryAfter) {
          setResendAvailableAt(Date.now() + data.retryAfter * 1000);
        }
        throw new Error(data.message || "Gagal mengirim OTP.");
      }

      const nowValue = Date.now();
      setOtpSent(true);
      setOtp("");
      setEmailVerified(false);
      setOtpExpiresAt(nowValue + (data.expiresIn || 300) * 1000);
      setResendAvailableAt(nowValue + (data.resendAfter || 60) * 1000);
      toast.show("Kode OTP telah dikirim ke email Anda.", "success");
    } catch (err: any) {
      const msg = humanizeError(err?.message || "Gagal mengirim OTP.");
      setError(msg);
      toast.show(msg, "error");
    } finally {
      setSendingOtp(false);
    }
  }

  async function verifyOtp() {
    setError(null);

    if (!/^\d{6}$/.test(otp)) {
      setError("Masukkan kode OTP 6 digit.");
      return;
    }

    setVerifyingOtp(true);

    try {
      const response = await fetch("/api/auth/register/verify-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          otp,
        }),
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(data.message || "Kode OTP tidak valid.");
      }

      setEmailVerified(true);
      setOtpSent(false);
      toast.show("Email berhasil diverifikasi.", "success");
    } catch (err: any) {
      const msg = humanizeError(err?.message || "Kode OTP tidak valid.");
      setError(msg);
      toast.show(msg, "error");
    } finally {
      setVerifyingOtp(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!emailVerified) {
      setError("Verifikasi email dengan kode OTP terlebih dahulu.");
      return;
    }

    if (password.length < 6) {
      setError("Password minimal 6 karakter.");
      return;
    }

    if (!terms) {
      setError("Centang persetujuan Ketentuan Layanan dan Kebijakan Privasi.");
      return;
    }

    setLoading(true);

    try {
      const response = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: fullName.trim(),
          email: email.trim().toLowerCase(),
          phone: phone.trim(),
          password,
          terms,
          referralCode,
        }),
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(data.message || "Pendaftaran gagal.");
      }

      toast.show("Akun berhasil dibuat. Silakan masuk.", "success");
      router.replace("/login");
      router.refresh();
    } catch (err: any) {
      const msg = humanizeError(err?.message || "Pendaftaran gagal.");
      setError(msg);
      toast.show(msg, "error");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-4xl animate-page-in pb-6">
      <div className="grid overflow-hidden rounded-3xl border border-app-border bg-app-surface shadow-sm md:grid-cols-2">
        <div className="order-2 p-6 sm:p-8 md:order-1">
          <div className="mb-6 grid grid-cols-2 gap-1 rounded-xl border border-app-border bg-app-inset p-1 text-sm font-bold">
            <Link
              href="/login"
              className="flex min-h-[40px] items-center justify-center rounded-lg text-app-muted transition hover:text-app-text"
            >
              Masuk
            </Link>
            <Link
              href="/register"
              aria-current="page"
              className="flex min-h-[40px] items-center justify-center rounded-lg bg-app-surface text-app-text shadow-sm"
            >
              Daftar
            </Link>
          </div>

          <div className="mb-6">
            <p className="text-xs font-bold uppercase tracking-widest text-app-kicker">
              AIDIL STORE
            </p>
            <h1 className="mt-1.5 text-2xl font-black tracking-tight text-app-text">
              Buat akun baru
            </h1>
            <p className="mt-1 text-sm leading-6 text-app-muted">
              Lengkapi data berikut dan verifikasi email Anda dengan kode OTP.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <Input
              label="Nama Lengkap"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              autoComplete="name"
              placeholder="Masukkan nama lengkap"
            />

            <div>
              <label htmlFor="register-email" className="mb-2 block text-sm font-bold text-app-text">
                Email
              </label>
              <div className="flex flex-wrap gap-2">
                <input
                  id="register-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => handleEmailChange(e.target.value)}
                  disabled={emailVerified}
                  autoComplete="email"
                  placeholder="nama@email.com"
                  className="min-w-0 flex-1 rounded-xl border border-app-border bg-app-surface px-4 py-3 text-sm text-app-text outline-none transition placeholder:text-app-subtle focus:border-gold-400 focus:ring-4 focus:ring-gold-400/20 disabled:cursor-not-allowed disabled:bg-app-inset disabled:opacity-75"
                />
                {!emailVerified && (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={sendOtp}
                    loading={sendingOtp}
                    disabled={sendingOtp || resendRemaining > 0 || !email.trim()}
                    className="min-h-[44px] shrink-0"
                  >
                    {resendRemaining > 0
                      ? `${resendRemaining} dtk`
                      : otpSent
                        ? "Kirim Ulang"
                        : "Kirim OTP"}
                  </Button>
                )}
              </div>
              <p className="mt-1.5 text-xs text-app-subtle">
                Kode OTP 6 digit berlaku selama 5 menit.
              </p>
            </div>

            {otpSent && !emailVerified && (
              <div className="rounded-2xl border border-app-border bg-app-inset p-4">
                <div className="flex items-center justify-between gap-3">
                  <label htmlFor="register-otp" className="text-sm font-bold text-app-text">
                    Kode OTP Email
                  </label>
                  <span className="rounded-full bg-app-surface px-2.5 py-0.5 text-xs font-bold tabular-nums text-app-kicker">
                    {formatTime(otpRemaining)}
                  </span>
                </div>
                <input
                  id="register-otp"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={otp}
                  onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  placeholder="000000"
                  className="mt-3 w-full rounded-xl border border-app-border bg-app-surface px-4 py-3 text-center text-2xl font-black tracking-[0.4em] tabular-nums text-app-text outline-none transition placeholder:text-app-subtle focus:border-gold-400 focus:ring-4 focus:ring-gold-400/20"
                />
                <Button
                  type="button"
                  onClick={verifyOtp}
                  loading={verifyingOtp}
                  disabled={verifyingOtp || otp.length !== 6}
                  className="mt-3 min-h-[44px] w-full"
                >
                  Verifikasi OTP
                </Button>
                <p className="mt-2 text-center text-xs text-app-subtle">
                  {resendRemaining > 0
                    ? `Kirim ulang tersedia dalam ${resendRemaining} detik.`
                    : "Belum menerima kode? Cek folder spam atau kirim ulang."}
                </p>
              </div>
            )}

            {emailVerified && (
              <div className="flex items-center justify-between gap-3 rounded-2xl border border-success-500/30 bg-success-500/10 px-4 py-3">
                <div className="min-w-0">
                  <p className="inline-flex items-center gap-1.5 text-sm font-bold text-success-700 dark:text-success-300">
                    <Icon name="check_circle" size={16} /> Email terverifikasi
                  </p>
                  <p className="mt-0.5 truncate text-xs text-success-700/80 dark:text-success-300/80">
                    {email}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setEmailVerified(false);
                    setEmail("");
                    resetEmailVerification();
                  }}
                  className="min-h-[36px] shrink-0 rounded-lg px-2.5 text-xs font-bold text-success-700 transition hover:bg-success-500/15 dark:text-success-300"
                >
                  Ganti
                </button>
              </div>
            )}

            <Input
              label="Nomor WhatsApp"
              required
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              inputMode="tel"
              placeholder="08xxxxxxxxxx"
            />

            <div>
              <label htmlFor="register-password" className="mb-2 block text-sm font-bold text-app-text">
                Password
              </label>
              <div className="relative">
                <input
                  id="register-password"
                  type={showPassword ? "text" : "password"}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="new-password"
                  placeholder="Minimal 6 karakter"
                  className="w-full rounded-xl border border-app-border bg-app-surface px-4 py-3 pr-12 text-sm text-app-text outline-none transition placeholder:text-app-subtle focus:border-gold-400 focus:ring-4 focus:ring-gold-400/20"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "Sembunyikan password" : "Lihat password"}
                  aria-pressed={showPassword}
                  className="absolute right-1.5 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-lg text-app-muted transition hover:bg-app-inset hover:text-app-text"
                >
                  <svg
                    viewBox="0 0 24 24"
                    className="h-5 w-5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    aria-hidden
                  >
                    {showPassword ? (
                      <>
                        <path d="M3 3l18 18" strokeLinecap="round" />
                        <path
                          d="M10.6 6.2A9.9 9.9 0 0 1 12 6c5 0 9 4.5 9 6 0 .7-.6 1.9-1.7 3.1M6.4 8.1C4.1 9.7 3 11.4 3 12c0 1.5 4 6 9 6 1.6 0 3-.4 4.2-1"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                        <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
                      </>
                    ) : (
                      <>
                        <path d="M3 12c0-1.5 4-6 9-6s9 4.5 9 6-4 6-9 6-9-4.5-9-6Z" strokeLinejoin="round" />
                        <circle cx="12" cy="12" r="2.6" />
                      </>
                    )}
                  </svg>
                </button>
              </div>
            </div>

            <div className="space-y-3 rounded-2xl border border-app-border bg-app-inset p-4">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-app-text">Ketentuan Layanan</span>
                  <button
                    type="button"
                    onClick={() => setActiveModal("terms")}
                    className="text-xs font-bold text-app-kicker hover:underline"
                  >
                    Baca selengkapnya
                  </button>
                </div>
                <p className="mt-1 text-xs leading-5 text-app-subtle">{TERMS_SHORT}</p>
              </div>

              <div className="border-t border-app-border pt-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-app-text">Kebijakan Privasi</span>
                  <button
                    type="button"
                    onClick={() => setActiveModal("privacy")}
                    className="text-xs font-bold text-app-kicker hover:underline"
                  >
                    Baca selengkapnya
                  </button>
                </div>
                <p className="mt-1 text-xs leading-5 text-app-subtle">{PRIV_SHORT}</p>
              </div>
            </div>

            <label className="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-xl border border-app-border bg-app-surface px-3.5 py-3 text-xs text-app-muted transition hover:border-gold-400/50">
              <input
                type="checkbox"
                checked={terms}
                onChange={(e) => setTerms(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-gold-400"
              />
              <span className="leading-5">
                Saya menyetujui Ketentuan Layanan dan Kebijakan Privasi AIDIL STORE.
              </span>
            </label>

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-danger-500/30 bg-danger-500/10 px-4 py-3 text-sm font-medium text-danger-600 dark:text-danger-400"
              >
                {error}
              </div>
            )}

            <Button
              type="submit"
              loading={loading}
              disabled={!emailVerified || loading}
              className="min-h-[44px] w-full"
            >
              Daftar
            </Button>
          </form>

          <div className="mt-6 border-t border-app-border pt-5 text-center">
            <p className="text-sm text-app-muted">
              Sudah punya akun?{" "}
              <Link href="/login" className="font-bold text-app-kicker hover:underline">
                Masuk di sini
              </Link>
            </p>
          </div>
        </div>

        <aside className="app-hero order-1 hidden flex-col justify-between p-8 md:order-2 md:flex">
          <div>
            <div className="flex items-center gap-3">
              <Image
                src="/aidil-logo.png"
                alt="AIDIL STORE"
                width={48}
                height={48}
                className="h-12 w-12 rounded-xl object-cover shadow-sm"
              />
              <div>
                <p className="text-sm font-black tracking-wide text-[color:var(--hero-text)]">
                  AIDIL STORE
                </p>
                <p className="text-xs font-medium text-[color:var(--hero-text-muted)]">
                  Solusi Digital &amp; PPOB
                </p>
              </div>
            </div>

            <p className="mt-8 text-xs font-bold uppercase tracking-widest text-[color:var(--hero-accent)]">
              Mulai Sekarang
            </p>
            <h2 className="mt-2 text-3xl font-black leading-tight tracking-tight text-[color:var(--hero-text)]">
              Buat akun dan nikmati transaksi otomatis.
            </h2>
            <p className="mt-3 text-sm leading-6 text-[color:var(--hero-text-muted)]">
              Satu akun untuk pulsa, paket data, tagihan PPOB, produk digital, dan saldo wallet.
            </p>
          </div>

          <div className="mt-8 rounded-2xl border border-[color:var(--hero-chip-border)] bg-[color:var(--hero-chip-bg)] p-5">
            <p className="inline-flex items-center gap-2 text-sm font-bold text-[color:var(--hero-accent)]">
              <Icon name="book" size={16} /> Langkah Pendaftaran
            </p>
            <ol className="mt-3 space-y-3 text-xs leading-5 text-[color:var(--hero-text-muted)]">
              <li className="flex items-start gap-2.5">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[color:var(--hero-chip-border)] text-[11px] font-bold text-[color:var(--hero-text)]">
                  1
                </span>
                <span>Isi nama lengkap dan alamat email aktif Anda.</span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[color:var(--hero-chip-border)] text-[11px] font-bold text-[color:var(--hero-text)]">
                  2
                </span>
                <span>Kirim dan masukkan kode OTP 6 digit dari email.</span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[color:var(--hero-chip-border)] text-[11px] font-bold text-[color:var(--hero-text)]">
                  3
                </span>
                <span>Lengkapi nomor WhatsApp, password, lalu selesaikan pendaftaran.</span>
              </li>
            </ol>
          </div>
        </aside>
      </div>

      {activeModal && (
        <InfoModal
          title={activeModal === "terms" ? "Ketentuan Layanan" : "Kebijakan Privasi"}
          content={activeModal === "terms" ? TERMS_FULL : PRIV_FULL}
          onClose={() => setActiveModal(null)}
        />
      )}
    </div>
  );
}

export default function RegisterPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto w-full max-w-4xl">
          <LoadingSkeleton rows={6} />
        </div>
      }
    >
      <RegisterForm />
    </Suspense>
  );
}