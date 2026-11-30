import { NextResponse } from "next/server";
import crypto from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  DigiflazzError,
  digiflazzPriceListCacheAgeMs,
  getDigiflazzPriceListMode,
  getPostpaidPriceList,
  getPrepaidPriceList,
  isDigiflazzRateLimitError,
  readDigiflazzPriceListCache,
  type DigiflazzPriceListCache,
  type DigiflazzPriceRow,
} from "@/lib/ppob/digiflazz";
import { resolvePricingRule, type PricingRule } from "@/lib/ppob/pricing";

export const maxDuration = 300;

type ProviderRow = DigiflazzPriceRow;

const CATEGORY_NAMES: Record<string, string> = {
  pulsa: "Pulsa", "paket-data": "Paket Data", "top-up-game": "Games", voucher: "Voucher", pln: "PLN",
  "china-topup": "China TOPUP", "malaysia-topup": "Malaysia TOPUP", "philippines-topup": "Philippines TOPUP",
  "singapore-topup": "Singapore TOPUP", "thailand-topup": "Thailand TOPUP", "sms-telpon": "Paket SMS & Telpon",
  "vietnam-topup": "Vietnam Topup", streaming: "Streaming", tv: "TV", "aktivasi-voucher": "Aktivasi Voucher",
  "masa-aktif": "Masa Aktif", bundling: "Bundling", "aktivasi-perdana": "Aktivasi Perdana", gas: "Gas",
  "media-sosial": "Media Sosial", hotel: "Hotel", "e-wallet": "E-Wallet", bpjs: "BPJS", internet: "Internet",
  pdam: "PDAM", pascabayar: "HP PASCABAYAR", "tagihan-lainnya": "Tagihan Lainnya", pbb: "PBB",
  "pln-pascabayar": "PLN PASCABAYAR", "hp-pascabayar": "HP PASCABAYAR", "internet-pascabayar": "INTERNET PASCABAYAR",
  "bpjs-kesehatan": "BPJS KESEHATAN", multifinance: "MULTIFINANCE", "gas-negara": "GAS NEGARA",
  "tv-pascabayar": "TV PASCABAYAR", samsat: "SAMSAT", "bpjs-ketenagakerjaan": "BPJS KETENAGAKERJAAN",
  "pln-nontaglis": "PLN NONTAGLIS", "telkomsel-omni": "Telkomsel Omni", "indosat-only4u": "Indosat Only4u",
  "tri-cuanmax": "Tri CuanMax", "xl-axis-cuanku": "XL Axis Cuanku", byu: "by.U",
};

const FALLBACK_CATEGORY = "tagihan-lainnya";
const PRICE_LIST_CACHE_TTL_MS = 300_000;

type ServiceKind = "prepaid" | "postpaid";
type SkipReason =
  | "invalid_data"
  | "duplicate_sku"
  | "product_upsert_error"
  | "service_upsert_error";
const SKIP_REASONS: SkipReason[] = ["invalid_data", "duplicate_sku", "product_upsert_error", "service_upsert_error"];

const UPSERT_BATCH = 250;
const SELECT_PAGE = 1000;
const SAMPLE_LIMIT = 30;

type BrandDiagnostic = { raw: number; saved: number; active: number; inactive: number; skipped: number };
type BrandDbComparison = {
  brand: string;
  digiflazz_raw: number;
  digiflazz_active: number;
  digiflazz_inactive: number;
  skipped: number;
  db_total: number;
  db_active: number;
  db_inactive: number;
};
type SkippedProduct = {
  sku: string;
  reason: SkipReason;
  brand: string | null;
  category: string | null;
  buyer_product_status: boolean | null;
  seller_product_status: boolean | null;
  detail?: string;
};
type CommandDiagnostic = {
  cmd: ServiceKind;
  source: "provider" | "cache" | "stale_cache" | "none";
  fetched_at: string | null;
  raw_count: number;
  after_valid_count: number;
  after_duplicate_count: number;
  prepared_count: number;
  saved_count: number;
  created_count: number;
  updated_count: number;
  skipped_count: number;
  invalid_data_count: number;
  price_zero_stored_inactive: number;
  duplicate_sku_count: number;
  slug_collision_resolved: number;
  buyer_inactive_count: number;
  seller_inactive_count: number;
  both_inactive_count: number;
  fallback_category_count: number;
  brand_filter_discarded: 0;
  stale_cache?: boolean;
  brands: Record<string, BrandDiagnostic>;
  skipped_products: SkippedProduct[];
  error?: { message: string; http_status: number | null; rc: string | null; retry_after_ms: number | null };
};

