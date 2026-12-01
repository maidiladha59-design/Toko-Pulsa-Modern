"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { useToast } from "@/components/ToastProvider";
import Button from "@/components/ui/Button";
import Icon from "@/components/icons/Icon";
import { friendlyPasswordResetError } from "@/lib/password-reset";

type Status = "checking" | "ready" | "invalid";

const INVALID_SESSION_MESSAGE =
  "Sesi verifikasi tidak ditemukan atau sudah berakhir. Silakan minta kode verifikasi baru.";

function EyeIcon({ visible }: { visible: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-5 w-5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      aria-hidden
    >
      {visible ? (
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
  );
}

export default function ResetPasswordForm() {
  const supabase = createClient();
  const router = useRouter();
  const toast = useToast();

  const [status, setStatus] = useState<Status>("checking");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Session dibuat oleh supabase.auth.verifyOtp({ type: "recovery" }) di
  // halaman verifikasi kode. Tidak ada token yang dibaca dari URL.
  useEffect(() => {
    let active = true;

    void supabase.auth.getSession().then(({ data, error: sessionError }) => {
      if (!active) return;
      setStatus(!sessionError && data.session ? "ready" : "invalid");
    });

    return () => {
      active = false;
    };
  }, [supabase]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (loading) return;

    setError(null);

    if (password.length < 8) {
      const message = "Password baru minimal 8 karakter.";
      setError(message);
      toast.show(message, "error");
      return;
    }

    if (password !== confirm) {
      const message = "Konfirmasi password tidak sama.";
      setError(message);
      toast.show(message, "error");
      return;
    }

    setLoading(true);

    try {
      const { error: updateError } = await supabase.auth.updateUser({
        password,
      });

      if (updateError) {
        const message = friendlyPasswordResetError(updateError.message);
        setError(message);
        toast.show(message, "error");
        return;
      }

      // Sesi recovery tidak dipakai untuk langsung masuk; akhiri sesi lalu
      // arahkan user ke Login dengan pesan sukses.
      await supabase.auth.signOut().catch(() => {});
      router.replace("/login?reset=success");
    } catch {
      const message = friendlyPasswordResetError("network");
      setError(message);
      toast.show(message, "error");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-md animate-page-in pb-6">
      <div className="overflow-hidden rounded-3xl border border-app-border bg-app-surface shadow-sm">
        <div className="app-hero p-6 sm:p-8">
          <Image
            src="/aidil-logo.png"
            alt="AIDIL STORE"
            width={48}
            height={48}
            priority
            className="h-12 w-12 rounded-xl object-cover shadow-sm"
          />
          <p className="mt-5 text-xs font-bold uppercase tracking-widest text-[color:var(--hero-accent)]">
            AIDIL STORE
          </p>
          <h1 className="mt-1.5 text-2xl font-black tracking-tight text-[color:var(--hero-text)]">
            Buat password baru
          </h1>
          <p className="mt-2 text-sm leading-6 text-[color:var(--hero-text-muted)]">
            Gunakan password yang kuat dan tidak dibagikan kepada siapa pun.
          </p>
        </div>

        <div className="p-6 sm:p-8">
          {status === "checking" && (
            <div className="py-8 text-center" role="status" aria-live="polite">
              <span className="mx-auto block h-8 w-8 animate-spin rounded-full border-2 border-app-border border-t-gold-400" />
              <p className="mt-4 text-sm font-bold text-app-text">
                Memeriksa sesi verifikasi...
              </p>
              <p className="mt-1 text-xs text-app-subtle">Mohon tunggu sebentar.</p>
            </div>
          )}

          {status === "invalid" && (
            <div className="text-center" role="alert">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-app-inset text-app-kicker">
                <Icon name="warning" size={24} />
              </div>
              <h2 className="mt-4 text-lg font-black text-app-text">
                Sesi tidak valid
              </h2>
              <p className="mt-2 text-sm leading-6 text-app-muted">
                {INVALID_SESSION_MESSAGE}
              </p>
              <Link
                href="/lupa-password"
                className="btn-gold mt-5 inline-flex min-h-[44px] w-full items-center justify-center rounded-xl px-5 py-2.5 text-sm font-bold transition"
              >
                Minta Kode Baru
              </Link>
              <div className="mt-4 border-t border-app-border pt-4">
                <Link
                  href="/login"
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 text-sm font-bold text-app-kicker hover:underline"
                >
                  <Icon name="arrow_left" size={16} /> Kembali ke Masuk
                </Link>
              </div>
            </div>
          )}

          {status === "ready" && (
            <>
              <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                  <label htmlFor="reset-password-new" className="mb-2 block text-sm font-bold text-app-text">
                    Password baru
                  </label>
                  <div className="relative">
                    <input
                      id="reset-password-new"
                      type={showPassword ? "text" : "password"}
                      required
                      minLength={8}
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (error) setError(null);
                      }}
                      autoComplete="new-password"
                      placeholder="Minimal 8 karakter"
                      className="w-full rounded-xl border border-app-border bg-app-surface px-4 py-3 pr-12 text-sm text-app-text outline-none transition placeholder:text-app-subtle focus:border-gold-400 focus:ring-4 focus:ring-gold-400/20"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? "Sembunyikan password" : "Lihat password"}
                      aria-pressed={showPassword}
                      className="absolute right-1.5 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-lg text-app-muted transition hover:bg-app-inset hover:text-app-text"
                    >
                      <EyeIcon visible={showPassword} />
                    </button>
                  </div>
                  <p className="mt-1.5 text-xs text-app-subtle">Minimal 8 karakter.</p>
                </div>

                <div>
                  <label htmlFor="reset-password-confirm" className="mb-2 block text-sm font-bold text-app-text">
                    Konfirmasi password baru
                  </label>
                  <div className="relative">
                    <input
                      id="reset-password-confirm"
                      type={showConfirm ? "text" : "password"}
                      required
                      minLength={8}
                      value={confirm}
                      onChange={(e) => {
                        setConfirm(e.target.value);
                        if (error) setError(null);
                      }}
                      autoComplete="new-password"
                      placeholder="Ulangi password baru"
                      className="w-full rounded-xl border border-app-border bg-app-surface px-4 py-3 pr-12 text-sm text-app-text outline-none transition placeholder:text-app-subtle focus:border-gold-400 focus:ring-4 focus:ring-gold-400/20"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirm((v) => !v)}
                      aria-label={showConfirm ? "Sembunyikan konfirmasi password" : "Lihat konfirmasi password"}
                      aria-pressed={showConfirm}
                      className="absolute right-1.5 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-lg text-app-muted transition hover:bg-app-inset hover:text-app-text"
                    >
                      <EyeIcon visible={showConfirm} />
                    </button>
                  </div>
                </div>

                {error && (
                  <div
                    role="alert"
                    className="rounded-xl border border-danger-500/30 bg-danger-500/10 px-4 py-3 text-sm font-medium text-danger-600 dark:text-danger-400"
                  >
                    {error}
                  </div>
                )}

                <Button type="submit" loading={loading} className="min-h-[44px] w-full">
                  Simpan Password Baru
                </Button>
              </form>

              <div className="mt-6 border-t border-app-border pt-4 text-center">
                <Link
                  href="/login"
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 text-sm font-bold text-app-kicker hover:underline"
                >
                  <Icon name="arrow_left" size={16} /> Kembali ke Masuk
                </Link>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}