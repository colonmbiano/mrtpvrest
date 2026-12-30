const { resolveSaleWeight, isSoldByWeight, weightDisplayName } = require('../../../../packages/config/weight-sale');
const { validateQuantityGroups, compactQuantityModifiers, modifierSnapshotKey } = require('../lib/quantity-modifiers');
/**
 * store.routes.js — API Pública para la Tienda del Cliente
 *
 * Rutas:
 *   GET  /api/store/menu           → Menú público (categorías + productos activos)
 *   GET  /api/store/info           → Datos básicos del restaurante/sucursal
 *   POST /api/store/orders         → Crear pedido online
 *   GET  /api/store/orders/:id     → Seguimiento de pedido
 *
 * Identificación de restaurante (en orden de prioridad):
 *   1. Query ?r={slug}  |  ?restaurantId={id}
 *   2. Query ?l={id}    |  ?locationId={id}
 *   3. Header x-restaurant-id / x-restaurant-slug
 */

const express = require('express');
const { createHash } = require('node:crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { prisma } = require('@mrtpvrest/database');
const {
  resolveProviderForRestaurant,
  getProviderForRestaurant,
  instantiateFromIntegration,
} = require('../lib/payment-providers');
const { toWhatsappNumber } = require('@mrtpvrest/config/phone');
// Cálculo de envío: fuente única compartida con el chatbot de WhatsApp.
const { resolveComboSelection } = require('../lib/money');
const { loadPromoWindowConfig, itemPromoActive } = require('../lib/promo-window');
const { computeDeliveryFee } = require('../lib/delivery-fee');
const { filterLiveBanners } = require('../lib/banner-schedule');
const { nextOrderNumber } = require('../lib/order-number');
const { verifyTableToken } = require('../lib/table-qr');
const { webRoundTabWhere, canTakeWebRound, heldOrderRoundId } = require('../lib/table-status');
const { sendOrderPaidEmail } = require('../lib/order-confirmation-mailer');
const { consumePaidOrder } = require('../services/order-inventory.service');
const { computeOpenState } = require('../utils/storeHours');
const { authenticate } = require('../middleware/auth.middleware');
const { addLoyaltyPoints, genLoyaltyQr, getTier, normalizeLoyaltyPhone } = require('../services/loyalty.service');
const { isMilestoneEnabled, processCustomerMilestone } = require('../services/loyalty-milestone.service');
const { runOrderDictationSmart } = require('../services/order-dictation.service');
const { createStoreDeliveryPin } = require('../lib/store-delivery-pin');
const { decodeStoreLogo } = require('../lib/public-store-logo');
// PIN de entrega de pedidos propios a domicilio (STORE_DELIVERY_PIN_MODE): el
// comprador lo recibe al crear el pedido y en su historial; el repartidor lo pide.
const storeDeliveryPin = createStoreDeliveryPin();
const router = express.Router();

// Throttle ligero del parseo de pedidos por IA (público). Protege la cuota de
// Groq del restaurante (BYOK) ante abuso. En memoria, por restaurante.
const parseRate = new Map();
function checkParseRate(restaurantId, limit = 200, windowMs = 60 * 60 * 1000) {
  const now = Date.now();
  const r = parseRate.get(restaurantId);
  if (!r || now > r.resetAt) {
    parseRate.set(restaurantId, { count: 1, resetAt: now + windowMs });
    return true;
  }
  r.count += 1;
  return r.count <= limit;
}

// Resuelve el cliente final autenticado a partir del header Authorization
// (opcional). No bloquea si falta o es inválido — el storefront permite pedir
// como invitado. Solo acepta usuarios role CUSTOMER de ESTE restaurante.
async function resolveCustomerId(req, restaurantId) {
  try {
    const h = req.headers.authorization;
    if (!h || !h.startsWith('Bearer ')) return null;
    const payload = jwt.verify(h.split(' ')[1], process.env.JWT_SECRET);
    const userId = payload.userId || payload.id;
    if (!userId) return null;
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, restaurantId: true, isActive: true },
    });
    if (!user || !user.isActive || user.role !== 'CUSTOMER') return null;
    if (user.restaurantId !== restaurantId) return null;
    return user.id;
  } catch { return null; }
}

// ¿La petición viene de un CAJERO/STAFF autenticado de ESTE restaurante?
// Un pedido capturado por staff NO queda sujeto al horario del storefront ni al
// mínimo de compra: el cajero procesa pedidos reales que ya llegaron, a
// cualquier hora. El JWT está firmado, así que confiar en `restaurantId`/`role`
// del payload es seguro. Los clientes públicos (role CUSTOMER, o sin token)
// siguen respetando horario y mínimo.
const STAFF_ROLES = ['OWNER', 'ADMIN', 'MANAGER', 'CASHIER', 'WAITER', 'SUPER_ADMIN'];
function isAuthedStaff(req, restaurantId) {
  try {
    const h = req.headers.authorization;
    if (!h || !h.startsWith('Bearer ')) return false;
    const p = jwt.verify(h.split(' ')[1], process.env.JWT_SECRET);
    return p.restaurantId === restaurantId && STAFF_ROLES.includes(p.role);
  } catch { return false; }
}

// ¿La petición viene de un KIOSKO FÍSICO vinculado a ESTE restaurante?
// `source: 'KIOSK'` exenta al pedido de reglas pensadas para internet (tienda
// cerrada, saturación, mínimo de compra, confirmación de mesa), así que no basta
// con declararlo en el body: el kiosko manda el JWT de dispositivo que obtiene
// al vincularse (POST /api/devices/create + /api/devices/auth). Devuelve:
//   { device }             → kiosko activo de este restaurante (y sucursal)
//   { invalidToken: true } → JWT vencido o mal firmado: el kiosko lo renueva
//   {}                     → sin JWT de kiosko: el pedido se trata como ONLINE
async function resolveKioskDevice(req, restaurant, location) {
  const h = req.headers.authorization;
  if (!h || !h.startsWith('Bearer ')) return {};
  let payload;
  try {
    payload = jwt.verify(h.split(' ')[1], process.env.JWT_SECRET);
  } catch {
    return { invalidToken: true };
  }
  if (!payload?.isDevice) return {};
  const device = await prisma.device.findUnique({
    where: { id: String(payload.deviceId || payload.userId || '') },
    select: {
      id: true, type: true, isActive: true, tenantId: true, locationId: true,
      location: { select: { restaurantId: true, isActive: true } },
    },
  });
  if (!device || !device.isActive || device.type !== 'KIOSK') return {};
  // Device.tenantId sale de quien lo creó: exigirlo igual al del restaurante
  // corta un Device dado de alta en otro tenant sobre una sucursal ajena.
  if (device.tenantId !== restaurant.tenantId) return {};
  if (device.location?.restaurantId !== restaurant.id || !device.location.isActive) return {};
  if (location && device.locationId !== location.id) return {};
  return { device };
}

// ── Anti-fraude: rate limit por kiosko ───────────────────────────────────
// Cache en memoria de pedidos PENDING por kiosko (Device). Si un mismo kiosko
// crea muchas órdenes sin pagar en ventana corta, lo bloqueamos. Para
// multi-instancia en Railway necesitaríamos Redis, pero 1 instancia
// alcanza para el caso típico.
//
// Ajustable via env:
//   KIOSK_RATE_LIMIT_PENDING (default 8)
//   KIOSK_RATE_WINDOW_MS     (default 10 min = 600000)
const KIOSK_RATE_LIMIT = parseInt(process.env.KIOSK_RATE_LIMIT_PENDING || '8', 10);
const KIOSK_RATE_WINDOW_MS = parseInt(process.env.KIOSK_RATE_WINDOW_MS || '600000', 10);
const kioskPendingCache = new Map(); // deviceId → number[] (timestamps)

function checkKioskRate(deviceId) {
  if (!deviceId) return { ok: true };
  const now = Date.now();
  const list = (kioskPendingCache.get(deviceId) || []).filter((t) => now - t < KIOSK_RATE_WINDOW_MS);
  if (list.length >= KIOSK_RATE_LIMIT) {
    return { ok: false, count: list.length };
  }
  list.push(now);
  kioskPendingCache.set(deviceId, list);
  return { ok: true, count: list.length };
}

// Limpieza periódica del cache (cada 15 min) — evita crecimiento ilimitado.
setInterval(() => {
  const now = Date.now();
  for (const [id, list] of kioskPendingCache.entries()) {
    const filtered = list.filter((t) => now - t < KIOSK_RATE_WINDOW_MS);
    if (filtered.length === 0) kioskPendingCache.delete(id);
    else kioskPendingCache.set(id, filtered);
  }
}, 15 * 60 * 1000).unref?.();

// ── Freno de saturación ───────────────────────────────────────────────────
// Con la cocina al tope, los canales remotos (tienda online y bot de WhatsApp)
// dejan de aceptar pedidos nuevos para no prometer entregas imposibles. Se
// cuentan los pedidos ABIERTOS del restaurante (cualquier canal: el TPV también
// carga la cocina) creados en las últimas 2h. La ventana evita que pedidos
// zombis (p. ej. CONFIRMED que nadie cerró) dejen el freno puesto para siempre.
// El tope vive en RestaurantConfig.maxOpenOrders (null/0 = sin freno) y el
// TPV/kiosko NUNCA se bloquean: el staff decide en persona si acepta más.
const SATURATION_WINDOW_MS = 2 * 60 * 60 * 1000;
const SATURATION_OPEN_STATUSES = ['PENDING', 'CONFIRMED', 'PREPARING', 'PACKING'];
const DEFAULT_SATURATED_MESSAGE =
  '⚠️ Estamos recibiendo muchos pedidos y la cocina va al tope. Por favor inténtalo de nuevo en unos minutos 🙏';

async function countOpenKitchenOrders(restaurantId) {
  return prisma.order.count({
    where: {
      restaurantId,
      status: { in: SATURATION_OPEN_STATUSES },
      createdAt: { gte: new Date(Date.now() - SATURATION_WINDOW_MS) },
    },
  });
}

// ── Helper: resolver restaurante + sucursal desde query/headers ──────────────
async function resolveStore(req, res) {
  const restaurantId   = req.headers['x-restaurant-id']   || req.query.restaurantId;
  const restaurantSlug = req.headers['x-restaurant-slug'] || req.query.r;
  const locationId     = req.headers['x-location-id']     || req.query.l || req.query.locationId;

  if (!restaurantId && !restaurantSlug && !locationId) {
    res.status(400).json({ error: 'Se requiere restaurantId, slug (r) o locationId (l).' });
    return null;
  }

  let restaurant = null;

  try {
    if (restaurantId) {
      restaurant = await prisma.restaurant.findUnique({ where: { id: restaurantId } });
    } else if (restaurantSlug) {
      restaurant = await prisma.restaurant.findUnique({ where: { slug: restaurantSlug } });
    } else if (locationId) {
      const loc = await prisma.location.findUnique({ where: { id: locationId }, select: { restaurantId: true } });
      if (loc) restaurant = await prisma.restaurant.findUnique({ where: { id: loc.restaurantId } });
    }

    if (!restaurant) {
      res.status(404).json({ error: 'Restaurante no encontrado.' });
      return null;
    }

    if (!restaurant.isActive) {
      res.status(403).json({ error: 'Este restaurante no está disponible.' });
      return null;
    }

    let location = null;
    if (locationId) {
      location = await prisma.location.findUnique({
        where: { id: locationId, restaurantId: restaurant.id }
      });
      if (location && !location.isActive) {
        res.status(403).json({ error: 'Esta sucursal se encuentra inactiva.' });
        return null;
      }
    }

    return { restaurant, location };
  } catch (e) {
    console.error('[store] resolveStore error:', e.message);
    res.status(500).json({ error: 'Error al identificar el restaurante.' });
    return null;
  }
}

// ── GET /api/store/logo ──────────────────────────────────────────────────────
// El logo se guarda como data URL en base64 (admin "Mi marca"). Aquí se sirve
// como imagen para quien necesita una URL https: el catálogo del marketplace
// (lib/marketplace-catalog.js) enlaza a esta ruta. Solo PNG/JPEG/WebP válidos;
// el logo ya es público vía /api/store/info, así que no expone nada nuevo.
router.get('/logo', async (req, res) => {
  try {
    const store = await resolveStore(req, res);
    if (!store) return;
    const image = decodeStoreLogo(store.restaurant.logoUrl);
    if (!image) return res.status(404).end();
    res.set('Content-Type', image.contentType);
    res.set('X-Content-Type-Options', 'nosniff');
    // helmet() pone CORP same-origin por defecto; el logo se incrusta desde otro
    // origen (el sitio del marketplace), así que esta respuesta lo abre.
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    res.set('Cache-Control', 'public, max-age=300');
    return res.send(image.bytes);
  } catch {
    return res.status(503).json({ error: 'Logo no disponible.' });
  }
});

