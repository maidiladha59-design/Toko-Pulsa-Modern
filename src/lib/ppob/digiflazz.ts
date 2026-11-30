import crypto from 'node:crypto';
import https from 'node:https';
import { HttpsProxyAgent } from 'https-proxy-agent';

const BASE_URL = 'https://api.digiflazz.com/v1';
const PRICE_LIST_RATE_LIMIT_MS = 300_000;

export type DigiflazzPriceRow = {
  buyer_sku_code?: string;
  product_name?: string;
  category?: string;
  brand?: string;
  type?: string;
  price?: number;
  admin?: number;
  commission?: number;
  selling_price?: number;
  buyer_product_status?: boolean;
  seller_product_status?: boolean;
  unlimited_stock?: boolean;
  stock?: number | string;
  multi?: boolean;
  start_cut_off?: string;
  end_cut_off?: string;
  desc?: string;
  [key: string]: unknown;
};

export type DigiflazzPriceListCache = {
  mode: string;
  prepaid?: { fetched_at: string; items: DigiflazzPriceRow[] };
  postpaid?: { fetched_at: string; items: DigiflazzPriceRow[] };
};

type DigiflazzErrorDetails = {
  cmd?: 'prepaid' | 'pasca';
  httpStatus?: number;
  rc?: string;
  responseBody?: string;
  retryAfterMs?: number;
};

export class DigiflazzError extends Error {
  readonly cmd?: 'prepaid' | 'pasca';
  readonly httpStatus?: number;
  readonly rc?: string;
  readonly responseBody?: string;
  readonly retryAfterMs?: number;

  constructor(message: string, details: DigiflazzErrorDetails = {}) {
    super(message);
    this.name = 'DigiflazzError';
    this.cmd = details.cmd;
    this.httpStatus = details.httpStatus;
    this.rc = details.rc;
    this.responseBody = details.responseBody;
    this.retryAfterMs = details.retryAfterMs;
  }
}

export function isDigiflazzRateLimitError(error: unknown): error is DigiflazzError {
  return error instanceof DigiflazzError && (error.rc === '83' || error.message === 'DIGIFLAZZ_RATE_LIMITED');
}

export function getDigiflazzPriceListMode() {
  return process.env.DIGIFLAZZ_TEST === 'true' || process.env.DIGIFLAZZ_TESTING === 'true' ? 'test' : 'production';
}

type DigiflazzData = {
  ref_id: string;
  customer_no: string;
  buyer_sku_code: string;
  message?: string;
  status: string;
  rc?: string;
  sn?: string;
  price?: number;
  buyer_last_saldo?: number;
  [key: string]: unknown;
};

function config() {
  const username = process.env.DIGIFLAZZ_USERNAME;
  const apiKey = process.env.DIGIFLAZZ_API_KEY;
  if (!username || !apiKey) throw new Error('DIGIFLAZZ_NOT_CONFIGURED');
  return { username, apiKey };
}

function sign(additional: string) {
  const { username, apiKey } = config();
  return crypto.createHash('md5').update(username + apiKey + additional).digest('hex');
}

function getProxyAgent() {
  const proxyUrl = process.env.DIGIFLAZZ_PROXY_URL;
  if (!proxyUrl) throw new Error('DIGIFLAZZ_PROXY_URL_NOT_CONFIGURED');
  return new HttpsProxyAgent(proxyUrl);
}

