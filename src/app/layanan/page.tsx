import Link from "next/link";
import IconTile from "@/components/icons/IconTile";
import { Card } from "@/components/ui/Card";

type ServiceEntry = { icon: string; name: string; slug: string; href?: string };

const GROUPS: Array<{ title: string; items: ServiceEntry[] }> = [
  {
    title: "Isi Ulang & Komunikasi",
    items: [
      { icon: "pulsa", name: "Pulsa", slug: "pulsa" },
      { icon: "data", name: "Paket Data", slug: "paket-data" },
      { icon: "phone", name: "SMS & Telpon", slug: "sms-telpon" },
      { icon: "hourglass", name: "Masa Aktif", slug: "masa-aktif" },
      { icon: "ticket", name: "Aktivasi Voucher", slug: "aktivasi-voucher" },
      { icon: "sim_card", name: "Aktivasi Perdana", slug: "aktivasi-perdana" },
      { icon: "box", name: "Bundling", slug: "bundling" },
      { icon: "card", name: "E-Wallet", slug: "e-wallet" },
      { icon: "bolt", name: "Token PLN", slug: "pln" },
    ],
  },
  {
    title: "Paket Khusus Operator",
    items: [
      { icon: "signal", name: "Telkomsel Omni", slug: "telkomsel-omni" },
      { icon: "signal", name: "Indosat Only4u", slug: "indosat-only4u" },
      { icon: "signal", name: "XL Axis Cuanku", slug: "xl-axis-cuanku" },
      { icon: "signal", name: "Tri CuanMax", slug: "tri-cuanmax" },
      { icon: "sim_card", name: "by.U", slug: "byu" },
    ],
  },
  {
    title: "Hiburan & Produk Digital",
    items: [
      { icon: "game", name: "Top Up Game", slug: "top-up-game" },
      { icon: "voucher", name: "Voucher", slug: "voucher" },
      { icon: "streaming", name: "Streaming", slug: "streaming" },
      { icon: "tv", name: "TV", slug: "tv" },
      { icon: "megaphone", name: "Media Sosial", slug: "media-sosial" },
      { icon: "hotel", name: "Hotel", slug: "hotel" },
    ],
  },
  {
    title: "Bayar Tagihan & Transfer",
    items: [
      { icon: "bank", name: "Transfer Uang", slug: "transfer-uang", href: "/transfer-uang" },
      { icon: "bolt", name: "PLN Pascabayar", slug: "pln-pascabayar" },
      { icon: "bolt", name: "PLN Nontaglis", slug: "pln-nontaglis" },
      { icon: "hospital", name: "BPJS Kesehatan", slug: "bpjs-kesehatan" },
      { icon: "receipt", name: "BPJS TK", slug: "bpjs-ketenagakerjaan" },
      { icon: "water", name: "PDAM", slug: "pdam" },
      { icon: "data", name: "Internet", slug: "internet-pascabayar" },
      { icon: "phone", name: "HP Pascabayar", slug: "hp-pascabayar" },
      { icon: "wallet", name: "Multifinance", slug: "multifinance" },
      { icon: "gas", name: "Gas Negara", slug: "gas-negara" },
      { icon: "gas", name: "Gas", slug: "gas" },
      { icon: "tv", name: "TV Pascabayar", slug: "tv-pascabayar" },
      { icon: "building", name: "PBB", slug: "pbb" },
      { icon: "car", name: "SAMSAT", slug: "samsat" },
      { icon: "receipt", name: "Tagihan Lainnya", slug: "tagihan-lainnya" },
    ],
  },
  {
    title: "Top Up Internasional",
    items: [
      { icon: "money_send", name: "Malaysia", slug: "malaysia-topup" },
      { icon: "money_send", name: "Singapore", slug: "singapore-topup" },
      { icon: "money_send", name: "Thailand", slug: "thailand-topup" },
      { icon: "money_send", name: "Vietnam", slug: "vietnam-topup" },
      { icon: "money_send", name: "Philippines", slug: "philippines-topup" },
      { icon: "money_send", name: "China", slug: "china-topup" },
    ],
  },
];

export default function Layanan() {
  return (
    <div className="customer-shell">
      <div className="mx-auto w-full max-w-5xl animate-page-in space-y-5">
        <section className="app-hero rounded-3xl p-6 sm:p-8">
          <p className="text-xs font-black uppercase tracking-widest text-[color:var(--hero-accent)]">Katalog Lengkap</p>
          <h1 className="mt-1 text-2xl font-black sm:text-3xl">Semua Layanan</h1>
          <p className="mt-2 max-w-2xl text-sm text-[color:var(--hero-text-muted)]">
            Layanan digital, pulsa, paket data, voucher, dan tagihan dalam satu tempat.
          </p>
        </section>

        {GROUPS.map((group) => (
          <Card key={group.title} className="space-y-4">
            <h2 className="text-base font-black text-app-text">{group.title}</h2>
            <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-6">
              {group.items.map((item) => (
                <Link
                  key={item.slug}
                  href={item.href || `/ppob/${item.slug}`}
                  className="group flex min-h-[104px] flex-col items-center justify-start rounded-2xl border border-app-border bg-app-inset/60 p-3 text-center transition hover:border-gold-400/60 hover:bg-app-surface active:scale-95"
                >
                  <IconTile name={item.icon} size={46} iconSize={23} className="mx-auto transition group-hover:border-gold-400/50" />
                  <span className="mt-2 block break-words text-xs font-bold leading-4 text-app-text sm:text-[13px]">
                    {item.name}
                  </span>
                </Link>
              ))}
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}