// ── GET /api/store/info ──────────────────────────────────────────────────────
router.get('/info', async (req, res) => {
  const store = await resolveStore(req, res);
  if (!store) return;
  const { restaurant, location } = store;

  // Cargamos la configuración específica del restaurante (marca)
  const config = await prisma.restaurantConfig.findUnique({ where: { restaurantId: restaurant.id } });

  // ¿Hay alguna pasarela de pago en línea habilitada para este restaurante?
  const onlinePaymentEnabled = !!(await prisma.integrationConfig.findFirst({
    where: { restaurantId: restaurant.id, enabled: true, type: { in: ['MERCADOPAGO', 'STRIPE'] } },
    select: { id: true },
  }));

  // Cargamos el Tenant padre para flags globales (hasWebStore)
  let tenantConfig = { hasWebStore: false, whatsappNumber: null };
  if (restaurant.tenantId) {
    const tenant = await prisma.tenant.findUnique({
      where: { id: restaurant.tenantId },
      select: { hasWebStore: true, whatsappNumber: true },
    });
    if (tenant) tenantConfig = tenant;
  }

  res.json({
    id:       restaurant.id,
    name:     restaurant.name,
    slug:     restaurant.slug,
    logo:     restaurant.logoUrl  || null,
    phone:    config?.phone       || restaurant.phone    || null,
    address:  config?.address     || restaurant.address  || null,
    location: location ? { id: location.id, name: location.name, address: location.address } : null,
    hasWebStore:    tenantConfig.hasWebStore,
    whatsappNumber: config?.whatsappNumber || tenantConfig.whatsappNumber,
    whatsappOrder: {
      enabled: Boolean(config?.whatsappOrderingEnabled && (config?.whatsappNumber || tenantConfig.whatsappNumber)),
      number: (config?.whatsappNumber || tenantConfig.whatsappNumber) ? toWhatsappNumber((config?.whatsappNumber || tenantConfig.whatsappNumber), config?.countryCode) : null
    },
    storefrontTheme: (() => { const t = config?.storefrontTheme; const map = { MOCHI: "KAWAII", BENTO: "HALO", POCKET: "BRUTALIST", WAGBA: "ANTOJO" }; return map[t] || t || "KAWAII"; })(),
    primaryColor:    restaurant.accentColor || "#ff5c35",
    heroImageUrl:    config?.storefrontHeroUrl || null,
    currency:        config?.currency || "MXN",
    currencyLocale:  config?.currencyLocale || "es-MX",

    // Gancho de registro: puntos de bienvenida. 0 = sin bono; el storefront
    // solo anuncia el gancho cuando es > 0.
    welcomeBonusPoints: config?.welcomeBonusPoints || 0,

    // Estado de la tienda — el storefront debe bloquear pedidos si está cerrada.
    // isOpen se calcula combinando el override manual y el horario automático.
    // El mensaje dinámico (cierre por horario) tiene prioridad sobre el manual.
    ...(() => {
      const openState = computeOpenState(config);
      return {
        isOpen:        openState.isOpen,
        closedMessage: openState.message || config?.closedMessage || null,
        nextOpen:      openState.nextOpen,
      };
    })(),

    // ¿Se puede pagar en línea (tarjeta) en esta tienda?
    onlinePayment: onlinePaymentEnabled,

    // Freno de saturación: si está activo y la cocina va al tope, el
    // storefront/bot pueden avisar ANTES del checkout (el POST /orders lo
    // rechaza igual con 429 STORE_SATURATED, esto es solo cortesía de UX).
    ...(config?.maxOpenOrders > 0
      ? {
          saturated: (await countOpenKitchenOrders(restaurant.id)) >= config.maxOpenOrders,
          saturatedMessage: config.saturatedMessage?.trim() || DEFAULT_SATURATED_MESSAGE,
        }
      : { saturated: false }),

    // Reglas de pedido visibles para el cliente
    minOrderAmount:    config?.minOrderAmount ?? 0,
    estimatedDelivery: config?.estimatedDelivery ?? 40,

    // Configuración de envío (el storefront calcula la vista previa; el backend
    // recalcula y manda la verdad al crear la orden).
    delivery: {
      mode:         config?.deliveryMode || 'FLAT',
      flatFee:      config?.deliveryFee ?? 0,
      freeFrom:     config?.freeDeliveryFrom ?? null, // envío gratis por monto de compra
      baseFee:      config?.deliveryBaseFee ?? 0,
      perKm:        config?.deliveryPerKm ?? 0,
      freeRadiusKm: config?.deliveryFreeRadiusKm ?? null,
      maxKm:        config?.deliveryMaxKm ?? null,
      origin: (config?.originLat != null && config?.originLng != null)
        ? { lat: config.originLat, lng: config.originLng }
        : null,
    },
  });
});

// ── GET /api/store/menu ──────────────────────────────────────────────────────
// Canal de la petición para filtrar el catálogo: el kiosk se identifica por el
// header x-kiosk-terminal-id o por ?source=KIOSK. La web no manda ninguno.
function requestIsKiosk(req) {
  if (req.headers['x-kiosk-terminal-id'] != null) return true;
  return String(req.query?.source || '').toUpperCase() === 'KIOSK';
}

router.get('/menu', async (req, res) => {
  const store = await resolveStore(req, res);
  if (!store) return;
  const { restaurant } = store;

  try {
    const [categories, rawItems, promoCfg] = await Promise.all([
      prisma.category.findMany({
        where: { restaurantId: restaurant.id, isActive: true },
        orderBy: { sortOrder: 'asc' },
        select: { id: true, name: true, description: true, imageUrl: true, sortOrder: true },
      }),
      prisma.menuItem.findMany({
        // Desactivar una categoría la oculta junto con sus productos (también en
        // kiosko), igual que el catálogo del marketplace.
        where: {
          restaurantId: restaurant.id, isAvailable: true, category: { is: { isActive: true } },
          ...(requestIsKiosk(req) ? { availableOnKiosk: true } : { availableOnline: true }),
        },
        select: {
          id: true, name: true, description: true, price: true, soldByWeight: true, saleUnit: true, minWeightKg: true,
          isPromo: true, promoPrice: true, imageUrl: true,
          promoStartTime: true, promoEndTime: true, activeDays: true,
          categoryId: true, isCombo: true,
          _count: { select: { reactions: true } }, // "me gusta" del platillo
          variants: {
            where: { isAvailable: true },
            select: { id: true, name: true, price: true },
            orderBy: { price: 'asc' },
          },
          complements: {
            where: { isAvailable: true },
            select: { id: true, name: true, price: true },
          },
          modifierGroups: {
            select: {
              id: true, name: true, groupType: true,
              required: true, multiSelect: true,
              minSelection: true, maxSelection: true,
              // Exponemos isAvailable para pintar el extra como "Agotado" en el
              // modal (NO lo filtramos: queremos mostrarlo deshabilitado, no
              // ocultarlo, para que el cliente sepa que existe pero no hay).
              modifiers: {
                select: { id: true, name: true, priceAdd: true, isAvailable: true },
              },
            },
          },
          comboComponents: {
            orderBy: { sortOrder: 'asc' },
            select: {
              id: true, name: true, minSelect: true, maxSelect: true, isRequired: true, sortOrder: true,
              options: {
                where: { isAvailable: true },
                orderBy: { sortOrder: 'asc' },
                select: {
                  id: true, priceDelta: true, optionMenuItemId: true,
                  optionMenuItem: { select: { id: true, name: true, imageUrl: true } },
                },
              },
            },
          },
        },
      }),
      loadPromoWindowConfig(prisma, restaurant.id),
    ]);

    // Ventana horaria de promos (por item: override propio o corte global):
    // fuera del horario, el platillo promo se oculta de la tienda/kiosko
    // (mismo criterio que el catálogo del TPV).
    const now = new Date();
    const visible = rawItems.filter(i => !i.isPromo || itemPromoActive(i, promoCfg, now));
    res.set('Cache-Control', 'no-store');
    // Aplanamos el _count de reacciones a un simple reactionCount.
    const items = visible.map(({ _count, ...i }) => ({ ...i, reactionCount: _count?.reactions ?? 0 }));

    // Agrupar items por categoría
    const categoriesWithItems = categories.map(cat => ({
      ...cat,
      items: items.filter(i => i.categoryId === cat.id),
    }));

    // Items disponibles con categoría activa que NO quedaron en ninguna categoría
    // de esta lista (dato inconsistente, p. ej. categoría de otro restaurante).
    // Sin esto, los temas que solo renderizan category.items los ocultaban →
    // "la tienda no muestra productos". Los de categoría inactiva ya no llegan aquí.
    const shownIds = new Set(categoriesWithItems.flatMap(c => c.items.map(i => i.id)));
    const orphanItems = items.filter(i => !shownIds.has(i.id));
    if (orphanItems.length > 0) {
      categoriesWithItems.push({
        id: '__sin_categoria__',
        name: 'Menú',
        description: null,
        imageUrl: null,
        sortOrder: 9999,
        items: orphanItems,
      });
    }

    res.json({ categories: categoriesWithItems, items });
  } catch (e) {
    console.error('[store] GET /menu error:', e.message);
    res.status(500).json({ error: 'Error al obtener el menú.' });
  }
});

// ── POST /api/store/menu/:itemId/react ───────────────────────────────────────
// Alterna el "me gusta" anónimo de un platillo. El cliente se identifica por un
// id generado en su navegador (localStorage); el @@unique(menuItemId, clientId)
// impide contar doble. Público (sin auth), scoped por el slug de la tienda.
router.post('/menu/:itemId/react', async (req, res) => {
  const store = await resolveStore(req, res);
  if (!store) return;
  const { restaurant } = store;

  try {
    const clientId = String(req.body?.clientId || '').trim().slice(0, 64);
    if (!clientId) return res.status(400).json({ error: 'clientId requerido' });
    const on = req.body?.on !== false; // por defecto reacciona; on:false quita

    // El platillo debe existir y ser del restaurante de la tienda.
    const item = await prisma.menuItem.findFirst({
      where: { id: req.params.itemId, restaurantId: restaurant.id },
      select: { id: true },
    });
    if (!item) return res.status(404).json({ error: 'Platillo no encontrado' });

    if (on) {
      // Idempotente: si ya existía la reacción de este navegador, no duplica.
      await prisma.dishReaction.createMany({
        data: [{ restaurantId: restaurant.id, menuItemId: item.id, clientId }],
        skipDuplicates: true,
      });
    } else {
      await prisma.dishReaction.deleteMany({ where: { menuItemId: item.id, clientId } });
    }

    const reactionCount = await prisma.dishReaction.count({ where: { menuItemId: item.id } });
    res.json({ reactionCount, reacted: on });
  } catch (e) {
    console.error('[store] react:', e.message);
    res.status(500).json({ error: 'No se pudo registrar la reacción' });
  }
});

// ── POST /api/store/parse-order ──────────────────────────────────────────────
// Interpreta texto libre (p.ej. un mensaje de WhatsApp) y lo convierte en items
// del menú. Reusa el MISMO motor del dictado por voz del TPV
// (runOrderDictationSmart): usa la Groq key BYOK del restaurante con fallback a
// reglas. Público (identifica la tienda por ?r=slug), para que el bridge de
// WhatsApp (packages/wa-orders) no tenga que manejar ninguna API key.
//
// Body: { text }
// Resp: { items: [{ menuItemId, quantity, name? }], unmatched: [string], ok }
router.post('/parse-order', async (req, res) => {
  const store = await resolveStore(req, res);
  if (!store) return;
  const { restaurant } = store;

  const text = typeof req.body?.text === 'string' ? req.body.text : req.body?.prompt;
  if (!text || !text.trim()) {
    return res.status(400).json({ error: 'text requerido' });
  }
  if (!checkParseRate(restaurant.id)) {
    return res.status(429).json({ error: 'Demasiadas solicitudes de parseo. Intenta más tarde.', code: 'PARSE_RATE_LIMIT' });
  }

  try {
    // Modelo para pedidos escritos de WhatsApp usando Gemini
    const result = await runOrderDictationSmart({
      prompt: text,
      restaurantId: restaurant.id,
      model: process.env.WA_PARSE_MODEL || process.env.ORDER_PARSE_MODEL || 'gemini-2.5-flash',
    });
    return res.json({
      ok: !!result.ok,
      items: Array.isArray(result.items) ? result.items : [],
      unmatched: Array.isArray(result.unresolved) ? result.unresolved : [],
    });
  } catch (e) {
    // Nunca rompemos el flujo del bot por un fallo de IA; devolvemos vacío.
    console.error('[store] POST /parse-order:', e?.message || e);
    return res.json({ ok: false, items: [], unmatched: [text.trim()], error: e?.message });
  }
});

// ── GET /api/store/locations ─────────────────────────────────────────────────
router.get('/locations', async (req, res) => {
  const restaurantSlug = req.query.r;
  if (!restaurantSlug) return res.status(400).json({ error: 'Slug (r) requerido.' });

  try {
    const restaurant = await prisma.restaurant.findUnique({
      where: { slug: restaurantSlug },
      include: {
        locations: {
          where: { isActive: true },
          select: {
            id: true,
            name: true,
            slug: true,
            address: true,
            phone: true,
            businessType: true,
            autoPromoEnabled: true,
            // Tipos de pedido habilitados por sucursal (gating en el checkout).
            hasDelivery: true,
            hasTakeaway: true,
            hasTableMap: true,
            // Banners de promociones de la sucursal. Los temas del storefront
            // los leen en locations[].banners para mostrar el carrusel.
            banners: {
              where: { isActive: true },
              orderBy: { sortOrder: 'asc' },
              select: {
                id: true, imageUrl: true, title: true, description: true,
                linkType: true, linkValue: true,
                scheduleDays: true, scheduleStart: true, scheduleEnd: true,
                dateFrom: true, dateTo: true,
              },
            },
          }
        }
      }
    });

    if (!restaurant) return res.status(404).json({ error: 'Restaurante no encontrado.' });

    // Filtrado por programación (día de la semana, rango horario y de fechas)
    // en hora local de la tienda. Lógica compartida en lib/banner-schedule
    // (soporta ventanas que cruzan medianoche, ej. 22:00-02:00).
    const locations = restaurant.locations.map((loc) => ({
      ...loc,
      banners: filterLiveBanners(loc.banners),
    }));

    res.json(locations);
  } catch (e) {
    console.error('[store] GET /locations error:', e.message);
    res.status(500).json({ error: 'Error al obtener sucursales.' });
  }
});

// Similitud de carritos por multiconjunto de menuItemId (con cantidades):
// unidades compartidas / unidades del carrito mayor. 1.0 = idénticos, 0 = nada
// en común. La usa el dedupe por chat de WhatsApp: en el duplicado real
// #1230/#1244 (2026-07-05) el segundo pedido repetía 7 de 9 unidades → 0.78.
function orderItemSimilarity(newItems, existingItems) {
  const tally = (list) => {
    const m = new Map();
    for (const it of list || []) {
      if (!it?.menuItemId) continue;
      m.set(it.menuItemId, (m.get(it.menuItemId) || 0) + Math.max(1, Number(it.quantity) || 1));
    }
    return m;
  };
  const a = tally(newItems);
  const b = tally(existingItems);
  let totalA = 0, totalB = 0, shared = 0;
  for (const v of a.values()) totalA += v;
  for (const v of b.values()) totalB += v;
  for (const [id, qty] of a) shared += Math.min(qty, b.get(id) || 0);
  const denom = Math.max(totalA, totalB);
  return denom > 0 ? shared / denom : 0;
}

// Respuesta de replay para un pedido que YA existe (mismo shape que el 201 de
// creación, para que el bot/storefront lo traten como éxito sin crear nada).
function sendDedupReplay(res, order, dedupReason) {
  res.setHeader('X-Dedup-Replay', 'true');
  return res.status(201).json({
    id:          order.id,
    orderNumber: order.orderNumber,
    status:      order.status,
    total:       order.total,
    discount:    order.discount,
    pointsUsed:  order.pointsUsed || 0,
    pointsDiscount: 0,
    tip:         order.tip,
    estimatedMinutes: order.estimatedMinutes || 30,
    deliveryPin: storeDeliveryPin.pinForCustomer(order),
    couponWarnings: [],
    deduped: true,
    dedupReason,
  });
}

