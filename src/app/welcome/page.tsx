"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import RatingBadgeLive from "@/components/RatingBadgeLive";
import Icon from "@/components/icons/Icon";

export default function Welcome() {
  const [banners, setBanners] = useState<any[]>([]);
  const [index, setIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const touchStartX = useRef<number | null>(null);

  useEffect(() => {
    createClient()
      .from("home_banners")
      .select("id,title,description,file_url,file_type,href,sort_order")
      .eq("is_active", true)
      .order("sort_order")
      .then(({ data }) => {
        setBanners(data || []);
        setLoading(false);
      });
  }, []);

  function markSeen() {
    document.cookie = `aidil_onboarding_seen=1; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
  }

  function goNext() {
    markSeen();
  }

  function next() {
    if (!banners.length) return;
    setIndex((v) => (v + 1) % banners.length);
  }

  function prev() {
    if (!banners.length) return;
    setIndex((v) => (v - 1 + banners.length) % banners.length);
  }

  function handleTouchStart(e: React.TouchEvent) {
    touchStartX.current = e.touches[0]?.clientX ?? null;
  }

  function handleTouchEnd(e: React.TouchEvent) {
    if (touchStartX.current == null) return;
    const endX = e.changedTouches[0]?.clientX ?? touchStartX.current;
    const delta = endX - touchStartX.current;
    touchStartX.current = null;
    if (Math.abs(delta) < 45) return;
    if (delta < 0) next(); else prev();
  }

  const banner = banners[index];

  return (
    <div className="customer-shell">
      <div className="mx-auto w-full max-w-5xl animate-page-in space-y-5">
        <section
          className="app-hero overflow-hidden rounded-3xl shadow-xl"
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
        >
          <div className="relative min-h-[460px] sm:min-h-[540px]">
            {banner?.file_url ? (
              <>
                {banner.file_type === "pdf" ? (
                  <iframe title={banner.title} src={banner.file_url} className="absolute inset-0 h-full w-full opacity-40" />
                ) : (
                  <Image src={banner.file_url} alt={banner.title} fill sizes="100vw" className="object-cover opacity-55" />
                )}
                <div className="absolute inset-0 bg-gradient-to-t from-zinc-950 via-zinc-950/65 to-zinc-950/20" />
              </>
            ) : null}

            <div className="relative z-10 flex min-h-[460px] flex-col justify-end p-6 sm:min-h-[540px] sm:p-10">
              <Image
                src="/aidil-logo.png"
                alt="AIDIL STORE"
                width={56}
                height={56}
                priority
                className="h-14 w-14 rounded-2xl bg-white object-cover p-1 shadow-lg"
              />
              <p className="mt-5 text-xs font-black uppercase tracking-[.22em] text-[color:var(--hero-accent)]">
                SELAMAT DATANG DI AIDIL STORE
              </p>
              <h1 className="mt-2 max-w-2xl text-2xl font-black leading-tight text-[color:var(--hero-text)] sm:text-4xl">
                Semua kebutuhan digital dalam satu tempat.
              </h1>
              <p className="mt-3 max-w-2xl text-sm leading-6 text-[color:var(--hero-text-muted)]">
                Nikmati layanan PPOB, produk digital, Top Up saldo otomatis, pembayaran, transaksi, dan berbagai fitur lainnya dalam satu akun AIDIL STORE.
              </p>

              {banner && (
                <div className="mt-5 max-w-2xl rounded-2xl border border-[color:var(--hero-chip-border)] bg-[color:var(--hero-chip-bg)] p-4 backdrop-blur-sm">
                  <p className="font-black text-[color:var(--hero-accent)]">{banner.title}</p>
                  {banner.description && (
                    <p className="mt-1 text-sm leading-6 text-[color:var(--hero-text-muted)]">{banner.description}</p>
                  )}
                </div>
              )}

              <div className="mt-6 flex flex-col gap-2.5 sm:flex-row sm:flex-wrap">
                <Link
                  onClick={goNext}
                  href="/register"
                  className="btn-gold inline-flex min-h-[44px] items-center justify-center rounded-xl px-5 py-3 text-sm font-black transition"
                >
                  Lanjutkan · Daftar
                </Link>
                <Link
                  onClick={goNext}
                  href="/login"
                  className="btn-gold-metal inline-flex min-h-[44px] items-center justify-center rounded-xl px-5 py-3 text-sm font-black transition"
                >
                  Lanjutkan · Login
                </Link>
                <Link
                  onClick={goNext}
                  href="/login"
                  className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[color:var(--hero-chip-border)] bg-[color:var(--hero-chip-bg)] px-5 py-3 text-sm font-bold text-[color:var(--hero-text)] transition hover:brightness-110"
                >
                  Skip
                </Link>
              </div>

              {banners.length > 1 && (
                <div className="mt-6 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={prev}
                    aria-label="Banner sebelumnya"
                    className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-[color:var(--hero-chip-border)] bg-[color:var(--hero-chip-bg)] text-[color:var(--hero-text)] transition hover:brightness-110"
                  >
                    <Icon name="arrow_left" size={16} />
                  </button>
                  {banners.map((x, i) => (
                    <button
                      type="button"
                      key={x.id}
                      aria-label={`Slide ${i + 1}`}
                      onClick={() => setIndex(i)}
                      className={`h-2 rounded-full transition ${
                        i === index
                          ? "w-9 bg-[color:var(--hero-accent)]"
                          : "w-2 bg-[color:var(--hero-divider)]"
                      }`}
                    />
                  ))}
                  <button
                    type="button"
                    onClick={next}
                    aria-label="Banner berikutnya"
                    className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-[color:var(--hero-chip-border)] bg-[color:var(--hero-chip-bg)] text-[color:var(--hero-text)] transition hover:brightness-110"
                  >
                    <Icon name="arrow_right" size={16} />
                  </button>
                </div>
              )}

              {loading && (
                <div className="mt-4 flex items-center gap-2 text-xs text-[color:var(--hero-text-muted)]" aria-busy="true">
                  <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
                  Memuat promosi...
                </div>
              )}
            </div>
          </div>
        </section>

        <div className="flex justify-center">
          <RatingBadgeLive />
        </div>

        <p className="text-center text-xs text-app-subtle">
          Geser banner di HP atau gunakan tombol panah. Konten promosi dapat dikelola admin.
        </p>
      </div>
    </div>
  );
}