type PreparedRow = {
  sku: string;
  productSlug: string;
  serviceKind: ServiceKind;
  brand: string;
  providerActive: boolean;
  rawRow: ProviderRow;
  product: Record<string, unknown>;
  service: Record<string, unknown>;
};

function slugify(value: string) {
  return value.toLowerCase().trim().replace(/[^a-z0-9\s-]/g, "").replace(/\s+/g, "-").replace(/-+/g, "-");
}

function normalizeCategory(row: ProviderRow, serviceKind: ServiceKind) {
  const catLower = String(row.category || "").toLowerCase().trim();
  const raw = `${catLower} ${row.brand || ""} ${row.product_name || ""}`.toLowerCase().trim();
  const c = slugify(row.category || "");

  const exact: Array<[RegExp, string]> = [
    [/china[ _-]*top.?up/, "china-topup"], [/malaysia[ _-]*top.?up/, "malaysia-topup"], [/philippines[ _-]*top.?up/, "philippines-topup"],
    [/singapore[ _-]*top.?up/, "singapore-topup"], [/thailand[ _-]*top.?up/, "thailand-topup"], [/vietnam[ _-]*top.?up/, "vietnam-topup"],
    [/paket\s*sms|sms.*telp|sms.*telepon|telp.*sms/, "sms-telpon"], [/aktivasi.*voucher/, "aktivasi-voucher"], [/masa.*aktif/, "masa-aktif"],
    [/\bbundling\b/, "bundling"], [/aktivasi.*perdana/, "aktivasi-perdana"], [/media\s*sosial|social\s*media/, "media-sosial"], [/\bhotel\b/, "hotel"],
    [/telkomsel.*omni|omni.*telkomsel/, "telkomsel-omni"], [/indosat.*only4u|only4u/, "indosat-only4u"], [/tri.*cuanmax|cuanmax/, "tri-cuanmax"],
    [/xl.*axis.*cuanku|axis.*cuanku|cuanku/, "xl-axis-cuanku"], [/\bby[._-]?u\b/, "byu"],
  ];
  for (const [pattern, slug] of exact) if (pattern.test(raw)) return slug;

  if (serviceKind === "postpaid") {
    if (/pln.*(nontaglis|non.?taglis)/.test(raw)) return "pln-nontaglis";
    if (/\bpln\b|listrik/.test(raw)) return "pln-pascabayar";
    if (/\bpdam\b|air minum|air daerah/.test(raw)) return "pdam";
    if (/bpjs.*kesehatan/.test(raw)) return "bpjs-kesehatan";
    if (/bpjs.*ketenagakerjaan|ketenagakerjaan/.test(raw)) return "bpjs-ketenagakerjaan";
    if (/multifinance|finance|kredit|cicilan/.test(raw)) return "multifinance";
    if (/gas.*negara|\bpgas\b|perusahaan gas/.test(raw)) return "gas-negara";
    if (/\btv\b|vision|transvision|mnc play|k-vision|nex parabola/.test(raw)) return "tv-pascabayar";
    if (/samsat|pajak kendaraan|kendaraan bermotor/.test(raw)) return "samsat";
    if (/\bpbb\b|pajak bumi|pajak daerah/.test(raw)) return "pbb";
    if (/internet|indihome|wifi|myrepublic|cbn|first media|iconnet/.test(raw)) return "internet-pascabayar";
    if (/telepon|\bhp\b|telkom|indosat|\bxl\b|\btri\b|smartfren|axis|byu/.test(raw)) return "hp-pascabayar";
    return FALLBACK_CATEGORY;
  }

  // Prioritaskan category resmi dari Digiflazz terlebih dahulu agar nama produk tidak memindahkan kategori
  if (c === "pulsa" || /\bpulsa\b/.test(catLower)) return "pulsa";
  if (c === "data" || c === "paket-data" || /\bdata\b|\binternet\b|\bkuota\b/.test(catLower)) return "paket-data";
  if (c === "games" || c === "game" || /\bgame\b|\bgames\b/.test(catLower)) return "top-up-game";
  if (c === "e-money" || c === "ewallet" || c === "e-wallet" || /e-?money|e-?wallet/.test(catLower)) return "e-wallet";
  if (c === "pln" || /\bpln\b|\blistrik\b|\btoken\b/.test(catLower)) return "pln";
  if (/voucher/.test(c) && !/aktivasi/.test(raw)) return "voucher";
  if (/streaming/.test(catLower)) return "streaming";
  if (/\btv\b/.test(catLower)) return "tv";
  if (/\bgas\b/.test(catLower)) return "gas";

  // Fallback heuristik menggunakan word boundary yang aman
  if (/streaming|netflix|spotify|\bviu\b|vidio|disney|youtube premium/.test(raw)) return "streaming";
  if (/\btv\b|k-vision|nex parabola|transvision/.test(raw)) return "tv";
  if (/\bgas\b/.test(raw)) return "gas";
  if (/\bpln\b|listrik|token/.test(raw)) return "pln";
  if (/\bgame\b|\bgames\b|mobile legends|\bmlbb\b|free fire|\bpubg\b|valorant|steam|garena|genshin/.test(raw)) return "top-up-game";
  if (/e-?money|e-?wallet|\bovo\b|\bdana\b|\bgopay\b|shopeepay|linkaja|brizzi|tapcash|mandiri e/.test(raw)) return "e-wallet";
  if (/\bdata\b|internet|kuota|axis bronet|indosat freedom|telkomsel combo|\bbyu\b|tri happy/.test(raw)) return "paket-data";
  if (/\bpulsa\b|regular|reguler|transfer pulsa/.test(raw)) return "pulsa";
  if (/china|malaysia|philippines|singapore|thailand|vietnam/.test(c)) {
    if (/china/.test(c)) return "china-topup";
    if (/malaysia/.test(c)) return "malaysia-topup";
    if (/philippines/.test(c)) return "philippines-topup";
    if (/singapore/.test(c)) return "singapore-topup";
    if (/thailand/.test(c)) return "thailand-topup";
    if (/vietnam/.test(c)) return "vietnam-topup";
  }
  return FALLBACK_CATEGORY;
}

