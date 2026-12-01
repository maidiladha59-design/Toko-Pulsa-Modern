import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { formatRupiah } from "@/lib/utils";
import { Card } from "@/components/ui/Card";
import Badge from "@/components/ui/Badge";
import EmptyState from "@/components/ui/EmptyState";
import Icon from "@/components/icons/Icon";

const CATEGORY_LABELS: Record<string, string> = {
  pulsa: "Pulsa",
  "paket-data": "Paket Data",
  "top-up-game": "Games",
  voucher: "Voucher",
  pln: "PLN",
  "e-wallet": "E-Wallet",
  "sms-telpon": "SMS & Telpon",
  "masa-aktif": "Masa Aktif",
  "aktivasi-voucher": "Aktivasi Voucher",
  "aktivasi-perdana": "Aktivasi Perdana",
  bundling: "Bundling",
  streaming: "Streaming",
  tv: "TV",
  gas: "Gas",
  "media-sosial": "Media Sosial",
  hotel: "Hotel",
};

export default async function PricesPage() {
  const supabase = createClient();
  const PAGE_SIZE = 1000;
  const rows: any[] = [];

  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data } = await supabase
      .from("ppob_services")
      .select("id, product_id, provider_sku, service_kind, category, brand, products(id, name, price)")
      .eq("provider_active", true)
      .order("category", { ascending: true })
      .order("brand", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    const pageRows = data || [];
    rows.push(...pageRows);
    if (pageRows.length < PAGE_SIZE) break;
  }

  const grouped = new Map<string, any[]>();
  for (const row of rows) {
    if (!row.products) continue;
    const cat = String(row.category || "lainnya");
    if (!grouped.has(cat)) grouped.set(cat, []);
    grouped.get(cat)!.push(row);
  }

  const categories = Array.from(grouped.entries()).sort((a, b) => a[0].localeCompare(b[0], "id"));

  return (
    <div className="customer-shell">
      <div className="mx-auto w-full max-w-5xl animate-page-in space-y-5">
        <section className="app-hero rounded-3xl p-6 sm:p-8">
          <p className="text-xs font-black uppercase tracking-widest text-[color:var(--hero-accent)]">Katalog Harga</p>
          <h1 className="mt-1 text-2xl font-black sm:text-3xl">Daftar Harga</h1>
          <p className="mt-2 max-w-2xl text-sm text-[color:var(--hero-text-muted)]">
            Harga mengikuti katalog aktif AIDIL STORE dan dapat berubah sewaktu-waktu sesuai pembaruan provider.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Link
              href="/layanan"
              className="btn-gold inline-flex min-h-[44px] items-center gap-1.5 rounded-xl px-4 text-sm font-black"
            >
              <Icon name="grid" size={16} /> Semua Layanan
            </Link>
          </div>
        </section>

        {categories.length === 0 ? (
          <EmptyState
            icon="tag"
            title="Daftar harga belum tersedia"
            description="Produk PPOB aktif akan tampil di sini setelah sinkronisasi dilakukan."
            action={
              <Link href="/" className="btn-gold inline-flex min-h-[44px] items-center rounded-xl px-4 text-sm font-black">
                Kembali ke Beranda
              </Link>
            }
          />
        ) : (
          <div className="space-y-4">
            {categories.map(([category, items]) => (
              <Card key={category} className="p-0 overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-app-border bg-app-inset px-5 py-3.5">
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-black text-app-text">
                      {CATEGORY_LABELS[category] || category.replaceAll("-", " ").toUpperCase()}
                    </h2>
                    <Badge tone="neutral">{items.length} produk</Badge>
                  </div>
                  <Link
                    href={`/ppob/${category}`}
                    className="inline-flex items-center gap-1 text-xs font-black text-app-kicker hover:underline"
                  >
                    Buka kategori <Icon name="chevron_right" size={14} />
                  </Link>
                </div>

                <div className="divide-y divide-app-border">
                  {items.slice(0, 25).map((item: any) => (
                    <Link
                      key={item.id}
                      href={`/checkout?product=${encodeURIComponent(item.products.id)}&qty=1`}
                      className="flex items-center justify-between gap-3 px-5 py-3 text-sm transition hover:bg-app-inset"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-bold text-app-text">{item.products.name}</p>
                        <p className="mt-0.5 text-xs text-app-subtle">
                          {item.brand || "Umum"} · {item.service_kind === "postpaid" ? "Pascabayar" : "Prabayar"}
                        </p>
                      </div>
                      <span className="shrink-0 font-black tabular-nums text-app-kicker">
                        {formatRupiah(item.products.price)}
                      </span>
                    </Link>
                  ))}
                  {items.length > 25 && (
                    <div className="bg-app-inset/40 px-5 py-3 text-center">
                      <Link
                        href={`/ppob/${category}`}
                        className="text-xs font-black text-app-kicker hover:underline"
                      >
                        Lihat semua {items.length} produk di kategori ini →
                      </Link>
                    </div>
                  )}
                </div>
              </Card>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}