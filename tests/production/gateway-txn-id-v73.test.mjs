import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('v73 migration adds orders.gateway_txn_id and topups.provider_txn_id', () => {
  const sql = read('supabase/migrations_v73_gateway_txn_id.sql');
  assert.match(sql, /alter table public\.orders[\s\S]*add column if not exists gateway_txn_id text/i);
  assert.match(sql, /alter table public\.topups[\s\S]*add column if not exists provider_txn_id text/i);
});

test('v112 order creation persists Snap redirect and only saves transaction_id when Midtrans returns one', () => {
  for (const file of [
    'src/app/api/checkout/gateway/route.ts',
    'src/app/api/checkout/qris/route.ts',
    'src/app/api/ppob/postpaid/pay/route.ts',
  ]) {
    const source = read(file);
    assert.match(source, /gateway_snap_redirect_url\s*:\s*snapRedirectUrl/, file);
    assert.match(source, /if\s*\(payment\.txn_id\)\s*updatePayload\.gateway_txn_id\s*=\s*payment\.txn_id;/, file);
    assert.match(source, /redirect_url\s*:\s*snapRedirectUrl/, file);
    assert.doesNotMatch(source, /gateway_txn_id\s*:\s*payment\.txn_id/, `${file} must not require an immediate Core transaction id`);
  }
});

test('v112 status polling, webhook and reconciliation can discover Snap transactions by order id', () => {
  const status = read('src/app/api/orders/[id]/status/route.ts');
  assert.match(status, /const lookupId = order\.gateway_txn_id \|\| order\.gateway_reference \|\| order\.order_number;/);
  assert.match(status, /getGatewayTransactionDetail\(lookupId\)/);
  const webhook = read('src/app/api/payments/midtrans/webhook/route.ts');
  assert.match(webhook, /\.eq\("provider_order_id", orderId\)/);
  assert.match(webhook, /getGatewayTransactionDetail\(transactionId\)/);
  const cron = read('src/app/api/reconciliation/cron/route.ts');
  assert.match(cron, /topup\.provider_txn_id \|\| topup\.provider_order_id/);
  assert.match(cron, /order\.gateway_txn_id \|\| order\.gateway_reference \|\| order\.order_number/);
});
