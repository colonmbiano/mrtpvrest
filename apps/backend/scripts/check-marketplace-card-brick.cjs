'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { cardBrickPublicKey, normalizeCardToken } = require('../src/lib/marketplace-card-brick');
const { createMarketplacePaymentGateway } = require('../src/lib/marketplace-payment-gateway');
const env = { MARKETPLACE_CARD_BRICKS_ENABLED: 'true', MARKETPLACE_PAYMENT_NETWORK_ENABLED: 'true',
  MARKETPLACE_CARD_BRICKS_MERCHANTS: 'master-test', MARKETPLACE_COMMISSION_BPS: '0' };
const publicKey = 'TEST-test-only-public-key';
const card = { token: 'test_token_only', payment_method_id: 'visa', installments: 1, payer: { email: 'buyer@example.test' } };
test('disabled by default, restricted per merchant, isolated network denied', () => {
  assert.equal(cardBrickPublicKey({}, 'master-test', publicKey), null);
  assert.equal(cardBrickPublicKey(env, 'other-tenant', publicKey), null);
  assert.equal(cardBrickPublicKey({ ...env, MARKETPLACE_ISOLATED: 'true' }, 'master-test', publicKey), null);
  assert.equal(cardBrickPublicKey(env, 'master-test', publicKey), publicKey);
  assert.equal(cardBrickPublicKey({ ...env, MARKETPLACE_COMMISSION_BPS: '500' }, 'master-test', publicKey), null);
});
test('only token and permitted fields: rejects arbitrary price, raw card and unsupported installments', () => {
  assert.deepEqual(normalizeCardToken(card), card);
  for (const installments of [1, 2, 3, 6, 12, 18, 24]) {
    assert.equal(normalizeCardToken({ ...card, installments }).installments, installments);
  }
  for (const invalid of [{ ...card, transaction_amount: 0.01 }, { ...card, card_number: 'test' }, { ...card, cvv: 'test' },
    { ...card, payer: { ...card.payer, cardholder: 'test' } }, { ...card, installments: 0 }, { ...card, installments: 25 }, { ...card, installments: 1.5 }, { ...card, installments: '3' }, { ...card, token: '' }]) {
    assert.equal(normalizeCardToken(invalid), null);
  }
});
test('gateway sends only expected server amount, commission and stable idempotency key', async () => {
  const calls = [];
  const gateway = await createMarketplacePaymentGateway({ restaurantId: 'master-test', env,
    prismaClient: { integrationConfig: { findFirst: async () => ({ restaurantId: 'master-test', mode: 'sandbox',
      config: JSON.stringify({ accessToken: 'NOT_A_REAL_TOKEN', collectorId: '123' }) }) } },
    request: async (url, init) => { calls.push({ url, init }); return { ok: true, json: async () => ({ id: 123, status: 'pending' }) }; } });
  const input = { orderId: 'test-order', card: normalizeCardToken(card), totalCents: 246920, feeCents: 12346,
    currency: 'MXN', idempotencyKey: 'marketplace-v1:test-order:checkout', notificationUrl: 'https://example.test/webhook' };
  const result = await gateway.createCardPayment(input);
  assert.deepEqual(result, { paymentId: '123', status: 'pending' });
  assert.equal(calls[0].url, 'https://api.mercadopago.com/v1/payments');
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.transaction_amount, 2469.2);
  assert.equal(body.application_fee, 123.46);
  assert.equal(body.external_reference, 'test-order');
  assert.equal(calls[0].init.headers['X-Idempotency-Key'], input.idempotencyKey);
  assert.equal(body.three_d_secure_mode, 'optional');
  await assert.rejects(gateway.createCardPayment({ ...input, totalCents: 0 }));
  assert.equal(calls.length, 1);
  await gateway.createCardPayment({ ...input, card: normalizeCardToken({ ...card, installments: 6 }), feeCents: 0 });
  const multiple = JSON.parse(calls[1].init.body);
  assert.equal('application_fee' in multiple, false);
  assert.equal(multiple.installments, 6);
  assert.equal(multiple.transaction_amount, 2469.2);
});

test('invalid installments preserves the provider rejection code without leaking provider data', async () => {
  const gateway = await createMarketplacePaymentGateway({ restaurantId: 'master-test', env,
    prismaClient: { integrationConfig: { findFirst: async () => ({ restaurantId: 'master-test', mode: 'sandbox',
      config: JSON.stringify({ accessToken: 'NOT_A_REAL_TOKEN', collectorId: '123' }) }) } },
    request: async () => ({ ok: true, json: async () => ({ id: 123, status: 'rejected',
      status_detail: 'cc_rejected_invalid_installments', privateField: 'not exposed' }) }) });
  assert.deepEqual(await gateway.createCardPayment({ orderId: 'test-order', card, totalCents: 246920, feeCents: 0,
    currency: 'MXN', idempotencyKey: 'test-key', notificationUrl: 'https://example.test/webhook' }),
    { paymentId: '123', status: 'rejected', rejectionReason: 'INVALID_INSTALLMENTS' });
});
