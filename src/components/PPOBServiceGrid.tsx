"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import EmptyState from "@/components/ui/EmptyState";
import Button from "@/components/ui/Button";
import Icon from "@/components/icons/Icon";
import ProductImage from "@/components/ProductImage";

type Service = {
  id: string;
  product_id: string;
  provider_sku: string;
  service_kind: "prepaid" | "postpaid";
  category: string;
  brand: string | null;
  product: { id: string; name: string; slug: string; price: number; thumbnail_url: string | null } | null;
};

const CATEGORY_ICON: Record<string, string> = {
  "top-up-game": "game",
  "e-wallet": "card",
  pln: "bolt",
  pulsa: "pulsa",
  "paket-data": "data",
  voucher: "voucher",
  streaming: "streaming",
  tv: "tv",
};

function brandIcon(brand: string, category: string) {
  const b = brand.toLowerCase();
  if (b.includes("free fire")) return "flame";
  if (b.includes("mobile legend") || b === "ml") return "game";
  if (b.includes("genshin")) return "sparkle";
  if (b.includes("pubg")) return "target";
  if (
    ["pulsa", "paket-data", "sms-telpon", "masa-aktif", "aktivasi-perdana", "xl-axis-cuanku", "indosat-only4u", "telkomsel-omni", "tri-cuanmax", "byu"].includes(category)
  ) {
    return "sim_card";
  }
  return CATEGORY_ICON[category] || "box";
}

function groupByBrand(services: Service[]) {
  const groups = new Map<string, Service[]>();
  for (const service of services) {
    const key = (service.brand || "Lainnya").trim() || "Lainnya";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(service);
  }
  return Array.from(groups.entries()).sort((a, b) => a[0].localeCompare(b[0], "id"));
}

function firstNumber(name: string): number {
  const match = name.replace(/[.,](?=\d{3}\b)/g, "").match(/(\d+(?:[.,]\d+)?)/);
  if (!match) return Number.POSITIVE_INFINITY;
  return parseFloat(match[1].replace(",", "."));
}

type SortMode = "default" | "price-asc" | "price-desc" | "size-asc" | "size-desc";

