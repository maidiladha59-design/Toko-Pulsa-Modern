import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const root = process.cwd();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const ENV_NAMES = ['MIDTRANS_SERVER_KEY', 'MIDTRANS_CLIENT_KEY', 'MIDTRANS_IS_PRODUCTION'];
const originalEnv = Object.fromEntries(ENV_NAMES.map((name) => [name, process.env[name]]));

function transpile(source) {
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

function dataUrl(source) {
  return `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
}

const methodsUrl = dataUrl(transpile(read('src/lib/payment-methods.ts')));
const midtransSource = transpile(read('src/lib/midtrans.ts'))
  .replace('from "./payment-methods";', `from "${methodsUrl}";`);
const midtrans = await import(dataUrl(midtransSource));
const methods = await import(methodsUrl);

function setEnv({ serverKey = 'kunci-unit-test-bukan-kunci-nyata', clientKey = '', production = false } = {}) {
  process.env.MIDTRANS_SERVER_KEY = serverKey;
  process.env.MIDTRANS_CLIENT_KEY = clientKey;
  process.env.MIDTRANS_IS_PRODUCTION = String(production);
}

function restoreEnv() {
  for (const name of ENV_NAMES) {
    if (originalEnv[name] === undefined) delete process.env[name];
    else process.env[name] = originalEnv[name];
  }
}

const ACTIVE = ['bsi_va', 'cimb_va', 'bni_va', 'bri_va', 'mandiri_bill', 'permata_va', 'gopay', 'qris'];
const CHANNELS = {
  bsi_va: 'bsi_va', cimb_va: 'cimb_va', bni_va: 'bni_va', bri_va: 'bri_va',
  mandiri_bill: 'echannel', permata_va: 'permata_va', gopay: 'gopay', qris: 'gopay',
};

test('v112 unit: registry tepat delapan metode aktif dan menolak BCA/metode lama', () => {
  assert.deepEqual(methods.ACTIVE_PAYMENT_METHODS.map((method) => method.code), ACTIVE);
  assert.deepEqual([...midtrans.GATEWAY_METHODS], ACTIVE);
  for (const method of ACTIVE) assert.equal(midtrans.isGatewayMethod(method), true);
  for (const method of ['bca_va', 'credit_card', 'shopeepay', 'indomaret', 'alfamart', 'akulaku', 'dana', 'ovo', 'cimb_niaga_va']) {
    assert.equal(midtrans.isGatewayMethod(method), false, method);
  }
  assert.equal(midtrans.GATEWAY_PROVIDER, 'midtrans');
});

test('v112 unit: Mandiri Bill memakai echannel dan GoPay/QRIS memakai gopay', () => {
  for (const method of ACTIVE) {
    assert.deepEqual(midtrans.getSnapEnabledPayments(method), [CHANNELS[method]], method);
  }
  assert.throws(() => midtrans.getSnapEnabledPayments('bca_va'), /GATEWAY_METHOD_NOT_SUPPORTED/);
});

test('v112 unit: signature SHA512 resmi ditolak jika order, status, nominal, atau kunci berubah', () => {
  setEnv({ serverKey: 'kunci-unit-test-signature' });
  const input = { orderId: 'INV-UNIT-1', statusCode: '200', grossAmount: '15750.00' };
  const signature = crypto.createHash('sha512')
    .update(`${input.orderId}${input.statusCode}${input.grossAmount}${process.env.MIDTRANS_SERVER_KEY}`)
    .digest('hex');
  assert.equal(midtrans.verifySignature({ ...input, signatureKey: signature }), true);
  assert.equal(midtrans.verifySignature({ ...input, signatureKey: 'deadbeef' }), false);
  assert.equal(midtrans.verifySignature({ ...input, orderId: 'LAIN', signatureKey: signature }), false);
  assert.equal(midtrans.verifySignature({ ...input, grossAmount: '99999.00', signatureKey: signature }), false);
  const body = { order_id: input.orderId, status_code: input.statusCode, gross_amount: input.grossAmount, signature_key: signature };
  assert.equal(midtrans.verifyGatewayWebhookSignature(JSON.stringify(body)), true);
  assert.equal(midtrans.verifyGatewayWebhookSignature(JSON.stringify({ ...body, gross_amount: '99999.00' })), false);
  assert.equal(midtrans.verifyGatewayWebhookSignature(JSON.stringify({ ...body, status_code: '201' })), false);
  process.env.MIDTRANS_SERVER_KEY = 'kunci-unit-test-berbeda';
  assert.equal(midtrans.verifyGatewayWebhookSignature(JSON.stringify(body)), false);
  restoreEnv();
});

test('v112 unit: signature tidak dapat diverifikasi tanpa Server Key', () => {
  setEnv({ serverKey: '' });
  assert.equal(midtrans.verifySignature({ orderId: 'A', statusCode: '200', grossAmount: '1000', signatureKey: 'x' }), false);
  restoreEnv();
});

test('v112 unit: Snap menolak konfigurasi, nominal, order id, dan item tidak valid', async () => {
  setEnv({ serverKey: '' });
  const missing = await midtrans.createSnapTransaction({ orderId: 'INV-UNIT-1', grossAmount: 10000, method: 'bni_va' });
  assert.equal(missing.success, false);
  assert.equal(missing.code, 'NOT_CONFIGURED');

  setEnv();
  for (const request of [
    { orderId: '', grossAmount: 10000, method: 'bni_va' },
    { orderId: 'A'.repeat(51), grossAmount: 10000, method: 'bni_va' },
    { orderId: 'INV-UNIT-1', grossAmount: 0, method: 'bni_va' },
    { orderId: 'INV-UNIT-1', grossAmount: 10000, method: 'bca_va' },
    { orderId: 'INV-UNIT-1', grossAmount: 10000, method: 'bni_va', itemDetails: [{ id: 'A', name: 'A', price: 5000 }] },
  ]) {
    const result = await midtrans.createSnapTransaction(request);
    assert.equal(result.success, false);
    assert.equal(result.code, 'VALIDATION');
  }
  restoreEnv();
});

test('v112 unit: setiap metode membuat Snap dengan enabled_payments satu kanal resmi', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ token: 'token-unit', redirect_url: 'https://app.sandbox.midtrans.com/snap/v1/token-unit' }), {
      status: 201, headers: { 'Content-Type': 'application/json' },
    });
  };
  setEnv({ production: false });
  try {
    for (const method of ACTIVE) {
      const result = await midtrans.createSnapTransaction({ orderId: `INV-UNIT-${method}`, grossAmount: 10000, method });
      assert.equal(result.success, true, method);
      assert.equal(result.data.token, 'token-unit');
    }
    assert.equal(calls.length, ACTIVE.length);
    for (const [index, method] of ACTIVE.entries()) {
      const call = calls[index];
      assert.equal(call.url, 'https://app.sandbox.midtrans.com/snap/v1/transactions');
      assert.deepEqual(call.body.enabled_payments, [CHANNELS[method]]);
      assert.deepEqual(call.body.expiry, { unit: 'minutes', duration: ['gopay', 'qris'].includes(method) ? 60 : 1440 });
      assert.equal(call.body.transaction_details.gross_amount, 10000);
      assert.match(call.init.headers.Authorization, /^Basic /);
      assert.ok(call.init.headers['Idempotency-Key'].length <= 46);
      assert.doesNotMatch(JSON.stringify(call.init.headers), /kunci-unit-test-bukan-kunci-nyata/);
    }
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv();
  }
});

test('v112 unit: Production memakai URL Snap Production dan idempotency stabil', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ token: 'token-prod', redirect_url: 'https://app.midtrans.com/snap/v1/token-prod' }), { status: 201 });
  };
  setEnv({ production: true });
  try {
    const request = { orderId: 'INV-UNIT-STABLE', grossAmount: 10000, method: 'mandiri_bill' };
    await midtrans.createSnapTransaction(request);
    await midtrans.createSnapTransaction(request);
    assert.equal(calls[0].url, 'https://app.midtrans.com/snap/v1/transactions');
    assert.equal(calls[0].init.headers['Idempotency-Key'], calls[1].init.headers['Idempotency-Key']);
    assert.deepEqual(JSON.parse(calls[0].init.body).enabled_payments, ['echannel']);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv();
  }
});

test('v112 unit: redirect_url host asing ditolak sebagai respons tidak valid', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ token: 'token', redirect_url: 'https://example.com/token' }), { status: 201 });
  setEnv();
  try {
    const result = await midtrans.createSnapTransaction({ orderId: 'INV-UNIT-1', grossAmount: 10000, method: 'qris' });
    assert.equal(result.success, false);
    assert.equal(result.code, 'INVALID_RESPONSE');
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv();
  }
});

test('v112 unit: kanal nonaktif memakai pesan persis dan log tersanitasi tanpa kunci/PII', async () => {
  const serverKey = 'kunci-server-rahasia-unit-test';
  const clientKey = 'kunci-client-rahasia-unit-test';
  const originalFetch = globalThis.fetch;
  const rawBody = JSON.stringify({
    status_code: '402',
    status_message: `payment channel is not activated ${serverKey}`,
    error_messages: [`Bearer token-rahasia ${clientKey}`],
    customer_details: { email: 'pelanggan@example.com', phone: '081234567890' },
    credentials: { authorization: `Basic ${Buffer.from(`${serverKey}:`).toString('base64')}` },
    access_token: 'token-pribadi', signature_key: 'signature-pribadi',
    va_numbers: [{ bank: 'bni', va_number: '1234567890123456' }],
    actions: [{ url: 'https://example.com/redirect?token=rahasia' }],
  });
  globalThis.fetch = async () => new Response(rawBody, { status: 402, headers: { 'Content-Type': 'application/json' } });
  setEnv({ serverKey, clientKey, production: true });
  try {
    const result = await midtrans.createSnapTransaction({ orderId: 'INV-UNIT-DIAG', grossAmount: 10000, method: 'bni_va' });
    assert.equal(result.success, false);
    assert.equal(result.code, 'CHANNEL_NOT_ACTIVATED');
    assert.equal(result.message_id, 'Metode ini sedang tidak tersedia. Silakan pilih metode lain.');
    assert.equal(result.statusCode, 402);
    assert.ok(result.responseBody.length <= 4000);
    const body = JSON.parse(result.responseBody);
    assert.equal(body.customer_details, '[REDACTED]');
    assert.equal(body.credentials, '[REDACTED]');
    assert.equal(body.access_token, '[REDACTED]');
    assert.equal(body.signature_key, '[REDACTED]');
    assert.equal(body.va_numbers, '[REDACTED]');
    assert.deepEqual(body.actions, [{ url: '[REDACTED]' }]);
    for (const secret of [serverKey, clientKey, 'token-rahasia', 'pelanggan@example.com', '081234567890', '1234567890123456']) {
      assert.doesNotMatch(result.responseBody, new RegExp(secret));
      assert.doesNotMatch(result.message_debug, new RegExp(secret));
    }

    await assert.rejects(
      () => midtrans.createGatewayTransaction('INV-UNIT-DIAG-2', 10000, 'bni_va'),
      (error) => {
        assert.ok(error instanceof midtrans.GatewayError);
        assert.equal(error.code, 'CHANNEL_NOT_ACTIVATED');
        assert.equal(error.customerMessage, 'Metode ini sedang tidak tersedia. Silakan pilih metode lain.');
        assert.equal(error.endpoint, 'https://app.midtrans.com/snap/v1/transactions');
        assert.equal(error.paymentChannel, 'bni_va');
        assert.equal(error.responseBody, result.responseBody);
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv();
  }
});

test('v112 unit: status Core memakai order/transaction id dan memetakan settlement/capture', async () => {
  const originalFetch = globalThis.fetch;
  setEnv();
  try {
    const empty = await midtrans.getTransactionStatus('');
    assert.equal(empty.success, false);
    assert.equal(empty.code, 'VALIDATION');

    for (const transactionStatus of ['settlement', 'capture']) {
      globalThis.fetch = async (url) => {
        assert.equal(url, 'https://api.sandbox.midtrans.com/v2/txn-unit/status');
        return Response.json({
          status_code: '200', transaction_id: 'txn-unit', order_id: 'INV-UNIT-1',
          gross_amount: '10000.00', transaction_status: transactionStatus, fraud_status: 'accept',
          settlement_time: '2026-11-29 10:00:00',
        });
      };
      const detail = await midtrans.getGatewayTransactionDetail('txn-unit');
      assert.equal(detail.txn_id, 'txn-unit');
      assert.equal(detail.order_id, 'INV-UNIT-1');
      assert.equal(detail.amount, 10000);
      assert.equal(detail.status, 'completed');
      assert.equal(detail.completed_at, '2026-11-29T03:00:00.000Z');
    }
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv();
  }
});

test('v112 unit: wrapper Snap tidak mengarang transaction_id/VA/QR sebelum status Midtrans', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ token: 'token-unit', redirect_url: 'https://app.sandbox.midtrans.com/snap/v1/token-unit' }, { status: 201 });
  setEnv();
  try {
    const result = await midtrans.createGatewayTransaction('INV-UNIT-1', 10000, 'qris');
    assert.equal(result.txn_id, '');
    assert.equal(result.payment_number, undefined);
    assert.equal(result.qr_string, undefined);
    assert.equal(result.redirect_url, 'https://app.sandbox.midtrans.com/snap/v1/token-unit');
    assert.equal(result.status, 'pending');
    await assert.rejects(() => midtrans.createGatewayTransaction('INV-UNIT-1', 10000, 'gopay', {
      itemDetails: [{ id: 'A', name: 'A', price: 5000 }],
    }), /GATEWAY_ITEM_TOTAL_MISMATCH/);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv();
  }
});

test('v112 unit: environment mismatch hanya memperingatkan jenis key, tidak nilainya', () => {
  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (message) => warnings.push(message);
  setEnv({ serverKey: 'Mid-server-unit-production', clientKey: 'SB-Mid-client-unit-sandbox', production: false });
  try {
    midtrans.isGatewayConfigured();
    assert.ok(warnings.some((message) => message.includes('Server Key dikenali sebagai production')));
    assert.ok(warnings.some((message) => message.includes('environment yang berbeda')));
    setEnv({ serverKey: 'SB-Mid-server-unit-sandbox', clientKey: 'Mid-client-unit-production', production: false });
    midtrans.isGatewayConfigured();
    assert.ok(warnings.some((message) => message.includes('Client Key dikenali sebagai production')));
    assert.doesNotMatch(warnings.join(' '), /Mid-server-unit-production|SB-Mid-client-unit-sandbox|Mid-client-unit-production|SB-Mid-server-unit-sandbox/);
  } finally {
    console.warn = originalWarn;
    restoreEnv();
  }
});

test('v112 unit: status gagal dan status provider dikenali tanpa menurunkan status tidak dikenal', async () => {
  const originalFetch = globalThis.fetch;
  setEnv();
  try {
    for (const transactionStatus of ['pending', 'authorize', 'expire', 'cancel', 'deny', 'failure', 'refund', 'partial_refund', 'unknown']) {
      globalThis.fetch = async () => Response.json({
        status_code: '200', transaction_id: 'txn-unit', order_id: 'INV-UNIT-1', gross_amount: '10000',
        transaction_status: transactionStatus, fraud_status: 'accept',
      });
      const detail = await midtrans.getGatewayTransactionDetail('txn-unit');
      const expected = {
        pending: 'pending', authorize: 'pending', expire: 'expired', cancel: 'canceled', deny: 'failed',
        failure: 'failed', refund: 'refunded', partial_refund: 'partially_refunded', unknown: 'pending',
      }[transactionStatus];
      assert.equal(detail.status, expected, transactionStatus);
    }
    globalThis.fetch = async () => Response.json({ status_code: '401', status_message: 'Unauthorized' }, { status: 401 });
    const result = await midtrans.getTransactionStatus('txn-unit');
    assert.equal(result.success, false);
    assert.equal(result.code, 'AUTH_INVALID');
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv();
  }
});