// Aviso al DUEÑO por WhatsApp de un pedido web (o de una ronda web sumada a una
// cuenta). Opt-in por tenant. Número normalizado con lada aquí porque el envío
// por integración no antepone la lada. Best-effort: la orden ya existe.
function sendOwnerOrderAlert(config, restaurantId, order, heading) {
  const alertNumber = config?.orderAlertEnabled
    ? toWhatsappNumber(config.orderAlertWhatsapp || config.phone, config.countryCode)
    : '';
  if (!alertNumber) return;
  const typeLabel = order.orderType === 'DELIVERY'
    ? '🛵 Domicilio'
    : order.orderType === 'DINE_IN'
      ? `🍽 Mesa ${order.tableNumber ?? ''}`.trim()
      : '🥡 Para llevar';
  const itemsTxt = (order.items || [])
    .map((it) => `• ${it.quantity}× ${it.menuItem?.name || 'Producto'}`)
    .join('\n');
  const addr = order.orderType === 'DELIVERY' && order.deliveryAddress ? `\n📍 ${order.deliveryAddress}` : '';
  const totalTxt = `$${Number(order.total || 0).toLocaleString('es-MX')}`;
  const alertMsg =
    `${heading}\n${typeLabel}\n\n${itemsTxt}\n\n` +
    `*Total: ${totalTxt}*${addr}\n` +
    `Cliente: ${order.customerName || 's/n'}${order.customerPhone ? ` · ${order.customerPhone}` : ''}`;
  require('../services/notifications.service')
    .sendOrderWhatsApp(restaurantId, alertNumber, alertMsg)
    .catch((e) => console.error('[store] aviso al dueño:', e.message));
}

// Pedido de mesa por QR que se suma a la cuenta abierta de su mesa como una
// ronda más (ver POST /orders). La ronda la escribe el mismo núcleo que las
// rondas del TPV (orders.routes appendWebRoundToTab): va a cocina como ronda y
// se cobra con la cuenta, nunca aparte.
//
// Idempotencia: la tienda no manda clientOrderId, así que el id de la ronda se
// deriva del comensal + carrito (la firma del dedupe anti doble-submit) + la
// ventana de tiempo, y se busca en la ventana actual y en la anterior. Un doble
// toque no crea dos rondas; dos comensales de la misma mesa que piden lo mismo
// a la vez (otro nombre o teléfono) sí cuentan aparte, como con las órdenes.
async function appendToOpenTab(req, res, ctx) {
  const { tab, itemsData, subtotal, signature, customerName, customerPhone, notes,
    loyaltyUserId, couponWarnings, config, windowMs } = ctx;
  const { appendWebRoundToTab } = require('./orders.routes');
  const bucket = Math.floor(Date.now() / windowMs);
  const roundIdFor = (b) => `qr-${createHash('sha256')
    .update(JSON.stringify([tab.restaurantId, tab.id, customerName, customerPhone, signature, b]))
    .digest('hex')}`;
  const findReplay = () => prisma.orderRound.findFirst({
    where: { id: { in: [roundIdFor(bucket), roundIdFor(bucket - 1)] }, orderId: tab.id },
  });
  const respond = (round, extra = {}) => res.status(201).json({
    id:          tab.id,
    orderNumber: tab.orderNumber,
    status:      tab.status,
    // Lo de ESTA ronda: el comensal no ve el total de la cuenta de la mesa.
    total:       subtotal,
    discount:    0,
    pointsUsed:  0,
    pointsDiscount: 0,
    tip:         0,
    estimatedMinutes: tab.estimatedMinutes || 30,
    couponWarnings,
    awaitingTableConfirmation: false,
    appendedToOpenTab: true,
    roundNumber: round.roundNumber,
    ...extra,
  });
  const replay = async () => {
    const prior = await findReplay();
    if (!prior) return null;
    res.setHeader('X-Dedup-Replay', 'true');
    return respond(prior, { deduped: true });
  };

  const prior = await replay();
  if (prior) return prior;

  let result;
  try {
    result = await appendWebRoundToTab({
      tab, itemsData, roundId: roundIdFor(bucket), io: req.app.get('io'), customerName,
      appendNote: notes ? `Ronda QR (${customerName}): ${notes}` : null,
    });
  } catch (e) {
    // Doble envío que se cruzó en carrera: el primero ya guardó la ronda.
    if (e?.code === 'P2002') {
      const replayed = await replay();
      if (replayed) return replayed;
    }
    throw e;
  }
  const { updated, round } = result;

  // Lealtad: los puntos de lo que pidió el comensal, sobre su ronda.
  if (loyaltyUserId) {
    addLoyaltyPoints(loyaltyUserId, {
      id: tab.id, restaurantId: tab.restaurantId, orderNumber: tab.orderNumber, subtotal, discount: 0,
    }).catch(() => null);
  }

  const roundItems = (updated.items || []).filter((it) => it.roundId === round.id);
  sendOwnerOrderAlert(config, tab.restaurantId, {
    orderType: 'DINE_IN', tableNumber: tab.tableNumber, items: roundItems,
    total: subtotal, customerName, customerPhone,
  }, `🔔 *Ronda web en la cuenta #${tab.orderNumber}*`);

  // Hitos por cliente (gateado por env): cuenta la compra del comensal sin
  // reasignar la cuenta de la mesa, que es de quien la abrió.
  let milestoneReward = null;
  if (isMilestoneEnabled(tab.restaurantId)) {
    try {
      const r = await processCustomerMilestone(tab.restaurantId, {
        phone: customerPhone, name: customerName, total: subtotal,
      });
      milestoneReward = r?.reward || null;
    } catch (e) {
      console.error('[store] milestone reward error:', e.message);
    }
  }

  return respond(round, { status: updated.status, reward: milestoneReward });
}

