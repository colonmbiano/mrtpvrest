const express = require('express');
const { prisma } = require('@mrtpvrest/database');
const { authenticate, requireAdmin, requireTenantAccess } = require('../middleware/auth.middleware');
const { validateBody } = require('../lib/validate');
const { upsertIntegrationSchema } = require('../schemas/integrations.schema');
const router = express.Router();

const INTEGRATION_TYPES = {
  MERCADOPAGO: { label: 'Pago digital (Mercado Pago)', fields: ['accessToken', 'publicKey', 'webhookSecret'], icon: '💳' },
  STRIPE:      { label: 'Tarjeta bancaria',      fields: ['secretKey', 'publicKey', 'webhookSecret'], icon: '🌍' },
  WHATSAPP:    { label: 'Mensajería (Chatbot)', fields: ['provider', 'token', 'phoneNumberId', 'verifyToken', 'wabaId', 'ownerPhone'], icon: '💬' },
  CLOUDINARY:  { label: 'Fotos', fields: ['cloudName', 'apiKey', 'apiSecret'], icon: '☁️' },
  RAPPI:       { label: 'Delivery webhook', fields: ['apiKey', 'storeId'], icon: '🛵' },
};

const NON_SECRET_CONFIG_KEYS = new Set([
  'provider', 'phoneNumberId', 'verifyToken', 'wabaId', 'ownerPhone',
  'cloudName', 'storeId', 'collectorId', 'accountName', 'accountEmail',
  'accountNickname', 'siteId',
]);

async function fetchMercadoPagoAccountInfo(accessToken, fetchImpl = globalThis.fetch) {
  if (!accessToken || typeof accessToken !== 'string' || typeof fetchImpl !== 'function') return null;
  try {
    const res = await fetchImpl('https://api.mercadopago.com/users/me', {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined,
    });
    if (!res.ok) return null;
    const me = await res.json();
    if (!me || !me.id) return null;
    return {
      collectorId: String(me.id),
      accountName: [me.first_name, me.last_name].filter(Boolean).join(' ') || me.nickname || null,
      accountEmail: me.email || null,
      accountNickname: me.nickname || null,
      siteId: me.site_id || 'MLM',
    };
  } catch {
    return null;
  }
}

// GET integraciones del restaurante actual
router.get('/', authenticate, requireTenantAccess, requireAdmin, async (req, res) => {
  try {
    const restaurantId = req.user?.restaurantId || req.restaurantId;
    const configs = await prisma.integrationConfig.findMany({
      where: { restaurantId }
    });

    // Enmascarar credenciales sensibles antes de enviar al frontend, pero
    // conservar visibles los metadatos informativos de la cuenta conectada.
    const safeConfigs = configs.map(c => {
      let parsed = {};
      try { parsed = JSON.parse(c.config); } catch {}
      const masked = {};
      Object.keys(parsed).forEach(k => {
        const v = parsed[k];
        if (NON_SECRET_CONFIG_KEYS.has(k)) {
          masked[k] = v;
        } else {
          masked[k] = typeof v === 'string' && v.length > 8
            ? v.substring(0, 4) + '••••' + v.slice(-4)
            : v;
        }
      });
      return { ...c, config: masked };
    });

    res.json({ integrations: safeConfigs, types: INTEGRATION_TYPES });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/integrations/mercadopago/status — Verifica la conexión real con la API de Mercado Pago
router.get('/mercadopago/status', authenticate, requireTenantAccess, requireAdmin, async (req, res) => {
  try {
    const restaurantId = req.user?.restaurantId || req.restaurantId;
    const existing = await prisma.integrationConfig.findUnique({
      where: { restaurantId_type: { restaurantId, type: 'MERCADOPAGO' } },
    });
    if (!existing) {
      return res.json({ configured: false, enabled: false, connected: false });
    }
    let cfg = {};
    try { cfg = existing.config ? JSON.parse(existing.config) : {}; } catch {}
    if (!cfg.accessToken) {
      return res.json({ configured: false, enabled: existing.enabled, mode: existing.mode, connected: false });
    }

    const account = await fetchMercadoPagoAccountInfo(cfg.accessToken);
    if (!account) {
      return res.json({
        configured: true,
        enabled: existing.enabled,
        mode: existing.mode,
        connected: false,
        error: 'No se pudo autenticar el Access Token contra Mercado Pago.',
      });
    }

    // Si faltaba collectorId o metadatos en la fila, los persistimos automáticamente
    if (cfg.collectorId !== account.collectorId || cfg.accountEmail !== account.accountEmail) {
      const nextCfg = { ...cfg, ...account };
      await prisma.integrationConfig.update({
        where: { restaurantId_type: { restaurantId, type: 'MERCADOPAGO' } },
        data: { config: JSON.stringify(nextCfg) },
      }).catch(() => {});
    }

    res.json({
      configured: true,
      enabled: existing.enabled,
      mode: existing.mode,
      connected: true,
      account,
      webhookUrl: `${process.env.BACKEND_URL || 'https://api.mrtpvrest.com'}/api/store/webhook/mercadopago`,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// PUT guardar/actualizar integración (Por Restaurante)
router.put('/:type', authenticate, requireTenantAccess, requireAdmin, validateBody(upsertIntegrationSchema), async (req, res) => {
  try {
    const { enabled, mode, config } = req.body;
    const type = req.params.type.toUpperCase();

    if (!INTEGRATION_TYPES[type]) return res.status(400).json({ error: 'Tipo de integración no soportado' });

    const restaurantId = req.user?.restaurantId || req.restaurantId;

    // El GET enmascara credenciales (ej. "APP_••••3914"). Si el frontend reenvía
    // ese valor enmascarado (o vacío) al guardar — p.ej. al solo activar el
    // toggle sin re-teclear el token — NO debemos sobreescribir el valor real.
    // Fusionamos con lo ya guardado conservando el secreto existente.
    const existing = await prisma.integrationConfig.findUnique({
      where: { restaurantId_type: { restaurantId, type } },
    });
    let prevConfig = {};
    try { prevConfig = existing?.config ? JSON.parse(existing.config) : {}; } catch {}

    const isMasked = (v) => typeof v === 'string' && v.includes('•');
    const mergedConfig = { ...prevConfig };
    Object.keys(config || {}).forEach((k) => {
      const v = config[k];
      if (v === '' || v === null || v === undefined || isMasked(v)) return; // conserva el previo
      mergedConfig[k] = v;
    });

    let account = null;
    if (type === 'MERCADOPAGO' && mergedConfig.accessToken) {
      account = await fetchMercadoPagoAccountInfo(mergedConfig.accessToken);
      if (account) {
        Object.assign(mergedConfig, account);
      }
    }

    const normalizedMode = mode === 'live' ? 'production' : (mode || existing?.mode || 'sandbox');

    await prisma.integrationConfig.upsert({
      where: { restaurantId_type: { restaurantId, type } },
      update: {
        enabled,
        mode: normalizedMode,
        config: JSON.stringify(mergedConfig)
      },
      create: {
        restaurantId,
        type,
        enabled: enabled || false,
        mode: normalizedMode,
        config: JSON.stringify(mergedConfig)
      }
    });

    res.json({
      ok: true,
      message: `Configuración de ${type} actualizada`,
      ...(account ? { account } : {}),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
