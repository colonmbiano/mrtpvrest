'use strict';

// Piloto de cobro directo sin split: usa las credenciales de la aplicación
// del propio vendedor. Si hay comisión de marketplace, la opción no se ofrece.
function cardBrickPublicKey(env, restaurantId, key) {
  if (env.MARKETPLACE_CARD_BRICKS_ENABLED !== 'true' || env.MARKETPLACE_PAYMENT_NETWORK_ENABLED !== 'true'
    || env.MARKETPLACE_ISOLATED === 'true' || String(env.MARKETPLACE_COMMISSION_BPS).trim() !== '0' || typeof key !== 'string' || !/^(APP_USR|TEST)-[a-zA-Z0-9-]{10,100}$/.test(key)
    || !String(env.MARKETPLACE_CARD_BRICKS_MERCHANTS || '').split(',').map(x => x.trim()).includes(restaurantId)) return null;
  return key;
}
const plain = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).every(k => keys.includes(k));
function normalizeCardToken(body) {
  if (!plain(body, ['token', 'payment_method_id', 'issuer_id', 'installments', 'payer'])
    || typeof body.token !== 'string' || !/^[a-zA-Z0-9_-]{10,256}$/.test(body.token)
    || typeof body.payment_method_id !== 'string' || !/^[a-zA-Z0-9_-]{1,30}$/.test(body.payment_method_id)
    || !Number.isInteger(body.installments) || body.installments < 1 || body.installments > 24
    || !plain(body.payer, ['email', 'identification']) || typeof body.payer.email !== 'string'
    || body.payer.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.payer.email)) return null;
  const issuer = body.issuer_id;
  if (issuer !== undefined && !/^\d{1,20}$/.test(String(issuer))) return null;
  const id = body.payer.identification;
  if (id !== undefined && (!plain(id, ['type', 'number']) || typeof id.type !== 'string' || !/^[A-Z0-9_-]{1,20}$/i.test(id.type)
    || typeof id.number !== 'string' || !/^[A-Z0-9-]{1,30}$/i.test(id.number))) return null;
  return { token: body.token, payment_method_id: body.payment_method_id, ...(issuer !== undefined ? { issuer_id: String(issuer) } : {}),
    installments: body.installments, payer: { email: body.payer.email, ...(id ? { identification: { type: id.type, number: id.number } } : {}) } };
}
module.exports = { cardBrickPublicKey, normalizeCardToken };
