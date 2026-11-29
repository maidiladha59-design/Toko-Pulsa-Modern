import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(p, 'utf8');
const migration = 'supabase/migrations_v112_midtrans_snap_active_methods.sql';
const webhook = 'src/app/api/payments/midtrans/webhook/route.ts';

test('v112 menambah redirect Snap tanpa menghapus kolom atau tabel lama', () => {
  const sql = read(migration);
  assert.match(sql, /begin;/);
  assert.match(sql, /alter table public\.topups\s+add column if not exists gateway_snap_redirect_url text;/);
  assert.match(sql, /alter table public\.orders\s+add column if not exists gateway_snap_redirect_url text;/);
  assert.match(sql, /commit;/);
  assert.doesNotMatch(sql, /drop table/i);
  assert.doesNotMatch(sql, /drop column/i);
});

test('v112 hanya seed delapan metode Production dan menonaktifkan kanal lama', () => {
  const sql = read(migration);
  const expected = ['bsi_va', 'cimb_va', 'bni_va', 'bri_va', 'mandiri_bill', 'permata_va', 'gopay', 'qris'];
  for (const method of expected) {
    assert.match(sql, new RegExp(`\\('${method}',`), `seed ${method} harus ada`);
  }
  assert.doesNotMatch(sql, /\('bca_va',/);
  assert.doesNotMatch(sql, /\('permata_bank_va',/);
  assert.match(sql, /check \(payment_type in \('QRIS', 'VA', 'EWALLET'\)\)/);
  assert.match(sql, /set is_active = false, updated_at = now\(\)\s+where provider_method not in/);
  assert.match(sql, /set is_active = false, updated_at = now\(\)\s+where channel_code not in/);
  assert.doesNotMatch(sql, /is_active = false[\s\S]{0,200}on conflict/i);
});

test('v112 validator RPC menolak BCA, channel nonaktif, dan kombinasi metode salah', () => {
  const sql = read(migration);
  assert.match(sql, /create or replace function public\.validate_gateway_payment_method/);
  assert.match(sql, /raise exception 'INVALID_GATEWAY_METHOD'/);
  assert.match(sql, /p_gateway_method in \('gopay', 'qris'\) and p_payment_method <> 'QRIS'/);
  assert.match(sql, /'bsi_va', 'cimb_va', 'bni_va', 'bri_va', 'mandiri_bill', 'permata_va'\s+\) and p_payment_method <> 'BANK_VA'/);
  assert.match(sql, /create or replace function public\.create_gateway_order\(/);
  assert.match(sql, /create or replace function public\.create_ppob_postpaid_gateway_order\(/);
  assert.match(sql, /perform public\.validate_gateway_payment_method\(p_gateway_method, p_payment_method\);/);
});

test('v112 tidak menimpa ledger, konfirmasi saldo, Top Up manual, atau Scan QRIS', () => {
  const sql = read(migration);
  assert.doesNotMatch(sql, /create or replace function public\.confirm_gateway_topup/i);
  assert.doesNotMatch(sql, /create or replace function public\.confirm_gateway_payment/i);
  assert.doesNotMatch(sql, /create or replace function public\.create_manual_topup/i);
  assert.doesNotMatch(sql, /drop policy/i);
  assert.doesNotMatch(sql, /manual_topup_channels/i);
  assert.doesNotMatch(sql, /qris_settings/i);
});

test('v112 klaim webhook atomik memakai lock dan token pemilik klaim', () => {
  const sql = read(migration);
  assert.match(sql, /add column if not exists claim_token text;/);
  assert.match(sql, /p_claim_token text/);
  assert.match(sql, /on conflict \(provider, event_key\) do nothing/);
  assert.match(sql, /for update;/);
  assert.match(sql, /v_status in \('PROCESSED', 'IGNORED'\) then return null/);
  assert.match(sql, /v_status = 'RECEIVED' and v_received_at > now\(\) - interval '5 minutes'/);
  assert.match(sql, /set status = 'RECEIVED', received_at = now\(\), processed_at = null, error_message = null, claim_token = p_claim_token/);
  assert.match(sql, /grant execute on function public\.claim_gateway_webhook_event\(text, text, text, jsonb, text\) to service_role/);
});

test('v112 terdaftar di preflight bersama kolom dan fungsi barunya', () => {
  const script = read('scripts/migration-preflight.mjs');
  assert.match(script, /migrations_v112_midtrans_snap_active_methods\.sql/);
  assert.match(script, /'gateway_snap_redirect_url'/);
  assert.match(script, /'validate_gateway_payment_method'/);
  assert.match(script, /'claim_gateway_webhook_event'/);
  assert.match(script, /'claim_token'/);
  assert.match(script, /'p_claim_token'/);
});

test('API daftar metode hanya membaca registry dan menghormati nonaktif admin', () => {
  const source = read('src/app/api/payment-methods/route.ts');
  assert.match(source, /import \{ ACTIVE_PAYMENT_METHODS \} from ["']@\/lib\/payment-methods["']/);
  assert.match(source, /\.in\("provider_method", ACTIVE_PAYMENT_METHODS\.map\(\(method\) => method\.code\)\)/);
  assert.match(source, /\.in\("channel_code", ACTIVE_PAYMENT_METHODS\.map\(\(method\) => method\.code\)\)/);
  assert.match(source, /row\?\.is_active === false \|\| feeState\.get\(definition\.code\) === false/);
  assert.doesNotMatch(source, /bca_va|credit_card|shopeepay|indomaret|alfamart|akulaku|dana|ovo/i);
});

test('admin channel tidak bisa menambah atau mengaktifkan metode di luar registry', () => {
  const source = read('src/app/api/admin/payment-channel-fees/route.ts');
  assert.match(source, /import \{ GATEWAY_METHODS, isGatewayMethod \} from "@\/lib\/payment-methods"/);
  assert.match(source, /\.in\("channel_code", GATEWAY_METHODS\)/);
  assert.equal((source.match(/if \(!isGatewayMethod\(/g) || []).length, 2);
  assert.match(source, /Channel tidak termasuk daftar metode aktif\./);
});

test('Top Up menolak metode nonaktif dengan pesan persis yang diminta', () => {
  const source = read('src/app/api/topup/route.ts');
  assert.match(source, /const METHOD_UNAVAILABLE = "Metode ini sedang tidak tersedia\. Silakan pilih metode lain\."/);
  assert.match(source, /z\.enum\(METHODS\)/);
  assert.match(source, /code: "METHOD_UNAVAILABLE"/);
  assert.match(source, /if \(payment\.txn_id\) updatePayload\.provider_txn_id = payment\.txn_id;/);
  assert.match(source, /gateway_snap_redirect_url: snapRedirectUrl/);
  assert.match(source, /redirect_url: pending \? row\.gateway_snap_redirect_url \|\| null : null/);
});

test('Top Up memverifikasi status provider sebelum mengakhiri transaksi kedaluwarsa', () => {
  const source = read('src/app/api/topup/route.ts');
  assert.match(source, /const lookupId = activeTopup\.provider_txn_id \|\| activeTopup\.provider_order_id;/);
  assert.match(source, /await getGatewayTransactionDetail\(lookupId\)/);
  assert.match(source, /detail\.order_id === activeTopup\.provider_order_id/);
  assert.match(source, /Number\(detail\.amount\) === expectedAmount && detail\.status !== "completed"/);
  assert.match(source, /status: "EXPIRED"/);
});

test('tiga API checkout menyimpan redirect Snap dan tidak mengarang VA atau QR Core', () => {
  for (const route of ['checkout/gateway', 'checkout/qris', 'ppob/postpaid/pay']) {
    const source = read(`src/app/api/${route}/route.ts`);
    assert.match(source, /gateway_snap_redirect_url\s*:\s*snapRedirectUrl/, `${route} menyimpan redirect`);
    assert.match(source, /if\s*\(payment\.txn_id\)\s*updatePayload\.gateway_txn_id\s*=\s*payment\.txn_id;/, `${route} ID bersyarat`);
    assert.match(source, /if\s*\(!snapRedirectUrl\)/, `${route} mewajibkan redirect Snap`);
    assert.match(source, /existing\w*\.gateway_snap_redirect_url/, `${route} replay redirect`);
    assert.match(source, /cancelSnapTransaction\(token\)/, `${route} membatalkan Snap`);
  }
});

test('UI pembayaran menawarkan resume Snap dan tidak mempromosikan wallet nonaktif', () => {
  const topup = read('src/app/wallet/topup/page.tsx');
  assert.match(topup, /payment_type\s*:\s*"QRIS"\s*\|\s*"VA"\s*\|\s*"EWALLET"/);
  assert.match(topup, /payment\.redirect_url/);
  assert.match(topup, /Lanjutkan Pembayaran/);
  assert.match(topup, /if\s*\(!a\.gateway_snap_redirect_url\s*&&/);

  const order = read('src/app/orders/[id]/page.tsx');
  assert.match(order, /gateway_snap_redirect_url/);
  assert.match(order, /redirectUrl=\{order\.gateway_snap_redirect_url as string \| null\}/);
  assert.match(order, /!order\.gateway_snap_redirect_url\s*&&/);

  const gateway = read('src/components/GatewayPayment.tsx');
  assert.match(gateway, /href=\{redirectUrl\}/);
  assert.match(gateway, /target="_blank"/);
  assert.match(gateway, /paymentMethodTitle\(gatewayMethod \|\| paymentMethod\)/);

  const qris = read('src/components/QrisPayment.tsx');
  assert.match(qris, /aplikasi GoPay/);
  assert.doesNotMatch(qris, /DANA|OVO|ShopeePay|BCA|Mandiri VA/i);
});

test('webhook memverifikasi signature, order ID, transaction ID, nominal, dan fraud', () => {
  const source = read(webhook);
  assert.match(source, /verifyGatewayWebhookSignature\(rawBody\)/);
  assert.match(source, /status: 401/);
  assert.match(source, /\.eq\("provider_order_id", orderId\)/);
  assert.match(source, /getGatewayTransactionDetail\(transactionId\)/);
  assert.match(source, /detail\.txn_id !== transactionId/);
  assert.match(source, /detail\.order_id !== orderId/);
  assert.match(source, /Number\(detail\.amount\) !== grossAmount/);
  assert.match(source, /Number\(detail\.amount\) !== expectedAmount/);
  assert.match(source, /detail\.fraud_status[^\n]+"deny"/);
  assert.match(source, /detail\.fraud_status[^\n]+"challenge"/);
});

test('webhook menunggu Core API saat settlement tertunda dan menolak status mismatch', () => {
  const source = read(webhook);
  assert.match(source, /PAID_STATUSES\.includes\(transactionStatus\) && detailStatus === "pending"/);
  assert.match(source, /STATUS_NOT_CONFIRMED/);
  assert.match(source, /markIgnored\("STATUS_MISMATCH"\)/);
  assert.match(source, /status: 503/);
  assert.doesNotMatch(source, /status: 500/);
});

test('webhook memakai token klaim pada semua finalisasi agar handler lama tidak menimpa', () => {
  const source = read(webhook);
  assert.match(source, /const claimToken = crypto\.randomUUID\(\);/);
  assert.match(source, /p_claim_token: claimToken/);
  const guarded = source.match(/\.eq\("claim_token", claimToken\)\.eq\("status", "RECEIVED"\)/g) || [];
  assert.equal(guarded.length, 3);
  assert.match(source, /status: "PROCESSED"/);
  assert.match(source, /status: "IGNORED"/);
  assert.match(source, /status: "ERROR"/);
});

test('webhook idempoten dan hanya mengonfirmasi saldo melalui RPC ledger existing', () => {
  const source = read(webhook);
  assert.match(source, /eventKey/);
  assert.match(source, /if \(!eventId\) return NextResponse\.json\(\{ ok: true, duplicate: true \}\)/);
  assert.match(source, /String\(topup\.status\) === "APPROVED"/);
  assert.match(source, /\["PROCESSING", "COMPLETED"\]\.includes\(String\(order\.status\)\)/);
  assert.match(source, /rpc\("confirm_gateway_topup"/);
  assert.match(source, /rpc\("confirm_gateway_payment"/);
  assert.doesNotMatch(source, /\.from\("wallets"\)/);
  assert.doesNotMatch(source, /balance\s*:/i);
});

test('webhook memulihkan settlement terlambat tetapi refund wajib tinjauan manual', () => {
  const source = read(webhook);
  assert.match(source, /!ACTIVE_STATUSES\.includes\(String\(topup\.status\)\) && !topup\.paid_at/);
  assert.match(source, /\.in\("status", \["EXPIRED", "CANCELLED", "REJECTED"\]\)/);
  assert.match(source, /\["FAILED", "CANCELLED"\]\.includes\(order\.status\) && !order\.paid_at/);
  assert.match(source, /markIgnored\("REFUND_REQUIRES_REVIEW"\)/);
  assert.equal((source.match(/REFUND_REQUIRES_REVIEW/g) || []).length, 2);
});

test('status, pembatalan, dan rekonsiliasi memakai fallback order ID serta validasi nominal', () => {
  const history = read('src/app/api/topup/history/route.ts');
  assert.match(history, /topup\.provider_txn_id \|\| topup\.provider_order_id/);
  assert.match(history, /detail\.order_id !== topup\.provider_order_id/);
  assert.match(history, /Number\(detail\.amount\)/);
  assert.match(history, /fee_snapshot/);

  const status = read('src/app/api/orders/[id]/status/route.ts');
  assert.match(status, /order\.gateway_txn_id \|\| order\.gateway_reference \|\| order\.order_number/);
  assert.match(status, /detail\.order_id !== \(order\.gateway_reference \|\| order\.order_number\)/);
  assert.match(status, /Number\(detail\.amount\) !== Number\(order\.total_amount\)/);

  const cancel = read('src/app/api/topup/[id]/cancel/route.ts');
  assert.match(cancel, /\.eq\('user_id', user\.id\)/);
  assert.match(cancel, /topup\.provider_txn_id \|\| topup\.provider_order_id/);
  assert.match(cancel, /cancelSnapTransaction\(token\)/);
  assert.match(cancel, /detail\.status === ["']completed["']/);

  for (const route of ['reconciliation/cron', 'admin/reconciliation/run']) {
    const source = read(`src/app/api/${route}/route.ts`);
    assert.match(source, /(?:topup|t)\.provider_txn_id \|\| (?:topup|t)\.provider_order_id/, `${route} topup lookup`);
    assert.match(source, /(?:order|o)\.gateway_txn_id \|\| (?:order|o)\.gateway_reference \|\| (?:order|o)\.order_number/, `${route} order lookup`);
    assert.match(source, /getGatewayTransactionDetail/, `${route} provider lookup`);
  }
});

test('rekonsiliasi tidak meng-expire Top Up yang mungkin sudah dibayar', () => {
  const source = read('src/app/api/reconciliation/cron/route.ts');
  assert.match(source, /provider\.status === 'pending' && activeStatuses\.includes\(topup\.status\) && topup\.expires_at/);
  assert.doesNotMatch(source, /!provider \|\| provider\.status === 'pending'/);
  assert.match(source, /provider\.order_id === topup\.provider_order_id/);
  assert.match(source, /providerAmount === internalAmount/);
});

test('SQL menonaktifkan channel dari kedua tabel admin dan mengikat idempotensi ke pemilik serta metode', () => {
  const sql = read(migration);
  assert.match(sql, /topup_payment_methods[\s\S]{0,240}is_active = false/);
  assert.match(sql, /payment_channel_fees[\s\S]{0,240}is_active = false/);
  assert.match(sql, /v_existing\.user_id <> p_user_id then raise exception 'IDEMPOTENCY_KEY_CONFLICT'/);
  assert.match(sql, /v_existing\.payment_method <> 'QRIS' or coalesce\(v_existing\.gateway_method, 'qris'\) <> 'qris'/);
  assert.match(sql, /v_existing\.payment_method <> p_payment_method or v_existing\.gateway_method <> p_gateway_method/);
});

test('checkout memeriksa kedua status admin dan kepemilikan order sebelum akses service role', () => {
  for (const route of ['checkout/gateway', 'checkout/qris', 'ppob/postpaid/pay']) {
    const source = read(`src/app/api/${route}/route.ts`);
    assert.match(source, /topup_payment_methods/, `${route} status metode`);
    assert.match(source, /payment_channel_fees/, `${route} status biaya`);
    assert.match(source, /methodState\?\.is_active === false \|\| feeState\?\.is_active === false/, `${route} menonaktifkan channel`);
    assert.match(source, /ownedOrder/, `${route} verifikasi pemilik`);
    assert.match(source, /\.eq\(['"]user_id['"], user\.id\)/, `${route} owner binding`);
    assert.match(source, /ownedOrder\.status (?:!==|===) ['"]PENDING['"]/, `${route} status pending`);
  }
});

test('webhook menolak environment belum siap dan memulihkan order CANCELLED hanya setelah konfirmasi berbayar', () => {
  const source = read(webhook);
  assert.match(source, /if \(!isGatewayConfigured\(\)\) return NextResponse\.json\(\{ ok: false \}, \{ status: 503 \}\);/);
  assert.match(source, /const recovering = \["FAILED", "CANCELLED"\]\.includes\(order\.status\) && !order\.paid_at/);
  assert.match(source, /ORDER_NOT_CONFIRMED/);
  const guardIndex = source.indexOf('ORDER_NOT_CONFIRMED');
  const fulfillmentIndex = source.indexOf('fulfillPpobOrder(order.id)');
  assert.ok(guardIndex >= 0 && fulfillmentIndex > guardIndex, 'fulfillment harus setelah guard paid_at');
});

test('status polling tidak mengakhiri pembayaran saat Core API error atau belum terverifikasi', () => {
  const source = read('src/app/api/orders/[id]/status/route.ts');
  assert.match(source, /if \(!isGatewayConfigured\(\) \|\| !lookupId\) return NextResponse\.json\(\{ status: "PENDING" \}\)/);
  assert.match(source, /detail\.status === "pending" && order\.qris_expired_at/);
  assert.match(source, /fraudStatus === "deny" \|\| fraudStatus === "challenge"/);
  assert.match(source, /refreshed\?\.status \|\| "PENDING"/);
  assert.match(source, /catch \(error: any\)[\s\S]{0,700}status: "PENDING"/);
});

test('rekonsiliasi admin dan cron memulihkan settlement hanya lewat RPC ledger existing', () => {
  for (const route of ['reconciliation/cron', 'admin/reconciliation/run']) {
    const source = read(`src/app/api/${route}/route.ts`);
    assert.match(source, /recoverableTopupStatuses = \[["']EXPIRED["'], ["']CANCELLED["'], ["']REJECTED["']\]/);
    assert.match(source, /provider\.txn_id[\s\S]{0,300}provider\.order_id[\s\S]{0,300}providerAmount === internalAmount/);
    assert.match(source, /fraudStatus === ["']deny["'] \|\| fraudStatus === ["']challenge["']/);
    assert.match(source, /rpc\(["']confirm_gateway_topup["']/);
    assert.match(source, /rpc\(["']confirm_gateway_payment["']/);
    assert.match(source, /ORDER_NOT_CONFIRMED/);
    assert.match(source, /internal_status: internalStatus/);
    assert.doesNotMatch(source, /\.from\(["']wallets["']\)/);
    assert.doesNotMatch(source, /balance\s*:/i);
  }
});

test('fallback Snap Top Up menyimpan metadata resume dan expiry secara lengkap', () => {
  const source = read('src/app/api/topup/route.ts');
  assert.match(source, /const resumePayload: Record<string, unknown> = \{[\s\S]{0,500}gateway_snap_redirect_url: snapRedirectUrl[\s\S]{0,500}expires_at: effectiveExpiry/);
  assert.match(source, /if \(snapTxnId\) resumePayload\.provider_txn_id = snapTxnId;/);
  assert.match(source, /\.eq\("id", topupId\)\.in\("status", \["PENDING", "VERIFYING"\]\)/);
});

test('error gateway memakai pesan ramah dan log tersanitasi tanpa kredensial', () => {
  const midtrans = read('src/lib/midtrans.ts');
  assert.match(midtrans, /CHANNEL_NOT_ACTIVATED/);
  assert.match(midtrans, /Metode ini sedang tidak tersedia\. Silakan pilih metode lain\./);
  assert.match(midtrans, /redactResponseBody/);
  assert.match(midtrans, /redactSensitiveText/);
  assert.match(midtrans, /MIDTRANS_SERVER_KEY/);
  assert.doesNotMatch(midtrans, /console\.(?:log|error|warn)\([^\n]*process\.env\.MIDTRANS_(?:SERVER|CLIENT)_KEY\s*\)/);

  const routes = ['topup', 'checkout/gateway', 'checkout/qris', 'ppob/postpaid/pay'];
  for (const route of routes) {
    const source = read(`src/app/api/${route}/route.ts`);
    assert.match(source, /gateway\?\.customerMessage/, `${route} memakai pesan tersanitasi`);
    assert.doesNotMatch(source, /error\s*:[^\n]*(?:gatewayError|statusError)\.message|error\s*:[^\n]*\bString\((?:gatewayError|statusError)/i, `${route} tidak membocorkan error gateway mentah`);
  }
});
