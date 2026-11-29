import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(file, 'utf8');
const registry = read('src/lib/payment-methods.ts');
const ACTIVE = ['bsi_va', 'cimb_va', 'bni_va', 'bri_va', 'mandiri_bill', 'permata_va', 'gopay', 'qris'];
const HISTORICAL_V86 = ['qris', 'bca_va', 'bni_va', 'bri_va', 'permata_va'];
const INACTIVE = ['bca_va', 'credit_card', 'shopeepay', 'indomaret', 'alfamart', 'akulaku', 'dana', 'ovo', 'atm_bersama_va', 'artha_graha_va', 'cimb_niaga_va', 'maybank_va', 'bnc_va', 'sampoerna_va'];

test('v112 whitelist Midtrans hanya memuat delapan metode Production aktif', () => {
  assert.match(registry, /export const ACTIVE_PAYMENT_METHODS = \[/);
  for (const code of ACTIVE) assert.ok(registry.includes(`code: "${code}"`), code);
  for (const code of INACTIVE) assert.doesNotMatch(registry, new RegExp(`code: "${code}"`), code);
  assert.match(registry, /code: "mandiri_bill"[\s\S]*?snap_channel: "echannel"/);
  assert.match(registry, /code: "gopay"[\s\S]*?fee_group: "qris"/);
  assert.match(registry, /code: "qris"[\s\S]*?snap_channel: "gopay"/);
});

test('v112 /api/payment-methods memakai registry dan menyaring status nonaktif dari DB/admin', () => {
  const route = read('src/app/api/payment-methods/route.ts');
  assert.match(route, /import \{ ACTIVE_PAYMENT_METHODS \} from ["']@\/lib\/payment-methods["']/);
  assert.match(route, /\.in\("provider_method", ACTIVE_PAYMENT_METHODS\.map\(\(method\) => method\.code\)\)/);
  assert.match(route, /const methods = ACTIVE_PAYMENT_METHODS/);
  assert.match(route, /row\?\.is_active === false \|\| feeState\.get\(definition\.code\) === false/);
  assert.match(route, /payment_channel_fees/);
  assert.doesNotMatch(route, /bca_va/);
});

test('v86 migrasi pembersih historis tetap UPDATE-only dan tidak diubah', () => {
  const sql = read('supabase/migrations_v86_cleanup_legacy_va_methods.sql').toLowerCase();
  assert.doesNotMatch(sql, /create table/);
  assert.doesNotMatch(sql, /alter table/);
  assert.doesNotMatch(sql, /drop table/);
  assert.doesNotMatch(sql, /create policy/);
  assert.doesNotMatch(sql, /delete from/);
  assert.match(sql, /update public\.topup_payment_methods/);
  assert.match(sql, /set is_active = false/);
  assert.match(sql, /on conflict\(provider_method\) do nothing/);
  for (const code of HISTORICAL_V86) assert.ok(sql.includes(`'${code}'`));
  assert.match(sql, /not in \('qris','bca_va','bni_va','bri_va','permata_va'\)/);
});

test('v112 pesan error Top Up memakai copy persis dan tidak membocorkan detail gateway', () => {
  const route = read('src/app/api/topup/route.ts');
  assert.doesNotMatch(route, /idempotency key tidak valid/);
  assert.match(route, /const METHOD_UNAVAILABLE = "Metode ini sedang tidak tersedia\. Silakan pilih metode lain\."/);
  assert.match(route, /code: "METHOD_UNAVAILABLE"/);
  assert.match(route, /i\.path\[0\] === "method"/);
  assert.match(route, /Nominal Top Up tidak valid/);
  assert.match(route, /gateway\?\.customerMessage/);
  assert.doesNotMatch(route, /error: gateway\?\.statusMessage/);
  assert.doesNotMatch(route, /message: error\.message/);
});

test('v86 dan v112 migrasi pembersih terdaftar di preflight', () => {
  const script = read('scripts/migration-preflight.mjs');
  assert.match(script, /migrations_v86_cleanup_legacy_va_methods\.sql/);
  assert.match(script, /migrations_v112_midtrans_snap_active_methods\.sql/);
  assert.match(script, /83,85,86,87,88,89,90,93,94,97,98,99,100,105,106,107,108,109,110,112\]/);
});

test('v112 panel admin hanya menawarkan metode dari registry, bukan bank legacy', () => {
  const page = read('src/app/admin/payment-settings/page.tsx');
  assert.match(page, /import \{ ACTIVE_PAYMENT_METHODS \} from ["']@\/lib\/payment-methods["']/);
  assert.match(page, /ACTIVE_PAYMENT_METHODS\.map\(\(method\) => <option/);
  for (const code of INACTIVE) assert.doesNotMatch(page, new RegExp(`'${code}'`), code);
});
