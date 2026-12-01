"use client";

import Image from "next/image";
import Link from "next/link";
import { useState } from "react";
import IconTile from "@/components/icons/IconTile";
import { SERVICE_TABS, type HomeServiceItem, type ServiceTabKey } from "@/config/service-categories";

type MediaItem = { category_key: string; icon_url: string | null };
type TabKey = "semua" | ServiceTabKey;

export default function HomeServiceMenu({ items, media }: { items: HomeServiceItem[]; media: MediaItem[] }) {
  const [active, setActive] = useState<TabKey>("semua");

  if (items.length === 0) return null;

  const presentTabs = new Set<ServiceTabKey>(items.map((item) => item.tab));
  const tabs: { key: TabKey; label: string }[] = [
    { key: "semua", label: "Semua" },
    ...SERVICE_TABS.filter((tab) => presentTabs.has(tab.key)),
  ];
  const effectiveActive: TabKey = tabs.some((tab) => tab.key === active) ? active : "semua";
  const visible = effectiveActive === "semua" ? items : items.filter((item) => item.tab === effectiveActive);

  return (
    <section
      id="layanan"
      className="scroll-mt-24 rounded-3xl border border-app-border bg-app-surface p-4 shadow-sm sm:p-5"
    >
      <div className="flex items-center justify-between gap-3 border-b border-app-border pb-3">
        <div>
          <p className="text-[10px] font-black uppercase tracking-widest text-app-kicker">Katalog PPOB</p>
          <h2 className="mt-0.5 text-lg font-black text-app-text">Layanan</h2>
        </div>
        <Link
          href="/layanan"
          className="inline-flex min-h-[36px] items-center rounded-xl px-2.5 text-[13px] font-bold text-app-kicker transition hover:bg-app-accent-soft"
        >
          Lihat semua
        </Link>
      </div>

      <div
        role="tablist"
        aria-label="Kategori layanan"
        className="mt-3 flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tabs.map((tab) => {
          const isActive = tab.key === effectiveActive;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActive(tab.key)}
              className={`h-9 shrink-0 rounded-full px-3 text-xs transition sm:text-[13px] ${
                isActive
                  ? "bg-gold-400 font-bold text-app-on-primary shadow-sm"
                  : "border border-app-border bg-app-inset/60 font-semibold text-app-muted hover:border-gold-400/50 hover:text-app-text"
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className="mt-4 grid grid-cols-4 gap-x-2 gap-y-3 sm:grid-cols-8">
        {visible.map((item) => {
          const iconUrl = media.find((row) => row.category_key === item.slug)?.icon_url;
          return (
            <Link
              key={item.id}
              href={`/ppob/${item.slug}`}
              className="group flex min-h-[82px] min-w-0 flex-col items-center rounded-2xl px-1 py-1.5 text-center transition hover:bg-app-inset/70 active:scale-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-400"
            >
              {iconUrl ? (
                <span className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-app-border bg-app-inset">
                  <Image src={iconUrl} alt={item.label} width={48} height={48} className="h-full w-full object-contain" />
                </span>
              ) : (
                <IconTile name={item.icon} size={48} iconSize={24} className="transition group-hover:border-gold-400/50" />
              )}
              <span className="mt-1.5 flex min-h-[2.2rem] w-full items-start justify-center break-words text-[12px] font-semibold leading-4 text-app-muted transition group-hover:text-app-text sm:text-[13px]">
                {item.label}
              </span>
            </Link>
          );
        })}
      </div>
    </section>
  );
}