function safeNumber(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
}

function chunk<T>(list: T[], size: number) {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function emptyDiagnostic(cmd: ServiceKind): CommandDiagnostic {
  return {
    cmd,
    source: "none",
    fetched_at: null,
    raw_count: 0,
    after_valid_count: 0,
    after_duplicate_count: 0,
    prepared_count: 0,
    saved_count: 0,
    created_count: 0,
    updated_count: 0,
    skipped_count: 0,
    invalid_data_count: 0,
    price_zero_stored_inactive: 0,
    duplicate_sku_count: 0,
    slug_collision_resolved: 0,
    buyer_inactive_count: 0,
    seller_inactive_count: 0,
    both_inactive_count: 0,
    fallback_category_count: 0,
    brand_filter_discarded: 0,
    brands: {},
    skipped_products: [],
  };
}

function brandKey(row?: ProviderRow | null) {
  return String(row?.brand || "UNKNOWN").trim().toUpperCase() || "UNKNOWN";
}

function bumpBrand(diagnostic: CommandDiagnostic, brand: string, field: keyof BrandDiagnostic) {
  const key = brand || "UNKNOWN";
  const stat = diagnostic.brands[key] || (diagnostic.brands[key] = { raw: 0, saved: 0, active: 0, inactive: 0, skipped: 0 });
  stat[field]++;
}

export async function POST(request: Request) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  if (!profile || !["ADMIN", "SUPER_ADMIN"].includes(profile.role)) return NextResponse.json({ message: "Forbidden" }, { status: 403 });

  let body: { marginPercent?: number; activate?: boolean; bypassCache?: boolean } = {};
  try { body = await request.json(); } catch {}
  const marginPercent = Math.min(100, Math.max(0, Number(body.marginPercent ?? 10)));
  const activate = body.activate !== false;
  const bypassCache = body.bypassCache === true;

  const admin = createAdminClient();
  const { data: syncLog, error: syncLogError } = await admin.from("ppob_provider_syncs").insert({ provider: "digiflazz", kind: "all", status: "RUNNING", created_by: user.id }).select("id").single();
  if (syncLogError) console.error(JSON.stringify({ event: "DIGIFLAZZ_SYNC_LOG_ERROR", message: syncLogError.message }));
  const syncId = syncLog?.id ?? null;

  let logHasV87 = true;
  if (syncId) {
    const { error: probe } = await admin.from("ppob_provider_syncs").update({ processed_count: 0 }).eq("id", syncId);
    if (probe) {
      logHasV87 = false;
      console.error(JSON.stringify({ event: "DIGIFLAZZ_SYNC_V87_UNAVAILABLE", sync_id: syncId, message: probe.message }));
    }
  }

  const skippedReasons: Record<string, number> = {};
  for (const reason of SKIP_REASONS) skippedReasons[reason] = 0;
  const skippedSamples: Record<string, string[]> = {};
  const fallbackCategories = new Set<string>();
  let fallbackCategoryCount = 0;
  const diagnostics: Record<ServiceKind, CommandDiagnostic> = {
    prepaid: emptyDiagnostic("prepaid"),
    postpaid: emptyDiagnostic("postpaid"),
  };
  const warnings: string[] = [];
  let providerCache: DigiflazzPriceListCache | null = await readDigiflazzPriceListCache(admin);
  if (providerCache?.mode !== getDigiflazzPriceListMode()) providerCache = null;

  const summary = { fetched: 0, processed: 0, created: 0, updated: 0, skipped: 0 };

  function logDiagnostic(diagnostic: CommandDiagnostic) {
    const { skipped_products, ...compact } = diagnostic;
    console.log(JSON.stringify({
      event: "DIGIFLAZZ_SYNC_DIAGNOSTIC",
      sync_id: syncId,
      ...compact,
      skipped_products_count: skipped_products.length,
    }));
  }

  function skip(diagnostic: CommandDiagnostic, reason: SkipReason, sku: string, row?: ProviderRow, detail?: string) {
    skippedReasons[reason] = (skippedReasons[reason] || 0) + 1;
    const list = skippedSamples[reason] || (skippedSamples[reason] = []);
    if (sku && list.length < SAMPLE_LIMIT && !list.includes(sku)) list.push(sku);
    const brand = brandKey(row);
    bumpBrand(diagnostic, brand, "skipped");
    const entry: SkippedProduct = {
      sku,
      reason,
      brand: row?.brand ? String(row.brand) : null,
      category: row?.category ? String(row.category) : null,
      buyer_product_status: typeof row?.buyer_product_status === "boolean" ? row.buyer_product_status : null,
      seller_product_status: typeof row?.seller_product_status === "boolean" ? row.seller_product_status : null,
      ...(detail ? { detail } : {}),
    };
    diagnostic.skipped_count++;
    if (diagnostic.skipped_products.length < 200) diagnostic.skipped_products.push(entry);
    console.log(JSON.stringify({ event: "DIGIFLAZZ_SYNC_SKIP", sync_id: syncId, cmd: diagnostic.cmd, ...entry }));
  }

  async function persistProgress(status: "RUNNING" | "SUCCESS" | "FAILED", processedSoFar: number, includeCache: boolean, errorMessage?: string | null) {
    if (!syncId) return;
    const payload: Record<string, unknown> = {
      fetched: summary.fetched,
      created_count: summary.created,
      updated_count: summary.updated,
      skipped_count: summary.skipped,
      status,
    };
    if (errorMessage != null) payload.error_message = String(errorMessage).slice(0, 500);
    if (status !== "RUNNING") payload.finished_at = new Date().toISOString();
    if (logHasV87) {
      payload.processed_count = processedSoFar;
      if (includeCache || status !== "RUNNING") {
        payload.details = {
          ...(status !== "RUNNING" ? {
            skippedReasons,
            skippedSamples,
            fallbackCategory: { count: fallbackCategoryCount, categories: [...fallbackCategories].slice(0, SAMPLE_LIMIT) },
          } : {}),
          providerCache,
          diagnostics,
          partial: warnings.length > 0,
          warnings,
        };
      }
    }
    try {
      const { error } = await admin.from("ppob_provider_syncs").update(payload).eq("id", syncId);
      if (error) console.error(JSON.stringify({ event: "DIGIFLAZZ_SYNC_PROGRESS_ERROR", sync_id: syncId, status, message: error.message }));
    } catch (error: any) {
      console.error(JSON.stringify({ event: "DIGIFLAZZ_SYNC_PROGRESS_ERROR", sync_id: syncId, status, message: error?.message || "unknown" }));
    }
  }

  async function loadCommand(cmd: ServiceKind): Promise<ProviderRow[]> {
    const diagnostic = diagnostics[cmd];
    const cached = providerCache?.[cmd];
    const cacheAgeMs = digiflazzPriceListCacheAgeMs(providerCache, cmd);
    if (!bypassCache && cached && cacheAgeMs != null && cacheAgeMs < PRICE_LIST_CACHE_TTL_MS) {
      diagnostic.source = "cache";
      diagnostic.fetched_at = cached.fetched_at;
      diagnostic.raw_count = cached.items.length;
      warnings.push(`Pricelist ${cmd} menggunakan cache (${Math.round(cacheAgeMs / 1000)} detik lalu). Centang "Paksa ambil terbaru" jika baru menambah produk di Digiflazz.`);
      logDiagnostic(diagnostic);
      return cached.items;
    }

    try {
      const result = cmd === "prepaid" ? await getPrepaidPriceList() : await getPostpaidPriceList();
      if (result?.data === null && cmd === "postpaid") {
        diagnostic.source = "provider";
        diagnostic.fetched_at = new Date().toISOString();
        diagnostic.raw_count = 0;
        providerCache = {
          ...(providerCache || { mode: getDigiflazzPriceListMode() }),
          postpaid: { fetched_at: diagnostic.fetched_at, items: [] },
        };
        logDiagnostic(diagnostic);
        return [];
      }
      if (!Array.isArray(result?.data)) throw new DigiflazzError("DIGIFLAZZ_RESPONSE_INVALID", { cmd: cmd === "prepaid" ? "prepaid" : "pasca" });
      diagnostic.source = "provider";
      diagnostic.fetched_at = new Date().toISOString();
      diagnostic.raw_count = result.data.length;
      providerCache = {
        ...(providerCache || { mode: getDigiflazzPriceListMode() }),
        [cmd]: { fetched_at: diagnostic.fetched_at, items: result.data },
      };
      logDiagnostic(diagnostic);
      return result.data;
    } catch (error: any) {
      diagnostic.error = {
        message: error?.message || "DIGIFLAZZ_REQUEST_FAILED",
        http_status: error?.httpStatus ?? null,
        rc: error?.rc ?? null,
        retry_after_ms: error?.retryAfterMs ?? null,
      };
      if (!bypassCache && cached) {
        diagnostic.source = "stale_cache";
        diagnostic.fetched_at = cached.fetched_at;
        diagnostic.raw_count = cached.items.length;
        diagnostic.stale_cache = true;
        const warning = `Pricelist ${cmd} memakai cache lama (${cached.fetched_at}) karena Digiflazz error: ${error?.message || "provider gagal"}.`;
        warnings.push(warning);
        console.error(JSON.stringify({ event: "DIGIFLAZZ_SYNC_STALE_CACHE", sync_id: syncId, cmd: diagnostic.cmd, fetched_at: cached.fetched_at, message: error?.message || "provider gagal" }));
        logDiagnostic(diagnostic);
        return cached.items;
      }
      logDiagnostic(diagnostic);
      throw error;
    }
  }

  try {
    const rulesPromise = admin.from("ppob_pricing_rules").select("*").eq("is_active", true);
    const commandResults: Partial<Record<ServiceKind, ProviderRow[]>> = {};
    const commandErrors: Array<{ cmd: ServiceKind; error: any }> = [];
    for (const cmd of ["prepaid", "postpaid"] as const) {
      try {
        commandResults[cmd] = await loadCommand(cmd);
      } catch (error: any) {
        commandErrors.push({ cmd, error });
      }
    }
    if (commandResults.prepaid === undefined && commandResults.postpaid === undefined) {
      throw commandErrors[0]?.error || new DigiflazzError("DIGIFLAZZ_RESPONSE_INVALID");
    }
    for (const failure of commandErrors) {
      warnings.push(`Pricelist ${failure.cmd} gagal diambil: ${failure.error?.message || "provider gagal"}.`);
    }

    // Simpan cache sekali setelah fetch provider selesai
    await persistProgress("RUNNING", 0, true);

    const rulesResult = await rulesPromise;
    const pricingRules = ((rulesResult.data || []) as any[]).map((r) => ({
      ...r,
      fee_value: Number(r.fee_value),
      min_fee: r.min_fee == null ? null : Number(r.min_fee),
      max_fee: r.max_fee == null ? null : Number(r.max_fee),
      min_amount: r.min_amount == null ? 0 : Number(r.min_amount),
      max_amount: r.max_amount == null ? null : Number(r.max_amount),
      priority: Number(r.priority || 0),
    })) as PricingRule[];

    const rows: Array<{ row: ProviderRow; serviceKind: ServiceKind }> = [];
    for (const row of commandResults.prepaid || []) rows.push({ row, serviceKind: "prepaid" });
    for (const row of commandResults.postpaid || []) rows.push({ row, serviceKind: "postpaid" });
    summary.fetched = rows.length;

    // Muat mapping provider_sku -> product_id & slug yang sudah ada di DB agar slug stabil dan tidak bentrok
    const existingServiceMap = new Map<string, { product_id: string; slug: string | null }>();
    for (let offset = 0; ; offset += SELECT_PAGE) {
      const { data: page } = await admin
        .from("ppob_services")
        .select("provider_sku, product_id, products(slug)")
        .eq("provider", "digiflazz")
        .range(offset, offset + SELECT_PAGE - 1);
      const pageRows = (page || []) as any[];
      for (const s of pageRows) {
        const prod = Array.isArray(s.products) ? s.products[0] : s.products;
        existingServiceMap.set(String(s.provider_sku), { product_id: String(s.product_id), slug: prod?.slug || null });
      }
      if (pageRows.length < SELECT_PAGE) break;
    }

    const existingProductSlugs = new Set<string>();
    for (let offset = 0; ; offset += SELECT_PAGE) {
      const { data: page } = await admin.from("products").select("slug").range(offset, offset + SELECT_PAGE - 1);
      const pageRows = page || [];
      for (const p of pageRows) existingProductSlugs.add(p.slug);
      if (pageRows.length < SELECT_PAGE) break;
    }

    const now = new Date().toISOString();
    const prepared: PreparedRow[] = [];
    const seenSku = new Set<string>();
    const slugOwner = new Map<string, string>();
    const neededCategories = new Set<string>();

    for (const item of rows) {
      const diagnostic = diagnostics[item.serviceKind];
      const r = item.row;
      const sku = String(r.buyer_sku_code || "").trim();
      const name = String(r.product_name || r.brand || sku).trim();
      const providerBase = safeNumber(r.price);
      const bKey = brandKey(r);
      bumpBrand(diagnostic, bKey, "raw");
      if (!sku || !name) {
        diagnostic.invalid_data_count++;
        skip(diagnostic, "invalid_data", sku || name, r);
        continue;
      }
      diagnostic.after_valid_count++;
      if (item.serviceKind === "prepaid" && providerBase <= 0) diagnostic.price_zero_stored_inactive++;
      if (seenSku.has(sku)) {
        diagnostic.duplicate_sku_count++;
        skip(diagnostic, "duplicate_sku", sku, r);
        continue;
      }
      diagnostic.after_duplicate_count++;

      const category = normalizeCategory(r, item.serviceKind);
      if (category === FALLBACK_CATEGORY) {
        fallbackCategoryCount++;
        diagnostic.fallback_category_count++;
        const rawCategory = String(r.category || "").trim();
        if (rawCategory) fallbackCategories.add(rawCategory);
      }

      const existing = existingServiceMap.get(sku);
      let productSlug = existing?.slug || `ppob-${slugify(sku)}`;
      const owner = slugOwner.get(productSlug);
      if ((owner && owner !== sku) || (!existing && existingProductSlugs.has(productSlug))) {
        productSlug = `ppob-${slugify(sku)}-${crypto.createHash("sha1").update(sku).digest("hex").slice(0, 8)}`;
        diagnostic.slug_collision_resolved++;
      }

      seenSku.add(sku);
      slugOwner.set(productSlug, sku);
      neededCategories.add(category);

      const resolved = resolvePricingRule(pricingRules, { category, brand: String(r.brand || ""), sku, amount: providerBase });
      const fallbackFee = Math.max(0, Math.round(providerBase * marginPercent / 100));
      const aidilFee = resolved.rule ? resolved.fee : fallbackFee;
      const sellingPrice = providerBase > 0 ? providerBase + aidilFee : 0;
      const buyerActive = r.buyer_product_status !== false;
      const sellerActive = r.seller_product_status !== false;
      if (!buyerActive) diagnostic.buyer_inactive_count++;
      if (!sellerActive) diagnostic.seller_inactive_count++;
      if (!buyerActive && !sellerActive) diagnostic.both_inactive_count++;

      // Produk gangguan di Digiflazz tetap tersimpan, ditandai nonaktif (is_active=false, provider_active=false)
      const activeFromProvider = buyerActive && sellerActive && (item.serviceKind === "postpaid" || providerBase > 0);
      const brandSuffix = r.brand && !name.toLowerCase().includes(String(r.brand).toLowerCase()) ? ` - ${r.brand}` : "";
      const targetSchema = item.serviceKind === "postpaid"
        ? { fields: [{ name: "customer_no", label: "Nomor Pelanggan", type: "text", required: true }] }
        : { fields: [{ name: "customer_no", label: category === "pln" ? "ID Pelanggan / No. Meter" : "Nomor Tujuan", type: "text", required: true }] };

      prepared.push({
        sku,
        productSlug,
        serviceKind: item.serviceKind,
        brand: bKey,
        providerActive: activeFromProvider,
        rawRow: r,
        product: {
          name: `${name}${brandSuffix}`.slice(0, 240),
          slug: productSlug,
          description: `Layanan PPOB ${CATEGORY_NAMES[category] || category}. SKU provider: ${sku}.`,
          price: sellingPrice,
          category_id: null,
          product_type: "ppob",
          stock: null,
          is_active: activate ? activeFromProvider : false,
          updated_at: now,
        },
        service: {
          provider: "digiflazz",
          provider_sku: sku,
          service_kind: item.serviceKind,
          category,
          brand: r.brand || null,
          cost_price: providerBase,
          provider_admin: safeNumber(r.admin),
          provider_selling_price: safeNumber(r.selling_price) || providerBase,
          margin: aidilFee,
          pricing_rule_id: resolved.rule?.id || null,
          target_schema: targetSchema,
          provider_active: activeFromProvider,
          updated_at: now,
        },
      });
      diagnostic.prepared_count++;
    }
    summary.processed = prepared.length;

    const categoryIdBySlug = new Map<string, string>();
    const neededList = [...neededCategories];
    for (const part of chunk(neededList, 100)) {
      const { data: existingCats } = await admin.from("categories").select("id,slug").in("slug", part);
      for (const c of existingCats || []) categoryIdBySlug.set(c.slug, c.id);
    }
    const missingCats = neededList.filter((slug) => !categoryIdBySlug.has(slug));
    if (missingCats.length) {
      const { data: insertedCats } = await admin.from("categories").upsert(
        missingCats.map((slug) => ({ name: CATEGORY_NAMES[slug] || slug, slug })),
        { onConflict: "slug", ignoreDuplicates: true }
      ).select("id,slug");
      for (const c of insertedCats || []) categoryIdBySlug.set(c.slug, c.id);
    }
    for (const p of prepared) p.product.category_id = categoryIdBySlug.get(String(p.service.category)) || null;
    const slugToProductId = new Map<string, string>();
    let handled = 0;
    for (const batch of chunk(prepared, UPSERT_BATCH)) {
      const payloads = batch.map((p) => p.product);
      const { data: upserted, error } = await admin.from("products").upsert(payloads, { onConflict: "slug" }).select("id,slug");
      if (error || !upserted || upserted.length !== payloads.length) {
        if (error) console.error(JSON.stringify({ event: "DIGIFLAZZ_PRODUCT_BATCH_ERROR", sync_id: syncId, batch_size: payloads.length, message: error.message }));
        for (const p of batch) {
          const { data: one, error: oneError } = await admin.from("products").upsert([p.product], { onConflict: "slug" }).select("id,slug").maybeSingle();
          if (one?.id) slugToProductId.set(p.productSlug, one.id);
          else {
            if (oneError) console.error(JSON.stringify({ event: "DIGIFLAZZ_PRODUCT_ROW_ERROR", sync_id: syncId, sku: p.sku, message: oneError.message }));
            skip(diagnostics[p.serviceKind], "product_upsert_error", p.sku, p.rawRow, oneError?.message);
          }
        }
      } else {
        for (const row of upserted) slugToProductId.set(row.slug, row.id);
      }
      handled += batch.length;
      await persistProgress("RUNNING", handled, false);
    }

    const serviceOk = new Set<string>();
    const withProduct = prepared.filter((p) => slugToProductId.has(p.productSlug));
    for (const batch of chunk(withProduct, UPSERT_BATCH)) {
      const payloads = batch.map((p) => ({ ...p.service, product_id: slugToProductId.get(p.productSlug) }));
      const { error } = await admin.from("ppob_services").upsert(payloads, { onConflict: "provider,provider_sku" });
      if (error) {
        console.error(JSON.stringify({ event: "DIGIFLAZZ_SERVICE_BATCH_ERROR", sync_id: syncId, batch_size: payloads.length, message: error.message }));
        for (const p of batch) {
          const { error: oneError } = await admin.from("ppob_services").upsert({ ...p.service, product_id: slugToProductId.get(p.productSlug) }, { onConflict: "provider,provider_sku" });
          if (oneError) {
            console.error(JSON.stringify({ event: "DIGIFLAZZ_SERVICE_ROW_ERROR", sync_id: syncId, sku: p.sku, message: oneError.message }));
            skip(diagnostics[p.serviceKind], "service_upsert_error", p.sku, p.rawRow, oneError.message);
          } else serviceOk.add(p.sku);
        }
      } else {
        for (const p of batch) serviceOk.add(p.sku);
      }
    }

    for (const p of prepared) {
      if (!serviceOk.has(p.sku)) continue;
      const diagnostic = diagnostics[p.serviceKind];
      if (existingProductSlugs.has(p.productSlug) || existingServiceMap.has(p.sku)) {
        summary.updated++;
        diagnostic.updated_count++;
      } else {
        summary.created++;
        diagnostic.created_count++;
      }
      diagnostic.saved_count++;
      bumpBrand(diagnostic, p.brand, "saved");
      if (p.providerActive) bumpBrand(diagnostic, p.brand, "active");
      else bumpBrand(diagnostic, p.brand, "inactive");
    }
    summary.skipped = summary.fetched - summary.created - summary.updated;

    const brandReport: Record<string, BrandDiagnostic> = {};
    for (const diagnostic of Object.values(diagnostics)) {
      for (const [brand, counts] of Object.entries(diagnostic.brands)) {
        const total = brandReport[brand] || (brandReport[brand] = { raw: 0, saved: 0, active: 0, inactive: 0, skipped: 0 });
        total.raw += counts.raw;
        total.saved += counts.saved;
        total.active += counts.active;
        total.inactive += counts.inactive;
        total.skipped += counts.skipped;
      }
    }

    // Hitung total produk aktual di database per brand (dipaginasi agar tidak terpotong batas 1000 baris)
    const dbByBrand: Record<string, { total: number; active: number; inactive: number }> = {};
    let dbTotal = 0;
    let dbActive = 0;
    let dbInactive = 0;
    for (let offset = 0; ; offset += SELECT_PAGE) {
      const { data: page } = await admin
        .from("ppob_services")
        .select("brand, provider_active")
        .eq("provider", "digiflazz")
        .range(offset, offset + SELECT_PAGE - 1);
      const pageRows = (page || []) as Array<{ brand: string | null; provider_active: boolean | null }>;
      for (const s of pageRows) {
        const b = String(s.brand || "UNKNOWN").trim().toUpperCase() || "UNKNOWN";
        const stat = dbByBrand[b] || (dbByBrand[b] = { total: 0, active: 0, inactive: 0 });
        stat.total++;
        dbTotal++;
        if (s.provider_active) {
          stat.active++;
          dbActive++;
        } else {
          stat.inactive++;
          dbInactive++;
        }
      }
      if (pageRows.length < SELECT_PAGE) break;
    }

    const allBrands = new Set([...Object.keys(brandReport), ...Object.keys(dbByBrand)]);
    const brandComparison: BrandDbComparison[] = [...allBrands]
      .sort((a, b) => a.localeCompare(b, "id"))
      .map((brand) => {
        const digi = brandReport[brand] || { raw: 0, saved: 0, active: 0, inactive: 0, skipped: 0 };
        const db = dbByBrand[brand] || { total: 0, active: 0, inactive: 0 };
        return {
          brand,
          digiflazz_raw: digi.raw,
          digiflazz_active: digi.active,
          digiflazz_inactive: digi.inactive,
          skipped: digi.skipped,
          db_total: db.total,
          db_active: db.active,
          db_inactive: db.inactive,
        };
      });

    await persistProgress("SUCCESS", summary.processed, true);
    logDiagnostic(diagnostics.prepaid);
    logDiagnostic(diagnostics.postpaid);
    console.log(JSON.stringify({ event: "DIGIFLAZZ_SYNC_COMPLETE", sync_id: syncId, ...summary, dbTotal, dbActive, dbInactive, partial: warnings.length > 0 }));
    return NextResponse.json({
      ok: true,
      fetched: summary.fetched,
      processed: summary.processed,
      created: summary.created,
      updated: summary.updated,
      saved: summary.created + summary.updated,
      skipped: summary.skipped,
      skippedReasons,
      skippedSamples,
      fallbackCategory: { count: fallbackCategoryCount, categories: [...fallbackCategories].slice(0, SAMPLE_LIMIT) },
      marginPercent,
      activate,
      partial: warnings.length > 0,
      warnings,
      diagnostics,
      brands: brandReport,
      database: { total: dbTotal, active: dbActive, inactive: dbInactive },
      brandComparison,
    });

    } catch (error: any) {
    const rateLimited = isDigiflazzRateLimitError(error);
    const message = rateLimited
      ? "Digiflazz membatasi pengecekan pricelist (maks 1x per 5 menit). Tunggu hingga 5 menit lalu coba lagi."
      : error?.httpStatus === 407
        ? "Koneksi server ke Digiflazz ditolak (HTTP 407). Periksa proxy/firewall Vercel dan whitelist IP Digiflazz."
        : error?.rc === "45"
          ? "IP server tidak dikenali Digiflazz. Tambahkan IP Vercel/proxy ke whitelist API Digiflazz."
          : error?.message === "DIGIFLAZZ_RESPONSE_INVALID"
            ? "Respons pricelist Digiflazz tidak valid — sinkronisasi dibatalkan."
            : error?.message === "DIGIFLAZZ_TIMEOUT"
              ? "Provider Digiflazz tidak merespons dalam waktu yang ditentukan."
              : error?.message || "Gagal sinkronisasi PPOB.";
    console.error(JSON.stringify({
      event: "DIGIFLAZZ_SYNC_FAILED",
      sync_id: syncId,
      message,
      http_status: error?.httpStatus ?? null,
      rc: error?.rc ?? null,
      retry_after_ms: error?.retryAfterMs ?? null,
      processed: summary.processed,
      fetched: summary.fetched,
    }));
    await persistProgress("FAILED", summary.processed, false, `${message} (diproses ${summary.processed}/${summary.fetched} SKU sebelum gagal)`);
    return NextResponse.json({
      message,
      fetched: summary.fetched,
      processed: summary.processed,
      created: summary.created,
      updated: summary.updated,
      skipped: summary.skipped,
      retryAfterMs: error?.retryAfterMs ?? null,
      diagnostics,
      warnings,
    }, { status: rateLimited ? 429 : 502 });
  }
}