// ── POST /api/store/orders ───────────────────────────────────────────────────
router.post('/orders', async (req, res) => {
  const store = await resolveStore(req, res);
  if (!store) return;
  const { restaurant, location } = store;

  // Configuración del restaurante: fuente de verdad para envío, mínimos y
  // estado abierto/cerrado. El bug previo usaba restaurant.deliveryFee (campo
  // inexistente) → el envío siempre cobraba $0.
  const config = await prisma.restaurantConfig.findUnique({ where: { restaurantId: restaurant.id } });

  // Modo ZONES: adjuntamos las zonas activas para que computeDeliveryFee ubique
  // la coordenada del cliente en su polígono (fuente de verdad server-side).
  if (config && config.deliveryMode === 'ZONES') {
    config.deliveryZones = await prisma.deliveryZone.findMany({
      where: { restaurantId: restaurant.id, active: true },
      orderBy: { priority: 'asc' },
    });
  }

  // Captura del TPV por un cajero autenticado: exenta de horario y mínimo
  // (procesa pedidos reales a cualquier hora). Ver isAuthedStaff arriba.
  const isStaff = isAuthedStaff(req, restaurant.id);

  const {
    items,
    customerName,
    customerPhone,
    customerEmail: rawCustomerEmail,
    orderType = 'DELIVERY',
    deliveryAddress,
    deliveryLat: rawLat,
    deliveryLng: rawLng,
    paymentMethod = 'CASH_ON_DELIVERY',
    notes,
    locationId: bodyLocationId,
    source: rawSource,
    tableNumber: rawTableNumber,
    // Token firmado del QR de mesa (ver lib/table-qr). Cuando viene, MANDA sobre
    // rawTableNumber: ata el pedido al tableId real en vez de al número.
    tableToken: rawTableToken,
    tip: rawTip,
    couponCode: rawCouponCode,
    loyaltyQrCode: rawLoyaltyQr,
    redeemPoints: rawRedeemPoints,
    redeemRewardId: rawRedeemRewardId,
  } = req.body;
  const deliveryLat = (rawLat != null && !Number.isNaN(Number(rawLat))) ? Number(rawLat) : null;
  const deliveryLng = (rawLng != null && !Number.isNaN(Number(rawLng))) ? Number(rawLng) : null;
  // Correo opcional del cliente para la confirmación de pedido por email.
  // Se ignora silenciosamente si viene vacío o con forma inválida (no bloquea
  // el pedido: el correo es un extra best-effort, no un requisito).
  const customerEmail = (() => {
    const e = typeof rawCustomerEmail === 'string' ? rawCustomerEmail.trim().toLowerCase() : '';
    return e && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) ? e : null;
  })();
  const tip = Math.max(0, Number(rawTip) || 0);
  const couponCode = typeof rawCouponCode === 'string' ? rawCouponCode.trim().toUpperCase() : '';
  const loyaltyQrCode = typeof rawLoyaltyQr === 'string' ? rawLoyaltyQr.trim() : '';
  // Fase 2 lealtad: puntos que el cliente quiere canjear como descuento.
  const redeemPoints = Math.max(0, Math.floor(Number(rawRedeemPoints) || 0));
  // Fase 3 lealtad: recompensa del catálogo (producto gratis o descuento fijo).
  const redeemRewardId = typeof rawRedeemRewardId === 'string' ? rawRedeemRewardId.trim() : '';

  const VALID_ORDER_TYPES = ['DELIVERY', 'TAKEOUT', 'DINE_IN'];
  const resolvedOrderType = VALID_ORDER_TYPES.includes(orderType) ? orderType : 'DELIVERY';
  // WHATSAPP: pedidos creados por el bridge de WhatsApp (packages/wa-orders).
  // Se comportan como ONLINE (respetan tienda abierta/cerrada y mínimo de
  // compra) y caen en el panel "Pedidos Web" del TPV como PENDING para que el
  // cajero los confirme antes de mandarlos a cocina.
  const VALID_SOURCES = ['ONLINE', 'KIOSK', 'WHATSAPP'];
  const requestedSource = VALID_SOURCES.includes(rawSource) ? rawSource : 'ONLINE';
  // KIOSK solo vale con el JWT del kiosko vinculado (ver resolveKioskDevice).
  // Sin él, el pedido sigue como ONLINE con las reglas de la tienda web: así un
  // `source: 'KIOSK'` escrito a mano no salta nada y los kioscos vinculados
  // antes de esta credencial siguen vendiendo mientras se vuelven a vincular.
  let kioskDevice = null;
  if (requestedSource === 'KIOSK') {
    const kiosk = await resolveKioskDevice(req, restaurant, location);
    if (kiosk.invalidToken) {
      return res.status(401).json({
        error: 'La sesión del kiosko venció. Vuelve a intentarlo.',
        code: 'KIOSK_DEVICE_TOKEN_INVALID',
      });
    }
    kioskDevice = kiosk.device || null;
  }
  const source = requestedSource === 'KIOSK' && !kioskDevice ? 'ONLINE' : requestedSource;
  // `let` porque el token firmado del QR puede sobreescribirlo con el número
  // real de la mesa a la que apunta (más abajo, ya con la mesa leída de la BD).
  let tableNumber = resolvedOrderType === 'DINE_IN' && rawTableNumber
    ? (Math.max(1, Math.min(999, parseInt(rawTableNumber) || 0)) || null)
    : null;
  const tableToken = typeof rawTableToken === 'string' ? rawTableToken.trim() : '';

  // ── Dedupe PERSISTENTE por chat de WhatsApp ────────────────────────────────
  // El bot manda clientOrderId con forma `wa:<hash16-del-chat>:<uuid>`: el hash
  // identifica el CHAT (sha1 del id @lid/@c.us, no reversible) y el uuid hace
  // único cada intento. Dos usos:
  //  1. El prefijo `wa:<hash>:` permite buscar en BD los pedidos RECIENTES del
  //     mismo chat: si Gemini re-emite CONFIRMED con un carrito muy parecido
  //     (comprobante de pago tardío, eco del historial) devolvemos el pedido
  //     existente en vez de crear otro. La guarda en memoria del bot solo cubre
  //     45 min y muere con cada restart; el duplicado real #1230/#1244
  //     (2026-07-05, $926 reembolsados) llegó a los 59 min. Esta red vive en BD.
  //  2. El @unique de clientOrderId corta replays EXACTOS (reintentos del bot)
  //     a nivel BD aunque expire la ventana (ver catch P2002 abajo).
  // Corre ANTES de los gates de tienda cerrada/saturación/turno: si el pedido
  // YA existe, la respuesta correcta es acusarlo, no un error. Solo aplica a
  // source=WHATSAPP con el formato exacto: storefront/kiosko no mandan
  // clientOrderId y un valor con otra forma se ignora (no se persiste).
  const botClientOrderId = (source === 'WHATSAPP'
    && typeof req.body.clientOrderId === 'string'
    && /^wa:[a-f0-9]{8,40}:[A-Za-z0-9-]{6,40}$/.test(req.body.clientOrderId))
    ? req.body.clientOrderId : null;
  if (botClientOrderId) {
    const chatPrefix = botClientOrderId.slice(0, botClientOrderId.lastIndexOf(':') + 1);
    const windowMin = parseInt(process.env.WHATSAPP_CHAT_DEDUP_MINUTES, 10) || 120;
    const minSimilarity = Number(process.env.WHATSAPP_CHAT_DEDUP_SIMILARITY) || 0.6;
    const chatCandidates = await prisma.order.findMany({
      where: {
        restaurantId: restaurant.id,
        source: 'WHATSAPP',
        // Un pedido CANCELADO no bloquea re-ordenar lo mismo.
        status: { not: 'CANCELLED' },
        clientOrderId: { startsWith: chatPrefix },
        createdAt: { gte: new Date(Date.now() - windowMin * 60_000) },
      },
      include: { items: { select: { menuItemId: true, quantity: true } } },
      orderBy: { createdAt: 'desc' },
      take: 5,
    });
    const newItems = Array.isArray(items) ? items : [];
    let dupChat = null;
    let dupSimilarity = 0;
    for (const cand of chatCandidates) {
      if (cand.clientOrderId === botClientOrderId) { dupChat = cand; dupSimilarity = 1; break; }
      const sim = orderItemSimilarity(newItems, cand.items);
      if (sim >= minSimilarity) { dupChat = cand; dupSimilarity = sim; break; }
    }
    if (dupChat) {
      // Carrito PARECIDO pero NO idéntico → probable CORRECCIÓN del cliente
      // (caso real #1230/#1244: pidió "papas gajo con arrachera", el bot metió
      // "Orden Arrachera 250gr" y al reenviar el pedido corregido se creaba un
      // segundo ticket). Además de no duplicar: se marca el ticket original con
      // nota ⚠️ y se avisa a la caja por socket para que un humano compare y
      // ajuste. Best-effort: un fallo aquí nunca rompe la respuesta de dedupe.
      let correctionFlagged = false;
      if (dupSimilarity < 0.999 && dupChat.clientOrderId !== botClientOrderId) {
        try {
          const ids = [...new Set(newItems.map((it) => it?.menuItemId).filter(Boolean))];
          const named = await prisma.menuItem.findMany({
            where: { id: { in: ids }, restaurantId: restaurant.id },
            select: { id: true, name: true },
          });
          const nameOf = new Map(named.map((m) => [m.id, m.name]));
          const resumen = newItems
            .filter((it) => it?.menuItemId)
            .map((it) => `${Math.max(1, Number(it.quantity) || 1)}x ${nameOf.get(it.menuItemId) || it.menuItemId}`)
            .join(', ');
          const horaMx = new Intl.DateTimeFormat('es-MX', {
            timeZone: 'America/Mexico_City', hour: '2-digit', minute: '2-digit',
          }).format(new Date());
          const nota = `⚠️ POSIBLE CORRECCIÓN (WhatsApp ${horaMx}): el cliente reenvió el pedido con cambios. Carrito reenviado: ${resumen}. Comparar con el ticket y ajustar.`;
          const updated = await prisma.order.update({
            where: { id: dupChat.id },
            data: { notes: [dupChat.notes, nota].filter(Boolean).join('\n') },
          });
          correctionFlagged = true;
          console.warn(`[store] Posible corrección vía WhatsApp sobre pedido ${dupChat.orderNumber} (similitud ${dupSimilarity.toFixed(2)}).`);
          const io = req.app.get('io');
          if (io) {
            // Mismo evento que ya escucha el TPV para refrescar el ticket.
            if (updated.locationId) {
              io.to(`restaurant:${restaurant.id}:location:${updated.locationId}:admins`).emit('order:updated', updated);
            } else {
              io.to(`restaurant:${restaurant.id}`).emit('order:updated', updated);
            }
          }
        } catch (flagErr) {
          console.error('[store] No se pudo marcar la posible corrección:', flagErr?.message || flagErr);
        }
      }
      console.warn(`[store] Dedupe por chat WhatsApp: pedido ${dupChat.orderNumber} ya existe para ${chatPrefix} (no se crea otro).`);
      res.setHeader('X-Dedup-Replay', 'true');
      return res.status(201).json({
        id:          dupChat.id,
        orderNumber: dupChat.orderNumber,
        status:      dupChat.status,
        total:       dupChat.total,
        discount:    dupChat.discount,
        pointsUsed:  dupChat.pointsUsed || 0,
        pointsDiscount: 0,
        tip:         dupChat.tip,
        estimatedMinutes: dupChat.estimatedMinutes || 30,
        deliveryPin: storeDeliveryPin.pinForCustomer(dupChat),
        couponWarnings: [],
        deduped: true,
        dedupReason: 'CHAT_WINDOW',
        correctionFlagged,
      });
    }
  }

  // Tienda cerrada: bloquear pedidos online (kioskos operan presencialmente y
  // no dependen de este flag). Considera override manual Y horario automático.
  // 423 Locked = recurso temporalmente no disponible.
  if (source !== 'KIOSK' && !isStaff && config) {
    const storeState = computeOpenState(config);
    if (!storeState.isOpen) {
      return res.status(423).json({
        error: storeState.message || config.closedMessage || 'La tienda está cerrada en este momento.',
        code: 'STORE_CLOSED',
      });
    }

    // Freno de saturación: con la cocina al tope, dejamos de aceptar pedidos
    // remotos (tienda online y bot de WhatsApp). El bot/storefront muestran el
    // `error` de la respuesta tal cual al cliente. Staff y kiosko no aplican.
    if (config.maxOpenOrders > 0) {
      const openCount = await countOpenKitchenOrders(restaurant.id);
      if (openCount >= config.maxOpenOrders) {
        return res.status(429).json({
          error: config.saturatedMessage?.trim() || DEFAULT_SATURATED_MESSAGE,
          code: 'STORE_SATURATED',
          openOrders: openCount,
          limit: config.maxOpenOrders,
        });
      }
    }
  }

  // Validaciones básicas
  if (!items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'El pedido debe tener al menos un producto.' });
  }
  if (!customerName?.trim()) {
    return res.status(400).json({ error: 'El nombre del cliente es requerido.' });
  }

  // Anti-fraude para kioskos: si un mismo kiosko envía más de N órdenes en
  // ventana corta sin pagar, bloqueamos. La llave es el Device autenticado,
  // no el id de la terminal de cobro (opcional y lo escribe cualquiera).
  if (source === 'KIOSK') {
    const rate = checkKioskRate(kioskDevice.id);
    if (!rate.ok) {
      return res.status(429).json({
        error: 'Demasiadas órdenes desde este kiosko. Intenta de nuevo en unos minutos.',
        code: 'KIOSK_RATE_LIMIT',
        deviceId: kioskDevice.id,
        currentCount: rate.count,
        limit: KIOSK_RATE_LIMIT,
      });
    }
  }
  if (resolvedOrderType === 'DELIVERY' && !deliveryAddress?.trim()) {
    return res.status(400).json({ error: 'La dirección de entrega es requerida.' });
  }

  // Resolver sucursal final. `location` ya viene validada contra el restaurante
  // por resolveStore; `bodyLocationId` llega crudo del cliente, así que hay que
  // validarla aquí antes de usarla: sin esto, el id de sucursal de otro tenant
  // se colaría al pedido (y ahora también al UPDATE de estado de la mesa). Si
  // no es válida la ignoramos y caemos a la sucursal principal de abajo. Un
  // kiosko autenticado sin sucursal en la petición pide en la suya.
  let resolvedLocationId = location?.id || kioskDevice?.locationId || null;
  if (!resolvedLocationId && bodyLocationId) {
    const fromBody = await prisma.location.findFirst({
      where: { id: String(bodyLocationId), restaurantId: restaurant.id, isActive: true },
      select: { id: true },
    });
    if (fromBody) resolvedLocationId = fromBody.id;
  }

  // Sin sucursal explícita (caso típico de WhatsApp y de tiendas con un solo
  // local que no mandan ?l): caer en la sucursal principal del restaurante. Si
  // la dejáramos en null, el pedido (a) no llega al room Socket de la caja
  // (restaurant:<id>:location:<loc>:admins) y (b) se filtra del panel del TPV
  // cuando la tablet tiene una sucursal activa (orders/admin filtra por
  // locationId) → el cajero NUNCA lo ve, ni en vivo ni al refrescar.
  if (!resolvedLocationId) {
    const primary = await prisma.location.findFirst({
      where: { restaurantId: restaurant.id, isActive: true },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    if (primary) resolvedLocationId = primary.id;
  }

  // REGLA: el bot de WhatsApp NO toma pedidos si no hay un TURNO DE CAJA abierto
  // en la sucursal. Antes, en el hueco entre "abre el negocio" (horario) y "el
  // cajero abre turno", el bot creaba pedidos huérfanos que ninguna caja cobra
  // ni cierra. El TPV ya exige turno abierto (requireActiveShift); esto alinea el
  // canal del bot. Scope: solo WHATSAPP (la tienda online/kiosko no se tocan) y
  // clientes (staff exento). El bot muestra el `error` tal cual al cliente.
  if (source === 'WHATSAPP' && !isStaff && resolvedLocationId) {
    const openShift = await prisma.cashShift.findFirst({
      where: { locationId: resolvedLocationId, isOpen: true },
      select: { id: true },
    });
    if (!openShift) {
      return res.status(409).json({
        error: 'Todavía no abrimos la caja 🙏. En cuanto abramos tomo tu pedido enseguida, ¡gracias por tu paciencia!',
        code: 'NO_ACTIVE_SHIFT',
      });
    }
  }

  try {
    // Ventana horaria de promos (por item: override propio o corte global):
    // fuera de ella los precios promocionales no aplican (el catálogo ya los
    // oculta; esto es el respaldo en el cobro).
    const promoCfg = await loadPromoWindowConfig(prisma, restaurant.id);
    // Verificar y calcular items desde la BD (nunca confiar en precios del cliente)
    const itemsData = await Promise.all(
      items.map(async ({ menuItemId, variantId, quantity = 1, weightKg: requestedWeightKg, notes: itemNotes, modifierIds, comboSelections }) => {
        if (!menuItemId) throw new Error('menuItemId requerido en cada item.');

        // findFirst (no findUnique): findUnique ignora silenciosamente los
        // filtros no-únicos, así que isAvailable/availableOnline no se aplicaban
        // y un POST directo con el id podía pedir un producto oculto/no
        // disponible. findFirst respeta todo el where.
        const menuItem = await prisma.menuItem.findFirst({
          where: { id: menuItemId, restaurantId: restaurant.id, isAvailable: true, ...(source === 'KIOSK' ? { availableOnKiosk: true } : { availableOnline: true }) },
          include: {
            variants: true,
            modifierGroups: { include: { modifiers: true } },
            complements: true,
            comboComponents: {
              orderBy: { sortOrder: 'asc' },
              include: { options: { include: { optionMenuItem: { select: { id: true, name: true } } } } },
            },
          },
        });
        if (!menuItem) throw new Error(`Producto ${menuItemId} no disponible.`);

        if (menuItem.isPromo && !itemPromoActive(menuItem, promoCfg)) {
          throw new Error(`La promoción ${menuItem.name} ya no está activa. Actualiza tu carrito.`);
        }
        let basePrice = menuItem.isPromo && menuItem.promoPrice ? menuItem.promoPrice : menuItem.price;
        let variantName = null;

        if (variantId) {
          // El modelo MenuItemVariant usa `isAvailable` (no existe `isActive`).
          // Antes se filtraba por `v.isActive` -> siempre undefined -> TODO pedido
          // con variante fallaba con "Variante no disponible". Alinear con el campo
          // real y con el filtro del menú (variants where isAvailable: true).
          const variant = menuItem.variants.find(v => v.id === variantId && v.isAvailable);
          if (!variant) throw new Error(`Variante ${variantId} no disponible.`);
          basePrice = variant.price;
          variantName = variant.name;
        }

        // El cliente envía complementos dentro de modifierIds con prefijo
        // "complement:" (mismo convenio que el TPV). Los separamos de los
        // modificadores reales antes de validar.
        const COMPLEMENT_PREFIX = 'complement:';
        const rawRequestedIds = Array.isArray(modifierIds) ? modifierIds.filter(Boolean) : [];
        const requestedComplementIds = rawRequestedIds
          .filter(id => typeof id === 'string' && id.startsWith(COMPLEMENT_PREFIX))
          .map(id => id.slice(COMPLEMENT_PREFIX.length));
        const requestedModIds = rawRequestedIds.filter(
          id => typeof id === 'string' && !id.startsWith(COMPLEMENT_PREFIX)
        );

        // Modificadores con priceAdd — backend valida que pertenezcan al
        // menuItem y suma priceAdd al precio unitario del item.
        const allowedModifierIds = new Set(
          (menuItem.modifierGroups || []).flatMap(g => g.modifiers.map(m => m.id))
        );
        const selectedModifiers = [];
        for (const mid of requestedModIds) {
          if (!allowedModifierIds.has(mid)) {
            throw new Error(`Modificador ${mid} no pertenece a ${menuItem.name}.`);
          }
          const mod = (menuItem.modifierGroups || [])
            .flatMap(g => g.modifiers)
            .find(m => m.id === mid);
          // Disponibilidad: un extra agotado no se puede pedir aunque el cliente
          // fuerce el POST. Es validación de disponibilidad (no consumo de un
          // recurso agotable), así que NO requiere ir dentro de la $transaction.
          if (mod && mod.isAvailable === false) {
            throw new Error(`El extra "${mod.name}" no está disponible en este momento.`);
          }
          if (mod) selectedModifiers.push(mod);
        }
        validateQuantityGroups(menuItem.modifierGroups, requestedModIds);
        const compactModifiers = compactQuantityModifiers(selectedModifiers, menuItem.modifierGroups);
        const modifiersAdd = selectedModifiers.reduce((s, m) => s + Number(m.priceAdd || 0), 0);

        // Complementos (extras/acompañamientos). No existe OrderItemComplement:
        // se cobran en el precio unitario y se anexan al campo notes, igual que
        // hace el TPV. Validamos que pertenezcan al producto y estén disponibles.
        const complementsById = new Map((menuItem.complements || []).map(c => [c.id, c]));
        const selectedComplements = [];
        for (const cid of requestedComplementIds) {
          const complement = complementsById.get(cid);
          if (!complement || complement.isAvailable === false) {
            throw new Error(`Complemento ${cid} no pertenece a ${menuItem.name}.`);
          }
          selectedComplements.push(complement);
        }
        const complementsAdd = selectedComplements.reduce((s, c) => s + Number(c.price || 0), 0);

        // Combos: resuelve la selección del cliente (re-lee priceDelta de DB,
        // valida min/max y pertenencia). El desglose va a notas (comanda) y a la
        // relación comboSelections (snapshot histórico).
        const combo = resolveComboSelection(menuItem, { comboSelections });
        const unitPrice = basePrice + modifiersAdd + complementsAdd + combo.priceDelta;

        const portions = Math.max(1, parseInt(quantity) || 1);
        const portionWeight = resolveSaleWeight(menuItem, requestedWeightKg, portions);
        const weightKg = portionWeight == null ? null : requestedWeightKg == null ? portionWeight : resolveSaleWeight(menuItem, portionWeight * portions);
        const qty = weightKg == null ? portions : 1;
        const baseDisplayName = variantName ? `${menuItem.name} (${variantName})` : menuItem.name;
        const displayName = weightKg != null && isSoldByWeight(menuItem) ? weightDisplayName(baseDisplayName, weightKg) : baseDisplayName;

        // Complementos al texto de notas (no hay tabla relacional para ellos).
        const complementNote = selectedComplements.length > 0
          ? `Complementos: ${selectedComplements.map(c => c.name).filter(Boolean).join(', ')}`
          : '';
        // Desglose del combo para la comanda (además de la relación comboSelections).
        const comboNote = combo.selections.length > 0
          ? combo.selections.map(s => s.name).join('\n')
          : '';
        // Nota libre del cliente: solo texto. Quitamos caracteres de control
        // (anti-inyección ESC/POS en la impresión térmica) y capamos a 200 —
        // el maxLength del textarea es bypasseable por POST directo.
        const cleanItemNote = typeof itemNotes === 'string'
          ? itemNotes.replace(/[\x00-\x1F\x7F]/g, ' ').trim().slice(0, 200)
          : '';
        const finalNotes = [
          cleanItemNote,
          comboNote,
          complementNote,
        ].filter(Boolean).join('\n') || null;

        return {
          menuItemId,
          name: displayName,
          price: unitPrice,
          quantity: qty,
          weightKg,
          subtotal: Math.round(unitPrice * (weightKg ?? qty) * 100) / 100,
          notes: finalNotes,
          // Modificadores como relación anidada — se persisten en OrderItemModifier
          ...(selectedModifiers.length > 0 && {
            modifiers: {
              create: compactModifiers.map(m => ({
                modifierId: m.id,
                name: m.name,
                priceAdd: Number(m.priceAdd || 0),
              })),
            },
          }),
          // Selección del combo — snapshot histórico en ComboSelection.
          ...(combo.selections.length > 0 && {
            comboSelections: {
              create: combo.selections.map(s => ({
                componentId: s.componentId,
                optionId: s.optionId,
                optionMenuItemId: s.optionMenuItemId,
                name: s.name,
                priceDelta: s.priceDelta,
              })),
            },
          }),
        };
      })
    );

    const subtotal    = itemsData.reduce((s, i) => s + i.subtotal, 0);

    // Mínimo de compra (solo pedidos online; el TPV/kiosko y el staff no lo
    // aplican). DINE_IN tampoco: el mínimo existe para que valga la pena
    // preparar y mandar un pedido fuera del local, no para impedir que el
    // comensal ya sentado pida una cerveza desde el QR de su mesa.
    if (
      source !== 'KIOSK' &&
      !isStaff &&
      resolvedOrderType !== 'DINE_IN' &&
      config?.minOrderAmount > 0 &&
      subtotal < config.minOrderAmount
    ) {
      return res.status(400).json({
        error: `El pedido mínimo es de $${config.minOrderAmount}.`,
        code: 'MIN_ORDER_NOT_MET',
        minOrderAmount: config.minOrderAmount,
      });
    }

    // ── Dedupe anti doble-submit ────────────────────────────────────────────
    // El bot de WhatsApp crea la orden cuando Gemini responde status=CONFIRMED;
    // si el modelo REEMITE CONFIRMED (el cliente responde "sí" y luego "gracias"
    // y el LLM vuelve a confirmar) se dispararía POST /orders dos veces con el
    // MISMO carrito → pedido duplicado. Igual el storefront si el cliente pulsa
    // "Confirmar pedido" varias veces. A diferencia del TPV aquí no hay
    // clientOrderId, así que dedupeamos por firma EXACTA dentro de una ventana:
    // mismo restaurante+sucursal+source+tipo+cliente+teléfono+items+subtotal. Se
    // corre ANTES de la $transaction para no re-consumir cupón/puntos. Dos
    // pedidos legítimos idénticos del mismo cliente en <30s son, en la práctica,
    // imposibles de teclear. Ver defensa gemela del TPV en orders.routes.js.
    const DEDUP_WINDOW_MS = 30_000;
    const buildStoreItemSig = (its, modsOf) => its
      .map((it) => {
        const mods = (modsOf(it) || []).filter(Boolean).sort().join('+');
        return `${it.menuItemId}:${it.quantity}:${Number(it.price).toFixed(2)}${it.weightKg == null ? "" : `:kg=${Number(it.weightKg).toFixed(3)}`}:${mods}`;
      })
      .sort()
      .join('|');
    // itemsData: los modificadores viven en `.modifiers.create[].modifierId`.
    const newSig = buildStoreItemSig(itemsData, (it) => (it.modifiers?.create || []).map(modifierSnapshotKey));
    const recentCandidates = await prisma.order.findMany({
      where: {
        restaurantId: restaurant.id,
        locationId: resolvedLocationId,
        source,
        orderType: resolvedOrderType,
        customerName: customerName.trim(),
        customerPhone: customerPhone?.trim() || null,
        createdAt: { gte: new Date(Date.now() - DEDUP_WINDOW_MS) },
      },
      include: { items: { include: { modifiers: true } } },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
    const dup = recentCandidates.find((cand) => {
      if (Math.abs(Number(cand.subtotal) - subtotal) >= 0.01) return false;
      const candSig = buildStoreItemSig(cand.items, (it) => (it.modifiers || []).map(modifierSnapshotKey));
      return candSig === newSig;
    });
    if (dup) {
      res.setHeader('X-Dedup-Replay', 'true');
      return res.status(201).json({
        id:          dup.id,
        orderNumber: dup.orderNumber,
        status:      dup.status,
        total:       dup.total,
        discount:    dup.discount,
        pointsUsed:  dup.pointsUsed || 0,
        pointsDiscount: 0,
        tip:         dup.tip,
        estimatedMinutes: dup.estimatedMinutes || 30,
        deliveryPin: storeDeliveryPin.pinForCustomer(dup),
        couponWarnings: [],
        deduped: true,
        awaitingTableConfirmation: dup.awaitingTableConfirmation === true,
      });
    }

    // Envío: calculado en el backend (fuente de verdad). Para DELIVERY usa el
    // modo configurado (FLAT o DISTANCE) con las coordenadas del cliente.
    let deliveryFee = 0;
    let deliveryDistanceKm = null;
    // Pedidos de WhatsApp SIN ubicación GPS: NO cobramos un envío "adivinado".
    // Se crea el pedido con envío $0 y se marca en notes para que el negocio lo
    // asigne a mano (el cliente no recibe un total de envío). El cajero cotiza
    // según la dirección de texto. Solo aplica a source=WHATSAPP: la tienda web
    // (ONLINE) y el kiosko no cambian de comportamiento.
    let deliveryFeePending = false;
    if (resolvedOrderType === 'DELIVERY') {
      const dest = (deliveryLat != null && deliveryLng != null) ? { lat: deliveryLat, lng: deliveryLng } : null;
      if (source === 'WHATSAPP' && !dest) {
        deliveryFeePending = true;
      } else {
        const calc = computeDeliveryFee(config, subtotal, dest);
        if (calc.error === 'OUT_OF_RANGE') {
          return res.status(400).json({
            error: 'Tu ubicación está fuera del área de cobertura de envío.',
            code: 'OUT_OF_DELIVERY_RANGE',
            distanceKm: calc.distanceKm,
          });
        }
        deliveryFee = calc.fee;
        deliveryDistanceKm = calc.distanceKm;
      }
    }

    // Cupón opcional. Si es inválido, NO bloquea el pedido — solo se ignora
    // y se manda warning en respuesta. Mejor experiencia que rechazar todo.
    let coupon = null;
    let discount = 0;
    const couponWarnings = [];
    if (couponCode) {
      coupon = await prisma.coupon.findFirst({
        where: { code: couponCode, restaurantId: restaurant.id, isActive: true },
      });
      if (!coupon) {
        couponWarnings.push('Cupón no encontrado, ignorado');
      } else if (coupon.expiresAt && coupon.expiresAt < new Date()) {
        couponWarnings.push('Cupón expirado, ignorado');
        coupon = null;
      } else if (coupon.maxUses && coupon.usedCount >= coupon.maxUses) {
        couponWarnings.push('Cupón agotado, ignorado');
        coupon = null;
      } else if (subtotal < Number(coupon.minOrderAmount || 0)) {
        couponWarnings.push(`Cupón requiere mínimo $${Number(coupon.minOrderAmount)}, ignorado`);
        coupon = null;
      } else {
        // Number(): discountValue/minOrderAmount son Decimal desde la Etapa 1
        // de la migración Float→Decimal.
        discount = coupon.discountType === 'PERCENTAGE'
          ? subtotal * (Number(coupon.discountValue) / 100)
          : Math.min(Number(coupon.discountValue), subtotal);
        discount = Math.round(discount * 100) / 100;
      }
    }

    // Loyalty: asociar el pedido a la cuenta del cliente (por QR o por sesión).
    // Los puntos GANADOS se otorgan tras crear el pedido; aquí resolvemos
    // además el CANJE de puntos como descuento (Fase 2).
    let loyaltyUserId = null;
    if (loyaltyQrCode) {
      const account = await prisma.loyaltyAccount.findFirst({
        where: { qrCode: loyaltyQrCode, restaurantId: restaurant.id },
        select: { userId: true },
      });
      loyaltyUserId = account?.userId || null;
    }
    if (!loyaltyUserId) {
      loyaltyUserId = await resolveCustomerId(req, restaurant.id);
    }

    // Canje de puntos → descuento. Solo para clientes identificados. Nunca deja
    // los productos en negativo ni canjea más puntos de los que tiene la cuenta.
    let redeemAccount = null;
    let pointsUsed = 0;
    let pointsDiscount = 0;
    if (redeemPoints > 0 && loyaltyUserId) {
      redeemAccount = await prisma.loyaltyAccount.findUnique({
        where: { userId_restaurantId: { userId: loyaltyUserId, restaurantId: restaurant.id } },
        select: { id: true, points: true },
      });
      const ppv = config?.pointsValuePesos || 0;
      if (redeemAccount && ppv > 0) {
        const maxDiscount = Math.max(0, subtotal - discount); // tope: lo cobrable de productos
        const desired = Math.min(redeemPoints, redeemAccount.points);
        pointsUsed = Math.min(desired, Math.floor(maxDiscount / ppv + 1e-9));
        pointsDiscount = Math.round(pointsUsed * ppv * 100) / 100;
      }
    }

    // Fase 3: recompensa del catálogo. Requiere cliente identificado y saldo
    // suficiente (pre-check en READ; el consumo real va condicional en la tx,
    // junto con el canje genérico si lo hay). Inválida → warning, no bloquea.
    let reward = null;
    let rewardDiscount = 0;
    if (redeemRewardId) {
      const found = loyaltyUserId
        ? await prisma.loyaltyReward.findFirst({
            where: { id: redeemRewardId, restaurantId: restaurant.id, isActive: true },
            include: { menuItem: { select: { id: true, name: true, isAvailable: true } } },
          })
        : null;
      if (!loyaltyUserId) {
        couponWarnings.push('Identifícate para canjear recompensas, ignorada');
      } else if (!found) {
        couponWarnings.push('Recompensa no disponible, ignorada');
      } else {
        if (!redeemAccount) {
          redeemAccount = await prisma.loyaltyAccount.findUnique({
            where: { userId_restaurantId: { userId: loyaltyUserId, restaurantId: restaurant.id } },
            select: { id: true, points: true },
          });
        }
        if (!redeemAccount || redeemAccount.points < found.pointsCost + pointsUsed) {
          couponWarnings.push('Puntos insuficientes para la recompensa, ignorada');
        } else if (found.menuItemId && (!found.menuItem || found.menuItem.isAvailable === false)) {
          couponWarnings.push('El producto de la recompensa no está disponible, ignorada');
        } else {
          reward = found;
          if (!found.menuItemId) {
            // Descuento fijo, topado a lo cobrable restante de productos.
            rewardDiscount = Math.min(
              Number(found.discountAmount || 0),
              Math.max(0, subtotal - discount - pointsDiscount),
            );
            rewardDiscount = Math.round(rewardDiscount * 100) / 100;
          }
        }
      }
    }
    // Mesa (DINE_IN): resolver el número a una mesa real del mapa de piso para
    // que la orden caiga en su mesa en el TPV. Si la sucursal tiene mapa
    // configurado y el número no corresponde a ninguna mesa activa, rechazamos
    // (evita mesas inexistentes desde el QR/kiosko). Sin mapa configurado no
    // bloqueamos: el negocio sin planímetro sigue usando el número plano.
    let resolvedTableId = null;
    // Estado de la mesa del QR firmado (AVAILABLE/OCCUPIED/DIRTY): decide si el
    // pedido entra directo a cocina o queda por confirmar (ver más abajo).
    let signedTableStatus = null;

    // QR firmado (esquema nuevo): el token trae el tableId real, así que no hay
    // que adivinar por nombre — renombrar la mesa no reasigna el papel pegado y
    // dos mesas con el mismo número dejan de ser ambiguas. La mesa es también la
    // autoridad sobre la sucursal: si el `?l=` venía mal o ausente, mandaría el
    // pedido a la caja equivocada.
    if (resolvedOrderType === 'DINE_IN' && tableToken) {
      const claim = verifyTableToken(tableToken);
      if (!claim) {
        // Token presente pero inválido: NO degradamos al número suelto — caer
        // al esquema viejo sería justo lo que buscaría quien lo manipuló.
        return res.status(400).json({
          error: 'El código QR de la mesa no es válido. Pide uno nuevo al personal.',
          code: 'INVALID_TABLE_TOKEN',
        });
      }
      const table = await prisma.table.findFirst({
        where: { id: claim.tableId, isActive: true, location: { restaurantId: restaurant.id } },
        select: { id: true, name: true, locationId: true, status: true },
      });
      if (!table) {
        return res.status(400).json({
          error: 'Esa mesa ya no existe. Pide un código nuevo al personal.',
          code: 'INVALID_TABLE',
        });
      }
      resolvedTableId = table.id;
      resolvedLocationId = table.locationId;
      signedTableStatus = table.status;
      // Número para el ticket: el del nombre ACTUAL de la mesa (si la
      // renombraron, el ticket dice el nuevo), con el firmado como respaldo.
      const current = (String(table.name).match(/\d+/) || [])[0];
      tableNumber = current ? parseInt(current, 10) : claim.number;
    } else if (resolvedOrderType === 'DINE_IN' && tableNumber != null && resolvedLocationId) {
      const tablesAtLocation = await prisma.table.findMany({
        where: { locationId: resolvedLocationId, isActive: true },
        select: { id: true, name: true },
      });
      if (tablesAtLocation.length > 0) {
        const matches = tablesAtLocation.filter((t) => {
          const n = (String(t.name).match(/\d+/) || [])[0];
          return n && parseInt(n, 10) === tableNumber;
        });
        if (matches.length === 1) {
          resolvedTableId = matches[0].id;
        } else if (matches.length === 0) {
          return res.status(400).json({
            error: `La mesa ${tableNumber} no existe en esta sucursal.`,
            code: 'INVALID_TABLE',
          });
        }
        // Empate (mismo número en dos mesas): no enlazamos tableId pero tampoco
        // bloqueamos — el número es válido; la desambiguación queda en el TPV.
      }
    }

    // Pedido de mesa desde internet (comensal, no personal ni kiosko físico):
    // el QR es fijo y se puede fotografiar, y el número de mesa se adivina, así
    // que el pedido puede venir de fuera del local. Solo entra directo a cocina
    // con el QR firmado de una mesa que el personal ya tiene abierta (OCCUPIED).
    // Si la mesa está libre o el pedido no trae QR firmado, queda POR CONFIRMAR:
    // no va a cocina ni ocupa la mesa hasta que la caja lo acepta (PUT
    // /api/orders/:id/status) o lo rechaza.
    const remoteDineIn = resolvedOrderType === 'DINE_IN' && !isStaff && source !== 'KIOSK';
    const awaitingTableConfirmation = remoteDineIn && signedTableStatus !== 'OCCUPIED';

    // Igual que el bot de WhatsApp: sin turno de caja abierto en la sucursal,
    // nadie atendería ni cobraría ese pedido de mesa.
    if (remoteDineIn && resolvedLocationId) {
      const openShift = await prisma.cashShift.findFirst({
        where: { locationId: resolvedLocationId, isOpen: true },
        select: { id: true },
      });
      if (!openShift) {
        return res.status(409).json({
          error: 'La caja todavía no abre. Pide tu orden al personal.',
          code: 'NO_ACTIVE_SHIFT',
        });
      }
    }

    // Mesa con la cuenta abierta (QR firmado a una mesa OCCUPIED): el pedido se
    // suma a esa cuenta como una ronda más, igual que si el mesero la capturara
    // en el TPV, en vez de abrir otra cuenta en la misma mesa que alguien
    // tendría que unir o cobrar aparte. Cupón, puntos, recompensa o propina
    // viven en la orden y no en sus líneas: esos pedidos siguen creando su
    // propia orden, igual que antes. Un pedido por confirmar no entra aquí: se
    // suma (o no) cuando la caja lo acepta (orders.routes PUT /:id/status).
    if (remoteDineIn && !awaitingTableConfirmation && resolvedTableId
        && !coupon && pointsUsed === 0 && !reward && tip === 0) {
      const tab = await prisma.order.findFirst({
        where: webRoundTabWhere(resolvedTableId, resolvedLocationId),
        orderBy: { createdAt: 'desc' },
      });
      if (tab && canTakeWebRound(tab)) {
        return appendToOpenTab(req, res, {
          tab, itemsData, subtotal, signature: newSig,
          customerName: customerName.trim(),
          customerPhone: customerPhone?.trim() || null,
          notes: typeof notes === 'string' ? notes.trim() : '',
          loyaltyUserId, couponWarnings, config, windowMs: DEDUP_WINDOW_MS,
        });
      }
    }

    // Crear la orden CON el consumo de cupón y puntos en la misma transacción:
    // si algo falla, no queda orden con descuento aplicado pero cupón/puntos
    // sin consumir (ni al revés). Los consumos son condicionales en el WHERE
    // del UPDATE — la validación de arriba fue un READ y dos pedidos
    // simultáneos podrían pasarla a la vez; aquí gana solo uno y el otro
    // degrada a warning sin bloquear el pedido (misma UX que un cupón inválido).
    const order = await prisma.$transaction(async (tx) => {
      if (coupon) {
        const consumed = await tx.coupon.updateMany({
          where: {
            id: coupon.id,
            isActive: true,
            ...(coupon.maxUses ? { usedCount: { lt: coupon.maxUses } } : {}),
          },
          data: { usedCount: { increment: 1 } },
        });
        if (consumed.count === 0) {
          couponWarnings.push('Cupón agotado, ignorado');
          discount = 0;
          coupon = null;
        }
      }

      // Canje genérico (Fase 2) + recompensa (Fase 3) en UN solo decremento
      // condicional: o alcanzan los puntos para todo, o se cancela todo el
      // canje (sin estados a medias).
      const rewardPoints = reward ? reward.pointsCost : 0;
      const totalPointsToRedeem = pointsUsed + rewardPoints;
      if (totalPointsToRedeem > 0 && redeemAccount) {
        const redeemed = await tx.loyaltyAccount.updateMany({
          where: { id: redeemAccount.id, points: { gte: totalPointsToRedeem } },
          data: { points: { decrement: totalPointsToRedeem } },
        });
        if (redeemed.count === 0) {
          couponWarnings.push('Puntos insuficientes, canje ignorado');
          pointsUsed = 0;
          pointsDiscount = 0;
          reward = null;
          rewardDiscount = 0;
        }
      }

      // Producto gratis de la recompensa: línea $0 con nota para cocina/ticket.
      const finalItemsData = (reward && reward.menuItemId && reward.menuItem)
        ? [...itemsData, {
            menuItemId: reward.menuItem.id,
            name: reward.menuItem.name,
            price: 0,
            quantity: 1,
            subtotal: 0,
            notes: `Recompensa: ${reward.name}`,
          }]
        : itemsData;

      const finalDiscount = Math.round((discount + pointsDiscount + rewardDiscount) * 100) / 100;
      const finalTotal = Math.max(0, subtotal - finalDiscount + deliveryFee + tip);

      // Folio secuencial continuo por restaurante (misma serie que el TPV),
      // atómico dentro de esta tx que ya consume cupón/puntos.
      const orderNumber = await nextOrderNumber(tx, restaurant.id);

      const created = await tx.order.create({
        data: {
          restaurantId:    restaurant.id,
          locationId:      resolvedLocationId,
          orderNumber,
          // Llave de idempotencia/chat del bot de WhatsApp (ver dedupe arriba).
          // undefined para storefront/kiosko: el campo queda null como siempre.
          clientOrderId:   botClientOrderId || undefined,
          status:          'PENDING',
          orderType:       resolvedOrderType,
          tableNumber,
          // Enlace a la mesa real del mapa (si se resolvió) → el TPV la ubica.
          tableId:         resolvedTableId,
          awaitingTableConfirmation,
          paymentMethod,
          paymentStatus:   'PENDING',
          subtotal,
          deliveryFee,
          tip,
          total:           finalTotal,
          discount:        finalDiscount,
          couponId:        coupon?.id || null,
          source,
          customerName:    customerName.trim(),
          customerPhone:   customerPhone?.trim() || null,
          customerEmail,
          deliveryAddress: resolvedOrderType === 'DELIVERY' ? deliveryAddress.trim() : null,
          deliveryLat:     resolvedOrderType === 'DELIVERY' ? deliveryLat : null,
          deliveryLng:     resolvedOrderType === 'DELIVERY' ? deliveryLng : null,
          deliveryDistanceKm: resolvedOrderType === 'DELIVERY' ? deliveryDistanceKm : null,
          notes:           deliveryFeePending
            ? [notes?.trim(), '⚠️ ENVÍO POR ASIGNAR: el cliente no compartió ubicación GPS. Cotizar y cobrar el envío manualmente.'].filter(Boolean).join(' — ')
            : (notes?.trim() || null),
          userId:          loyaltyUserId,
          pointsUsed:      pointsUsed + (reward ? reward.pointsCost : 0),
          items: { create: finalItemsData },
        },
        include: {
          items: { include: { menuItem: { select: { name: true } } } },
        },
      });

      // Mesa ocupada: un pedido que entra por el QR de mesa debe pintar la mesa
      // igual que una cuenta abierta desde caja — si no, el mapa de piso la
      // muestra libre y el mesero abre una segunda cuenta encima. Va DENTRO de
      // la tx: si la orden no llega a crearse, la mesa no queda ocupada por
      // error. Se libera en releaseTableAfterPayment al cobrar. Un pedido por
      // confirmar NO la ocupa: la ocupa la caja al aceptarlo.
      if (resolvedTableId && !awaitingTableConfirmation) {
        await tx.table.update({
          where: { id: resolvedTableId },
          data: { status: 'OCCUPIED' },
        });
      }

      // Movimientos REDEEMED en la misma tx que el decremento de saldo: si
      // falla, el rollback también devuelve los puntos.
      if (pointsUsed > 0 && redeemAccount) {
        await tx.loyaltyTransaction.create({
          data: { accountId: redeemAccount.id, type: 'REDEEMED', points: -pointsUsed, description: `Canje en pedido ${created.orderNumber}`, orderId: created.id },
        });
      }
      if (reward && redeemAccount) {
        await tx.loyaltyTransaction.create({
          data: { accountId: redeemAccount.id, type: 'REDEEMED', points: -reward.pointsCost, description: `Recompensa "${reward.name}" en pedido ${created.orderNumber}`, orderId: created.id },
        });
      }

      return created;
    });

    discount = order.discount;

    // Lealtad: acumulamos puntos sobre el subtotal (crea la cuenta si no existía).
    // Best-effort y fire-and-forget: envuelto en Promise.resolve para que nunca
    // tumbe el pedido, pase lo que pase con la acumulación.
    if (loyaltyUserId) {
      Promise.resolve(addLoyaltyPoints(loyaltyUserId, order)).catch(() => null);
    } else if (customerPhone) {
      // Invitado sin sesión ni código: acumula por su teléfono. Crea/liga una
      // cuenta de lealtad por (restaurante, teléfono) que se fusiona con su User
      // el día que se registre (customer/register). Así la gran mayoría de los
      // pedidos de la tienda —que se hacen como invitado— sí suman puntos.
      Promise.resolve(addLoyaltyPoints({ phone: customerPhone }, order)).catch(() => null);
    }

    // Notificar al TPV / KDS vía Socket.io.
    // BACKUP IMPRESORA: emitimos SIEMPRE al canal de cocina/KDS, no solo
    // a admins. Si la impresora LAN falla en la sucursal, la orden sigue
    // visible en pantalla KDS y nadie pierde el pedido. Para evitar
    // ruido en restaurantes que no usan KDS, el cliente KDS filtra por
    // restaurantId.
    const io = req.app.get('io');
    if (io && awaitingTableConfirmation) {
      // Por confirmar: solo la caja se entera, con su propio evento. Sin
      // order:new, nadie imprime la comanda (la tablet imprime los pedidos web
      // al recibir order:new) y cocina no lo ve; al aceptarlo, la ruta de estado
      // emite order:new y entonces sigue el camino normal.
      const room = resolvedLocationId
        ? `restaurant:${restaurant.id}:location:${resolvedLocationId}:admins`
        : `restaurant:${restaurant.id}`;
      io.to(room).emit('order:table-pending', {
        id: order.id, orderNumber: order.orderNumber, tableNumber: order.tableNumber, total: order.total,
      });
    } else if (io) {
      // Cocina/KDS: SIEMPRE al canal general del restaurante como respaldo de
      // impresora (si la impresora LAN falla, la orden sigue visible en la
      // pantalla KDS y nadie pierde el pedido). El KDS refresca con fetchOrders
      // filtrado por sucursal, así que esto NO muestra pedidos de otra sucursal
      // en pantalla: solo dispara un refresco.
      io.to(`restaurant:${restaurant.id}:kitchen`).emit('order:new', order);

      if (resolvedLocationId) {
        // Caja: SOLO la sucursal del pedido. Así la notificación NO cruza a las
        // cajas de otras sucursales y, de paso, la caja la recibe una sola vez
        // (antes el room general + el de sucursal la duplicaban).
        io.to(`restaurant:${restaurant.id}:location:${resolvedLocationId}:admins`).emit('order:new', order);
        io.to(`restaurant:${restaurant.id}:location:${resolvedLocationId}:kitchen`).emit('order:new', order);
      } else {
        // Pedido sin sucursal resuelta: no hay ubicación a la cual dirigirlo, así
        // que emitimos al room general como red de seguridad para que ninguna
        // caja pierda el pedido (caso raro; no hay sucursal que "cruzar").
        io.to(`restaurant:${restaurant.id}`).emit('order:new', order);
      }

      // Pedido a DOMICILIO (tienda online / bot de WhatsApp / kiosko) sin
      // repartidor: anunciarlo al pool de repartidores en vivo.
      if (order.orderType === 'DELIVERY') {
        io.to(`restaurant:${restaurant.id}:drivers`).emit('newAvailableOrder', { order });
      }
    }
    if (order.orderType === 'DELIVERY') {
      // Push best-effort a los celulares de los repartidores (app cerrada incluida).
      require('../services/notifications.service').notifyDriversNewDeliveryOrder(order).catch(() => {});
    }

    // Aviso al DUEÑO por WhatsApp del nuevo pedido web (además del push al TPV).
    sendOwnerOrderAlert(config, restaurant.id, order, `🔔 *Nuevo pedido web #${order.orderNumber}*`);

    // CRM de WhatsApp: registrar/actualizar el contacto (pestaña Clientes del
    // panel + remarketing). Solo pedidos del bot y solo si trae teléfono real
    // (los chats @lid no siempre lo revelan). Best-effort: la orden ya existe.
    if (source === 'WHATSAPP') {
      require('../services/whatsapp-bot/contacts')
        .upsertContact(prisma, restaurant.id, {
          phone: customerPhone,
          name: customerName?.trim() || null,
          orderTotal: Number(order.total) || 0,
        })
        .catch(() => {});
    }

    // Registro por cliente (Customer) + recompensa por hitos de compra. GATEADO
    // por env (LOYALTY_MILESTONE_RESTAURANT_IDS), APAGADO por defecto → cero
    // impacto en otros tenants. Best-effort: la orden ya está creada, esto nunca
    // la afecta. El cupón (si se generó) viaja en `reward` para que el bot de
    // WhatsApp (o el storefront) se lo comunique al cliente.
    let milestoneReward = null;
    if (isMilestoneEnabled(restaurant.id)) {
      try {
        const r = await processCustomerMilestone(restaurant.id, {
          phone: customerPhone,
          name: customerName,
          total: Number(order.total) || 0,
          orderId: order.id,
        });
        milestoneReward = r?.reward || null;
      } catch (e) {
        console.error('[store] milestone reward error:', e.message);
      }
    }

    res.status(201).json({
      id:          order.id,
      orderNumber: order.orderNumber,
      status:      order.status,
      total:       order.total,
      discount,
      pointsUsed,
      pointsDiscount,
      tip:         order.tip,
      estimatedMinutes: order.estimatedMinutes || 30,
      deliveryPin: storeDeliveryPin.pinForCustomer(order),
      couponWarnings,
      reward: milestoneReward,
      // Pedido de mesa por confirmar: la tienda le avisa al comensal que la caja
      // confirma su mesa antes de mandarlo a cocina.
      awaitingTableConfirmation: order.awaitingTableConfirmation === true,
    });
  } catch (e) {
    // Replay exacto que se CRUZÓ en carrera con su primer intento (timeout del
    // bot + reintento mientras la primera transacción seguía en vuelo): ambos
    // pasan el dedupe de arriba, pero el @unique de clientOrderId corta al
    // segundo en BD (P2002). Respondemos la orden que sí quedó creada.
    if (e?.code === 'P2002' && botClientOrderId
        && String(e?.meta?.target || '').includes('clientOrderId')) {
      const existing = await prisma.order.findFirst({
        where: { restaurantId: restaurant.id, clientOrderId: botClientOrderId },
      }).catch(() => null);
      if (existing) return sendDedupReplay(res, existing, 'CHAT_WINDOW');
    }
    console.error('[store] POST /orders error:', e.message);
    res.status(400).json({ error: e.message || 'Error al crear el pedido.' });
  }
});

// ── GET /api/store/orders/:id ────────────────────────────────────────────────
router.get('/orders/:id', async (req, res) => {
  try {
    const phoneProof = String(req.query.phone || '').replace(/\D/g, '');
    const order = await prisma.order.findUnique({
      where: { id: req.params.id },
      select: {
        id: true, orderNumber: true, status: true, orderType: true, awaitingTableConfirmation: true,
        subtotal: true, deliveryFee: true, total: true,
        estimatedMinutes: true, createdAt: true, paidAt: true,
        paymentMethod: true, paymentStatus: true,
        customerName: true, deliveryAddress: true, notes: true,
        items: {
          select: { name: true, quantity: true, weightKg: true, price: true, subtotal: true, notes: true }
        },
      },
    });

    if (!order) return res.status(404).json({ error: 'Pedido no encontrado.' });

    const customerPhone = String(order.customerPhone || '').replace(/\D/g, '');
    const canSeePrivate = phoneProof && customerPhone && customerPhone.endsWith(phoneProof.slice(-4));
    if (!canSeePrivate) {
      const { customerName, customerPhone: _phone, deliveryAddress, notes, items, ...publicOrder } = order;
      return res.json({
        ...publicOrder,
        items: items.map(({ notes: _notes, ...item }) => item),
      });
    }

    res.json(order);
  } catch (e) {
    console.error('[store] GET /orders/:id error:', e.message);
    res.status(500).json({ error: 'Error al obtener el pedido.' });
  }
});

// ── POST /api/store/kiosk/session ────────────────────────────────────────
// Registra apertura/cierre del kiosko. Audita en SystemLog para que el
// admin pueda ver cuándo se prendió/apagó cada terminal y conciliar
// pedidos contra horario de operación.
// Body: { event: "OPEN" | "CLOSE", terminalId, notes? }
router.post('/kiosk/session', async (req, res) => {
  const store = await resolveStore(req, res);
  if (!store) return;
  const { restaurant, location } = store;

  const event = String(req.body?.event || '').toUpperCase();
  const terminalId = req.headers['x-kiosk-terminal-id'] || req.body?.terminalId || null;
  const notes = req.body?.notes || null;

  if (!['OPEN', 'CLOSE'].includes(event)) {
    return res.status(400).json({ error: 'event debe ser OPEN o CLOSE' });
  }
  if (!terminalId) return res.status(400).json({ error: 'terminalId requerido' });

  try {
    // Intentamos persistir en SystemLog si existe. Si no, fallback a
    // simplemente responder OK (no crítico).
    try {
      await prisma.systemLog.create({
        data: {
          level: 'INFO',
          message: `Kiosko ${event}`,
          path: '/api/store/kiosk/session',
          method: 'POST',
          tenantId: restaurant.tenantId || null,
          metadata: {
            kioskEvent: event,
            terminalId,
            restaurantId: restaurant.id,
            locationId: location?.id || null,
            notes,
          },
        },
      });
    } catch { /* tabla no existe o esquema distinto — no bloquea */ }
    res.json({ ok: true, event, terminalId, at: new Date().toISOString() });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── POST /api/store/loyalty/lookup ───────────────────────────────────────
// El cliente del kiosko/store escanea o teclea su QR code de loyalty.
// Devuelve datos básicos para confirmar al cliente que se identificó OK
// y para que el backend asocie la futura order con su LoyaltyAccount.
router.post('/loyalty/lookup', async (req, res) => {
  const store = await resolveStore(req, res);
  if (!store) return;
  const { restaurant } = store;

  const qrCode = String(req.body?.qrCode || '').trim();
  if (!qrCode) return res.status(400).json({ error: 'qrCode requerido' });

  try {
    const account = await prisma.loyaltyAccount.findFirst({
      where: { qrCode, restaurantId: restaurant.id },
      include: { user: { select: { id: true, name: true, phone: true } } },
    });
    if (!account) return res.status(404).json({ error: 'Cuenta no encontrada' });
    res.json({
      accountId: account.id,
      userId: account.userId,
      userName: account.user?.name || 'Cliente',
      userPhone: account.user?.phone || null,
      points: account.points,
      tier: account.tier,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── GET /api/store/rewards ───────────────────────────────────────────────
// Catálogo público de recompensas activas (lealtad Fase 3). El storefront lo
// muestra cuando el cliente se identifica (QR o sesión); el canje real va en
// /orders con redeemRewardId.
router.get('/rewards', async (req, res) => {
  const store = await resolveStore(req, res);
  if (!store) return;
  const { restaurant } = store;
  try {
    const rewards = await prisma.loyaltyReward.findMany({
      where: { restaurantId: restaurant.id, isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true, name: true, description: true, pointsCost: true,
        discountAmount: true,
        menuItem: { select: { id: true, name: true, imageUrl: true } },
      },
    });
    res.json(rewards.map((r) => ({
      ...r,
      discountAmount: r.discountAmount != null ? Number(r.discountAmount) : null,
    })));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── POST /api/store/coupon/validate ──────────────────────────────────────
// Validación pública de cupón scoped al restaurant del store (kiosko + web).
// Body: { code, orderAmount }
router.post('/coupon/validate', async (req, res) => {
  const store = await resolveStore(req, res);
  if (!store) return;
  const { restaurant } = store;

  const code = String(req.body?.code || '').trim().toUpperCase();
  const orderAmount = Number(req.body?.orderAmount || 0);
  if (!code) return res.status(400).json({ error: 'code requerido' });

  try {
    const coupon = await prisma.coupon.findFirst({
      where: { code, restaurantId: restaurant.id, isActive: true },
    });
    if (!coupon) return res.status(404).json({ error: 'Cupón no válido' });
    if (coupon.expiresAt && coupon.expiresAt < new Date()) {
      return res.status(400).json({ error: 'Cupón expirado' });
    }
    if (coupon.maxUses && coupon.usedCount >= coupon.maxUses) {
      return res.status(400).json({ error: 'Cupón agotado' });
    }
    if (orderAmount < Number(coupon.minOrderAmount || 0)) {
      return res.status(400).json({ error: `Compra mínima $${Number(coupon.minOrderAmount || 0)}` });
    }
    // Number(): campos Decimal desde la Etapa 1 de la migración Float→Decimal.
    const discount = coupon.discountType === 'PERCENTAGE'
      ? orderAmount * (Number(coupon.discountValue) / 100)
      : Number(coupon.discountValue);
    res.json({
      valid: true,
      coupon: { id: coupon.id, code: coupon.code, description: coupon.description },
      discount: Math.round(discount * 100) / 100,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── GET /api/store/orders/by-number/:orderNumber ─────────────────────────
// Endpoint específico para polling de kiosko (post-pago). Devuelve solo
// status + estimatedMinutes — payload mínimo para no saturar al pollear.
router.get('/orders/by-number/:orderNumber', async (req, res) => {
  try {
    // orderNumber ya NO es único global (es único por restaurante), así que
    // scopeamos por el restaurante del header — que el kiosko siempre manda
    // (lib/api.ts) — y usamos findFirst. Sin header, fallback al folio solo.
    const restaurantId = req.headers['x-restaurant-id'] || req.query.restaurantId || undefined;
    const order = await prisma.order.findFirst({
      where: {
        orderNumber: req.params.orderNumber,
        ...(restaurantId ? { restaurantId } : {}),
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        orderNumber: true,
        status: true,
        estimatedMinutes: true,
        paymentStatus: true,
        awaitingTableConfirmation: true,
        createdAt: true,
      },
    });
    if (!order) return res.status(404).json({ error: 'Pedido no encontrado.' });
    // Pedido de mesa por confirmar que, al aceptarlo, se sumó a la cuenta de la
    // mesa (queda CANCELLED con sus líneas en una ronda de la cuenta): el
    // comensal sigue el estado de esa cuenta, no un "rechazado".
    if (order.status === 'CANCELLED') {
      const round = await prisma.orderRound.findUnique({
        where: { id: heldOrderRoundId(order.id) },
        select: { roundNumber: true, order: { select: { orderNumber: true, status: true, paymentStatus: true } } },
      });
      if (round?.order) {
        return res.json({
          ...order,
          status: round.order.status,
          paymentStatus: round.order.paymentStatus,
          awaitingTableConfirmation: false,
          mergedInto: { orderNumber: round.order.orderNumber, roundNumber: round.roundNumber },
        });
      }
    }
    res.json(order);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// PAGO EN LÍNEA (tarjeta) — Checkout Pro de la pasarela del restaurante
// ─────────────────────────────────────────────────────────────────────────────

// Aplica el resultado de un pago a la orden y notifica a cocina/cliente.
async function applyStorePaymentResult(orderId, { status, rawStatus, providerId }, io) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) return;
  // Un pedido de mesa por confirmar que ya se pagó en línea cuenta como
  // confirmado: no hay riesgo de pedido falso y rechazarlo exigiría reembolso.
  const confirmsTable = status === 'PAID' && order.awaitingTableConfirmation === true;
  await prisma.order.update({
    where: { id: orderId },
    data: {
      paymentProviderId:     providerId,
      paymentProviderStatus: rawStatus,
      paymentStatus:         status,
      status:                status === 'PAID' ? 'CONFIRMED' : order.status,
      paidAt:                status === 'PAID' ? new Date() : undefined,
      ...(confirmsTable ? { awaitingTableConfirmation: false } : {}),
    },
  });
  // Pagado en línea: el inventario se consume con el cobro, como en caja. Va en
  // su propia transacción: los webhooks responden 200 aunque fallen, así que un
  // error de inventario no debe deshacer el pago. Un reintento no vuelve a
  // descontar las líneas ya consumidas.
  if (status === 'PAID') {
    await prisma.$transaction(
      (tx) => consumePaidOrder(tx, orderId, order.restaurantId, { confirmedExternalPayment: true }),
      { timeout: 30000 },
    ).catch((e) => console.error('[store] inventario al pagar en línea:', orderId, e.message));
  }
  if (confirmsTable && order.tableId) {
    await prisma.table.update({ where: { id: order.tableId }, data: { status: 'OCCUPIED' } }).catch(() => {});
  }
  if (io && status === 'PAID') {
    // Payload enriquecido para que el push nativo del TPV muestre folio y monto.
    const paidPayload = {
      orderId,
      orderNumber: order.orderNumber,
      total: order.total,
      paymentMethod: order.paymentMethod || 'ONLINE',
      source: 'ONLINE',
    };
    // Sala base del restaurante: el TPV se auto-une ahí al conectar (ver
    // index.js), así que un solo emit basta. NO emitir también a la sala
    // location-admins o el TPV (que está en ambas) recibiría el push doble.
    io.to(`restaurant:${order.restaurantId}`).emit('order:paid', paidPayload);
    io.to(`restaurant:${order.restaurantId}`).emit('order:new', { orderId, source: 'ONLINE' });
    io.to(`restaurant:${order.restaurantId}:kitchen`).emit('order:new', { orderId, source: 'ONLINE' });
  }
  // Confirmación por correo al cliente (best-effort, no bloquea el webhook).
  // Solo se envía si el pedido trae correo (invitado en checkout o cliente
  // registrado); si no hay, sendOrderPaidEmail simplemente no hace nada.
  if (status === 'PAID') {
    sendOrderPaidEmail(orderId).catch((e) =>
      console.error('[store] order paid email error:', e.message));
  }
}

// ── POST /api/store/payment/create ───────────────────────────────────────────
// Inicia el checkout en línea para un pedido ya creado (paymentStatus PENDING).
// Body: { orderId, returnUrl }  → devuelve { checkoutUrl }
router.post('/payment/create', async (req, res) => {
  const store = await resolveStore(req, res);
  if (!store) return;
  const { restaurant } = store;

  const orderId = String(req.body?.orderId || '');
  const returnUrl = String(req.body?.returnUrl || '').trim();
  if (!orderId) return res.status(400).json({ error: 'orderId requerido.' });

  try {
    const order = await prisma.order.findFirst({
      where: { id: orderId, restaurantId: restaurant.id },
      include: { items: { select: { menuItemId: true, name: true, quantity: true, price: true, weightKg: true, subtotal: true } } },
    });
    if (!order) return res.status(404).json({ error: 'Pedido no encontrado.' });
    if (order.paymentStatus === 'PAID') return res.status(400).json({ error: 'El pedido ya está pagado.' });

    const resolved = await resolveProviderForRestaurant(restaurant.id, req.body?.provider || 'MERCADOPAGO');
    if (!resolved) return res.status(400).json({ error: 'Esta tienda no tiene pagos en línea configurados.', code: 'NO_PAYMENT_PROVIDER' });

    // Construimos los items para la pasarela. Incluimos envío/propina como
    // conceptos extra para que el total cobrado coincida con el de la orden.
    const items = order.items.map(oi => ({ id: oi.menuItemId, title: oi.name, quantity: oi.quantity, unitPrice: oi.weightKg != null ? Number(oi.subtotal) : oi.price }));
    const extras = order.total - order.items.reduce((s, i) => s + (i.weightKg != null ? Number(i.subtotal) : i.price * i.quantity), 0) + (order.discount || 0);
    if ((order.deliveryFee || 0) > 0) items.push({ id: 'envio', title: 'Envío', quantity: 1, unitPrice: order.deliveryFee });
    if ((order.tip || 0) > 0) items.push({ id: 'propina', title: 'Propina', quantity: 1, unitPrice: order.tip });
    if ((order.discount || 0) > 0) items.push({ id: 'descuento', title: 'Descuento', quantity: 1, unitPrice: -order.discount });

    const backUrl = returnUrl || (restaurant.slug ? `https://${restaurant.slug}.mrtpvrest.com/` : (process.env.FRONTEND_URL || ''));
    const notificationUrl = `${process.env.BACKEND_URL || 'https://api.mrtpvrest.com'}/api/store/webhook/${resolved.key.toLowerCase()}`;

    const result = await resolved.provider.createCheckout({ order, items, backUrl, notificationUrl, currency: 'MXN' });

    await prisma.order.update({
      where: { id: order.id },
      data: { paymentProvider: resolved.key, paymentProviderRef: result.providerRef, paymentMethod: 'CARD' },
    });

    res.json({ checkoutUrl: result.checkoutUrl, provider: resolved.key });
  } catch (e) {
    console.error('[store] POST /payment/create error:', e.message);
    res.status(500).json({ error: 'No se pudo iniciar el pago en línea.' });
  }
});

// ── POST /api/store/webhook/mercadopago ──────────────────────────────────────
// Receptor público de notificaciones de MercadoPago para pedidos de la tienda.
// Esta es la URL que se configura en el panel de MercadoPago.
router.post('/webhook/mercadopago', async (req, res) => {
  try {
    const { type, data } = req.body || {};
    if (type !== 'payment' || !data?.id) return res.status(200).json({ received: true });

    // MP solo manda payment.id; consultamos el pago para obtener el orderId.
    const fallback = await prisma.integrationConfig.findFirst({ where: { type: 'MERCADOPAGO', enabled: true } });
    if (!fallback) return res.status(200).json({ received: true });
    const tempProvider = instantiateFromIntegration(fallback);
    const firstLookup = await tempProvider.getPayment(data.id);
    const orderId = firstLookup.externalReference;
    if (!orderId) return res.status(200).json({ received: true });

    const order = await prisma.order.findUnique({ where: { id: orderId } });
    if (!order) return res.status(200).json({ received: true });

    // Re-verificar con el token del restaurante dueño (autoridad real).
    let verified = firstLookup;
    const restaurantProvider = await getProviderForRestaurant(order.restaurantId, 'MERCADOPAGO');
    if (restaurantProvider) {
      try {
        verified = await restaurantProvider.getPayment(data.id);
        if (verified.externalReference !== orderId) return res.status(200).json({ received: true });
      } catch (_) { /* usa firstLookup */ }
    }

    await applyStorePaymentResult(orderId, verified, req.app.get('io'));
    res.status(200).json({ received: true });
  } catch (err) {
    console.error('[store-webhook:mercadopago] error:', err.message);
    res.status(200).json({ received: true });
  }
});

// ── POST /api/store/webhook/stripe ───────────────────────────────────────────
router.post('/webhook/stripe', async (req, res) => {
  try {
    const event = req.body || {};
    const relevant = ['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'payment_intent.succeeded', 'payment_intent.payment_failed'];
    if (!relevant.includes(event?.type)) return res.status(200).json({ received: true });
    const session = event.data?.object ?? {};
    const orderId = session.client_reference_id || session.metadata?.orderId;
    if (!orderId) return res.status(200).json({ received: true });
    const order = await prisma.order.findUnique({ where: { id: orderId } });
    if (!order) return res.status(200).json({ received: true });
    const provider = await getProviderForRestaurant(order.restaurantId, 'STRIPE');
    if (!provider) return res.status(200).json({ received: true });
    const result = await provider.getPayment(session.payment_intent || session.id).catch(() => null);
    if (!result || result.externalReference !== orderId) return res.status(200).json({ received: true });
    await applyStorePaymentResult(orderId, result, req.app.get('io'));
    res.status(200).json({ received: true });
  } catch (err) {
    console.error('[store-webhook:stripe] error:', err.message);
    res.status(200).json({ received: true });
  }
});

// ════════════════════════════════════════════════════════════════════════════
//  CLIENTE FINAL — registro/login (correo+contraseña), historial y lealtad
// ════════════════════════════════════════════════════════════════════════════

// Token largo (30d): el storefront no implementa refresh; prioriza comodidad.
function signCustomerToken(user) {
  return jwt.sign(
    { userId: user.id, restaurantId: user.restaurantId, role: 'CUSTOMER', tenantId: user.tenantId || null },
    process.env.JWT_SECRET,
    { expiresIn: '30d' },
  );
}

const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

// Guard: cliente final autenticado. Reusa `authenticate` y exige role CUSTOMER.
function requireCustomer(req, res, next) {
  if (req.user?.role !== 'CUSTOMER') return res.status(403).json({ error: 'Solo para clientes.' });
  next();
}

// POST /api/store/customer/register  { name, email, password, phone }
router.post('/customer/register', async (req, res) => {
  const store = await resolveStore(req, res);
  if (!store) return;
  const { restaurant } = store;
  try {
    const name = String(req.body?.name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const phone = String(req.body?.phone || '').trim() || null;

    if (!name) return res.status(400).json({ error: 'Tu nombre es requerido.' });
    if (!isEmail(email)) return res.status(400).json({ error: 'Correo no válido.' });
    if (password.length < 6) return res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres.' });

    const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (existing) return res.status(409).json({ error: 'Ese correo ya está registrado. Inicia sesión.' });

    // Bono de bienvenida (gancho de registro). Se abona dentro del MISMO create
    // anidado que la cuenta de lealtad: o se crean usuario + cuenta + asiento
    // juntos, o no se crea nada. No hace falta guardar contra el doble abono —
    // este camino corre una sola vez por cuenta (User.email es único global).
    const config = await prisma.restaurantConfig.findUnique({
      where: { restaurantId: restaurant.id },
      select: { welcomeBonusPoints: true },
    });
    const bonus = Math.max(0, config?.welcomeBonusPoints || 0);

    const passwordHash = await bcrypt.hash(password, 10);

    // ¿Este teléfono ya venía acumulando puntos como invitado en la tienda?
    // Fusionamos esa cuenta con el nuevo User (conservando sus puntos) en vez de
    // crear otra y dejar los puntos huérfanos. El bono de bienvenida se suma encima.
    const normPhone = normalizeLoyaltyPhone(phone);
    const guestLoyalty = normPhone
      ? await prisma.loyaltyAccount.findUnique({
          where: { restaurantId_phone: { restaurantId: restaurant.id, phone: normPhone } },
          select: { id: true, userId: true, totalEarned: true },
        }).catch(() => null)
      : null;
    const mergeGuest = !!(guestLoyalty && !guestLoyalty.userId);

    const user = await prisma.user.create({
      data: {
        name, email, phone, passwordHash, role: 'CUSTOMER', isActive: true,
        restaurantId: restaurant.id, tenantId: restaurant.tenantId || null,
        // Si NO hay cuenta de invitado que fusionar, creamos la de lealtad aquí
        // mismo con el bono. Si la hay, la ligamos abajo para no perder sus puntos.
        ...(mergeGuest ? {} : {
          loyalty: {
            create: {
              restaurantId: restaurant.id,
              qrCode: genLoyaltyQr(),
              points: bonus,
              totalEarned: bonus,
              tier: getTier(bonus),
              ...(bonus > 0 && {
                transactions: { create: { type: 'BONUS', points: bonus, description: 'Bono de bienvenida' } },
              }),
            },
          },
        }),
      },
      select: { id: true, name: true, email: true, phone: true, restaurantId: true, tenantId: true },
    });

    // Fusión: ligamos la cuenta de invitado al User y le sumamos el bono.
    if (mergeGuest) {
      const newTotal = guestLoyalty.totalEarned + bonus;
      await prisma.$transaction([
        prisma.loyaltyAccount.update({
          where: { id: guestLoyalty.id },
          data: {
            userId: user.id,
            ...(bonus > 0 && { points: { increment: bonus }, totalEarned: { increment: bonus }, tier: getTier(newTotal) }),
          },
        }),
        ...(bonus > 0
          ? [prisma.loyaltyTransaction.create({ data: { accountId: guestLoyalty.id, type: 'BONUS', points: bonus, description: 'Bono de bienvenida' } })]
          : []),
      ]).catch(() => null);
    }
    res.status(201).json({
      token: signCustomerToken(user),
      customer: { id: user.id, name: user.name, email: user.email, phone: user.phone },
      welcomeBonus: bonus,
    });
  } catch (e) {
    console.error('[store] customer register error:', e.message);
    res.status(400).json({ error: 'No se pudo crear la cuenta.' });
  }
});

// POST /api/store/customer/login  { email, password }
router.post('/customer/login', async (req, res) => {
  const store = await resolveStore(req, res);
  if (!store) return;
  const { restaurant } = store;
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!email || !password) return res.status(400).json({ error: 'Correo y contraseña requeridos.' });

    const user = await prisma.user.findUnique({
      where: { email },
      select: { id: true, name: true, email: true, phone: true, role: true, restaurantId: true, tenantId: true, isActive: true, passwordHash: true },
    });
    if (!user || !user.isActive || user.role !== 'CUSTOMER' || user.restaurantId !== restaurant.id) {
      return res.status(401).json({ error: 'Credenciales incorrectas.' });
    }
    const ok = await bcrypt.compare(password, user.passwordHash || '');
    if (!ok) return res.status(401).json({ error: 'Credenciales incorrectas.' });

    res.json({ token: signCustomerToken(user), customer: { id: user.id, name: user.name, email: user.email, phone: user.phone } });
  } catch (e) {
    console.error('[store] customer login error:', e.message);
    res.status(500).json({ error: 'No se pudo iniciar sesión.' });
  }
});

// GET /api/store/customer/me  → perfil + saldo de puntos
router.get('/customer/me', authenticate, requireCustomer, async (req, res) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: {
        id: true, name: true, email: true, phone: true,
        loyalty: { where: { restaurantId: req.user.restaurantId }, select: { points: true, tier: true, totalEarned: true, qrCode: true }, take: 1 },
      },
    });
    const config = await prisma.restaurantConfig.findUnique({ where: { restaurantId: req.user.restaurantId }, select: { pointsValuePesos: true } });
    const loyalty = user?.loyalty?.[0] || null;
    res.json({
      id: user.id, name: user.name, email: user.email, phone: user.phone,
      loyalty: loyalty ? { ...loyalty, valuePesos: Math.round(loyalty.points * (config?.pointsValuePesos || 0) * 100) / 100 } : null,
    });
  } catch (e) { res.status(500).json({ error: 'Error al obtener el perfil.' }); }
});

// GET /api/store/customer/orders  → historial de compras del cliente
router.get('/customer/orders', authenticate, requireCustomer, async (req, res) => {
  try {
    const orders = await prisma.order.findMany({
      where: { userId: req.user.id, restaurantId: req.user.restaurantId },
      orderBy: { createdAt: 'desc' },
      take: 30,
      select: {
        id: true, orderNumber: true, status: true, orderType: true, total: true,
        paymentStatus: true, pointsEarned: true, createdAt: true,
        // source: distingue pedidos del marketplace (su PIN vive en otro flujo).
        source: true,
        // Datos de entrega/contacto → el "Volver a pedir" los reusa como
        // dirección/nombre guardados (cross-device, no solo el localStorage del
        // dispositivo). Solo DELIVERY tiene dirección.
        customerName: true, customerPhone: true,
        deliveryAddress: true, deliveryLat: true, deliveryLng: true,
        // menuItemId + modificadores + nota → el cliente reconstruye el carrito
        // contra el menú vigente para "Volver a pedir" (el precio real lo
        // recalcula el backend al recrear la orden). La variante NO se persiste
        // como id (va dentro de `name` como "Producto (Variante)"); el reorder la
        // vuelve a matchear por nombre contra el menú actual.
        items: {
          select: {
            menuItemId: true, name: true, price: true, quantity: true, weightKg: true, subtotal: true, notes: true,
            modifiers: { select: { modifierId: true, name: true } },
          },
        },
        // Incidencias de ruta que reportó el repartidor (auditoría inmutable).
        // Al cliente solo le llegan tipo, hora y llamadas: nunca el texto libre
        // del repartidor (reason/notes), la foto ni ids de repartidor o actor.
        deliveryIncidents: {
          select: { id: true, type: true, occurredAt: true, callAttempts: true },
          orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
          take: 20,
        },
      },
    });
    res.json(orders.map(({ deliveryIncidents, source, ...order }) => ({
      ...order,
      incidents: deliveryIncidents ?? [],
      // Código que el cliente dicta al repartidor; null si no aplica o el pedido terminó.
      deliveryPin: storeDeliveryPin.pinForCustomer({ ...order, source }),
    })));
  } catch (e) { res.status(500).json({ error: 'Error al obtener tus pedidos.' }); }
});

// GET /api/store/customer/loyalty  → puntos, tier y movimientos
router.get('/customer/loyalty', authenticate, requireCustomer, async (req, res) => {
  try {
    const account = await prisma.loyaltyAccount.findUnique({
      where: { userId_restaurantId: { userId: req.user.id, restaurantId: req.user.restaurantId } },
      select: { id: true, points: true, tier: true, totalEarned: true, qrCode: true },
    });
    const config = await prisma.restaurantConfig.findUnique({ where: { restaurantId: req.user.restaurantId }, select: { pointsValuePesos: true, pointsPerTen: true } });
    let transactions = [];
    if (account) {
      transactions = await prisma.loyaltyTransaction.findMany({
        where: { accountId: account.id },
        orderBy: { createdAt: 'desc' },
        take: 20,
        select: { type: true, points: true, description: true, createdAt: true },
      });
    }
    res.json({
      points: account?.points || 0,
      tier: account?.tier || 'BRONZE',
      totalEarned: account?.totalEarned || 0,
      qrCode: account?.qrCode || null,
      valuePesos: Math.round((account?.points || 0) * (config?.pointsValuePesos || 0) * 100) / 100,
      pointsValuePesos: config?.pointsValuePesos || 0,
      pointsPerTen: config?.pointsPerTen || 1,
      transactions,
    });
  } catch (e) { res.status(500).json({ error: 'Error al obtener tus puntos.' }); }
});

module.exports = router;