export default function PPOBServiceGrid({ services, category }: { services: Service[]; category: string }) {
  const [query, setQuery] = useState("");
  const [selectedBrand, setSelectedBrand] = useState<string>("ALL");
  const [sort, setSort] = useState<SortMode>("default");
  const [logoMap, setLogoMap] = useState<Record<string, string>>({});
  const [categoryImage, setCategoryImage] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const supabase = createClient();
        const [{ data }, { data: categoryData }] = await Promise.all([
          supabase.from("brand_media").select("brand_key,logo_url"),
          supabase.from("category_media").select("category_key,icon_url").eq("category_key", category).maybeSingle(),
        ]);
        if (!mounted) return;
        if (data) {
          const map: Record<string, string> = {};
          for (const row of data) if (row.logo_url) map[row.brand_key] = row.logo_url;
          setLogoMap(map);
        }
        setCategoryImage(categoryData?.icon_url || null);
      } catch {
        // Fallback ikon bawaan
      }
    })();
    return () => { mounted = false; };
  }, [category]);

  const showSizeSort = category === "paket-data" || category === "top-up-game" || category === "sms-telpon";

  const brandChips = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of services) {
      const key = (s.brand || "Lainnya").trim() || "Lainnya";
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0], "id"));
  }, [services]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = services.filter((s) => {
      const brandName = (s.brand || "Lainnya").trim() || "Lainnya";
      if (selectedBrand !== "ALL" && brandName !== selectedBrand) return false;
      if (!q) return true;
      return (s.product?.name || "").toLowerCase().includes(q) || brandName.toLowerCase().includes(q);
    });
    if (sort === "price-asc") list = [...list].sort((a, b) => (a.product?.price ?? 0) - (b.product?.price ?? 0));
    else if (sort === "price-desc") list = [...list].sort((a, b) => (b.product?.price ?? 0) - (a.product?.price ?? 0));
    else if (sort === "size-asc") list = [...list].sort((a, b) => firstNumber(a.product?.name || "") - firstNumber(b.product?.name || ""));
    else if (sort === "size-desc") list = [...list].sort((a, b) => firstNumber(b.product?.name || "") - firstNumber(a.product?.name || ""));
    return list;
  }, [services, query, selectedBrand, sort]);

  if (!services.length) {
    return (
      <EmptyState
        icon="signal"
        title="Layanan belum tersedia"
        description="Admin perlu melakukan sinkronisasi SKU PPOB dan mengaktifkan produk terlebih dahulu."
        action={
          <Link href="/" className="btn-gold inline-flex min-h-[44px] items-center rounded-xl px-4 py-2.5 text-sm font-black transition">
            Kembali ke Beranda
          </Link>
        }
      />
    );
  }

  const fallbackIcon = CATEGORY_ICON[category] || "box";
  const grouped = groupByBrand(filtered);

  return (
    <div className="space-y-4">
      <div className="space-y-3 rounded-2xl border border-app-border bg-app-surface p-3 shadow-sm">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <span className="pointer-events-none absolute left-3 top-1/2 flex -translate-y-1/2 text-app-subtle">
              <Icon name="search" size={16} />
            </span>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Cari produk atau nominal..."
              aria-label="Cari produk"
              className="min-h-[44px] w-full rounded-xl border border-app-border bg-app-inset py-2.5 pl-9 pr-10 text-sm text-app-text outline-none transition placeholder:text-app-subtle focus:border-gold-400 focus:ring-4 focus:ring-gold-400/20"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Hapus pencarian"
                className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-app-subtle hover:bg-app-surface hover:text-app-text"
              >
                <Icon name="close" size={14} />
              </button>
            )}
          </div>
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as SortMode)}
            aria-label="Urutkan produk"
            className="min-h-[44px] rounded-xl border border-app-border bg-app-inset px-3 py-2.5 text-sm font-bold text-app-text outline-none transition focus:border-gold-400 focus:ring-4 focus:ring-gold-400/20"
          >
            <option value="default">Urutkan: Default</option>
            <option value="price-asc">Harga: Termurah</option>
            <option value="price-desc">Harga: Termahal</option>
            {showSizeSort && <option value="size-asc">Kuota/Nominal: Kecil ke Besar</option>}
            {showSizeSort && <option value="size-desc">Kuota/Nominal: Besar ke Kecil</option>}
          </select>
        </div>

        {brandChips.length > 1 && (
          <div
            role="tablist"
            aria-label="Filter operator atau brand"
            className="flex gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            <button
              type="button"
              role="tab"
              aria-selected={selectedBrand === "ALL"}
              onClick={() => setSelectedBrand("ALL")}
              className={`h-8 shrink-0 rounded-full px-3 text-xs font-bold transition ${
                selectedBrand === "ALL"
                  ? "bg-gold-400 text-app-on-primary"
                  : "border border-app-border bg-app-inset/60 text-app-muted hover:text-app-text"
              }`}
            >
              Semua ({services.length})
            </button>
            {brandChips.map(([brand, count]) => (
              <button
                key={brand}
                type="button"
                role="tab"
                aria-selected={selectedBrand === brand}
                onClick={() => setSelectedBrand(brand)}
                className={`h-8 shrink-0 rounded-full px-3 text-xs font-bold transition ${
                  selectedBrand === brand
                    ? "bg-gold-400 text-app-on-primary"
                    : "border border-app-border bg-app-inset/60 text-app-muted hover:text-app-text"
                }`}
              >
                {brand} ({count})
              </button>
            ))}
          </div>
        )}
      </div>

      {grouped.length === 0 && (
        <EmptyState
          icon="search"
          title="Tidak ada produk yang cocok"
          description="Coba kata kunci lain, pilih semua brand, atau ubah urutan."
          action={
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setQuery("");
                setSelectedBrand("ALL");
              }}
            >
              Reset Filter
            </Button>
          }
        />
      )}

      {grouped.map(([brand, items]) => (
        <section key={brand} className="overflow-hidden rounded-3xl border border-app-border bg-app-surface shadow-sm">
          <div className="flex items-center gap-3 border-b border-app-border bg-app-inset px-4 py-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-app-border bg-app-surface text-app-kicker">
              {logoMap[brand.trim().toLowerCase()] ? (
                <ProductImage
                  src={logoMap[brand.trim().toLowerCase()]}
                  alt={`Logo ${brand}`}
                  className="h-full w-full"
                  iconSize={20}
                  fallbackIcon={brandIcon(brand, category)}
                  fit="contain"
                  sizes="40px"
                />
              ) : (
                <Icon name={brandIcon(brand, category)} size={20} />
              )}
            </div>
            <div className="min-w-0">
              <h3 className="line-clamp-2 break-words text-sm font-black leading-tight text-app-text">{brand}</h3>
              <p className="text-xs font-bold text-app-subtle">{items.length} produk</p>
            </div>
          </div>

          <div className="grid divide-y divide-app-border md:grid-cols-2 md:gap-px md:divide-y-0 md:bg-app-border">
            {items.map((service) => {
              const p = service.product;
              if (!p) return null;
              const brandLogo = logoMap[(service.brand || "").trim().toLowerCase()] || null;
              const rowImage = p.thumbnail_url || brandLogo || categoryImage;
              return (
                <Link
                  key={service.id}
                  href={`/checkout?product=${encodeURIComponent(p.id)}&qty=1`}
                  className="group flex min-h-[68px] items-center gap-3 bg-app-surface px-4 py-3.5 transition hover:bg-app-inset active:bg-app-accent-soft"
                >
                  <ProductImage
                    src={rowImage}
                    alt={p.name}
                    className="h-11 w-11 shrink-0 rounded-xl border border-app-border text-lg"
                    iconSize={22}
                    fallbackIcon={fallbackIcon}
                    sizes="44px"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 break-words text-sm font-bold text-app-text">{p.name}</p>
                    <p className="mt-0.5 text-[11px] font-bold uppercase tracking-wide text-app-subtle">
                      {service.service_kind === "postpaid" ? "Pascabayar" : "Prabayar"}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="text-sm font-black tabular-nums text-app-kicker">
                      {new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(p.price)}
                    </span>
                    <span className="text-app-kicker transition group-hover:translate-x-0.5">
                      <Icon name="chevron_right" size={16} />
                    </span>
                  </div>
                </Link>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}