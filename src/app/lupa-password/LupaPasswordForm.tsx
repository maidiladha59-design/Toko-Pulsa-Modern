"use client";

import Image from "next/image";
import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { useToast } from "@/components/ToastProvider";
import Icon from "@/components/icons/Icon";
import Button from "@/components/ui/Button";
import Input from "@/components/ui/Input";
import {
  friendlyPasswordResetError,
  isEmailEnumerationError,
  startResetCooldown,
} from "@/lib/password-reset";

const SENT_MESSAGE =
  "Kode verifikasi 6 digit sudah dikirim ke email Anda, masukkan kode di bawah ini.";

export default function LupaPasswordForm() {
  const supabase = createClient();
  const router = useRouter();
  const toast = useToast();
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (loading) return;

    const cleanEmail = email.trim();
    setLoading(true);
    setError(null);

    try {
      // Tanpa redirectTo, Supabase mengirim kode OTP dari template email,
      // bukan link yang langsung membuka halaman reset.
      const { error: resetError } =
        await supabase.auth.resetPasswordForEmail(cleanEmail);

      if (resetError && !isEmailEnumerationError(resetError.message)) {
        const message = friendlyPasswordResetError(resetError.message);
        setError(message);
        toast.show(message, "error");
        return;
      }

      startResetCooldown(cleanEmail);
      toast.show(SENT_MESSAGE, "success");
      router.push(
        `/verifikasi-kode-reset?email=${encodeURIComponent(cleanEmail)}`
      );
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
            Lupa password?
          </h1>
          <p className="mt-2 text-sm leading-6 text-[color:var(--hero-text-muted)]">
            Masukkan email akun Anda. Kami akan mengirim kode verifikasi 6 digit
            untuk membuat password baru.
          </p>
        </div>

        <div className="p-6 sm:p-8">
          <form onSubmit={handleSubmit} className="space-y-4">
            <Input
              label="Email"
              type="email"
              required
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (error) setError(null);
              }}
              autoComplete="email"
              placeholder="nama@email.com"
              hint="Gunakan email yang Anda pakai untuk masuk."
            />

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-danger-500/30 bg-danger-500/10 px-4 py-3 text-sm font-medium text-danger-600 dark:text-danger-400"
              >
                {error}
              </div>
            )}

            <Button type="submit" loading={loading} className="min-h-[44px] w-full">
              Kirim Kode Verifikasi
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
        </div>
      </div>
    </div>
  );
}