function redactProviderBody(raw: string) {
  return raw
    .replace(/("?(?:username|sign|api[_-]?key|authorization)"?\s*[:=]\s*)("[^"]*"|[^,\s}]+)/gi, '$1[REDACTED]')
    .slice(0, 1000);
}

// Memakai node:https (bukan fetch) karena fetch bawaan Next.js mengabaikan "agent",
// sehingga request tidak lewat proxy dan IP yang terlihat provider adalah IP Vercel.
function post<T = DigiflazzData | DigiflazzData[]>(path: string, body: Record<string, unknown>, context?: { cmd?: 'prepaid' | 'pasca' }) {
  return new Promise<{ data: T }>((resolve, reject) => {
    const payload = JSON.stringify(body);
    const url = new URL(`${BASE_URL}${path}`);
    const req = https.request(
      {
        hostname: url.hostname,
        path: url.pathname + url.search,
        method: 'POST',
        agent: getProxyAgent(),
        timeout: 25000,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json: any = null;
          let parseFailed = false;
          try {
            json = JSON.parse(raw);
          } catch {
            parseFailed = true;
          }
          const status = res.statusCode || 0;
          const rc = json?.data?.rc == null ? undefined : String(json.data.rc);
          const providerMessage = typeof json?.data?.message === 'string' ? json.data.message : undefined;
          const safeBody = context?.cmd ? redactProviderBody(raw) : undefined;

          if (parseFailed || status < 200 || status >= 300) {
            const message = parseFailed ? 'DIGIFLAZZ_RESPONSE_INVALID' : providerMessage || `DIGIFLAZZ_HTTP_${status}`;
            const error = new DigiflazzError(message, { cmd: context?.cmd, httpStatus: status, rc, responseBody: safeBody });
            if (context?.cmd) {
              console.error(JSON.stringify({
                event: parseFailed ? 'DIGIFLAZZ_RESPONSE_INVALID' : 'DIGIFLAZZ_HTTP_ERROR',
                cmd: context.cmd,
                http_status: status,
                rc: rc || null,
                message: providerMessage || null,
                response_body: safeBody || null,
              }));
            }
            reject(error);
            return;
          }

          if (context?.cmd && rc && rc !== '00') {
            const rateLimited = rc === '83';
            const error = new DigiflazzError(rateLimited ? 'DIGIFLAZZ_RATE_LIMITED' : providerMessage || `DIGIFLAZZ_RC_${rc}`, {
              cmd: context.cmd,
              httpStatus: status,
              rc,
              retryAfterMs: rateLimited ? PRICE_LIST_RATE_LIMIT_MS : undefined,
            });
            console.error(JSON.stringify({
              event: rateLimited ? 'DIGIFLAZZ_RATE_LIMITED' : 'DIGIFLAZZ_API_ERROR',
              cmd: context.cmd,
              http_status: status,
              rc,
              message: providerMessage || null,
              retry_after_ms: error.retryAfterMs || null,
            }));
            reject(error);
            return;
          }

          resolve(json as { data: T });
        });
      },
    );
    req.on('timeout', () => req.destroy(new DigiflazzError('DIGIFLAZZ_TIMEOUT', { cmd: context?.cmd })));
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

export async function getPrepaidPriceList() {
  const { username } = config();
  return post<DigiflazzPriceRow[] | null>('/price-list', { cmd: 'prepaid', username, sign: sign('pricelist') }, { cmd: 'prepaid' });
}

export async function getPostpaidPriceList() {
  const { username } = config();
  return post<DigiflazzPriceRow[] | null>('/price-list', { cmd: 'pasca', username, sign: sign('pricelist') }, { cmd: 'pasca' });
}

export async function readDigiflazzPriceListCache(admin: any): Promise<DigiflazzPriceListCache | null> {
  try {
    const { data, error } = await admin
      .from('ppob_provider_syncs')
      .select('details')
      .eq('provider', 'digiflazz')
      .order('started_at', { ascending: false })
      .limit(10);
    if (error) return null;
    const mode = getDigiflazzPriceListMode();
    for (const row of data || []) {
      const cache = row?.details?.providerCache;
      if (cache?.mode !== mode) continue;
      if (Array.isArray(cache?.prepaid?.items) || Array.isArray(cache?.postpaid?.items)) {
        return cache as DigiflazzPriceListCache;
      }
    }
  } catch {}
  return null;
}

export function digiflazzPriceListCacheAgeMs(cache: DigiflazzPriceListCache | null, cmd: 'prepaid' | 'postpaid') {
  const fetchedAt = cache?.[cmd]?.fetched_at;
  if (!fetchedAt) return null;
  const timestamp = Date.parse(fetchedAt);
  return Number.isFinite(timestamp) ? Math.max(0, Date.now() - timestamp) : null;
}

export async function topupPrepaid(input: {
  sku: string;
  customerNo: string;
  refId: string;
  maxPrice?: number;
}) {
  const { username } = config();
  return post('/transaction', {
    username,
    buyer_sku_code: input.sku,
    customer_no: input.customerNo,
    ref_id: input.refId,
    sign: sign(input.refId),
    ...(input.maxPrice ? { max_price: input.maxPrice } : {}),
    ...(process.env.DIGIFLAZZ_TESTING === 'true' ? { testing: true } : {}),
  });
}

export async function inquiryPostpaid(input: {
  sku: string;
  customerNo: string;
  refId: string;
  extra?: Record<string, unknown>;
}) {
  const { username } = config();
  return post('/transaction', {
    commands: 'inq-pasca',
    username,
    buyer_sku_code: input.sku,
    customer_no: input.customerNo,
    ref_id: input.refId,
    sign: sign(input.refId),
    ...(process.env.DIGIFLAZZ_TESTING === 'true' ? { testing: true } : {}),
    ...(input.extra || {}),
  });
}

export async function payPostpaid(input: {
  sku: string;
  customerNo: string;
  refId: string;
}) {
  const { username } = config();
  return post('/transaction', {
    commands: 'pay-pasca',
    username,
    buyer_sku_code: input.sku,
    customer_no: input.customerNo,
    ref_id: input.refId,
    sign: sign(input.refId),
    ...(process.env.DIGIFLAZZ_TESTING === 'true' ? { testing: true } : {}),
  });
}

export function verifyWebhookSignature(rawBody: string, header: string | null) {
  const secret = process.env.DIGIFLAZZ_WEBHOOK_SECRET;
  if (!secret) return process.env.NODE_ENV !== 'production';
  if (!header?.startsWith('sha1=')) return false;
  const expected = crypto.createHmac('sha1', secret).update(rawBody).digest('hex');
  const supplied = header.slice(5);
  return supplied.length === expected.length && crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}