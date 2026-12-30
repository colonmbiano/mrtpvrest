const marketplaceDeliveryOverride = require('../lib/marketplace-delivery-override');
const { isSoldByWeight, resolveSaleWeight, weightDisplayName } = require('../../../../packages/config/weight-sale');
const { validateQuantityGroups, compactQuantityModifiers, modifierSnapshotKey } = require('../lib/quantity-modifiers');
require('dotenv').config();
const { createHash } = require('node:crypto');
// Pedidos del marketplace: sin editar productos/montos en el TPV y sin cobrarlos en caja si no
// se han aceptado o ya se pagaron en línea.
const { marketplaceEditBlock, marketplaceChargeBlock } = require('../lib/marketplace-order-lock');
// Cancelación del Mercadito: roles por estado y reembolso total del pago en línea (C1).
const { marketplaceCancelBlock, isOnlinePaidMarketplaceOrder, createMarketplaceCancellation } = require('../lib/marketplace-cancel');
const sendBlock = (res, block) => res.status(block.status).json(block.body);

const { consumePaidOrder, discountInventory, assertStockAvailable, restoreInventoryForCancelledOrder, resolveRecipeFlatItems } = require('../services/order-inventory.service');

const { readPackaging, publicState, setPackaging, changePackagingType, lockOrder } = require('../services/order-packaging.service');
const express = require('express');
const { prisma } = require('@mrtpvrest/database');
const marketplaceCancellation = createMarketplaceCancellation({ prisma });
const { normalizePhone } = require('@mrtpvrest/config/phone');
const { authenticate, requireAdmin, requireTenantAccess, requireRole, requirePermission, userHasPermission, hasValidOverride } = require('../middleware/auth.middleware');
const { requireActiveShift } = require('../middleware/shift.middleware');
const { validateBody } = require('../lib/validate');
const { resolveVariantSelection, resolveComboSelection, applyFreeModifiers, computeOrderTotals, computeEmployeeDiscount, normalizeTenders, singleMethodTipTender, isCourtesyCharge, round2 } = require('../lib/money');
const { canTransition } = require('../lib/order-status');
const { parseVariantsFromItem } = require('../lib/parse-variant');
const { requireModule, MODULES } = require('../lib/modules');
const { computeBulkPromoDiscount, loadActiveBulkPromos } = require('../lib/bulk-promo');
const { loadPromoWindowConfig, itemPromoActive } = require('../lib/promo-window');
const { nextOrderNumber } = require('../lib/order-number');
const { releaseTableAfterPayment } = require('../services/table-lifecycle.service');
const { claimKitchenPrint, releaseKitchenPrint } = require('../lib/print-claim');
const audit = require('../lib/audit-logger');
const { cashTransaction, previousDriverSettlement, cashConflict } = require('../lib/driver-cash-settlement');
const { requiredReason, controlError, assertOpenPaymentPeriod } = require('../lib/cash-control');
const {
  createOrderSchema,
  addItemsSchema,
  updateStatusSchema,
  updatePaymentSchema,
  messageSchema,
  refundSchema,
} = require('../schemas/orders.schema');
const router = express.Router();

// Estados en los que una cuenta de mesa DINE_IN sigue "abierta" (con saldo por
// cobrar). Definición única en lib/table-status.js — incluye PENDING porque los
// pedidos del QR de mesa entran así hasta que el cajero los acepta.
const {
  OPEN_TABLE_STATUSES, webRoundTabWhere, canTakeWebRound, canJoinTab, heldOrderRoundId,
} = require('../lib/table-status');

function extractIds(value, key) {
  return Array.isArray(value)
    ? value.map((entry) => entry?.[key]).filter(Boolean)
    : [];
}

// Resuelve el peso (kg) de una línea vendida por báscula. Devuelve el peso
// redondeado a 3 decimales SOLO si el producto es soldByWeight y el cliente
// mandó un peso > 0; en cualquier otro caso null (producto por pieza). El
// servidor es quien decide: un weightKg en el payload de un producto normal
// se ignora, igual que el precio nunca se confía del cliente.
function resolveWeightKg(menuItem, rawWeightKg, quantity) {
  return resolveSaleWeight(menuItem, rawWeightKg, quantity);
}

function appendComplementNotes(notes, complements) {
  const base = typeof notes === 'string' ? notes.trim() : '';
  if (!Array.isArray(complements) || complements.length === 0) return base || null;
  const names = complements.map((c) => c.name).filter(Boolean).join(', ');
  if (!names) return base || null;
  return [base, `Complementos: ${names}`].filter(Boolean).join('\n');
}

function appendVariantNotes(notes, variants) {
  const base = typeof notes === 'string' ? notes.trim() : '';
  if (!Array.isArray(variants) || variants.length === 0) return base || null;
  const names = variants.map((v) => v.name).filter(Boolean).join(', ');
  if (!names) return base || null;
  return [base, `Variantes: ${names}`].filter(Boolean).join('\n');
}

// resolveVariantSelection vive ahora en ../lib/money (puro y testeado).


const CDMX_OFFSET = '-06:00';

function parseDateBoundary(raw, isEnd = false) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const iso = `${trimmed}T${isEnd ? '23:59:59.999' : '00:00:00.000'}${CDMX_OFFSET}`;
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d;
}

const PAYMENT_METHOD_GROUPS = {
  CASH: ['CASH', 'CASH_ON_DELIVERY'],
  TRANSFER: ['TRANSFER', 'SPEI'],
  CARD: ['CARD', 'CARD_PRESENT', 'TERMINAL', 'CLIP', 'MP_POINT', 'DEBIT', 'CREDIT'],
  ONLINE: ['ONLINE', 'MERCADOPAGO', 'STRIPE', 'CONEKTA'],
};

// ── GET /admin — Pedidos del restaurante (filtra por sucursal si llega) ──
// locationId es OPCIONAL: si se envía via x-location-id/header se filtra,
// si no, retorna todas las órdenes del restaurante. Antes devolvíamos 400
// si faltaba, lo que tumbaba el panel para restaurantes con una sola
// sucursal o admin sin selector activo.
//
// Soporta filtros históricos server-side (para buscador de tickets en TPV y Admin):
//   - q: texto libre (cliente, ticketName, #orden, teléfono, notas o nombre de platillo)
//   - from / to: YYYY-MM-DD (interpretado en zona CDMX -06:00) o ISO timestamp
//   - dateField: 'paidAt' | 'createdAt' | 'both'
//   - paymentStatus: 'PAID' | 'PENDING' | 'REFUNDED' | 'ALL'
//   - paymentMethod: 'CASH' | 'TRANSFER' | 'CARD' | 'ONLINE' | 'ALL'
//   - orderStatus: estado específico o 'ALL'
//   - includeItems: '1' para forzar carga de items en scope=paid
router.get('/admin', authenticate, requireTenantAccess, requireRole('ADMIN', 'SUPER_ADMIN', 'CASHIER', 'MANAGER', 'OWNER'), async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });

    const where = { restaurantId };
    if (req.locationId) where.locationId = req.locationId;

    // Filtro opt-in `?scope=active`: el TPV ("Tickets abiertos") solo necesita
    // los pedidos ABIERTOS. Sin esto devolvíamos los últimos 200 de CUALQUIER
    // estado (mayormente cerrados) con todos sus items, y el TPV los descargaba
    // solo para descartar ~el 90% en el cliente → el drawer tardaba en cargar.
    // Las páginas admin siguen pidiendo el historial completo (sin el param).
    // PENDING_MERCHANT: pedidos del marketplace que el comercio debe aceptar.
    const ACTIVE_ORDER_STATUSES = ['PENDING', 'CONFIRMED', 'PREPARING', 'READY', 'PACKING', 'OPEN', 'ON_THE_WAY', 'PENDING_MERCHANT'];
    const isPaidScope = req.query.scope === 'paid';
    const isHistoryScope = req.query.scope === 'history';
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const fromDate = parseDateBoundary(req.query.from, false);
    const toDate = parseDateBoundary(req.query.to, true);
    const hasCustomFilter = Boolean(
      q ||
      fromDate ||
      toDate ||
      req.query.paymentStatus ||
      req.query.paymentMethod ||
      req.query.orderStatus ||
      isHistoryScope
    );

    if (req.query.scope === 'active' || req.query.status === 'active') {
      where.status = { in: ACTIVE_ORDER_STATUSES };
    } else if (isPaidScope && !hasCustomFilter) {
      // `?scope=paid`: tickets ya cobrados del último mes para la pestaña
      // "Cobradas" del TPV. Ventana rodante de 31 días por `paidAt`; si la orden
      // no tiene `paidAt` (datos viejos previos a esa columna) caemos a
      // `createdAt` para no perderla. Payload ligero: sin items ni address — el
      // TPV los muestra en lista y baja el detalle on-demand al reimprimir.
      const PAID_WINDOW_DAYS = 31;
      const cutoff = new Date(Date.now() - PAID_WINDOW_DAYS * 24 * 60 * 60 * 1000);
      where.paymentStatus = 'PAID';
      where.OR = [
        { paidAt: { gte: cutoff } },
        { AND: [{ paidAt: null }, { createdAt: { gte: cutoff } }] },
      ];
    } else if (isPaidScope || hasCustomFilter) {
      const andClauses = [];
      const payStatus = req.query.paymentStatus
        ? String(req.query.paymentStatus).toUpperCase()
        : (isPaidScope ? 'PAID' : null);

      if (payStatus && payStatus !== 'ALL') {
        where.paymentStatus = payStatus;
      }

      const ordStatus = req.query.orderStatus ? String(req.query.orderStatus).toUpperCase() : null;
      if (ordStatus && ordStatus !== 'ALL') {
        where.status = ordStatus;
      } else if (payStatus === 'PENDING' && req.query.includeCancelled !== '1') {
        where.status = { not: 'CANCELLED' };
      }

      const payMethod = req.query.paymentMethod ? String(req.query.paymentMethod).toUpperCase() : null;
      if (payMethod && payMethod !== 'ALL') {
        const group = PAYMENT_METHOD_GROUPS[payMethod];
        where.paymentMethod = group ? { in: group } : payMethod;
      }

      if (fromDate || toDate) {
        const range = {};
        if (fromDate) range.gte = fromDate;
        if (toDate) range.lte = toDate;
        const dateField = req.query.dateField || (payStatus === 'PAID' ? 'paidAt' : 'both');
        if (dateField === 'createdAt') {
          andClauses.push({ createdAt: range });
        } else if (dateField === 'paidAt') {
          andClauses.push({
            OR: [
              { paidAt: range },
              { AND: [{ paidAt: null }, { createdAt: range }] },
            ],
          });
        } else {
          andClauses.push({
            OR: [
              { paidAt: range },
              { createdAt: range },
            ],
          });
        }
      } else if (isPaidScope && !q) {
        const PAID_WINDOW_DAYS = 31;
        const cutoff = new Date(Date.now() - PAID_WINDOW_DAYS * 24 * 60 * 60 * 1000);
        andClauses.push({
          OR: [
            { paidAt: { gte: cutoff } },
            { AND: [{ paidAt: null }, { createdAt: { gte: cutoff } }] },
          ],
        });
      }

      if (q) {
        const cleanQ = q.replace(/^#/, '');
        andClauses.push({
          OR: [
            { customerName: { contains: q, mode: 'insensitive' } },
            { ticketName: { contains: q, mode: 'insensitive' } },
            { orderNumber: { contains: cleanQ, mode: 'insensitive' } },
            { customerPhone: { contains: q, mode: 'insensitive' } },
            { notes: { contains: q, mode: 'insensitive' } },
            { items: { some: { name: { contains: q, mode: 'insensitive' } } } },
          ],
        });
      }

      if (andClauses.length === 1) {
        Object.assign(where, andClauses[0]);
      } else if (andClauses.length > 1) {
        where.AND = andClauses;
      }
    }

    const lightPayload = isPaidScope && req.query.includeItems !== '1';
    const requestedLimit = Number(req.query.limit);
    const takeLimit = Number.isFinite(requestedLimit) && requestedLimit > 0
      ? Math.min(requestedLimit, 2000)
      : (hasCustomFilter ? 1000 : (isPaidScope ? 500 : 200));

    const orders = await prisma.order.findMany({
      where,
      orderBy: (isPaidScope || req.query.paymentStatus === 'PAID')
        ? [{ paidAt: 'desc' }, { createdAt: 'desc' }]
        : { createdAt: 'desc' },
      take: takeLimit,
      include: lightPayload
        ? {
            user: { select: { name: true, phone: true } },
            _count: { select: { items: true } },
          }
        : {
            user: { select: { name: true, phone: true } },
            items: { include: { menuItem: { select: { name: true, categoryId: true } } } },
            address: true,
            // Sin esta relación, las cuentas DINE_IN llegaban al TPV con
            // `table` undefined; como las órdenes guardan `tableId` (no
            // `tableNumber`), el selector caía a customerName y toda mesa
            // aparecía como "Publico General" (indistinguible entre sí y
            // mezclada con las del TPV principal). El TPV usa table.name.
            table: { select: { id: true, name: true } },
          },
    });

    // deliveryDriverId y createdById son FKs escalares a Employee sin relación
    // Prisma (mismo patrón): el repartidor asignado y el empleado que TOMÓ el
    // pedido. Resolvemos ambos nombres con UNA sola consulta batch y los
    // adjuntamos como deliveryDriverName / createdByName para que el TPV muestre
    // "asignado a X" y "tomado por Y". Los repartidores y cajeros/meseros son
    // Employee (no User): el TPV autentica como Employee, así que ambos ids
    // apuntan a la tabla Employee.
    const employeeIds = [...new Set(
      orders.flatMap(o => [o.deliveryDriverId, o.createdById]).filter(Boolean),
    )];
    let employeeMap = {};
    if (employeeIds.length) {
      const employees = await prisma.employee.findMany({
        where: { id: { in: employeeIds } },
        select: { id: true, name: true },
      });
      employeeMap = Object.fromEntries(employees.map(e => [e.id, e.name]));
    }

    res.json(orders.map(o => ({
      ...o,
      deliveryDriverName: o.deliveryDriverId ? (employeeMap[o.deliveryDriverId] || null) : null,
      createdByName: o.createdById ? (employeeMap[o.createdById] || null) : null,
    })));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Tokki: conserva los pedidos de mostrador (TAKEOUT) y suma los pedidos que
// llegaron desde canales externos. No se incluyen mesas creadas por el TPV
// principal, para que la tablet de Tokki no se llene con cuentas del salón.
const TOKKI_ONLINE_SOURCES = ['ONLINE', 'STORE', 'WHATSAPP', 'KIOSK'];
router.get('/open-tokki', authenticate, requireTenantAccess, requireRole('ADMIN', 'SUPER_ADMIN', 'CASHIER', 'MANAGER', 'OWNER', 'WAITER'), async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    if (!restaurantId || !req.locationId) return res.status(400).json({ error: 'Selecciona una sucursal.' });
    const history = req.query.history === '1';
    const onlineOnly = req.query.onlineOnly === '1';
    const channelScope = onlineOnly
      ? { source: { in: TOKKI_ONLINE_SOURCES } }
      : { OR: [
          { orderType: 'TAKEOUT' },
          { source: { in: TOKKI_ONLINE_SOURCES } },
        ] };
    const lifecycleScope = history
      ? { createdAt: { gte: new Date(Date.now() - 48 * 60 * 60 * 1000) } }
      : { OR: [
          { paymentStatus: 'PENDING' },
          { status: { in: ['PENDING', 'OPEN', 'CONFIRMED', 'PREPARING', 'READY', 'PACKING'] } },
        ] };
    const orders = await prisma.order.findMany({
      where: {
        restaurantId,
        locationId: req.locationId,
        status: { not: 'CANCELLED' },
        paymentStatus: { not: 'REFUNDED' },
        AND: [channelScope, lifecycleScope],
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        id: true,
        orderNumber: true,
        customerName: true,
        total: true,
        status: true,
        paymentStatus: true,
        paymentMethod: true,
        orderType: true,
        source: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    res.json(orders);
  } catch (error) { res.status(500).json({ error: error.message }); }
});

// Mostrador Tokki legado: abiertos de la sucursal, sin limitar al cajero creador.
router.get('/open-takeout', authenticate, requireTenantAccess, requireRole('ADMIN', 'SUPER_ADMIN', 'CASHIER', 'MANAGER', 'OWNER', 'WAITER'), async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    if (!restaurantId || !req.locationId) return res.status(400).json({ error: 'Selecciona una sucursal.' });
    const history = req.query.history === '1';
    const where = {
      restaurantId, locationId: req.locationId, orderType: 'TAKEOUT',
      status: { not: 'CANCELLED' }, paymentStatus: { not: 'REFUNDED' },
      ...(history ? { createdAt: { gte: new Date(Date.now() - 48 * 60 * 60 * 1000) } } : {
        OR: [ { paymentStatus: 'PENDING' }, { status: { in: ['PENDING', 'OPEN', 'CONFIRMED', 'PREPARING', 'READY', 'PACKING'] } } ],
      }),
    };
    const orders = await prisma.order.findMany({ where, orderBy: { createdAt: 'desc' }, take: 200,
      select: { id: true, orderNumber: true, customerName: true, total: true, status: true, paymentStatus: true, paymentMethod: true, createdAt: true } });
    res.json(orders);
  } catch (error) { res.status(500).json({ error: error.message }); }
});

// ── GET /recent-takeout — Historial ligero del operador para reimpresión ──
// Pensado para tablets de mostrador: devuelve solo las últimas órdenes TAKEOUT
// creadas por el empleado autenticado. El detalle pesado se baja bajo demanda
// desde GET /:id cuando el operador toca imprimir.
router.get('/recent-takeout', authenticate, requireTenantAccess, requireRole('ADMIN', 'SUPER_ADMIN', 'CASHIER', 'MANAGER', 'OWNER', 'WAITER'), async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });

    const since = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const orders = await prisma.order.findMany({
      where: {
        restaurantId,
        ...(req.locationId ? { locationId: req.locationId } : {}),
        createdById: req.user.id,
        orderType: 'TAKEOUT',
        createdAt: { gte: since },
      },
      orderBy: { createdAt: 'desc' },
      take: 40,
      select: {
        id: true,
        orderNumber: true,
        customerName: true,
        ticketName: true,
        total: true,
        status: true,
        paymentStatus: true,
        paymentMethod: true,
        createdAt: true,
        paidAt: true,
        _count: { select: { items: true } },
      },
    });

    res.json(orders);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── GET /table/:tableId/open — Orden(es) abiertas de una mesa ────────────
// Permite al TPV saber si una mesa ya tiene cuenta activa para setear el
// activeOrderId y agregar rondas directamente (POST /:id/items) en lugar
// de intentar crear una orden nueva sobre la mesa OCCUPIED.
router.get('/table/:tableId/open', authenticate, requireTenantAccess, async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });

    const orders = await prisma.order.findMany({
      where: {
        tableId: req.params.tableId,
        status: { in: OPEN_TABLE_STATUSES },
        paymentStatus: { not: 'PAID' },
        restaurantId,
      },
      select: { id: true, orderNumber: true, status: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
      take: 1,
    });

    res.json(orders);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── GET /:id — Detalle completo (requiere auth + tenant scope) ───────────
// Enriquece las comboSelections de un pedido con su printerGroupIds (estación).
// ComboSelection.optionMenuItemId es ref blanda (sin relación Prisma), así que
// se resuelve con un batch-query: optionMenuItemId → printerGroups (override del
// item o default de su categoría). Muta las selecciones in-place. El TPV usa
// esto para explotar el combo por estación al reimprimir/anular. No-op si el
// pedido no tiene combos.
async function attachComboStations(order) {
  const items = order?.items || [];
  const ids = [
    ...new Set(
      items
        .flatMap((it) => (it.comboSelections || []).map((s) => s.optionMenuItemId))
        .filter(Boolean),
    ),
  ];
  if (ids.length === 0) return;
  const menuItems = await prisma.menuItem.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      printerGroups: { select: { printerGroup: { select: { id: true } } } },
      category: { select: { printerGroups: { select: { printerGroup: { select: { id: true } } } } } },
    },
  });
  const pgById = new Map(
    menuItems.map((mi) => {
      const override = (mi.printerGroups || []).map((m) => m.printerGroup?.id).filter(Boolean);
      const cat = (mi.category?.printerGroups || []).map((m) => m.printerGroup?.id).filter(Boolean);
      return [mi.id, override.length ? override : cat];
    }),
  );
  for (const it of items) {
    for (const s of it.comboSelections || []) {
      s.printerGroupIds = pgById.get(s.optionMenuItemId) || [];
    }
  }
}

// Counts are whole-order quantities and never change the customer's total.
router.get('/:id/packaging', authenticate, requireTenantAccess, requireRole('ADMIN', 'SUPER_ADMIN', 'CASHIER', 'MANAGER', 'OWNER', 'WAITER'), async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    return res.json(publicState(await readPackaging(prisma, req.params.id, restaurantId, req.locationId)));
  } catch (e) { return res.status(e.status || 500).json({ error: e.status ? e.message : 'No se pudieron leer los empaques' }); }
});
router.put('/:id/packaging', authenticate, requireTenantAccess, requireRole('ADMIN', 'SUPER_ADMIN', 'CASHIER', 'MANAGER', 'OWNER', 'WAITER'), async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    if (typeof req.body?.revision !== 'string') return res.status(400).json({ error: 'Actualiza el pedido antes de guardar los empaques' });
    return res.json(await setPackaging(prisma, req.params.id, restaurantId, req.locationId, req.body.revision, req.body.packaging));
  } catch (e) { return res.status(e.status || 500).json({ error: e.status ? e.message : 'No se pudieron guardar los empaques' }); }
});

router.get('/:id', authenticate, requireTenantAccess, async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    if (!restaurantId) {
      return res.status(400).json({ error: 'Restaurante no identificado' });
    }

    // Filtrar por restaurantId garantiza que solo se devuelva la orden si
    // pertenece al tenant del token. findFirst evita el undefined-bypass de
    // findUnique que Prisma silenciosamente ignoraba.
    const order = await prisma.order.findFirst({
      where: { id: req.params.id, restaurantId },
      include: {
        user: { select: { name: true, phone: true, email: true } },
        items: {
          include: {
            modifiers: true,
            // Selecciones de combo (ref blanda, sin relación Prisma). Se
            // enriquecen con printerGroupIds vía attachComboStations() abajo
            // para que la comanda explote cada componente a su estación al
            // reimprimir/anular.
            comboSelections: true,
            // Se consume menuItem.name (fallback de display), isPromo +
            // description (desglose de cocina para combos/promos vía
            // comboKitchenDetail, ver kitchenShowItemDescription) y los
            // printerGroups (item + categoría → printerGroup.id) para enrutar
            // comandas a cocina. NO jalar el resto de columnas de MenuItem
            // (imágenes, precios, costos): payload innecesario por cada item.
            menuItem: {
              select: {
                name: true,
                isPromo: true,
                description: true,
                printerGroups: { select: { printerGroup: { select: { id: true } } } },
                category: {
                  select: {
                    printerGroups: { select: { printerGroup: { select: { id: true } } } },
                  },
                },
              }
            }
          }
        },
        address: true,
        table: true,
      }
    });
    if (!order) return res.status(404).json({ error: 'Pedido no encontrado' });

    // Resuelve la estación de cada componente de combo para reimpresión/anulación.
    await attachComboStations(order);

    let driver = null;
    if (order.deliveryDriverId) {
      driver = await prisma.employee.findUnique({
        where: { id: order.deliveryDriverId },
        select: { id: true, name: true, phone: true, photo: true }
      });
    }

    res.json({ ...order, driver });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── POST /tpv — Crear pedido ──────────────────────────────────────────
const requireCreatePaymentAccess = (req, res, next) => {
  const paid = req.body?.paymentMethod && ['DELIVERED', 'COMPLETED', 'PAID'].includes(String(req.body?.status || '').toUpperCase());
  if (!paid) return next();
  // Crear y cobrar tiene los mismos límites que cobrar una cuenta existente.
  if (req.user?.isDevice) return res.status(403).json({ error: 'Identifica al empleado para cobrar.' });
  return requireRole('CASHIER', 'MANAGER', 'ADMIN', 'OWNER', 'SUPER_ADMIN')(req, res, () =>
    requirePermission('open_cash_drawer')(req, res, next));
};
router.post('/tpv', authenticate, requireTenantAccess, requireRole('CASHIER', 'WAITER', 'MANAGER', 'ADMIN', 'OWNER', 'SUPER_ADMIN'), requireCreatePaymentAccess, requireActiveShift, validateBody(createOrderSchema), async (req, res) => {
  try {
    if (!req.locationId) return res.status(400).json({ error: 'Sucursal no identificada' });

    // OJO: subtotal/total del body se IGNORAN a propósito — se recalculan
    // server-side desde las líneas resueltas (ver computeOrderTotals abajo).
    const { items, tableNumber, tableId, numberOfGuests, paymentMethod, payments, tip, discount, customerName, customerPhone, deliveryAddress, status, clientOrderId } = req.body;
    // Tolerancia de nombre: clientes viejos (y replays de la cola offline)
    // mandan `type` en vez de `orderType`. Sin esto un DINE_IN con tableId
    // entraba como TAKEOUT/CONFIRMED: sin ronda 1 y con la mesa libre.
    const orderType = req.body.orderType || req.body.type;
    if (!items || items.length === 0) return res.status(400).json({ error: 'Sin productos' });

    const restaurantId = req.user?.restaurantId || req.restaurantId;

    // Idempotencia DB-level para replays de la cola offline. El cliente puede
    // mandar la misma POST 2x (sync corrió, server respondió, el ack se perdió,
    // próximo tick reintenta). Devolvemos la orden existente sin crear duplicado.
    if (clientOrderId) {
      const existing = await prisma.order.findUnique({
        where: { clientOrderId: String(clientOrderId) },
        include: {
          items: { include: { menuItem: { include: { category: true } }, modifiers: true } },
          rounds: true,
          table: true,
        },
      });
      if (existing) {
        res.setHeader('X-Idempotent-Replay', 'true');
        return res.json(existing);
      }
    }

    // Validar tableId si vino: debe pertenecer a esta sucursal y estar activa.
    let table = null;
    if (tableId) {
      table = await prisma.table.findFirst({
        where: { id: tableId, locationId: req.locationId, isActive: true },
      });
      if (!table) return res.status(400).json({ error: 'Mesa no válida para esta sucursal' });
      // La orden OPEN es la fuente de verdad. El estado de Table puede quedar
      // temporalmente desfasado (AVAILABLE) por una sincronizacion o cliente
      // antiguo; aun asi nunca debemos crear una segunda cuenta para la mesa.
      const existingOrder = await prisma.order.findFirst({
        where: {
          tableId,
          status: { in: OPEN_TABLE_STATUSES },
          paymentStatus: { not: 'PAID' },
          locationId: req.locationId,
          // Un pedido de QR por confirmar no es la cuenta de la mesa: el mesero puede abrirla.
          awaitingTableConfirmation: false,
        },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true, orderNumber: true, total: true, customerName: true,
          _count: { select: { items: true } },
        },
      });

      if (existingOrder) {
        // La mesa YA tiene una cuenta abierta. El front solo cae a crear (en
        // vez de agregar ronda) cuando creia la mesa LIBRE; por eso un merge
        // silencioso aqui encimaria la venta del operador sobre otra cuenta
        // que no sabia que existia (bug reportado: "al abrir una mesa se
        // sobreescribio otra"). Solo fusionamos si el cliente lo pidio
        // explicitamente: el operador confirmo en el dialogo, o es un replay
        // de la cola offline (la comanda ya salio a cocina, no hay vuelta
        // atras). En cualquier otro caso devolvemos 409 con la cuenta
        // existente para que el TPV pregunte en vez de encimar.
        if (req.body.appendToOpenTab === true || req.body.clientOrderId || req.headers['idempotency-key']) {
          if (table.status !== 'OCCUPIED') {
            await prisma.table.update({
              where: { id: tableId },
              data: { status: 'OCCUPIED' },
            });
          }
          // Auditar el merge: antes era invisible. Best-effort (no debe
          // tumbar el guardado de la ronda si falla el log).
          await audit.record(req, audit.AUDIT_EVENTS.TAB_MERGE, {
            resource: `order:${existingOrder.id}`,
            after: {
              orderNumber: existingOrder.orderNumber,
              tableId,
              addedItems: Array.isArray(items) ? items.length : 0,
            },
          }).catch(() => {});
          req.params = { id: existingOrder.id };
          return addRoundHandler(req, res);
        }
        return res.status(409).json({
          code: 'TABLE_HAS_OPEN_TAB',
          error: `La mesa ya tiene la cuenta ${existingOrder.orderNumber} abierta`,
          existingOrder: {
            id: existingOrder.id,
            orderNumber: existingOrder.orderNumber,
            total: existingOrder.total,
            customerName: existingOrder.customerName,
            itemCount: existingOrder._count?.items ?? 0,
          },
        });
      }
    }

    const isDineInTab = (orderType === 'DINE_IN') && !!tableId;
    const paidOnCreate = Boolean(
      paymentMethod && ['DELIVERED', 'COMPLETED', 'PAID'].includes(String(status || '').toUpperCase())
    );
    let responsibleId = null;
    if (orderType === 'DELIVERY' && req.body.deliveryDriverId) {
      const responsible = await prisma.employee.findFirst({
        where: { id: String(req.body.deliveryDriverId), locationId: req.locationId, isActive: true,
          location: { restaurantId } }, select: { id: true },
      });
      if (!responsible) return res.status(400).json({ error: 'Responsable de entrega inválido.' });
      responsibleId = responsible.id;
    }

    // Resolver cada item con su menuItem y modificadores (validados contra DB).
    // El precio del item siempre se re-lee del servidor, igual que los priceAdd
    // de los modificadores: el cliente no puede manipular precios.
    // Ventana horaria de promos: fuera de ella, promoPrice se ignora (respaldo
    // por si el TPV manda un platillo promo desde un menú cacheado).
    const promoCfg = await loadPromoWindowConfig(prisma, restaurantId);
    const resolvedItems = await Promise.all(items.map(async (item) => {
      const menuItem = await prisma.menuItem.findUnique({
        where: { id: item.menuItemId, restaurantId },
        include: {
          modifierGroups: { include: { modifiers: true } },
          complements: true,
          variants: true,
          comboComponents: {
            orderBy: { sortOrder: 'asc' },
            include: { options: { include: { optionMenuItem: { select: { id: true, name: true } } } } },
          },
        },
      });
      // Ventana de promo por item: día (activeDays) + hora (override propio o
      // corte global). Fuera de ella se ignora promoPrice y se cobra a precio
      // normal — mismo criterio con que el catálogo la muestra/oculta.
      if (menuItem && !itemPromoActive(menuItem, promoCfg)) menuItem.promoPrice = null;

      const variantSelection = resolveVariantSelection(menuItem, item);
      // Combo configurable: resuelve la selección (re-lee priceDelta de DB, valida
      // min/max y pertenencia). El delta entra al precio unitario server-side.
      const combo = resolveComboSelection(menuItem, item);
      const modifierIds = extractIds(item.modifiers, 'modifierId');
      const complementIds = extractIds(item.complements, 'complementId');
      const variantIds = extractIds(item.variants, 'variantId');

      // Indexar todos los modificadores válidos del item por id, agrupados.
      const validModsById = new Map();
      const groupsById = new Map();
      for (const g of menuItem?.modifierGroups || []) {
        groupsById.set(g.id, g);
        for (const m of g.modifiers) validModsById.set(m.id, m);
      }

      // Filtrar a sólo los que efectivamente pertenecen al item; agrupar por groupId.
      const selectedByGroup = new Map();
      for (const id of modifierIds) {
        const mod = validModsById.get(id);
        if (!mod) continue;
        const arr = selectedByGroup.get(mod.groupId) || [];
        arr.push(mod);
        selectedByGroup.set(mod.groupId, arr);
      }

      // Aplicar freeModifiersLimit por grupo: los más baratos van gratis primero.
      validateQuantityGroups(menuItem.modifierGroups, modifierIds);
      const { unitExtra: modsExtra, flatMods: rawFlatMods } = applyFreeModifiers(selectedByGroup, groupsById);
      const flatMods = compactQuantityModifiers(rawFlatMods, menuItem.modifierGroups);
      let unitExtra = modsExtra;

      const validComplementsById = new Map(
        (menuItem?.complements || [])
          .filter((c) => c.isAvailable !== false)
          .map((c) => [c.id, c])
      );
      const selectedComplements = [];
      for (const id of complementIds) {
        const complement = validComplementsById.get(id);
        if (!complement) continue;
        unitExtra += Number(complement.price || 0);
        selectedComplements.push(complement);
      }

      // Variantes multi-select: se cobran como extra sobre el precio base
      // (los sabores en $0 no suman; "Extra aderezo" etc. sí). El precio
      // siempre se re-lee de DB para que el cliente no lo manipule.
      const validVariantsById = new Map(
        (menuItem?.variants || [])
          .filter((v) => v.isAvailable !== false)
          .map((v) => [v.id, v])
      );
      const selectedVariants = [];
      for (const id of variantIds) {
        const variant = validVariantsById.get(id);
        if (!variant) continue;
        unitExtra += Number(variant.price || 0);
        selectedVariants.push(variant);
      }

      const unitPrice = variantSelection.basePrice + unitExtra + combo.priceDelta;
      // Venta por peso: si el producto es soldByWeight y el cliente mandó un
      // weightKg válido, la línea se cobra price/kg × kg con quantity=1. El
      // multiplicador del subtotal es el peso; el precio sigue saliendo del
      // servidor (anti-manipulación). Productos por pieza: weightKg=null y
      // multiplicador = quantity, como siempre.
      const weightKg = resolveWeightKg(menuItem, item.weightKg, item.quantity);
      const lineQty = weightKg != null ? 1 : item.quantity;
      const lineMultiplier = weightKg != null ? weightKg : item.quantity;
      const seatRaw = Number(item.seatNumber);
      const seatNumber = Number.isFinite(seatRaw) && seatRaw >= 1 && seatRaw <= 50
        ? Math.floor(seatRaw)
        : null;
      // FASE 11 · COURSING — normalizar a uppercase y permitir solo
      // strings sanos (1..32 chars). Valores libres pero acotados para
      // que cocina pueda agruparlos sin sorpresas (mismo string siempre).
      const courseRaw = typeof item.course === 'string' ? item.course.trim().toUpperCase() : null;
      const course = courseRaw && courseRaw.length > 0 && courseRaw.length <= 32 ? courseRaw : null;
      return {
        ...(item.clientItemId ? { id: item.clientItemId } : {}),
        menuItemId: item.menuItemId,
        name: weightKg != null && isSoldByWeight(menuItem) ? weightDisplayName(variantSelection.name, weightKg) : variantSelection.name,
        price: unitPrice,
        quantity: lineQty,
        weightKg,
        subtotal: unitPrice * lineMultiplier,
        notes: combo.selections.length
          ? [appendVariantNotes(appendComplementNotes(item.notes, selectedComplements), selectedVariants), combo.selections.map(s => s.name).join('\n')].filter(Boolean).join('\n')
          : appendVariantNotes(appendComplementNotes(item.notes, selectedComplements), selectedVariants),
        seatNumber,
        course,
        _modifiers: flatMods,
        _comboSelections: combo.selections,
        // Categoría del producto: la usa el cálculo de promos NxM (qué líneas
        // son elegibles). Prefijo `_` → no se persiste como columna de OrderItem.
        _categoryId: menuItem?.categoryId || null,
      };
    }));

    // FUENTE DE VERDAD DEL COBRO: el subtotal/total se derivan de las líneas
    // resueltas en servidor (que ya incluyen el delta de los modificadores),
    // NUNCA del subtotal/total del payload. Antes se persistía `req.body.total`
    // y cualquier orden con modificadores con precio se cobraba de menos.
    //
    // D2 Meseros v2: el descuento del body solo se acepta si el actor tiene el
    // permiso apply_discount (ADMIN/OWNER bypass, flag canApplyDiscounts o
    // canDiscount legacy, u override token de supervisor). Un WAITER sin
    // permiso no puede auto-descontarse la cuenta: discount forzado a 0.
    const mayDiscount =
      userHasPermission(req, 'apply_discount') || hasValidOverride(req, 'apply_discount');

    // Promociones por cantidad (NxM, p.ej. "3x2 alitas"). Automáticas: NO pasan
    // por el permiso apply_discount — son una promo del negocio, no un descuento
    // que aplica el cajero. Se computan server-side desde las líneas resueltas
    // (precio real de DB) y se acotan dentro de computeOrderTotals.
    const activeBulkPromos = await loadActiveBulkPromos(prisma, restaurantId);
    const { promoDiscount: bulkPromoDiscount } = computeBulkPromoDiscount(
      resolvedItems.map((it) => ({ price: it.price, quantity: it.quantity, weightKg: it.weightKg, categoryId: it._categoryId })),
      activeBulkPromos,
    );

    const {
      subtotal: serverSubtotal,
      discount: serverDiscount,
      promoDiscount: serverPromoDiscount,
      total: serverTotal,
    } = computeOrderTotals(resolvedItems, {
      discount: mayDiscount ? discount : 0,
      promoDiscount: bulkPromoDiscount,
    });

    const discountReason = serverDiscount > 0 ? requiredReason(req.body.discountReason, 'Escribe el motivo del descuento (mínimo 5 caracteres).') : null;

    if (req.body.expectedTotal != null &&
        Math.round(Number(req.body.expectedTotal) * 100) !== Math.round(serverTotal * 100)) {
      return res.status(409).json({ code: 'OFFLINE_TOTAL_CHANGED',
        error: 'El importe local difiere del servidor. Revisa precios, promociones y cobro antes de conciliar.',
        expectedTotal: req.body.expectedTotal, serverTotal });
    }

    // COBRO MIXTO al crear-y-pagar: si la orden se marca pagada en el create
    // (paidOnCreate) y trae renglones `payments[]`, validamos server-side que
    // cuadren con el total recién computado (+ propina). Si no cuadran → 400.
    // Los renglones se persisten dentro de la $transaction de creación.
    let createTenders = null;
    if (paidOnCreate && Array.isArray(payments) && payments.length > 0) {
      try {
        createTenders = normalizeTenders(payments, serverTotal, { tip });
      } catch (err) {
        if (err.code === 'TENDER_MISMATCH') {
          return res.status(400).json({ error: err.message, code: err.code });
        }
        throw err;
      }
    }
    // Cortesía = cerrar la cuenta sin cobrar: mismo permiso que un descuento.
    if (paidOnCreate && isCourtesyCharge(paymentMethod, payments) && !mayDiscount) {
      return res.status(403).json(COURTESY_FORBIDDEN);
    }
    // Método único con propina: un renglón por total + propina, para que el corte
    // cuente ese dinero (ver singleMethodTipTender).
    const createTipTender = paidOnCreate && !createTenders
      ? singleMethodTipTender(paymentMethod, serverTotal, tip)
      : null;
    const createPaymentRows = createTenders ? createTenders.tenders : (createTipTender ? [createTipTender] : null);

    // ── Defensa en profundidad anti multi-tap ───────────────────────────────
    // Aunque el TPV ya deshabilita el botón Cobrar desde el primer tap, un
    // burst (p.ej. el botón "Cobrar" pulsado N veces) genera N clientOrderId
    // DISTINTOS, así que la idempotencia por clientOrderId de arriba NO los
    // une. Si en los últimos DEDUP_WINDOW_MS el MISMO empleado ya creó en esta
    // sucursal una orden idéntica (mismo tipo, mesa, cliente, total e items),
    // la devolvemos en vez de duplicar. La firma es EXACTA a propósito: dos
    // clientes distintos que pidan lo mismo difieren en mesa/cliente, y el
    // caso anónimo idéntico real (dos "Publico General" iguales) toma más que
    // esta ventana en teclearse — no se fusiona el cobro legítimo.
    const DEDUP_WINDOW_MS = 10_000;
    const buildItemSig = (its) => its
      .map((it) => {
        const mods = (it._modifiers || it.modifiers || [])
          .map(modifierSnapshotKey)
          .filter(Boolean)
          .sort()
          .join('+');
        // Huella del combo: dos combos del mismo precio con distinto contenido
        // NO deben fusionarse por el dedup anti multi-tap.
        const combo = (it._comboSelections || it.comboSelections || [])
          .map((c) => `${c.componentId || ''}:${c.optionId || ''}`)
          .filter((s) => s !== ':')
          .sort()
          .join('+');
        const w = it.weightKg != null ? Number(it.weightKg).toFixed(3) : '';
        return `${it.menuItemId}:${it.quantity}:${w}:${Number(it.price).toFixed(2)}:${it.seatNumber ?? ''}:${mods}:${combo}`;
      })
      .sort()
      .join('|');
    if (req.user?.id) {
      const newSig = buildItemSig(resolvedItems);
      const recent = await prisma.order.findMany({
        where: {
          restaurantId,
          locationId: req.locationId,
          createdById: req.user.id,
          source: 'TPV',
          orderType: orderType || 'TAKEOUT',
          createdAt: { gte: new Date(Date.now() - DEDUP_WINDOW_MS) },
        },
        include: { items: { include: { modifiers: true, comboSelections: true } } },
        orderBy: { createdAt: 'desc' },
        take: 10,
      });
      const dup = recent.find((cand) => {
        const sameCtx =
          (cand.tableId || null) === (tableId || null) &&
          (cand.customerName || null) === (customerName || null) &&
          (cand.customerPhone || null) === (customerPhone || null) &&
          Math.abs(Number(cand.total) - Number(serverTotal)) < 0.01;
        return sameCtx && buildItemSig(cand.items) === newSig;
      });
      if (dup) {
        const full = await prisma.order.findUnique({
          where: { id: dup.id },
          include: {
            items: { include: { menuItem: { include: { category: true } }, modifiers: true } },
            rounds: true,
            table: true,
          },
        });
        res.setHeader('X-Dedup-Replay', 'true');
        return res.json(full || dup);
      }
    }

    // A.4 · Bloqueo preventivo de stock (opt-in por tenant). Read-only: si algún
    // insumo no alcanza, rechazamos ANTES de crear la orden (sin hueco de folio).
    const stockCfg = await prisma.restaurantConfig.findUnique({
      where: { restaurantId },
      select: { blockOnInsufficientStock: true },
    });
    if (stockCfg?.blockOnInsufficientStock) {
      try {
        await assertStockAvailable(prisma, resolvedItems, restaurantId, orderType || 'TAKEOUT');
      } catch (err) {
        if (err.code === 'INSUFFICIENT_STOCK') {
          return res.status(409).json({ error: err.message, code: err.code, ingredient: err.ingredientName });
        }
        throw err;
      }
    }

    // Si es dine-in con mesa: status=OPEN (cuenta abierta) y la primera ronda
    // se crea explícita para que el flujo de rondas posteriores quede limpio.
    const order = await prisma.$transaction(async (tx) => {
      if (isDineInTab) {
        // Bloquea la mesa antes de crear: puede haberse reasignado desde la
        // consulta inicial. Comparte el bloqueo de fila con PATCH /:id/table.
        await tx.table.update({ where: { id: tableId }, data: { status: 'OCCUPIED' } });
        const occupied = await tx.order.findFirst({
          where: { tableId, status: { in: OPEN_TABLE_STATUSES }, paymentStatus: { not: 'PAID' } },
          select: { id: true },
        });
        if (occupied) {
          throw Object.assign(new Error('La mesa acaba de ocuparse; actualiza las cuentas e inténtalo de nuevo'), { status: 409 });
        }
      }
      // numberOfGuests: clamp 1..50, ignorado si no es DINE_IN.
      const guestsRaw = Number(numberOfGuests);
      const safeGuests = isDineInTab && Number.isFinite(guestsRaw) && guestsRaw >= 1 && guestsRaw <= 50
        ? Math.floor(guestsRaw)
        : null;

      // deliveryAddress sólo se persiste en DELIVERY (en otros tipos queda null).
      const cleanDeliveryAddress = orderType === 'DELIVERY' && typeof deliveryAddress === 'string' && deliveryAddress.trim()
        ? deliveryAddress.trim()
        : null;

      // Directorio de clientes — registro por teléfono. Si la orden trae
      // teléfono, hacemos upsert por (restaurantId, teléfono normalizado):
      // enlazamos la orden al Customer y mantenemos contadores para que el
      // TPV pueda autocompletar y mostrar "cliente frecuente". El nombre/
      // dirección sólo se sobreescriben si vinieron en ESTA orden (no se
      // borran datos previos con un campo vacío).
      let customerId = null;
      const normPhone = normalizePhone(customerPhone);
      if (normPhone) {
        const customer = await tx.customer.upsert({
          where: { restaurantId_phone: { restaurantId, phone: normPhone } },
          create: {
            restaurantId,
            phone: normPhone,
            name: customerName || null,
            address: cleanDeliveryAddress,
            ordersCount: 1,
            totalSpent: serverTotal,
            lastOrderAt: new Date(),
          },
          update: {
            ...(customerName ? { name: customerName } : {}),
            ...(cleanDeliveryAddress ? { address: cleanDeliveryAddress } : {}),
            ordersCount: { increment: 1 },
            totalSpent: { increment: serverTotal },
            lastOrderAt: new Date(),
          },
        });
        customerId = customer.id;
      }

      // Folio secuencial continuo por restaurante. Atómico dentro de esta misma
      // $transaction: si la creación falla, el folio hace rollback (sin huecos).
      const orderNumber = await nextOrderNumber(tx, restaurantId);

      const created = await tx.order.create({
        data: {
          restaurantId,
          locationId: req.locationId,
          shiftId: req.shiftId,
          deliveryDriverId: responsibleId,
          // Empleado del TPV que tomó el pedido (req.user.id = Employee.id en
          // sesiones del TPV). Permite atribuir actividad a meseros/cajeros.
          createdById: req.user?.id || null,
          orderNumber,
          clientOrderId: clientOrderId ? String(clientOrderId) : null,
          status: status || (isDineInTab ? 'OPEN' : 'CONFIRMED'),
          orderType: orderType || 'TAKEOUT',
          tableNumber: tableNumber || (table ? null : null),
          tableId: tableId || null,
          numberOfGuests: safeGuests,
          // Cobro mixto en el create: el método queda 'MIXED' y el cajón cobra
          // efectivo si alguno de los renglones es efectivo (createTenders).
          paymentMethod: createTenders ? createTenders.primaryMethod : (paymentMethod || 'CASH'),
          paymentStatus: paidOnCreate ? 'PAID' : 'PENDING',
          paidAt: paidOnCreate ? new Date() : null,
          cashCollected: createTenders
            ? createTenders.cashCollected
            : (paidOnCreate && paymentMethod === 'CASH'),
          cashCollectedAt: (createTenders ? createTenders.cashCollected : (paidOnCreate && paymentMethod === 'CASH'))
            ? new Date()
            : null,
          ...(createPaymentRows && Number(tip) > 0 ? { tip: round2(tip) } : {}),
          subtotal: serverSubtotal,
          discount: serverDiscount,
          promoDiscount: serverPromoDiscount,
          total: serverTotal,
          source: 'TPV',
          customerName, customerPhone,
          deliveryAddress: cleanDeliveryAddress,
          customerId,
        },
      });

      // Desglose del cobro (mixto, o método único con propina): un
      // payment_transactions por método. Va en la misma $transaction que la
      // orden (entran o no entran juntos).
      if (createPaymentRows) {
        await tx.paymentTransaction.createMany({
          data: createPaymentRows.map((p) => ({
            orderId: created.id,
            method: p.method,
            amount: p.amount,
            status: 'PAID',
            gateway: 'MANUAL',
            paidAt: new Date(),
          })),
        });
      }

      let roundId = null;
      if (isDineInTab) {
        const round = await tx.orderRound.create({
          data: { orderId: created.id, roundNumber: 1 },
        });
        roundId = round.id;
      }

      // Creamos cada OrderItem individualmente porque los modificadores son
      // una relación nested write (no se puede con createMany). 
      // Usamos Promise.all para paralelizarlos y evitar demoras de red secuenciales.
      await Promise.all(resolvedItems.map((it) => {
        const { _modifiers, _comboSelections, _categoryId, ...itemData } = it;
        return tx.orderItem.create({
          data: {
            ...itemData,
            orderId: created.id,
            roundId,
            modifiers: _modifiers.length
              ? { create: _modifiers.map(m => ({ modifierId: m.modifierId, name: m.name, priceAdd: m.priceAdd })) }
              : undefined,
            comboSelections: (_comboSelections && _comboSelections.length)
              ? { create: _comboSelections.map(s => ({ componentId: s.componentId, optionId: s.optionId, optionMenuItemId: s.optionMenuItemId, name: s.name, priceDelta: s.priceDelta })) }
              : undefined,
          },
        });
      }));

      if (discountReason) await audit.record(req, audit.AUDIT_EVENTS.DISCOUNT_APPLIED, {
        resource: `order:${created.id}`, reason: discountReason, after: { discount: serverDiscount, total: serverTotal },
      }, tx);
      if (paidOnCreate) await consumePaidOrder(tx, created.id, restaurantId);
      return tx.order.findUnique({
        where: { id: created.id },
        include: {
          items: { include: { menuItem: { include: { category: true } }, modifiers: true } },
          rounds: true,
          table: true,
        },
      });
    }, { timeout: 30000 });

    if (paidOnCreate) {
      await releaseTableIfDineIn(order.id);
    }

    const io = req.app.get('io');
    if (io) {
      io.to(`restaurant:${restaurantId}:location:${req.locationId}:admins`).emit('order:new', order);
      // Pedido a DOMICILIO sin repartidor: anunciarlo al pool de repartidores
      // (socket para apps abiertas). El push a celulares va abajo, fuera del if.
      if (order.orderType === 'DELIVERY' && !order.deliveryDriverId) {
        io.to(`restaurant:${restaurantId}:drivers`).emit('newAvailableOrder', { order });
      }
    }
    if (order.orderType === 'DELIVERY' && !order.deliveryDriverId) {
      // Push best-effort a los celulares de los repartidores (app cerrada incluida).
      require('../services/notifications.service').notifyDriversNewDeliveryOrder(order).catch(() => {});
    }

    res.json(order);
  } catch (e) { res.status(e.status || (e.code === 'INVALID_WEIGHT' ? 400 : 500)).json({ error: e.message }); }
});

// ── Rondas: núcleo compartido ──────────────────────────────────────────
// Ronda nueva en una cuenta abierta, dentro de `tx`: crea la OrderRound
// (roundNumber = max+1), le asigna sus líneas y recalcula subtotal/total/promo
// NxM sobre la cuenta completa. Las líneas llegan como `itemsData` (datos de
// OrderItem por crear) o con `moveItemsFromOrderId` (las de otro pedido, p.ej.
// uno de mesa por confirmar que se suma a la cuenta al aceptarlo). `appendNote`
// agrega una línea a las notas de la cuenta.
async function insertRoundInTx(tx, { order, roundId, itemsData = [], moveItemsFromOrderId, activeBulkPromos, appendNote }) {
  const lastRound = await tx.orderRound.findFirst({
    where: { orderId: order.id },
    orderBy: { roundNumber: 'desc' },
    select: { roundNumber: true },
  });
  const nextNumber = (lastRound?.roundNumber || 0) + 1;

  const newRound = await tx.orderRound.create({
    data: { ...(roundId ? { id: roundId } : {}), orderId: order.id, roundNumber: nextNumber },
  });

  if (moveItemsFromOrderId) {
    await tx.orderItem.updateMany({
      where: { orderId: moveItemsFromOrderId },
      data: { orderId: order.id, roundId: newRound.id },
    });
  }
  await Promise.all(itemsData.map((data) => tx.orderItem.create({
    data: { ...data, orderId: order.id, roundId: newRound.id },
  })));

  // Una sola lectura de TODOS los items de la cuenta, con lo que el recibo y la
  // comanda necesitan (menuItem.name/categoryId + modifiers). Sirve a la vez
  // para recalcular la promo NxM/totales y para la respuesta/socket. Antes se
  // leían dos veces (este findMany + el include del order.update): pesado en
  // cuentas grandes.
  const all = await tx.orderItem.findMany({
    where: { orderId: order.id },
    include: { menuItem: { select: { name: true, categoryId: true } }, modifiers: true },
  });
  // Re-evaluar la promo NxM sobre la cuenta completa (la categoría de cada
  // línea sale del menuItem, no se guarda en OrderItem).
  const { promoDiscount: bulkPromoDiscount } = computeBulkPromoDiscount(
    all.map((it) => ({ price: Number(it.price), quantity: it.quantity, weightKg: it.weightKg, categoryId: it.menuItem?.categoryId })),
    activeBulkPromos,
  );
  // Mismo helper que el create: subtotal/total siempre desde las líneas en DB.
  const { subtotal, total, promoDiscount } = computeOrderTotals(all, {
    discount: order.discount || 0,
    deliveryFee: order.deliveryFee || 0,
    promoDiscount: bulkPromoDiscount,
  });

  // El update solo toca escalares de la orden; los items ya los tenemos en
  // `all`, así que NO los re-incluimos (evita la segunda lectura completa).
  const finalOrder = await tx.order.update({
    where: { id: order.id },
    data: {
      subtotal, total, promoDiscount,
      ...(appendNote ? { notes: [order.notes, appendNote].filter(Boolean).join('\n') } : {}),
    },
    include: {
      user: { select: { name: true, phone: true } },
      rounds: { orderBy: { roundNumber: 'asc' } },
      address: true,
      table: true,
    },
  });
  finalOrder.items = all;

  return { updated: finalOrder, round: newRound };
}

// Efectos de una ronda ya guardada. `web` = la ronda vino de la tienda (QR de
// mesa): la del TPV la imprime el propio TPV que la captura, esta no tiene
// quién, así que además se avisa order:web-round para que la tablet de caja
// imprima la comanda de esa ronda (como hace con order:new de un pedido web).
function dispatchRound(io, { updated, round, restaurantId, locationId, web = null }) {
  // Las rondas abiertas se consumen juntas al cobrar el pedido.
  const newRoundItems = (updated.items || []).filter((it) => it.roundId === round.id);

  // Imprimir SOLO los items de esta ronda en cocina. Fire-and-forget.
  try {
    const { printOrderRoundTicket } = require('../services/printer.service');
    printOrderRoundTicket(updated, round.id).catch(() => {});
  } catch (err) { console.error('Print round ticket no disponible:', err.message); }

  // Notificar a clientes conectados (admin/cocina) para refresco en vivo.
  if (io) {
    const room = `restaurant:${restaurantId}:location:${locationId}:admins`;
    io.to(room).emit('order:updated', updated);
    if (web) {
      io.to(room).emit('order:web-round', {
        id: updated.id,
        orderNumber: updated.orderNumber,
        roundId: round.id,
        roundNumber: round.roundNumber,
        tableNumber: updated.tableNumber ?? null,
        tableName: updated.table?.name || null,
        customerName: web.customerName || null,
        total: round2(newRoundItems.reduce((s, it) => s + Number(it.subtotal || 0), 0)),
        source: 'ONLINE',
      });
    }
  }
}

// Pedido de la tienda (QR de mesa) que se suma a la cuenta abierta de su mesa
// como una ronda más (store.routes POST /orders): mismas escrituras y efectos
// que POST /:id/rounds del TPV. `roundId` lo fija la tienda para que un doble
// envío no duplique la ronda.
async function appendWebRoundToTab({ tab, itemsData, roundId, io, customerName, appendNote }) {
  const activeBulkPromos = await loadActiveBulkPromos(prisma, tab.restaurantId);
  const { updated, round } = await prisma.$transaction((tx) => insertRoundInTx(tx, {
    order: tab, roundId, itemsData, activeBulkPromos, appendNote,
  }));
  dispatchRound(io, {
    updated, round, restaurantId: tab.restaurantId, locationId: tab.locationId, web: { customerName },
  });
  return { updated, round };
}

// Pedido de mesa por confirmar que la caja acepta cuando la mesa YA tiene una
// cuenta abierta (otro pedido QR aceptado antes, el mesero la abrió mientras
// esperaba, o vino por el QR viejo por número a una mesa ocupada): en vez de
// dejar dos cuentas en la mesa, sus líneas pasan a esa cuenta como una ronda
// más y el pedido queda CANCELLED con la nota de a dónde fue (mismo rastro que
// "Unir cuentas"; cancelado no cuenta en ventas ni se cobra). Devuelve null si
// no aplica y la aceptación sigue el camino normal (el pedido se vuelve la
// cuenta de la mesa).
async function mergeHeldOrderIntoTab(io, held) {
  if (!held.tableId || held.orderType !== 'DINE_IN' || !canJoinTab(held)) return null;
  const tab = await prisma.order.findFirst({
    where: webRoundTabWhere(held.tableId, held.locationId, held.id),
    orderBy: { createdAt: 'desc' },
  });
  if (!tab || tab.id === held.id || !canTakeWebRound(tab)) return null;

  const roundId = heldOrderRoundId(held.id);
  const mergedInto = (round) => ({ id: tab.id, orderNumber: tab.orderNumber, roundNumber: round.roundNumber });
  const activeBulkPromos = await loadActiveBulkPromos(prisma, tab.restaurantId);
  let result;
  try {
    result = await prisma.$transaction(async (tx) => {
      const { updated, round } = await insertRoundInTx(tx, {
        order: tab, roundId, moveItemsFromOrderId: held.id, activeBulkPromos,
        appendNote: held.notes ? `Ronda QR (${held.customerName || 'mesa'}): ${held.notes}` : null,
      });
      const heldOrder = await tx.order.update({
        where: { id: held.id },
        data: {
          status: 'CANCELLED',
          awaitingTableConfirmation: false,
          subtotal: 0,
          total: 0,
          notes: [held.notes, `[Unido a la cuenta ${tab.orderNumber} como ronda ${round.roundNumber}]`].filter(Boolean).join('\n'),
        },
      });
      return { updated, round, heldOrder };
    });
  } catch (e) {
    // Dos cajas aceptaron a la vez: la primera ya sumó la ronda (id fijo).
    if (e.code !== 'P2002') throw e;
    const round = await prisma.orderRound.findUnique({ where: { id: roundId } });
    if (!round) throw e;
    const heldOrder = await prisma.order.findUnique({ where: { id: held.id } });
    return { ...heldOrder, mergedInto: mergedInto(round) };
  }

  const { updated, round, heldOrder } = result;
  await prisma.table.update({ where: { id: held.tableId }, data: { status: 'OCCUPIED' } }).catch(() => {});
  dispatchRound(io, {
    updated, round, restaurantId: tab.restaurantId, locationId: tab.locationId,
    web: { customerName: held.customerName },
  });
  return { ...heldOrder, mergedInto: mergedInto(round) };
}

// ── POST /:id/items — Añadir ronda a una orden activa ──────────────────
// Crea una nueva OrderRound (roundNumber = max+1), inserta los items con
// roundId tagueado y manda a cocina SOLO los items de esa ronda (no
// reimprime la cuenta entera).
//
// Alias: POST /:id/rounds — mismo handler, nombre canónico para clientes
// nuevos del API. /items se mantiene por compatibilidad con la TPV actual.
async function addRoundHandler(req, res) {
  let replayRound = null;
  try {
    if (!req.locationId) return res.status(400).json({ error: 'Sucursal no identificada' });

    const { id } = req.params;
    const { items, clientOrderId } = req.body || {};
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Sin productos' });
    }

    const restaurantId = req.user?.restaurantId || req.restaurantId;

    // Verificar que la orden existe, pertenece a la misma sucursal y sigue abierta.
    const existing = await prisma.order.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ error: 'Orden no encontrada' });
    if (existing.locationId !== req.locationId || existing.restaurantId !== restaurantId) {
      return res.status(403).json({ error: 'La orden pertenece a otra sucursal' });
    }
    const locked = marketplaceEditBlock(existing);
    if (locked) return sendBlock(res, locked);
    // The round itself is the durable receipt: retries after cache expiry or
    // process restart cannot insert its products twice. No schema migration.
    const roundId = clientOrderId ? `tpv-${createHash('sha256')
      .update(JSON.stringify([restaurantId, id, clientOrderId])).digest('hex')}` : null;
    replayRound = async () => {
      if (!roundId) return null;
      const round = await prisma.orderRound.findUnique({ where: { id: roundId } });
      if (!round || round.orderId !== id) return null;
      const order = await prisma.order.findUnique({
        where: { id },
        include: {
          items: { include: { menuItem: true, modifiers: true, comboSelections: true } },
          rounds: { orderBy: { roundNumber: 'asc' } }, table: true,
        },
      });
      return order ? { ...order, lastRound: round } : null;
    };
    const replay = await replayRound();
    if (replay) return res.json(replay);
    if (['DELIVERED', 'CANCELLED'].includes(existing.status) || existing.paymentStatus === 'PAID') {
      if (existing.status === 'CANCELLED') {
        return res.status(400).json({ error: 'No se pueden agregar ítems a una orden cancelada' });
      }
      // Replay idempotente: la orden ya fue entregada o pagada en el servidor.
      // Si la petición trae clientOrderId o Idempotency-Key (cola offline), retornamos
      // 200 OK con la orden finalizada para no quebrar la sincronización del TPV.
      if (clientOrderId || req.headers['idempotency-key']) {
        const fullOrder = await prisma.order.findUnique({
          where: { id },
          include: {
            items: { include: { menuItem: true, modifiers: true, comboSelections: true } },
            rounds: { orderBy: { roundNumber: 'asc' } },
            table: true,
          },
        });
        return res.json(fullOrder || existing);
      }
      return res.status(400).json({
        error: existing.paymentStatus === 'PAID' ? 'La orden ya fue pagada' : 'No se pueden agregar ítems a una orden cerrada',
      });
    }

    // Re-leer precios desde DB (misma lógica de defensa que POST /tpv).
    // Ventana horaria de promos: fuera de ella, promoPrice se ignora.
    const promoCfg = await loadPromoWindowConfig(prisma, restaurantId);
    const newItemsData = await Promise.all(items.map(async (item) => {
      const menuItem = await prisma.menuItem.findUnique({
        where: { id: item.menuItemId, restaurantId },
        include: {
          modifierGroups: { include: { modifiers: true } },
          complements: true,
          variants: true,
          comboComponents: {
            orderBy: { sortOrder: 'asc' },
            include: { options: { include: { optionMenuItem: { select: { id: true, name: true } } } } },
          },
        },
      });
      // Ventana de promo por item: día (activeDays) + hora (override propio o
      // corte global). Fuera de ella se ignora promoPrice y se cobra a precio
      // normal — mismo criterio con que el catálogo la muestra/oculta.
      if (menuItem && !itemPromoActive(menuItem, promoCfg)) menuItem.promoPrice = null;
      const variantSelection = resolveVariantSelection(menuItem, item);
      const combo = resolveComboSelection(menuItem, item);
      const modifierIds = extractIds(item.modifiers, 'modifierId');
      const complementIds = extractIds(item.complements, 'complementId');
      const variantIds = extractIds(item.variants, 'variantId');

      const validModsById = new Map();
      const groupsById = new Map();
      for (const g of menuItem?.modifierGroups || []) {
        groupsById.set(g.id, g);
        for (const m of g.modifiers) validModsById.set(m.id, m);
      }

      const selectedByGroup = new Map();
      for (const modId of modifierIds) {
        const mod = validModsById.get(modId);
        if (!mod) continue;
        const arr = selectedByGroup.get(mod.groupId) || [];
        arr.push(mod);
        selectedByGroup.set(mod.groupId, arr);
      }

      validateQuantityGroups(menuItem.modifierGroups, modifierIds);
      const { unitExtra: modsExtra, flatMods: rawFlatMods } = applyFreeModifiers(selectedByGroup, groupsById);
      const flatMods = compactQuantityModifiers(rawFlatMods, menuItem.modifierGroups);
      let unitExtra = modsExtra;

      const validComplementsById = new Map(
        (menuItem?.complements || [])
          .filter((c) => c.isAvailable !== false)
          .map((c) => [c.id, c])
      );
      const selectedComplements = [];
      for (const complementId of complementIds) {
        const complement = validComplementsById.get(complementId);
        if (!complement) continue;
        unitExtra += Number(complement.price || 0);
        selectedComplements.push(complement);
      }

      const validVariantsById = new Map(
        (menuItem?.variants || [])
          .filter((v) => v.isAvailable !== false)
          .map((v) => [v.id, v])
      );
      const selectedVariants = [];
      for (const variantId of variantIds) {
        const variant = validVariantsById.get(variantId);
        if (!variant) continue;
        unitExtra += Number(variant.price || 0);
        selectedVariants.push(variant);
      }

      const price = variantSelection.basePrice + unitExtra + combo.priceDelta;
      // Venta por peso (ver create-order): peso × precio/kg, quantity=1.
      const weightKg = resolveWeightKg(menuItem, item.weightKg, item.quantity);
      const qty = weightKg != null ? 1 : Math.max(1, parseInt(item.quantity, 10) || 1);
      const lineMultiplier = weightKg != null ? weightKg : qty;
      const seatRaw = Number(item.seatNumber);
      const seatNumber = Number.isFinite(seatRaw) && seatRaw >= 1 && seatRaw <= 50
        ? Math.floor(seatRaw)
        : null;
      const courseRaw = typeof item.course === 'string' ? item.course.trim().toUpperCase() : null;
      const course = courseRaw && courseRaw.length > 0 && courseRaw.length <= 32 ? courseRaw : null;
      return {
        ...(item.clientItemId ? { id: item.clientItemId } : {}),
        menuItemId: item.menuItemId,
        name: weightKg != null && isSoldByWeight(menuItem) ? weightDisplayName(variantSelection.name, weightKg) : variantSelection.name,
        price,
        quantity: qty,
        weightKg,
        subtotal: price * lineMultiplier,
        notes: combo.selections.length
          ? [appendVariantNotes(appendComplementNotes(item.notes, selectedComplements), selectedVariants), combo.selections.map(s => s.name).join('\n')].filter(Boolean).join('\n')
          : appendVariantNotes(appendComplementNotes(item.notes, selectedComplements), selectedVariants),
        seatNumber,
        course,
        _modifiers: flatMods,
        _comboSelections: combo.selections,
      };
    }));

    // Promos NxM activas: la cuenta crece al agregar ronda, así que el 3x2 se
    // re-evalúa sobre TODOS los items (viejos + nuevos), no solo los de la ronda.
    const activeBulkPromos = await loadActiveBulkPromos(prisma, restaurantId);

    // A.4 · Bloqueo preventivo de stock (opt-in) — mismas reglas que POST /tpv.
    const stockCfg = await prisma.restaurantConfig.findUnique({
      where: { restaurantId },
      select: { blockOnInsufficientStock: true },
    });
    if (stockCfg?.blockOnInsufficientStock) {
      try {
        await assertStockAvailable(prisma, newItemsData, restaurantId, existing.orderType);
      } catch (err) {
        if (err.code === 'INSUFFICIENT_STOCK') {
          return res.status(409).json({ error: err.message, code: err.code, ingredient: err.ingredientName });
        }
        throw err;
      }
    }

    // Transaccional: crear OrderRound, insertar items con roundId, recalcular totales.
    const itemsCreateData = newItemsData.map(({ _modifiers, _comboSelections, ...data }) => ({
      ...data,
      modifiers: _modifiers.length
        ? { create: _modifiers.map(m => ({ modifierId: m.modifierId, name: m.name, priceAdd: m.priceAdd })) }
        : undefined,
      comboSelections: (_comboSelections && _comboSelections.length)
        ? { create: _comboSelections.map(s => ({ componentId: s.componentId, optionId: s.optionId, optionMenuItemId: s.optionMenuItemId, name: s.name, priceDelta: s.priceDelta })) }
        : undefined,
    }));
    const { updated, round } = await prisma.$transaction((tx) => insertRoundInTx(tx, {
      order: existing, roundId, itemsData: itemsCreateData, activeBulkPromos,
    }));

    dispatchRound(req.app.get('io'), { updated, round, restaurantId, locationId: req.locationId });

    res.json({ ...updated, lastRound: round });
  } catch (e) {
    // A simultaneous retry can lose the unique-key race after the first
    // request commits. Acknowledge that round without repeating side effects.
    if (e.code === 'P2002' && replayRound) {
      try {
        const replay = await replayRound();
        if (replay) return res.json(replay);
      } catch (_) { /* Keep a transient response so the outbox retries. */ }
    }
    res.status(e.code === 'INVALID_WEIGHT' ? 400 : 500).json({ error: e.message });
  }
}

router.post('/:id/items',  authenticate, requireTenantAccess, requireRole('ADMIN', 'SUPER_ADMIN', 'CASHIER', 'MANAGER', 'OWNER', 'WAITER'), validateBody(addItemsSchema), addRoundHandler);
router.post('/:id/rounds', authenticate, requireTenantAccess, requireRole('ADMIN', 'SUPER_ADMIN', 'CASHIER', 'MANAGER', 'OWNER', 'WAITER'), validateBody(addItemsSchema), addRoundHandler);

// ── PUT /items/:itemId — Editar cantidad/notas de un item de orden abierta
// Sólo admin/manager. Bloquea ediciones si la orden está cerrada o pagada.
// Recalcula subtotal del item y totales de la orden, y emite order:updated
// por socket para refresco en vivo de admin/cocina.
router.put('/items/:itemId', authenticate, requireTenantAccess, requireRole('ADMIN', 'SUPER_ADMIN', 'CASHIER', 'MANAGER', 'OWNER'), async (req, res) => {
  try {
    const { quantity, notes, weightKg } = req.body || {};
    const restaurantId = req.user?.restaurantId || req.restaurantId;

    const orderItem = await prisma.orderItem.findUnique({
      where: { id: req.params.itemId },
      include: { order: true, modifiers: true },
    });
    if (!orderItem) return res.status(404).json({ error: 'Item no encontrado' });
    if (orderItem.order.restaurantId !== restaurantId) {
      return res.status(403).json({ error: 'Item de otro restaurante' });
    }
    if (orderItem.order.locationId && req.locationId && orderItem.order.locationId !== req.locationId) {
      return res.status(403).json({ error: 'Item de otra sucursal' });
    }
    // Edición SOLO de nota: texto informativo que no toca dinero ni stock, así
    // que se permite aun en órdenes pagadas/entregadas (p.ej. anotar algo en un
    // pedido de la tienda ya cobrado). Los cambios de cantidad/peso siguen
    // bloqueados tras el cierre o el pago. Una orden CANCELADA no se edita.
    const isNotesOnly = notes !== undefined && quantity === undefined && weightKg === undefined;
    if (orderItem.order.status === 'CANCELLED') {
      return res.status(400).json({ error: 'La orden ya está cancelada' });
    }
    if (!isNotesOnly) {
      // La nota sí se permite en un pedido del marketplace (no toca dinero ni productos).
      const locked = marketplaceEditBlock(orderItem.order);
      if (locked) return sendBlock(res, locked);
      if (orderItem.order.status === 'DELIVERED') {
        return res.status(400).json({ error: 'La orden ya está cerrada' });
      }
      if (orderItem.order.paymentStatus === 'PAID') {
        return res.status(400).json({ error: 'La orden ya fue pagada' });
      }
    }

    // Validar inputs. Si no viene quantity/notes válido, no-op para ese campo.
    const newNotes = notes !== undefined
      ? (typeof notes === 'string' ? notes.slice(0, 200) : null)
      : orderItem.notes;

    // Nota-only: actualiza únicamente el texto y NO recalcula totales, para no
    // pisar el total server-side (impuestos/propina/cupón) de un pedido ya
    // cobrado con la fórmula simple de este endpoint. Emite order:updated igual.
    if (isNotesOnly) {
      await prisma.orderItem.update({
        where: { id: req.params.itemId },
        data: { notes: newNotes },
      });
      const fullOrder = await prisma.order.findUnique({
        where: { id: orderItem.orderId },
        include: {
          items: { include: { menuItem: { select: { name: true, categoryId: true } }, modifiers: true } },
          rounds: { orderBy: { roundNumber: 'asc' } },
          table: true,
        },
      });
      const io = req.app.get('io');
      if (io && fullOrder?.locationId) {
        io.to(`restaurant:${restaurantId}:location:${fullOrder.locationId}:admins`)
          .emit('order:updated', fullOrder);
      }
      return res.json(fullOrder);
    }

    // Línea por peso: se edita weightKg (decimal), quantity queda en 1 y el
    // subtotal = price/kg × kg. Línea por pieza: se edita quantity (entero).
    const isWeightLine = orderItem.weightKg != null;
    let newQty = orderItem.quantity;
    let newWeightKg = isWeightLine ? Number(orderItem.weightKg) : null;
    if (isWeightLine) {
      if (weightKg !== undefined) {
        {
          const product = await prisma.menuItem.findFirst({ where: { id: orderItem.menuItemId, restaurantId } });
          try { resolveSaleWeight({ ...product, soldByWeight: true }, weightKg); }
          catch (error) { return res.status(400).json({ error: error.message }); }
        }
        const w = Number(weightKg);
        if (Number.isFinite(w) && w > 0) newWeightKg = Math.round(w * 1000) / 1000;
      }
      newQty = 1;
    } else if (quantity !== undefined) {
      newQty = Math.max(1, Math.min(99, parseInt(quantity, 10) || orderItem.quantity));
    }

    // Subtotal del item = price unitario × (kg | quantity). price ya incluye
    // los modificadores aplicados al item (ver lógica de POST /tpv).
    const newSubtotal = orderItem.price * (isWeightLine ? newWeightKg : newQty);

    const updatedOrder = await prisma.$transaction(async (tx) => {
      await tx.orderItem.update({
        where: { id: req.params.itemId },
        data: { quantity: newQty, weightKg: newWeightKg, subtotal: newSubtotal, notes: newNotes, ...(isWeightLine ? { name: weightDisplayName(orderItem.name, newWeightKg) } : {}) },
      });

      const remaining = await tx.orderItem.findMany({
        where: { orderId: orderItem.orderId },
        select: { subtotal: true },
      });
      const newOrderSubtotal = remaining.reduce((s, i) => s + (i.subtotal || 0), 0);
      const discount = orderItem.order.discount || 0;
      const deliveryFee = orderItem.order.deliveryFee || 0;
      const newTotal = newOrderSubtotal - discount + deliveryFee;

      return tx.order.update({
        where: { id: orderItem.orderId },
        data: { subtotal: newOrderSubtotal, total: newTotal },
        include: {
          items: { include: { menuItem: { select: { name: true, categoryId: true } }, modifiers: true } },
          rounds: { orderBy: { roundNumber: 'asc' } },
          table: true,
        },
      });
    });

    const io = req.app.get('io');
    if (io && updatedOrder.locationId) {
      io.to(`restaurant:${restaurantId}:location:${updatedOrder.locationId}:admins`)
        .emit('order:updated', updatedOrder);
    }

    res.json(updatedOrder);
  } catch (e) { res.status(e.code === 'INVALID_WEIGHT' ? 400 : 500).json({ error: e.message }); }
});

// ── DELETE /items/:itemId — Eliminar item de orden abierta
// Misma protección que PUT. Recalcula totales tras la eliminación.
router.delete('/items/:itemId', authenticate, requireTenantAccess, requireRole('ADMIN', 'SUPER_ADMIN', 'CASHIER', 'MANAGER', 'OWNER'), async (req, res) => {
  try {
    const restaurantId = req.user?.restaurantId || req.restaurantId;

    const orderItem = await prisma.orderItem.findUnique({
      where: { id: req.params.itemId },
      include: { order: true },
    });
    if (!orderItem) return res.status(404).json({ error: 'Item no encontrado' });
    if (orderItem.order.restaurantId !== restaurantId) {
      return res.status(403).json({ error: 'Item de otro restaurante' });
    }
    if (orderItem.order.locationId && req.locationId && orderItem.order.locationId !== req.locationId) {
      return res.status(403).json({ error: 'Item de otra sucursal' });
    }
    const locked = marketplaceEditBlock(orderItem.order);
    if (locked) return sendBlock(res, locked);
    if (['DELIVERED', 'CANCELLED'].includes(orderItem.order.status)) {
      return res.status(400).json({ error: 'La orden ya está cerrada' });
    }
    if (orderItem.order.paymentStatus === 'PAID') {
      return res.status(400).json({ error: 'La orden ya fue pagada' });
    }

    // RBAC · Anular un producto YA ENVIADO a cocina (pertenece a una ronda
    // con comanda emitida) requiere `cancel_items`. Quitar un item recién
    // agregado y aún no enviado (sin roundId) sigue libre — es parte de armar
    // el ticket. OWNER/ADMIN tienen bypass; el resto necesita el permiso o un
    // override de supervisor (header x-override-token).
    if (orderItem.roundId &&
        !userHasPermission(req, 'cancel_items') &&
        !hasValidOverride(req, 'cancel_items')) {
      return res.status(403).json({
        error: 'No tienes autorización para anular productos ya enviados a cocina',
        code: 'PERMISSION_REQUIRED',
        requiredPermission: 'cancel_items',
      });
    }

    const updatedOrder = await prisma.$transaction(async (tx) => {
      await tx.orderItem.delete({ where: { id: req.params.itemId } });

      const remaining = await tx.orderItem.findMany({
        where: { orderId: orderItem.orderId },
        select: { subtotal: true },
      });
      const newSubtotal = remaining.reduce((s, i) => s + (i.subtotal || 0), 0);
      const discount = orderItem.order.discount || 0;
      const deliveryFee = orderItem.order.deliveryFee || 0;
      const newTotal = newSubtotal - discount + deliveryFee;

      return tx.order.update({
        where: { id: orderItem.orderId },
        data: { subtotal: newSubtotal, total: newTotal },
        include: {
          items: { include: { menuItem: { select: { name: true, categoryId: true } }, modifiers: true } },
          rounds: { orderBy: { roundNumber: 'asc' } },
          table: true,
        },
      });
    });

    const io = req.app.get('io');
    if (io && updatedOrder.locationId) {
      io.to(`restaurant:${restaurantId}:location:${updatedOrder.locationId}:admins`)
        .emit('order:updated', updatedOrder);
    }

    res.json(updatedOrder);
  } catch (e) { res.status(e.status || 500).json({ error: e.message, code: e.code }); }
});

// ── DELETE /items/:itemId/modifiers/:modRowId ───────────────────────────────
// Quitar UN SOLO extra/modificador de un producto de una orden activa, sin
// anular el producto entero (p.ej. "quítale el tocino a la hamburguesa" porque
// aún no sale a mesa). Reglas de negocio:
//  · Solo mientras la orden no esté pagada ni cerrada (DELIVERED/CANCELLED/PAID
//    bloqueados): si ya se sirvió/cobró, no hay vuelta atrás.
//  · Permiso: LIBRE (cajero/mesero/admin). A diferencia de anular el item
//    completo NO exige `cancel_items` — es flujo operativo. Pero queda auditado
//    (MODIFIER_VOID): quién, qué extra y cuánto descontó.
//  · Dinero server-side: `OrderItem.price` es INCLUSIVO de modificadores, así
//    que el nuevo precio unitario = price − (priceAdd cobrado del extra). Se
//    recalcula el subtotal del item y los totales de la orden. Nunca se confía
//    en el cliente.
//  · Inventario: NO se repone automáticamente (igual que anular un item). El
//    insumo del extra ya pudo usarse en cocina; la merma se concilia por su vía.
//    Si algún día se quiere reponer, hacerlo dentro de la misma $transaction.
//  · Cocina: se emite `order:updated` para que el KDS refresque ("ya no lleva X").
router.delete('/items/:itemId/modifiers/:modRowId',
  authenticate, requireTenantAccess,
  requireRole('ADMIN', 'SUPER_ADMIN', 'CASHIER', 'MANAGER', 'OWNER', 'WAITER'),
  async (req, res) => {
  try {
    const restaurantId = req.user?.restaurantId || req.restaurantId;

    const orderItem = await prisma.orderItem.findUnique({
      where: { id: req.params.itemId },
      include: { order: true, modifiers: true },
    });
    if (!orderItem) return res.status(404).json({ error: 'Item no encontrado' });
    if (orderItem.order.restaurantId !== restaurantId) {
      return res.status(403).json({ error: 'Item de otro restaurante' });
    }
    if (orderItem.order.locationId && req.locationId && orderItem.order.locationId !== req.locationId) {
      return res.status(403).json({ error: 'Item de otra sucursal' });
    }
    const locked = marketplaceEditBlock(orderItem.order);
    if (locked) return sendBlock(res, locked);
    if (['DELIVERED', 'CANCELLED'].includes(orderItem.order.status)) {
      return res.status(400).json({ error: 'La orden ya está cerrada' });
    }
    if (orderItem.order.paymentStatus === 'PAID') {
      return res.status(400).json({ error: 'La orden ya fue pagada' });
    }

    const modRow = orderItem.modifiers.find((m) => m.id === req.params.modRowId);
    if (!modRow) return res.status(404).json({ error: 'Extra no encontrado en el producto' });

    // El precio unitario ya incluye el monto cobrado por cada extra; quitarlo
    // resta exactamente lo que ese extra cobró (snapshot congelado en priceAdd).
    const removedCharge = Number(modRow.priceAdd) || 0;
    const isWeightLine = orderItem.weightKg != null;
    const newUnitPrice = Math.max(0, Number(orderItem.price) - removedCharge);
    const mult = isWeightLine ? Number(orderItem.weightKg) : orderItem.quantity;
    const newItemSubtotal = newUnitPrice * mult;

    const updatedOrder = await prisma.$transaction(async (tx) => {
      await tx.orderItemModifier.delete({ where: { id: modRow.id } });
      await tx.orderItem.update({
        where: { id: orderItem.id },
        data: { price: newUnitPrice, subtotal: newItemSubtotal },
      });

      const remaining = await tx.orderItem.findMany({
        where: { orderId: orderItem.orderId },
        select: { subtotal: true },
      });
      const newOrderSubtotal = remaining.reduce((s, i) => s + (i.subtotal || 0), 0);
      const discount = orderItem.order.discount || 0;
      const deliveryFee = orderItem.order.deliveryFee || 0;
      const newTotal = Math.max(0, newOrderSubtotal - discount + deliveryFee);

      return tx.order.update({
        where: { id: orderItem.orderId },
        data: { subtotal: newOrderSubtotal, total: newTotal },
        include: {
          items: { include: { menuItem: { select: { name: true, categoryId: true } }, modifiers: true } },
          rounds: { orderBy: { roundNumber: 'asc' } },
          table: true,
        },
      });
    });

    audit.record(req, audit.AUDIT_EVENTS.MODIFIER_VOID, {
      resource: `order:${orderItem.orderId}`,
      after: {
        orderItemId: orderItem.id,
        modifier: modRow.name,
        removedCharge,
        sentToKitchen: !!orderItem.roundId,
      },
    }).catch(() => {});

    const io = req.app.get('io');
    if (io && updatedOrder.locationId) {
      io.to(`restaurant:${restaurantId}:location:${updatedOrder.locationId}:admins`)
        .emit('order:updated', updatedOrder);
    }

    res.json(updatedOrder);
  } catch (e) { res.status(e.status || 500).json({ error: e.message, code: e.code }); }
});

// ── GESTIÓN DE PAGOS Y CUENTAS ──

// Al cobrar un dine-in, la mesa queda limpia y disponible inmediatamente.
async function releaseTableIfDineIn(orderId) {
  await releaseTableAfterPayment(prisma, orderId).catch(() => {});
}

// Turno de caja al que se atribuye un COBRO. El dinero entra a la caja cuando
// se COBRA, no cuando se abrió la cuenta: por eso el shiftId se (re)estampa aquí
// con el turno ABIERTO de la sucursal en el momento del cobro, y NO con el de
// creación de la orden (Order.shiftId original, ver POST /tpv). Sin esto, una
// cuenta abierta en un turno y cobrada en otro (p. ej. mesa que quedó a deber y
// se salda días después, o un merge hacia una cuenta vieja) quedaba pegada al
// turno viejo —ya cerrado— y su dinero no aparecía en NINGÚN corte.
// Devuelve el id del turno abierto, o null si no hay turno/locationId (en ese
// caso el caller NO pisa el shiftId existente).
async function openShiftIdForCobro(client, locationId) {
  if (!locationId) return null;
  const shift = await client.cashShift.findFirst({
    where: { locationId, isOpen: true },
    orderBy: { openedAt: 'desc' },
    select: { id: true },
  });
  return shift?.id || null;
}

router.post('/:id/confirm-payment', authenticate, requireTenantAccess, requireRole('ADMIN', 'SUPER_ADMIN', 'CASHIER', 'MANAGER', 'OWNER'), async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    const order = await cashTransaction(prisma, async (tx) => {
      const existing = await tx.order.findFirst({ where: { id: req.params.id, restaurantId }, include: { user: true } });
      if (!existing) throw Object.assign(new Error('Pedido no encontrado'), { status: 404 });
      if (existing.status === 'CANCELLED') throw cashConflict('El pedido está cancelado.');
      if (existing.paymentStatus === 'PAID') return existing;
      const previous = await previousDriverSettlement(tx, existing);
      const cobroShiftId = previous?.shiftId || await openShiftIdForCobro(tx, existing.locationId);
      if (!cobroShiftId) throw cashConflict('Abre un turno de caja antes de confirmar el cobro.');
      const claimed = await tx.order.updateMany({
        where: { id: existing.id, restaurantId, status: { not: 'CANCELLED' }, paymentStatus: { not: 'PAID' }, paidAt: null },
        data: {
          status: previous ? 'DELIVERED' : 'CONFIRMED', paidAt: previous?.at || new Date(),
          paymentStatus: 'PAID', shiftId: cobroShiftId,
          ...(previous ? { cashCollected: true, cashCollectedAt: previous.at } : {}),
        },
      });
      if (claimed.count !== 1) throw cashConflict('El cobro cambió. Actualiza e intenta de nuevo.');
      const paid = await tx.order.findFirst({ where: { id: existing.id, restaurantId }, include: { user: true } });
      await consumePaidOrder(tx, paid.id, restaurantId);
      return paid;
    });
    await releaseTableIfDineIn(order.id);
    res.json({ ok: true, order });
  } catch (e) { res.status(e.status || 500).json({ error: e.message, ...(e.code ? { code: e.code } : {}) }); }
});

router.post('/:id/print-bill', authenticate, requireTenantAccess, requireRole('ADMIN', 'SUPER_ADMIN', 'CASHIER', 'MANAGER', 'OWNER', 'WAITER'), async (req, res) => {
  try {
    const order = await prisma.order.findUnique({
      where: { id: req.params.id, restaurantId: req.restaurantId || req.user?.restaurantId },
      include: { items: { include: { menuItem: true } } }
    });
    if (!order) return res.status(404).json({ error: 'Pedido no encontrado' });

    // Llamada al servicio de impresión (debe estar en services/printer.service)
    try {
      const { printBillTicket } = require('../services/printer.service');
      const printed = await printBillTicket(order);
      if (printed?.delegated) {
        return res.status(409).json({
          code: 'LOCAL_TPV_PRINT_REQUIRED',
          error: 'Imprime la cuenta desde el TPV conectado a la red local',
        });
      }
    } catch (err) { console.error('Error impresora:', err.message); }

    res.json({ ok: true });
  } catch (e) { res.status(e.status || 500).json({ error: e.message, code: e.code }); }
});

// Aplica/edita el descuento de un pedido ya guardado y recalcula el total.
// Lo usa el TPV en el paso final de cobro. Persiste en Order.discount y
// audita DISCOUNT_APPLIED (quién, antes/después, motivo). Consistente con la
// fórmula del resto del archivo: total = subtotal - discount + deliveryFee.
// D2 Meseros v2: además del rol, exige el permiso apply_discount (RBAC
// granular). WAITER por default no lo tiene; puede pedir override de
// supervisor (x-override-token) sin salir de su pantalla.
router.put('/:id/discount', authenticate, requireTenantAccess, requireRole('CASHIER', 'WAITER', 'MANAGER', 'ADMIN', 'OWNER', 'SUPER_ADMIN'), requirePermission('apply_discount'), async (req, res) => {
  try {
    const restaurantId = req.user?.restaurantId || req.restaurantId;
    const { type, value, reason } = req.body || {};
    const discountReason = requiredReason(reason, 'Escribe el motivo del descuento (mínimo 5 caracteres).');
    const numValue = Number(value);
    if (!['percent', 'fixed'].includes(type) || !Number.isFinite(numValue) || numValue < 0) {
      return res.status(400).json({ error: 'Descuento inválido' });
    }

    const order = await prisma.order.findFirst({
      where: { id: req.params.id, restaurantId },
      select: { id: true, subtotal: true, discount: true, deliveryFee: true, total: true, orderNumber: true, status: true, source: true, paymentStatus: true },
    });
    if (!order) return res.status(404).json({ error: 'Pedido no encontrado' });
    const locked = marketplaceEditBlock(order);
    if (locked) return sendBlock(res, locked);
    if (order.paymentStatus === 'PAID' || ['DELIVERED', 'CANCELLED'].includes(order.status)) {
      return res.status(409).json({ error: 'No se puede modificar un pedido cerrado' });
    }

    const subtotal = order.subtotal || 0;
    const deliveryFee = order.deliveryFee || 0;
    const rawDiscount = type === 'percent' ? subtotal * (numValue / 100) : numValue;
    // Acotado a [0, subtotal] y redondeado a centavos.
    const discount = Math.min(Math.max(0, Math.round(rawDiscount * 100) / 100), subtotal);
    const total = Math.max(0, subtotal - discount + deliveryFee);

    const updated = await cashTransaction(prisma, async (tx) => {
    const fresh = await tx.order.findFirst({ where: { id: order.id, restaurantId } });
    if (!fresh || fresh.paymentStatus === 'PAID' || ['DELIVERED', 'CANCELLED'].includes(fresh.status)) throw controlError('El pedido ya está cerrado.', 'ORDER_CLOSED');
    if (Number(fresh.subtotal) !== Number(order.subtotal) || Number(fresh.discount) !== Number(order.discount)) throw controlError('El importe cambió. Actualiza el pedido.', 'ORDER_CHANGED');
    const updated = await tx.order.update({
      where: { id: order.id },
      data: { discount, total },
    });

    await audit.record(req, audit.AUDIT_EVENTS.DISCOUNT_APPLIED, {
      resource: `order:${order.id}`,
      reason: discountReason,
      before: { discount: order.discount, total: order.total },
      after: { discount, total, type, value: numValue, orderNumber: order.orderNumber },
    }, tx);
    return updated;
    });

    res.json(updated);
  } catch (e) { res.status(e.status || 500).json({ error: e.message, code: e.code }); }
});

router.put('/:id/confirm-cash', authenticate, requireTenantAccess, async (req, res) => {
  try {
    // Método con el que la caja liquida el pendiente de cobro. Default CASH para
    // los callers existentes (efectivo que trae el repartidor). Para una
    // "transferencia pendiente" el cajero confirma con paymentMethod:'TRANSFER'
    // y así NO se marca como efectivo (no entra al arqueo de caja ni abre el
    // cajón), evitando descuadrar la caja del repartidor.
    const rawMethod = String(req.body?.paymentMethod || 'CASH').toUpperCase();
    const method = ['CASH', 'TRANSFER', 'CARD', 'OTHER'].includes(rawMethod) ? rawMethod : 'CASH';
    const isCash = method === 'CASH';
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    let newlyPaid = false;
    const order = await cashTransaction(prisma, async (tx) => {
      const existing = await tx.order.findFirst({ where: { id: req.params.id, restaurantId } });
      if (!existing) throw Object.assign(new Error('Pedido no encontrado'), { status: 404 });
      if (existing.status === 'CANCELLED') throw cashConflict('El pedido está cancelado.');
      // A replay is a read: never change the date, shift or method of a paid order.
      if (existing.paymentStatus === 'PAID') {
        if (existing.paymentMethod !== method) {
          throw cashConflict('El pedido ya está pagado. Usa la corrección de método de pago.');
        }
        newlyPaid = false;
        return existing;
      }
      const previous = await previousDriverSettlement(tx, existing);
      if (previous && !isCash) throw cashConflict('El pedido ya se liquidó en efectivo en un corte anterior.');
      const cobroShiftId = previous?.shiftId || await openShiftIdForCobro(tx, existing.locationId);
      if (!cobroShiftId) throw cashConflict('Abre un turno de caja antes de confirmar el cobro.');
      const now = previous?.at || new Date();
      const claimed = await tx.order.updateMany({
        where: { id: existing.id, restaurantId, paymentStatus: { not: 'PAID' }, paidAt: null, status: { not: 'CANCELLED' } },
        data: {
          paymentMethod: method, paymentStatus: 'PAID', status: 'DELIVERED',
          paidAt: now, shiftId: cobroShiftId,
          cashCollected: isCash, cashCollectedAt: isCash ? now : null,
        },
      });
      if (claimed.count !== 1) throw cashConflict('El cobro cambió. Actualiza el pedido e intenta de nuevo.');
      const paid = await tx.order.findFirst({ where: { id: existing.id, restaurantId } });
      await consumePaidOrder(tx, paid.id, restaurantId);
      newlyPaid = !previous;
      return paid;
    });

    // Kick del cajón solo para efectivo: una transferencia no abre la caja.
    // Fire-and-forget: un cobro nunca debe fallar porque el cajón esté
    // desconectado o no haya impresora de caja configurada.
    if (isCash && newlyPaid) {
      try {
        const { kickCashDrawerForLocation } = require('../services/printer.service');
        kickCashDrawerForLocation(order.locationId).catch(() => {});
      } catch (err) { console.error('Drawer kick no disponible:', err.message); }
    }

    // Si era dine-in con mesa asignada, dejar la mesa limpia y disponible.
    if (order.orderType === 'DINE_IN' && order.tableId) {
      await releaseTableIfDineIn(order.id);
    }

    // Avisar a la caja que el efectivo se confirmó (push nativo en el TPV).
    // El cobro en efectivo no pasaba por ningún emit, así que era la única
    // confirmación de pago que NO disparaba notificación. Mismo evento que
    // usan online/terminal para que el TPV lo trate igual.
    const io = req.app.get('io');
    if (io && newlyPaid) {
      const payload = {
        orderId: order.id,
        orderNumber: order.orderNumber,
        total: order.total,
        paymentMethod: method,
        source: method,
      };
      // Sala base: el TPV se auto-une ahí (index.js). Un solo emit — no a
      // location-admins también, o el TPV lo recibiría doble.
      io.to(`restaurant:${order.restaurantId}`).emit('order:payment:confirmed', payload);
    }

    res.json(order);
  } catch (e) { res.status(e.status || 500).json({ error: e.message, ...(e.code ? { code: e.code } : {}) }); }
});

router.put('/:id/status', authenticate, requireTenantAccess, validateBody(updateStatusSchema), async (req, res) => {
  try {
    const restaurantId = req.user?.restaurantId || req.restaurantId;
    const { status } = req.body;
    // Estado previo: el restore de inventario solo debe correr en la
    // transición real → CANCELLED (no si la orden ya estaba cancelada).
    const existing = await prisma.order.findFirst({
      where: { id: req.params.id, restaurantId: req.user?.restaurantId || req.restaurantId },
      select: {
        id: true, status: true, awaitingTableConfirmation: true,
        // Para sumar un pedido por confirmar a la cuenta de su mesa (abajo).
        tableId: true, locationId: true, orderType: true, customerName: true, notes: true,
        tip: true, discount: true, pointsUsed: true, couponId: true,
        paymentStatus: true, paymentProviderRef: true, deliveryDriverId: true, source: true,
        paymentProvider: true, paymentProviderId: true,
      },
    });
    if (!existing) return res.status(404).json({ error: 'Pedido no encontrado' });

    // Máquina de estados: solo transiciones válidas por estado + rol. El no-op
    // (mismo estado) se permite pero NO re-emite socket/notify (evita push
    // duplicado en replays del outbox).
    const role = req.user?.role;
    const statusChanged = existing.status !== status;
    const cancelReason = status === 'CANCELLED' && statusChanged
      ? requiredReason(req.body.reason, 'Escribe el motivo de la cancelación (mínimo 5 caracteres).') : null;
    if (existing.orderType === 'DELIVERY' && existing.source !== 'MARKETPLACE'
      && ['ON_THE_WAY', 'DELIVERED'].includes(status) && !existing.deliveryDriverId) {
      return res.status(409).json({ error: 'Asigna primero al responsable de la entrega.', code: 'DELIVERY_RESPONSIBLE_REQUIRED' });
    }
    if (statusChanged && !canTransition(existing.status, status, role)) {
      return res.status(409).json({ error: `Transición inválida (${existing.status} → ${status})`, code: 'INVALID_TRANSITION' });
    }
    // Mercadito: quién puede cancelar depende del estado y de si ya se pagó en línea.
    if (status === 'CANCELLED' && statusChanged) {
      const blocked = marketplaceCancelBlock(existing, role);
      if (blocked) return res.status(blocked.status).json(blocked.body);
    }

    // Pedido de mesa por confirmar (QR desde internet, ver store.routes): aceptarlo
    // lo manda a cocina y ocupa la mesa; cancelarlo lo descarta sin tocar la mesa.
    // Aceptar resuelve aunque el estado no cambie (p.ej. ya CONFIRMED por otro
    // camino): la caja confirmó la mesa y el pedido debe llegar a cocina.
    const confirmsTable = existing.awaitingTableConfirmation === true && status !== 'CANCELLED';
    const resolvesTable = confirmsTable || (existing.awaitingTableConfirmation === true && statusChanged);
    // Si la mesa ya tiene cuenta, el pedido aceptado entra como ronda de esa
    // cuenta (ver mergeHeldOrderIntoTab) y aquí termina: la respuesta es el
    // pedido ya cancelado con `mergedInto`, sin el aviso de cambio de estado al
    // cliente (su pedido no se canceló, se sumó a la cuenta).
    if (confirmsTable) {
      const merged = await mergeHeldOrderIntoTab(req.app.get('io'), existing);
      if (merged) {
        audit.record(req, audit.AUDIT_EVENTS.TAB_MERGE, {
          resource: `order:${merged.mergedInto.id}`,
          after: { ...merged.mergedInto, tableId: existing.tableId, fromOrderId: existing.id },
        }).catch(() => {});
        return res.json(merged);
      }
    }
    const deliveryReason = marketplaceDeliveryOverride.overrideReason(existing, status, req.user, req.body.reason);
    const updateData = { status, ...(resolvesTable ? { awaitingTableConfirmation: false } : {}) };
    // Reserva del reembolso de un pedido del Mercadito pagado en línea (misma TX que la cancelación).
    let refundReservation = null;
    const order = status === 'CANCELLED' && statusChanged
      ? await cashTransaction(prisma, async (tx) => {
        refundReservation = null;
        const fresh = await tx.order.findFirst({ where: { id: existing.id, restaurantId } });
        if (!fresh) throw controlError('Pedido no encontrado.', 'ORDER_NOT_FOUND', 404);
        // El estado pudo cambiar desde la primera lectura (p. ej. otra caja lo aceptó).
        const blocked = marketplaceCancelBlock(fresh, role);
        if (blocked) throw controlError(blocked.body.error, blocked.body.code, blocked.status);
        if (isOnlinePaidMarketplaceOrder(fresh)) {
          // El dinero está en Mercado Pago, no en el cajón: no aplica el candado del corte. Si no
          // se puede reservar el reembolso, la orden tampoco se cancela.
          refundReservation = await marketplaceCancellation.reserveRefund(tx, { order: fresh, restaurantId,
            user: req.user, reason: cancelReason });
        } else if (fresh.paymentStatus === 'PAID') await assertOpenPaymentPeriod(tx, fresh, restaurantId);
        const cancelled = await tx.order.update({ where: { id: existing.id, restaurantId }, data: updateData });
        await audit.record(req, audit.AUDIT_EVENTS.ORDER_CANCEL, {
          resource: `order:${existing.id}`, reason: cancelReason,
          before: { status: fresh.status }, after: { status: 'CANCELLED', total: fresh.total,
            ...(refundReservation ? { refundId: refundReservation.id, refundCents: refundReservation.amountCents } : {}) },
        }, tx);
        return cancelled;
      }) : deliveryReason ? await cashTransaction(prisma, async tx => {
        const changed = await tx.order.updateMany({
          where: { id: existing.id, restaurantId, status: existing.status }, data: updateData,
        });
        if (changed.count !== 1) throw controlError('El pedido cambió. Actualiza e intenta de nuevo.', 'ORDER_CONFLICT', 409);
        await marketplaceDeliveryOverride.recordOverride(req, existing, deliveryReason, tx);
        return tx.order.findFirst({ where: { id: existing.id, restaurantId } });
      }) : await prisma.order.update({ where: { id: existing.id }, data: updateData });
    // Después del commit: Mercado Pago. Si falla, la reserva queda PENDING y se recupera después.
    const refund = await marketplaceCancellation.completeRefund(refundReservation);
    if (confirmsTable && order.tableId) {
      await prisma.table.update({ where: { id: order.tableId }, data: { status: 'OCCUPIED' } }).catch(() => {});
    }

    // Cancelar repone el stock que la orden descontó al venderse. Best-effort:
    // la cancelación no debe fallar por inventario, pero sí queda log.
    // OPTIMIZACIÓN: Se envía al background para no demorar la respuesta de cancelación.
    if (status === 'CANCELLED' && existing.status !== 'CANCELLED') {
      restoreInventoryForCancelledOrder(prisma, order.id, order.restaurantId).catch((e) =>
        console.error('[orders] restoreInventory al cancelar:', e.message)
      );
    }

    // Cancelar un dine-in libera la mesa (AVAILABLE), no DIRTY: el ticket
    // nunca llegó a usarse. Si no se libera, la mesa queda OCCUPIED con
    // un ticket fantasma y el siguiente flow de "Comer Aquí" se rompe.
    // Idempotente: si la mesa ya fue eliminada o liberada, no fallar. Un pedido
    // por confirmar nunca ocupó la mesa: rechazarlo no la libera (quizá ya hay
    // gente sentada con otra cuenta).
    if (status === 'CANCELLED' && order.tableId && order.orderType === 'DINE_IN' && !existing.awaitingTableConfirmation) {
      await prisma.table.update({
        where: { id: order.tableId },
        data: { status: 'AVAILABLE' },
      }).catch(() => {});
    }

    const io = req.app.get('io');
    // Recién confirmada la mesa: ahora sí entra como pedido nuevo para cocina/KDS
    // y para la tablet que imprime la comanda de los pedidos web.
    if (io && confirmsTable) {
      io.to(`restaurant:${order.restaurantId}:kitchen`).emit('order:new', order);
      io.to(`restaurant:${order.restaurantId}:location:${order.locationId}:admins`).emit('order:new', order);
      io.to(`restaurant:${order.restaurantId}:location:${order.locationId}:kitchen`).emit('order:new', order);
    }

    // Solo emitimos/notificamos si el estado realmente cambió (un no-op no debe
    // disparar push/WhatsApp duplicados en replays).
    if (statusChanged) {
      if (io) {
        io.to(`restaurant:${order.restaurantId}:location:${order.locationId}:admins`).emit('order:updated', order);
      }

      // Notificar al cliente el cambio de estado (push + WhatsApp con la config
      // del restaurante). Best-effort: no bloquea la respuesta al operador y los
      // pedidos sin teléfono (ej. dine-in del TPV) se omiten dentro del servicio.
      const { notifyOrderStatus } = require('../services/notifications.service');
      notifyOrderStatus(order, status).catch((err) =>
        console.error('[orders] notifyOrderStatus:', err.message)
      );
    }

    res.json(refund ? { ...order, refund } : order);
  } catch (e) {
    // Los errores de la reserva del reembolso (marketplace-settlements-prisma) traen statusCode.
    res.status(e.status || e.statusCode || 500).json({ error: e.message, code: e.code });
  }
});

const COURTESY_FORBIDDEN = {
  error: 'No tienes permiso para registrar cortesías. Pide el PIN de un supervisor.',
  code: 'PERMISSION_REQUIRED',
  requiredPermission: 'apply_discount',
};

// Cobrar (marcar PAID) es exclusivo de Cajero o superior — los MESEROS no
// cobran (el TPV ya los mete en "modo préstamo" por rol, ver isLoanMode). Antes
// esta ruta solo pedía autenticación + tenant: cualquier token del restaurante
// (incl. WAITER/KITCHEN/DELIVERY) podía marcar una orden pagada vía API aunque
// la UI nunca se lo ofreciera. WAITER queda fuera a propósito; no hay flujo
// legítimo de cobro de mesero (los repartidores cobran por /driver-cash/collect).
router.put('/:id/payment', authenticate, requireTenantAccess, requireRole('CASHIER', 'MANAGER', 'ADMIN', 'OWNER', 'SUPER_ADMIN'), validateBody(updatePaymentSchema), async (req, res) => {
  try {
    const restaurantId = req.user?.restaurantId || req.restaurantId;
    const { paymentMethod, payments, tip, keepStatus, expectedTotal } = req.body;
    const now = new Date();

    // Replay idempotente del outbox offline: si la orden ya fue cobrada, devolver
    // 200 OK inmediatamente sin abrir $transaction (evita timeouts en PgBouncer y
    // desbloquea las operaciones encoladas en el TPV).
    let existingOrder = null;
    try {
      existingOrder = await prisma.order.findFirst({
        where: { id: req.params.id, restaurantId },
        select: {
          id: true,
          restaurantId: true,
          locationId: true,
          source: true,
          total: true,
          status: true,
          paymentStatus: true,
          paymentMethod: true,
          paidAt: true,
          cashCollected: true,
          cashCollectedAt: true,
          tip: true,
          shiftId: true,
        },
      });
    } catch (_) {}

    // Marketplace ANTES del atajo de replay: un pedido sin aceptar o ya pagado en
    // línea responde 409 (no 200), para que la caja no lo dé por cobrado ni le
    // cobre otra vez al cliente. La transacción de abajo lo re-verifica contra la
    // lectura dentro de la tx (carreras entre esta lectura y el cobro).
    const preChargeLocked = marketplaceChargeBlock(existingOrder);
    if (preChargeLocked) return sendBlock(res, preChargeLocked);

    if (existingOrder && existingOrder.paymentStatus === 'PAID') {
      return res.json(existingOrder);
    }

    // Cortesía = cerrar la cuenta sin cobrar: exige el permiso de descuento o el
    // PIN de un supervisor (override token). Va DESPUÉS del atajo de replay.
    if (isCourtesyCharge(paymentMethod, payments)
        && !(userHasPermission(req, 'apply_discount') || hasValidOverride(req, 'apply_discount'))) {
      return res.status(403).json(COURTESY_FORBIDDEN);
    }

    // Datos del cliente plegados en el cobro: el TPV ya no manda un PUT /details
    // aparte antes de pagar, los nombres/teléfono/dirección (editables sobre una
    // cuenta abierta) viajan en este body y se persisten en la MISMA
    // actualización que cierra la orden. Mismo saneo que /details: undefined no
    // toca el campo, null/"" lo limpian. Campos nombrados (no `data: req.body`).
    const normDetail = (val, max) => {
      if (val === undefined) return undefined;
      if (val === null) return null;
      if (typeof val !== 'string') return undefined;
      return val.trim().slice(0, max) || null;
    };
    const detailData = {};
    {
      const v = normDetail(req.body.customerName, 120);
      if (v !== undefined) detailData.customerName = v;
    }
    {
      const v = normDetail(req.body.customerPhone, 30);
      if (v !== undefined) detailData.customerPhone = v;
    }
    {
      const v = normDetail(req.body.deliveryAddress, 250);
      if (v !== undefined) detailData.deliveryAddress = v;
    }

    // COBRO MIXTO (split-tender): si vienen renglones `payments[]`, se valida
    // server-side que su suma cuadre con el total REAL de la orden (re-leído de
    // BD, + propina) — el monto del cliente nunca decide cuánto debe la orden.
    // El desglose se guarda en payment_transactions dentro de la MISMA
    // $transaction que cierra la orden (entran o no entran juntos).
    let tenderResult = null;
    if (Array.isArray(payments) && payments.length > 0) {
      const current = await prisma.order.findFirst({
        where: { id: req.params.id, restaurantId },
        select: { id: true, total: true },
      });
      if (!current) return res.status(404).json({ error: 'Orden no encontrada' });
      try {
        tenderResult = normalizeTenders(payments, current.total, { tip });
      } catch (err) {
        if (err.code === 'TENDER_MISMATCH') {
          return res.status(400).json({ error: err.message, code: err.code });
        }
        throw err;
      }
    }

    const order = await prisma.$transaction(async (tx) => {
      // Atribuir el cobro al turno abierto AHORA, no al de creación (ver
      // openShiftIdForCobro). Si ya conocemos locationId desde existingOrder,
      // resolvemos target y turno abierto en paralelo (ahorra 1 roundtrip).
      const prefetchedLocationId = existingOrder?.locationId || null;
      const canPrefetchShift = Boolean(prefetchedLocationId && tx.cashShift && typeof tx.cashShift.findFirst === 'function');
      const [target, prefetchedShiftId] = await Promise.all([
        tx.order.findFirst({
          where: { id: req.params.id, restaurantId },
          select: { id: true, locationId: true, source: true, status: true, paymentStatus: true,
            deliveryDriverId: true, orderType: true, total: true, paymentMethod: true },
        }),
        canPrefetchShift ? openShiftIdForCobro(tx, prefetchedLocationId) : Promise.resolve(null),
      ]);
      // Marketplace: no se cobra en caja si aún no se acepta o si ya se pagó en línea.
      const chargeLocked = marketplaceChargeBlock(target);
      if (chargeLocked) throw Object.assign(new Error(chargeLocked.body.error), { marketplaceBlock: chargeLocked });
      if (target?.paymentStatus === 'PAID') {
        return tx.order.findFirst({ where: { id: req.params.id, restaurantId } });
      }
      if (req.body.deliveryDriverId) {
        if (target?.orderType !== 'DELIVERY') throw controlError('Solo los domicilios tienen responsable.', 'INVALID_ORDER_TYPE', 400);
        const employee = await tx.employee.findFirst({ where: {
          id: String(req.body.deliveryDriverId), locationId: target.locationId, isActive: true,
          location: { restaurantId },
        }, select: { id: true } });
        if (!employee) throw controlError('Responsable no encontrado en esta sucursal.', 'INVALID_RESPONSIBLE', 400);
        if (target.deliveryDriverId && target.deliveryDriverId !== employee.id) {
          throw controlError('Revisa primero la asignación del repartidor antes de cambiar el responsable.', 'RESPONSIBLE_ALREADY_ASSIGNED');
        }
        detailData.deliveryDriverId = employee.id;
      }
      const previous = target ? await previousDriverSettlement(tx, target) : null;
      if (previous && (paymentMethod !== 'CASH' || tenderResult)) {
        throw cashConflict('El pedido ya se liquidó en efectivo en un corte anterior.');
      }
      const paidAt = previous?.at || now;
      const cobroShiftId = previous?.shiftId
        || (target
          ? (canPrefetchShift && target.locationId && target.locationId === prefetchedLocationId
            ? prefetchedShiftId
            : await openShiftIdForCobro(tx, target.locationId))
          : null);
      let resolvedMethod;
      let cashCollected;
      // Método único con propina: renglón por total + propina (ver
      // singleMethodTipTender). Si el repartidor ya liquidó este pedido, su corte
      // está cerrado y no se le puede sumar dinero: se registra sin propina.
      const tipTender = !tenderResult && target && !previous
        ? singleMethodTipTender(paymentMethod, target.total, tip)
        : null;
      const paymentRows = tenderResult ? tenderResult.tenders : (tipTender ? [tipTender] : null);
      if (tenderResult) {
        resolvedMethod = tenderResult.primaryMethod; // 'MIXED' si hay >1 método
        cashCollected = tenderResult.cashCollected;   // hay efectivo en la mezcla
      } else {
        resolvedMethod = paymentMethod;
        cashCollected = paymentMethod === 'CASH';
      }
      if (paymentRows) {
        // Re-cobro idempotente (corrección / replay del outbox): se reescribe el
        // desglose completo en vez de acumular renglones duplicados.
        await tx.paymentTransaction.deleteMany({ where: { orderId: req.params.id } });
        await tx.paymentTransaction.createMany({
          data: paymentRows.map((p) => ({
            orderId: req.params.id,
            method: p.method,
            amount: p.amount,
            status: 'PAID',
            gateway: 'MANUAL',
            paidAt: now,
          })),
        });
      }
      const paid = await tx.order.update({
        where: { id: req.params.id, restaurantId, status: { not: 'CANCELLED' }, paymentStatus: { not: 'PAID' },
          // Compare-and-set: un cambio concurrente de importe o un segundo
          // cobro no puede cerrar silenciosamente otra cuenta.
          // El renglón con propina se calculó sobre target.total: si cambió, no cierra.
          ...(expectedTotal != null ? { total: expectedTotal } : (tipTender ? { total: target.total } : {})),
        },
        data: {
          paymentMethod: resolvedMethod,
          paymentStatus: 'PAID',
          // Cobro desde el kanban (keepStatus): marca pagado sin forzar la
          // entrega — un pedido puede pagarse por anticipado. Sin el flag, el
          // cobro cierra la orden en DELIVERED (comportamiento del TPV).
          ...(keepStatus ? {} : { status: 'DELIVERED' }),
          paidAt,
          cashCollected,
          cashCollectedAt: cashCollected ? paidAt : null,
          // La propina se guarda siempre junto con su renglón de cobro.
          ...(paymentRows && Number(tip) > 0 ? { tip: round2(tip) } : {}),
          ...(cobroShiftId ? { shiftId: cobroShiftId } : {}),
          // Datos del cliente editados sobre la cuenta (ver detailData arriba).
          ...detailData,
        },
        include: { items: true },
      });
      await consumePaidOrder(tx, paid.id, restaurantId, {
        alreadyLocked: true,
        ...(Array.isArray(paid?.items) ? { order: paid } : {}),
      });
      if (paid && Object.prototype.hasOwnProperty.call(paid, 'items')) {
        const { items: _items, ...paidOrder } = paid;
        return paidOrder;
      }
      return paid;
    }, { timeout: 30000 });

    if (order.orderType === 'DINE_IN' && order.tableId) {
      await releaseTableIfDineIn(order.id);
    }

    const io = req.app.get('io');
    if (io) {
      io.to(`restaurant:${order.restaurantId}:location:${order.locationId}:admins`).emit('order:updated', order);
    }

    res.json(order);
  } catch (e) {
    if (e.marketplaceBlock) return sendBlock(res, e.marketplaceBlock);
    if (e.code === 'P2025') {
      return res.status(409).json({ code: 'OFFLINE_TOTAL_CHANGED',
        error: 'La cuenta cambió de importe, ya fue cobrada o no está disponible. Revisa el cobro local antes de conciliar.' });
    }
    res.status(e.status || 500).json({ error: e.message, ...(e.code ? { code: e.code } : {}) });
  }
});

// ── POST /:id/mercadopago-link — Generar link / QR de cobro Mercado Pago (TPV / Repartidor)
router.post(
  '/:id/mercadopago-link',
  authenticate,
  requireTenantAccess,
  requireRole('CASHIER', 'MANAGER', 'ADMIN', 'OWNER', 'SUPER_ADMIN', 'DELIVERY'),
  async (req, res) => {
    try {
      const restaurantId = req.user?.restaurantId || req.restaurantId;
      const { resolveProviderForRestaurant } = require('../lib/payment-providers');

      const order = await prisma.order.findFirst({
        where: { id: req.params.id, restaurantId },
        include: {
          items: {
            select: {
              menuItemId: true,
              name: true,
              quantity: true,
              price: true,
              weightKg: true,
              subtotal: true,
            },
          },
          restaurant: { select: { slug: true } },
        },
      });
      if (!order) return res.status(404).json({ error: 'Orden no encontrada' });
      if (order.paymentStatus === 'PAID') {
        return res.status(409).json({ error: 'La orden ya está pagada' });
      }
      if (order.status === 'CANCELLED') {
        return res.status(409).json({ error: 'La orden está cancelada' });
      }

      const resolved = await resolveProviderForRestaurant(restaurantId, 'MERCADOPAGO');
      if (!resolved) {
        return res.status(409).json({
          error: 'Mercado Pago no está activo en Admin → Integraciones.',
          code: 'MP_NOT_CONFIGURED',
        });
      }

      // Desglose de líneas POSITIVAS para Checkout Pro. Mercado Pago rechaza
      // `unit_price <= 0`, así que los descuentos/promos NO pueden ir como
      // ítems negativos (rompían el link en cualquier orden con descuento). El
      // importe cobrado SIEMPRE debe ser `order.total`: si hay descuento/promo
      // o el desglose no cuadra con el total (redondeos, ajustes), consolidamos
      // en un solo ítem por el total real en vez de arriesgar un cobro distinto
      // al del TPV.
      const lineItems = order.items.map((oi) => ({
        id: oi.menuItemId || 'item',
        title: oi.name,
        quantity: oi.quantity,
        unitPrice: oi.weightKg != null ? Number(oi.subtotal) : Number(oi.price),
      }));
      if (Number(order.deliveryFee || 0) > 0) {
        lineItems.push({ id: 'envio', title: 'Envío', quantity: 1, unitPrice: Number(order.deliveryFee) });
      }
      if (Number(order.tip || 0) > 0) {
        lineItems.push({ id: 'propina', title: 'Propina', quantity: 1, unitPrice: Number(order.tip) });
      }
      const hasDiscount = Number(order.discount || 0) > 0 || Number(order.promoDiscount || 0) > 0;
      const lineSum = round2(lineItems.reduce((n, it) => n + Number(it.unitPrice) * Number(it.quantity), 0));
      const itemsMatchTotal = !hasDiscount
        && lineItems.length > 0
        && lineItems.every((it) => Number(it.unitPrice) > 0)
        && Math.abs(lineSum - Number(order.total)) <= 0.01;
      const items = itemsMatchTotal
        ? lineItems
        : [{ id: order.id, title: `Orden #${order.orderNumber}`, quantity: 1, unitPrice: round2(Number(order.total)) }];

      const slug = order.restaurant?.slug;
      const backUrl = slug ? `https://${slug}.mrtpvrest.com/` : (process.env.FRONTEND_URL || 'https://mrtpvrest.com');
      const notificationUrl = `${process.env.BACKEND_URL || 'https://api.mrtpvrest.com'}/api/store/webhook/mercadopago`;

      const result = await resolved.provider.createCheckout({
        order,
        items,
        backUrl,
        notificationUrl,
        currency: 'MXN',
      });

      await prisma.order.update({
        where: { id: order.id },
        data: {
          paymentProvider: 'MERCADOPAGO',
          paymentProviderRef: result.providerRef,
        },
      });

      res.json({
        checkoutUrl: result.checkoutUrl,
        preferenceId: result.providerRef,
        orderId: order.id,
        orderNumber: order.orderNumber,
        total: Number(order.total),
      });
    } catch (e) {
      console.error('[orders] POST /:id/mercadopago-link error:', e.message);
      res.status(e.status || 500).json({ error: e.message || 'No se pudo generar el link de Mercado Pago' });
    }
  },
);

// ── POST /:id/mercadopago-sync — Consultar en Mercado Pago si la orden ya fue pagada
router.post(
  '/:id/mercadopago-sync',
  authenticate,
  requireTenantAccess,
  requireRole('CASHIER', 'MANAGER', 'ADMIN', 'OWNER', 'SUPER_ADMIN', 'DELIVERY'),
  async (req, res) => {
    try {
      const restaurantId = req.user?.restaurantId || req.restaurantId;
      const { getRestaurantMercadoPagoConfig, normalizeMpPayment } = require('../lib/mercadopago-reconciliation');

      const order = await prisma.order.findFirst({
        where: { id: req.params.id, restaurantId },
      });
      if (!order) return res.status(404).json({ error: 'Orden no encontrada' });
      if (order.paymentStatus === 'PAID') {
        return res.json({ paid: true, alreadyPaid: true, order });
      }

      const { accessToken } = await getRestaurantMercadoPagoConfig(prisma, restaurantId);
      const searchUrl = `https://api.mercadopago.com/v1/payments/search?external_reference=${encodeURIComponent(order.id)}&sort=date_created&criteria=desc&limit=10`;
      const mpRes = await fetch(searchUrl, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!mpRes.ok) {
        return res.status(502).json({ error: 'No se pudo consultar Mercado Pago' });
      }
      const mpBody = await mpRes.json();
      const results = Array.isArray(mpBody?.results) ? mpBody.results : [];
      const approvedRaw = results.find((p) => p.status === 'approved');
      if (!approvedRaw) {
        return res.json({
          paid: false,
          pendingStatus: results[0]?.status || null,
        });
      }

      const norm = normalizeMpPayment(approvedRaw);
      const resolvedMethod = norm.channel === 'SPEI' ? 'TRANSFER' : 'CARD';
      const now = norm.dateApproved ? new Date(norm.dateApproved) : new Date();

      const { order: updatedOrder, firstPaid } = await prisma.$transaction(async (tx) => {
        const cobroShiftId = await openShiftIdForCobro(tx, order.locationId);
        const isTransfer = resolvedMethod === 'TRANSFER';
        // Idempotente (patrón de los webhooks de pago de la casa): solo la
        // PRIMERA transición a PAID gana. Si el webhook de MP u otro sync ya la
        // marcó pagada en la carrera, `updateMany` condicional no toca la fila,
        // y no re-consumimos inventario ni re-emitimos sockets. El guard también
        // evita chocar con el UNIQUE de orders.paymentProviderId.
        const claimed = await tx.order.updateMany({
          where: { id: order.id, restaurantId, paymentStatus: { not: 'PAID' } },
          data: {
            paymentMethod: resolvedMethod,
            paymentStatus: 'PAID',
            paymentProvider: 'MERCADOPAGO',
            paymentProviderId: norm.id,
            paymentProviderStatus: norm.status,
            paidAt: now,
            cashCollected: false,
            ...(req.body?.keepStatus ? {} : { status: 'DELIVERED' }),
            ...(cobroShiftId ? { shiftId: cobroShiftId } : {}),
            ...(isTransfer
              ? {
                  transferVerified: true,
                  transferVerifiedAt: new Date(),
                  transferVerifiedBy: req.user?.name || 'Mercado Pago API',
                  transferVerificationReference: norm.referenceText,
                }
              : {
                  cardVerified: true,
                  cardVerifiedAt: new Date(),
                  cardVerifiedBy: req.user?.name || 'Mercado Pago API',
                  cardVerificationReference: norm.referenceText,
                }),
          },
        });
        if (!claimed.count) {
          const current = await tx.order.findFirst({ where: { id: order.id, restaurantId } });
          return { order: current, firstPaid: false };
        }
        await consumePaidOrder(tx, order.id, restaurantId, { confirmedExternalPayment: true });
        const paid = await tx.order.findFirst({ where: { id: order.id, restaurantId } });
        return { order: paid, firstPaid: true };
      }, { timeout: 30000 });

      // Solo la primera acreditación libera mesa y emite sockets (evita doble
      // order:paid cuando el webhook y este sync corren casi a la vez).
      if (firstPaid && updatedOrder) {
        await releaseTableIfDineIn(updatedOrder.id);
        const io = req.app.get('io');
        if (io) {
          io.to(`restaurant:${updatedOrder.restaurantId}:location:${updatedOrder.locationId}:admins`).emit('order:updated', updatedOrder);
          io.to(`restaurant:${updatedOrder.restaurantId}`).emit('order:paid', {
            orderId: updatedOrder.id,
            orderNumber: updatedOrder.orderNumber,
            total: updatedOrder.total,
            paymentMethod: updatedOrder.paymentMethod,
            source: 'MERCADOPAGO',
          });
        }
      }

      res.json({
        paid: true,
        alreadyApplied: !firstPaid,
        payment: norm,
        order: updatedOrder,
      });
    } catch (e) {
      res.status(e.status || 500).json({ error: e.message, code: e.code });
    }
  },
);

// ── POST /:id/charge-to-employee — Cobrar una orden "a cuenta de empleado".
// La orden se cierra (PAID/DELIVERED) SIN entrar a caja (cashCollected=false) y
// genera un EmployeeCharge CONSUMPTION pendiente que se descontará de la raya
// del empleado. Aplica el descuento de empleado server-side (override del body
// → perfil del empleado → default del PayrollConfig). Gateado por el módulo
// 'payroll' (la caja de empleado vive con la nómina) + rol de cajero.
// Todo en una sola $transaction; la orden y el cargo entran o no entran juntos.
const gatePayrollOrders = requireModule(MODULES.MODULE_PAYROLL);
router.post('/:id/charge-to-employee',
  authenticate, requireTenantAccess,
  requireRole('CASHIER', 'MANAGER', 'ADMIN', 'OWNER', 'SUPER_ADMIN'),
  gatePayrollOrders,
  async (req, res) => {
    try {
      const restaurantId = req.user?.restaurantId || req.restaurantId;
      const employeeId = String(req.body?.employeeId || '');
      if (!employeeId) return res.status(400).json({ error: 'employeeId requerido' });

      const order = await prisma.order.findFirst({
        where: { id: req.params.id, restaurantId },
        select: {
          id: true, restaurantId: true, locationId: true, paymentStatus: true,
          subtotal: true, promoDiscount: true, deliveryFee: true, source: true,
        },
      });
      if (!order) return res.status(404).json({ error: 'Orden no encontrada' });
      // Un pedido del marketplace no se carga a la cuenta de un empleado.
      const locked = marketplaceEditBlock(order);
      if (locked) return sendBlock(res, locked);
      if (order.paymentStatus === 'PAID') {
        return res.status(409).json({ error: 'La orden ya está pagada' });
      }

      // El empleado debe pertenecer al restaurante (anti-IDOR cross-tenant).
      const emp = await prisma.employee.findFirst({
        where: { id: employeeId, location: { restaurantId } },
        select: { id: true, name: true, payProfile: { select: { discountPct: true } } },
      });
      if (!emp) return res.status(404).json({ error: 'Empleado no encontrado en este restaurante' });

      // Descuento de empleado: override del cajero → perfil → config → 0.
      const cfg = await prisma.payrollConfig.findUnique({
        where: { restaurantId }, select: { employeeDiscountPct: true },
      });
      const bodyPct = req.body?.discountPct;
      let pct;
      if (bodyPct != null && Number.isFinite(Number(bodyPct))) pct = Number(bodyPct);
      else if (emp.payProfile?.discountPct != null) pct = Number(emp.payProfile.discountPct);
      else pct = Number(cfg?.employeeDiscountPct || 0);
      pct = Math.min(Math.max(pct, 0), 100);

      // Total y descuento se computan SIEMPRE en el servidor (lib/money.js).
      const { discount: empDiscount, total } = computeEmployeeDiscount({
        subtotal: order.subtotal,
        promoDiscount: order.promoDiscount,
        deliveryFee: order.deliveryFee,
        discountPct: pct,
      });
      const note = typeof req.body?.note === 'string' ? req.body.note.slice(0, 300) : null;

      const result = await prisma.$transaction(async (tx) => {
        // Atribuir el cobro al turno abierto AHORA (ver openShiftIdForCobro).
        const cobroShiftId = await openShiftIdForCobro(tx, order.locationId);
        const updatedOrder = await tx.order.update({
          where: { id: order.id },
          data: {
            paymentMethod: 'EMPLOYEE_ACCOUNT',
            paymentStatus: 'PAID',
            status: 'DELIVERED',
            paidAt: new Date(),
            discount: empDiscount,
            total,
            cashCollected: false,
            cashCollectedAt: null,
            ...(cobroShiftId ? { shiftId: cobroShiftId } : {}),
          },
        });
        const charge = await tx.employeeCharge.create({
          data: {
            restaurantId,
            locationId: order.locationId || null,
            employeeId: emp.id,
            employeeName: emp.name,
            type: 'CONSUMPTION',
            status: 'PENDING',
            amount: total,
            discountAmount: empDiscount,
            orderId: order.id,
            note,
            createdById: req.user?.id || null,
          },
        });
        await consumePaidOrder(tx, order.id, restaurantId);
        return { updatedOrder, charge };
      });

      await releaseTableIfDineIn(order.id);

      const io = req.app.get('io');
      if (io) {
        io.to(`restaurant:${order.restaurantId}:location:${order.locationId}:admins`)
          .emit('order:updated', result.updatedOrder);
      }
      res.json({ order: result.updatedOrder, charge: result.charge });
    } catch (e) {
      // orderId es @unique en employee_charges: un segundo cobro a cuenta de la
      // misma orden (race / doble-tap) choca aquí en vez de duplicar el cargo.
      if (e?.code === 'P2002') return res.status(409).json({ error: 'La orden ya fue cobrada a cuenta de empleado' });
      console.error('POST /orders/:id/charge-to-employee:', e);
      res.status(500).json({ error: e.message });
    }
  });

// ── PATCH /:id/type — Cambiar el tipo de una orden abierta
// (DINE_IN ↔ TAKEOUT ↔ DELIVERY). Útil cuando el cliente pidió en mesa y
// luego decide llevar/domicilio (o viceversa). Reglas de saneo:
//   · type !== 'DINE_IN'  → tableId: null. Si venía de dine-in con mesa
//     asignada, se libera la mesa a AVAILABLE (el ticket se reasigna; la
//     mesa nunca llegó a "usarse", por eso no va a DIRTY).
//   · type !== 'DELIVERY' → deliveryAddress: null.
//   · type === 'DELIVERY' → se acepta deliveryAddress opcional del body.
// No se permite sobre órdenes ya pagadas ni cerradas (DELIVERED/CANCELLED).
const ORDER_TYPES = ['DINE_IN', 'TAKEOUT', 'DELIVERY'];
router.patch('/:id/type', authenticate, requireTenantAccess, requireRole('ADMIN', 'SUPER_ADMIN', 'CASHIER', 'MANAGER', 'OWNER', 'WAITER'), async (req, res) => {
  try {
    const restaurantId = req.user?.restaurantId || req.restaurantId;
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });

    const { type, deliveryAddress } = req.body || {};
    if (!ORDER_TYPES.includes(type)) {
      return res.status(400).json({ error: `Tipo inválido. Use uno de: ${ORDER_TYPES.join(', ')}` });
    }

    const existing = await prisma.order.findFirst({
      where: { id: req.params.id, restaurantId },
      select: { id: true, orderType: true, tableId: true, locationId: true, status: true, paymentStatus: true, source: true },
    });
    if (!existing) return res.status(404).json({ error: 'Pedido no encontrado' });
    const locked = marketplaceEditBlock(existing);
    if (locked) return sendBlock(res, locked);
    if (existing.paymentStatus === 'PAID') {
      return res.status(400).json({ error: 'No se puede cambiar el tipo de una orden ya pagada' });
    }
    if (['DELIVERED', 'CANCELLED'].includes(existing.status)) {
      return res.status(400).json({ error: 'No se puede cambiar el tipo de una orden cerrada' });
    }

    const order = await prisma.$transaction(async tx => {
      await lockOrder(tx, existing.id, restaurantId, req.locationId);
      const current = await tx.order.findFirst({ where: { id: existing.id, restaurantId }, include: { items: true } });
      if (current.paymentStatus === 'PAID' || ['DELIVERED', 'CANCELLED'].includes(current.status)) {
        throw Object.assign(new Error('La orden ya fue pagada o cerrada'), { status: 409 });
      }
      await changePackagingType(tx, current, type);
      return tx.order.update({
      where: { id: existing.id },
      data: {
        orderType: type,
        // undefined = no tocar (al pasar A dine-in conservamos la mesa actual).
        tableId: type === 'DINE_IN' ? undefined : null,
        deliveryAddress:
          type === 'DELIVERY'
            ? (typeof deliveryAddress === 'string' && deliveryAddress.trim()
                ? deliveryAddress.trim()
                : undefined)
            : null,
      },
      });
    }, { timeout: 30000 });

    // Salir de un dine-in con mesa asignada libera la mesa.
    if (existing.orderType === 'DINE_IN' && existing.tableId && type !== 'DINE_IN') {
      await prisma.table.update({
        where: { id: existing.tableId },
        data: { status: 'AVAILABLE' },
      }).catch(() => {});
    }

    const io = req.app.get('io');
    if (io) {
      io.to(`restaurant:${order.restaurantId}:location:${order.locationId}:admins`).emit('order:updated', order);
    }

    res.json(order);
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// ── POST /:id/transfer-to/:targetId — Transferir todos los items
// de una orden abierta a otra orden abierta. La orden origen se cierra
// (CANCELLED) y, si era dine-in, libera la mesa. Disponible para roles
// operativos de caja y supervisión; nunca para meseros en modo préstamo.
//
// /merge es alias del mismo handler. Diferencia conceptual:
//   transfer → mover toda una cuenta a otra mesa
//   merge    → fusionar dos cuentas existentes (mismo flujo)
// Ambos tratan los items de la origen como ítems del destino.
async function transferOrderHandler(req, res) {
  try {
    const { id, targetId } = req.params;
    if (id === targetId) return res.status(400).json({ error: 'Origen y destino son la misma orden' });

    const restaurantId = req.user?.restaurantId || req.restaurantId;

    const [source, target] = await Promise.all([
      prisma.order.findUnique({ where: { id }, include: { items: true } }),
      prisma.order.findUnique({ where: { id: targetId }, include: { items: true } }),
    ]);
    if (!source) return res.status(404).json({ error: 'Orden origen no encontrada' });
    if (!target) return res.status(404).json({ error: 'Orden destino no encontrada' });
    if (source.restaurantId !== restaurantId || target.restaurantId !== restaurantId) {
      return res.status(403).json({ error: 'Las órdenes pertenecen a otro restaurante' });
    }
    if (source.locationId && target.locationId && source.locationId !== target.locationId) {
      return res.status(400).json({ error: 'Las órdenes son de sucursales distintas' });
    }
    for (const o of [source, target]) {
      // Ni juntar un pedido del marketplace con otro ni meterle productos ajenos.
      const locked = marketplaceEditBlock(o);
      if (locked) return sendBlock(res, locked);
      if (['DELIVERED', 'CANCELLED'].includes(o.status)) {
        return res.status(400).json({ error: `Orden ${o.id === id ? 'origen' : 'destino'} cerrada` });
      }
      if (o.paymentStatus === 'PAID') {
        return res.status(400).json({ error: `Orden ${o.id === id ? 'origen' : 'destino'} ya pagada` });
      }
    }

    const result = await prisma.$transaction(async (tx) => {
      // Mover items origen → destino. Usamos updateMany para no perder
      // modificadores ni roundId/seatNumber (todos viven en OrderItem).
      await tx.orderItem.updateMany({
        where: { orderId: id },
        data: { orderId: targetId },
      });

      // Recalcular totales del destino con todos los items consolidados.
      const items = await tx.orderItem.findMany({
        where: { orderId: targetId },
        select: { subtotal: true },
      });
      const newSubtotal = items.reduce((s, i) => s + (i.subtotal || 0), 0);
      const discount = target.discount || 0;
      const deliveryFee = target.deliveryFee || 0;
      const newTotal = newSubtotal - discount + deliveryFee;

      const updatedTarget = await tx.order.update({
        where: { id: targetId },
        data: { subtotal: newSubtotal, total: newTotal },
        include: {
          items: { include: { menuItem: { select: { name: true, categoryId: true } }, modifiers: true } },
          rounds: { orderBy: { roundNumber: 'asc' } },
          table: true,
        },
      });

      // Cancelar origen (no la borramos para preservar audit trail) y
      // liberar mesa si era dine-in.
      await tx.order.update({
        where: { id },
        data: {
          status: 'CANCELLED',
          notes: `${source.notes ? source.notes + '\n' : ''}[Transferida a orden ${target.orderNumber || targetId.slice(-6)}]`,
        },
      });
      if (source.tableId && source.orderType === 'DINE_IN') {
        await tx.table.update({
          where: { id: source.tableId },
          data: { status: 'AVAILABLE' },
        }).catch(() => { /* mesa eliminada o ya liberada */ });
      }

      return updatedTarget;
    });

    const io = req.app.get('io');
    if (io && result.locationId) {
      io.to(`restaurant:${restaurantId}:location:${result.locationId}:admins`)
        .emit('order:updated', result);
    }

    res.json(result);
  } catch (e) { res.status(500).json({ error: e.message }); }
}

const requireOrderMergeRole = requireRole(
  'ADMIN',
  'SUPER_ADMIN',
  'OWNER',
  'MANAGER',
  'CASHIER',
);

router.post('/:id/transfer-to/:targetId', authenticate, requireTenantAccess, requireOrderMergeRole, transferOrderHandler);
router.post('/:id/merge/:targetId',       authenticate, requireTenantAccess, requireOrderMergeRole, transferOrderHandler);

// Include estándar para devolver una orden hidratada al TPV (mismo shape que
// GET /:id, sin el driver que ahí se anexa aparte). Lo comparten rename y split.
const ORDER_DETAIL_INCLUDE = {
  user: { select: { name: true, phone: true, email: true } },
  items: {
    include: {
      modifiers: true,
      menuItem: {
        include: {
          category: { include: { printerGroups: { include: { printerGroup: true } } } },
          printerGroups: { include: { printerGroup: true } },
        },
      },
    },
  },
  address: true,
  table: true,
  rounds: { orderBy: { roundNumber: 'asc' } },
};

// Reasigna la MISMA cuenta a una mesa libre, sin mover líneas ni recalcularla.
// La reserva de destino y la liberación de origen se confirman juntas.
router.patch('/:id/table', authenticate, requireTenantAccess,
  requireRole('ADMIN', 'SUPER_ADMIN', 'CASHIER', 'MANAGER', 'OWNER', 'WAITER'),
  async (req, res) => {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    const { tableId, fromTableId } = req.body || {};
    if (!restaurantId || !req.locationId) {
      return res.status(400).json({ error: 'Sucursal no identificada' });
    }
    if (typeof tableId !== 'string' || !tableId.trim() ||
        typeof fromTableId !== 'string' || !fromTableId.trim()) {
      return res.status(400).json({ error: 'Indica la mesa de origen y la mesa destino' });
    }
    const reject = (status, message, code) => { throw Object.assign(new Error(message), { status, code }); };
    try {
      const order = await prisma.$transaction(async tx => {
        const source = await tx.order.findFirst({
          where: { id: req.params.id, restaurantId, locationId: req.locationId },
          include: { table: true },
        });
        if (!source) reject(404, 'Cuenta no encontrada en esta sucursal');
        if (source.awaitingTableConfirmation) {
          reject(409, 'Confirma o rechaza primero el pedido de mesa', 'TABLE_CONFIRMATION_PENDING');
        }
        if (source.orderType !== 'DINE_IN' || !source.tableId) {
          reject(400, 'Solo puedes cambiar de mesa una cuenta de consumo en mesa');
        }
        if (source.paymentStatus === 'PAID' || !OPEN_TABLE_STATUSES.includes(source.status)) {
          reject(409, 'La cuenta ya está pagada o cerrada');
        }
        // Reintento tras una respuesta perdida: ya está en su destino.
        if (source.tableId === tableId) {
          return tx.order.findUnique({ where: { id: source.id }, include: ORDER_DETAIL_INCLUDE });
        }
        if (source.tableId !== fromTableId) {
          reject(409, 'La cuenta cambió de mesa; actualiza la pantalla');
        }
        const target = await tx.table.findFirst({
          where: { id: tableId, locationId: req.locationId, isActive: true },
        });
        if (!target) reject(404, 'Mesa destino no encontrada en esta sucursal');
        // UPDATE condicional: dos cambios simultáneos no pueden reservar la
        // misma mesa. Serializable también detecta cambios en la cuenta.
        const claimed = await tx.table.updateMany({
          where: { id: target.id, locationId: req.locationId, isActive: true, status: 'AVAILABLE' },
          data: { status: 'OCCUPIED' },
        });
        if (!claimed.count) reject(409, 'La mesa destino no está libre');
        const occupied = await tx.order.findFirst({
          where: { tableId: target.id, status: { in: OPEN_TABLE_STATUSES }, paymentStatus: { not: 'PAID' } },
          select: { id: true, awaitingTableConfirmation: true },
        });
        // Un pedido QR retenido no ocupa la mesa ni sale en el TPV: decir por qué
        // falla, si no la caja ve la mesa libre y "ya tiene una cuenta abierta".
        if (occupied?.awaitingTableConfirmation) {
          reject(409, 'La mesa destino tiene un pedido por QR esperando confirmación; acéptalo o recházalo primero',
            'TARGET_TABLE_CONFIRMATION_PENDING');
        }
        if (occupied) reject(409, 'La mesa destino ya tiene una cuenta abierta');
        const moved = await tx.order.update({
          where: { id: source.id },
          // tableId es la referencia canónica; no conservar el número anterior.
          data: { tableId: target.id, tableNumber: null },
          include: ORDER_DETAIL_INCLUDE,
        });
        const remaining = await tx.order.findFirst({
          where: { tableId: source.tableId, awaitingTableConfirmation: false, status: { in: OPEN_TABLE_STATUSES }, paymentStatus: { not: 'PAID' } },
          select: { id: true },
        });
        await tx.table.update({
          where: { id: source.tableId },
          data: { status: remaining ? 'OCCUPIED' : 'AVAILABLE' },
        });
        await audit.record(req, audit.AUDIT_EVENTS.TABLE_REASSIGNED, {
          resource: `order:${source.id}`,
          before: { tableId: source.tableId, tableName: source.table?.name || null },
          after: { tableId: target.id, tableName: target.name },
        }, tx);
        return moved;
      }, { isolationLevel: 'Serializable' });
      const io = req.app.get('io');
      if (io) io.to(`restaurant:${restaurantId}:location:${req.locationId}:admins`).emit('order:updated', order);
      return res.json(order);
    } catch (e) {
      if (e.code === 'P2034') {
        return res.status(409).json({ error: 'Las mesas cambiaron durante la operación; actualiza e inténtalo de nuevo' });
      }
      return res.status(e.status || 500).json({
        error: e.status ? e.message : 'No se pudo cambiar la cuenta de mesa',
        ...(e.status && e.code ? { code: e.code } : {}),
      });
    }
  });

// ── PATCH /:id/name — Renombrar (etiquetar) una cuenta abierta ─────────
// Independiente de customerName/mesa: solo escribe Order.ticketName. Enviar
// "" o null limpia la etiqueta. CASHIER+ ya que es operación cotidiana.
router.patch(
  '/:id/name',
  authenticate,
  requireTenantAccess,
  requireRole('CASHIER', 'WAITER', 'MANAGER', 'ADMIN', 'OWNER', 'SUPER_ADMIN'),
  async (req, res) => {
    try {
      const restaurantId = req.user?.restaurantId || req.restaurantId;
      const raw = req.body?.ticketName;
      if (raw != null && typeof raw !== 'string') {
        return res.status(400).json({ error: 'ticketName inválido' });
      }
      const ticketName = raw == null ? null : (String(raw).trim().slice(0, 60) || null);

      const existing = await prisma.order.findFirst({ where: { id: req.params.id, restaurantId } });
      if (!existing) return res.status(404).json({ error: 'Orden no encontrada' });

      const updated = await prisma.order.update({
        where: { id: req.params.id },
        data: { ticketName },
        include: ORDER_DETAIL_INCLUDE,
      });

      const io = req.app.get('io');
      if (io && updated.locationId) {
        io.to(`restaurant:${restaurantId}:location:${updated.locationId}:admins`)
          .emit('order:updated', updated);
      }

      res.json(updated);
    } catch (e) { res.status(500).json({ error: e.message }); }
  },
);

// ── PATCH/PUT /:id/details — Editar datos del cliente de una cuenta abierta
// Permite actualizar customerName / customerPhone / deliveryAddress sin tocar
// los items ni reabrir la orden. Solo se escriben los campos PRESENTES en el
// body (undefined = no cambia; null o "" = limpia). Bloquea órdenes
// cerradas/canceladas. Se expone como PATCH (semántico) y PUT (para que el
// TPV lo encole vía apiOrQueue, que solo soporta POST/PUT).
async function updateOrderDetailsHandler(req, res) {
  try {
    const restaurantId = req.user?.restaurantId || req.restaurantId;
    const body = req.body || {};

    // Normaliza un string opcional: undefined no toca el campo, null/"" lo
    // limpia, y cualquier otra cadena se recorta al límite indicado.
    const normField = (val, max) => {
      if (val === undefined) return undefined;
      if (val === null) return null;
      if (typeof val !== 'string') return undefined;
      const trimmed = val.trim().slice(0, max);
      return trimmed || null;
    };

    const data = {};
    const customerName = normField(body.customerName, 120);
    const customerPhone = normField(body.customerPhone, 30);
    const deliveryAddress = normField(body.deliveryAddress, 250);
    if (customerName !== undefined) data.customerName = customerName;
    if (customerPhone !== undefined) data.customerPhone = customerPhone;
    if (deliveryAddress !== undefined) data.deliveryAddress = deliveryAddress;

    if (Object.keys(data).length === 0) {
      return res.status(400).json({ error: 'Sin datos para actualizar' });
    }

    const existing = await prisma.order.findFirst({ where: { id: req.params.id, restaurantId } });
    if (!existing) return res.status(404).json({ error: 'Orden no encontrada' });
    if (existing.status === 'CANCELLED') {
      return res.status(400).json({ error: 'La orden está cancelada' });
    }
    if (existing.status === 'DELIVERED' || existing.paymentStatus === 'PAID') {
      if (req.headers['idempotency-key'] || req.body?.clientOrderId) {
        try {
          const updated = await prisma.order.update({
            where: { id: req.params.id },
            data,
            include: ORDER_DETAIL_INCLUDE,
          });
          return res.json(updated);
        } catch (_) {
          return res.json(existing);
        }
      }
      return res.status(400).json({ error: 'No se pueden editar datos de una orden cerrada' });
    }

    const updated = await prisma.order.update({
      where: { id: req.params.id },
      data,
      include: ORDER_DETAIL_INCLUDE,
    });

    const io = req.app.get('io');
    if (io && updated.locationId) {
      io.to(`restaurant:${restaurantId}:location:${updated.locationId}:admins`)
        .emit('order:updated', updated);
    }

    res.json(updated);
  } catch (e) { res.status(500).json({ error: e.message }); }
}

router.patch(
  '/:id/details',
  authenticate,
  requireTenantAccess,
  requireRole('CASHIER', 'WAITER', 'MANAGER', 'ADMIN', 'OWNER', 'SUPER_ADMIN'),
  updateOrderDetailsHandler,
);
router.put(
  '/:id/details',
  authenticate,
  requireTenantAccess,
  requireRole('CASHIER', 'WAITER', 'MANAGER', 'ADMIN', 'OWNER', 'SUPER_ADMIN'),
  updateOrderDetailsHandler,
);

// ── POST /:id/split — Dividir una cuenta abierta en dos ───────────────
// Mueve unidades seleccionadas a una NUEVA orden (hermana, misma mesa y
// contexto) y deja el resto en la original. Conserva el contrato legado
// itemIds para clientes anteriores. No se permite mover toda la cuenta.
async function splitOrderHandler(req, res) {
  try {
    const { id } = req.params;
    const restaurantId = req.user?.restaurantId || req.restaurantId;
    const clientOrderId = req.body?.clientOrderId;
    if (clientOrderId != null && (typeof clientOrderId !== 'string' ||
      !/^order-[a-z0-9-]{1,100}$/.test(clientOrderId))) {
      return res.status(400).json({ error: 'Identificador de división inválido' });
    }
    const legacy = !Array.isArray(req.body?.items);
    const requested = legacy
      ? [...new Set(Array.isArray(req.body?.itemIds) ? req.body.itemIds.map(String) : [])]
        .map((itemId) => ({ id: itemId, quantity: null }))
      : req.body.items;
    if (requested.length === 0) {
      return res.status(400).json({ error: 'Selecciona al menos un producto' });
    }
    if (!legacy && (requested.some((item) =>
      !item || typeof item.id !== 'string' || !item.id ||
      !Number.isSafeInteger(item.quantity) || item.quantity < 1 ||
      (item.newItemId != null && (typeof item.newItemId !== 'string' ||
        !/^local-item-order-[a-z0-9-]{1,90}-\d{1,4}$/.test(item.newItemId)))
    ) || new Set(requested.map((item) => item.id)).size !== requested.length ||
      new Set(requested.map((item) => item.newItemId).filter(Boolean)).size !==
        requested.filter((item) => item.newItemId).length)) {
      return res.status(400).json({ error: 'Las cantidades seleccionadas no son válidas' });
    }

    const splitError = (status, message) => Object.assign(new Error(message), { status });

    const result = await prisma.$transaction(async (tx) => {
      const source = await tx.order.findFirst({
        where: { id, restaurantId },
        include: { items: { include: { modifiers: true, comboSelections: true } } },
      });
      if (!source) throw splitError(404, 'Orden no encontrada');
      if (clientOrderId) {
        const previous = await tx.order.findFirst({ where: { clientOrderId, restaurantId } });
        if (previous) {
          const [sourceFull, createdFull] = await Promise.all([
            tx.order.findUnique({ where: { id }, include: ORDER_DETAIL_INCLUDE }),
            tx.order.findUnique({ where: { id: previous.id }, include: ORDER_DETAIL_INCLUDE }),
          ]);
          return { source: sourceFull, created: createdFull };
        }
      }
      const locked = marketplaceEditBlock(source);
      if (locked) throw Object.assign(splitError(locked.status, locked.body.error), { code: locked.body.code });
      if (['DELIVERED', 'CANCELLED'].includes(source.status)) {
        throw splitError(400, 'La orden está cerrada');
      }
      if (source.paymentStatus === 'PAID') {
        throw splitError(400, 'La orden ya está pagada');
      }

      const byId = new Map(source.items.map((item) => [item.id, item]));
      const moving = requested.map(({ id: itemId, quantity, newItemId }) => ({
        item: byId.get(itemId),
        quantity: legacy ? byId.get(itemId)?.quantity : quantity,
        newItemId,
      }));
      if (moving.some(({ item }) => !item)) {
        throw splitError(400, 'Los productos no pertenecen a esta orden');
      }
      if (moving.some(({ item, quantity }) => quantity > item.quantity ||
        (item.weightKg != null && quantity !== item.quantity))) {
        throw splitError(400, 'La cantidad seleccionada supera la disponible');
      }
      const sourceUnits = source.items.reduce((sum, item) => sum + item.quantity, 0);
      const movingUnits = moving.reduce((sum, selection) => sum + selection.quantity, 0);
      if (movingUnits >= sourceUnits) {
        throw splitError(400, 'Deja al menos un producto en la cuenta original');
      }

      // El split genera un ticket nuevo → consume su propio folio de la serie.
      const orderNumber = await nextOrderNumber(tx, source.restaurantId);

      const created = await tx.order.create({
        data: {
          restaurantId: source.restaurantId,
          locationId: source.locationId,
          orderNumber,
          clientOrderId: clientOrderId || null,
          orderType: source.orderType,
          status: source.status,
          paymentMethod: source.paymentMethod,
          paymentStatus: 'PENDING',
          tableId: source.tableId,
          tableNumber: source.tableNumber,
          numberOfGuests: source.numberOfGuests,
          customerName: source.customerName,
          customerPhone: source.customerPhone,
          source: source.source,
          shiftId: source.shiftId,
          createdById: req.user?.id || null,
          ticketName: source.ticketName ? `${source.ticketName} (2)` : null,
          subtotal: 0,
          discount: 0,
          deliveryFee: 0,
          total: 0,
        },
      });

      for (const { item, quantity, newItemId } of moving) {
        if (quantity === item.quantity) {
          const updated = await tx.orderItem.updateMany({
            where: { id: item.id, orderId: id, quantity: item.quantity },
            data: { orderId: created.id },
          });
          if (updated.count !== 1) throw splitError(409, 'La cuenta cambió; vuelve a intentar');
          continue;
        }

        // Repartir centavos del subtotal guardado; el remanente conserva el
        // centavo residual para que la suma de ambos tickets sea exacta.
        const movedSubtotal = round2(item.subtotal * quantity / item.quantity);
        const remainingSubtotal = round2(item.subtotal - movedSubtotal);
        const updated = await tx.orderItem.updateMany({
          where: { id: item.id, orderId: id, quantity: item.quantity },
          data: { quantity: item.quantity - quantity, subtotal: remainingSubtotal },
        });
        if (updated.count !== 1) throw splitError(409, 'La cuenta cambió; vuelve a intentar');
        await tx.orderItem.create({
          data: {
            orderId: created.id,
            ...(newItemId ? { id: newItemId } : {}),
            menuItemId: item.menuItemId,
            name: item.name,
            price: item.price,
            quantity,
            subtotal: movedSubtotal,
            notes: item.notes,
            roundId: item.roundId,
            seatNumber: item.seatNumber,
            course: item.course,
            costSnapshot: item.costSnapshot,
            recipeIdSnap: item.recipeIdSnap,
            modifiers: item.modifiers.length ? { create: item.modifiers.map((modifier) => ({
              modifierId: modifier.modifierId, name: modifier.name, priceAdd: modifier.priceAdd,
            })) } : undefined,
            comboSelections: item.comboSelections.length ? { create: item.comboSelections.map((selection) => ({
              componentId: selection.componentId,
              optionId: selection.optionId,
              optionMenuItemId: selection.optionMenuItemId,
              name: selection.name,
              priceDelta: selection.priceDelta,
            })) } : undefined,
          },
        });
      }

      // La promoción ganada por la cuenta original se reparte por importe.
      // Esto conserva el total al dividir al final, incluso si la promo ya
      // salió de su horario de vigencia mientras la tablet estuvo sin red.
      const createdItems = await tx.orderItem.findMany({ where: { orderId: created.id } });
      const createdSubtotal = round2(createdItems.reduce((sum, item) => sum + Number(item.subtotal || 0), 0));
      const originalSubtotal = Number(source.subtotal) || source.items.reduce((sum, item) => sum + Number(item.subtotal || 0), 0);
      const createdPromo = originalSubtotal > 0
        ? round2(Number(source.promoDiscount || 0) * createdSubtotal / originalSubtotal) : 0;
      const sourcePromo = round2(Number(source.promoDiscount || 0) - createdPromo);
      const recalc = async (orderId, discount, deliveryFee, promoDiscount) => {
        const items = await tx.orderItem.findMany({
          where: { orderId },
        });
        const totals = computeOrderTotals(items, { discount, deliveryFee, promoDiscount });
        return tx.order.update({ where: { id: orderId }, data: totals });
      };
      // El descuento manual y el envío permanecen en la cuenta original.
      await recalc(id, source.discount, source.deliveryFee, sourcePromo);
      await recalc(created.id, 0, 0, createdPromo);

      const [srcFull, createdFull] = await Promise.all([
        tx.order.findUnique({ where: { id }, include: ORDER_DETAIL_INCLUDE }),
        tx.order.findUnique({ where: { id: created.id }, include: ORDER_DETAIL_INCLUDE }),
      ]);
      return { source: srcFull, created: createdFull };
    });

    const io = req.app.get('io');
    if (io && result.created?.locationId) {
      const room = `restaurant:${restaurantId}:location:${result.created.locationId}:admins`;
      io.to(room).emit('order:updated', result.source);
      io.to(room).emit('order:created', result.created);
    }

    res.json(result);
  } catch (e) { res.status(e.status || 500).json({ error: e.message, ...(e.code ? { code: e.code } : {}) }); }
}

router.post('/:id/split', authenticate, requireTenantAccess, requireOrderMergeRole, splitOrderHandler);

// ── PUT /:id/void-payment — Anular un cobro (solo ADMIN) ──────────────
// Revierte un pago marcado como PAID: deja la orden como pendiente de cobro
// y conserva una nota de auditoría con el nombre del admin que anuló.
// Atribución operativa: no simula un nuevo cobro ni modifica un corte cerrado.
router.put('/:id/responsible', authenticate, requireTenantAccess, requireRole('CASHIER', 'MANAGER', 'ADMIN', 'OWNER', 'SUPER_ADMIN'), async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    const reason = requiredReason(req.body.reason, 'Escribe el motivo de la asignación.');
    const updated = await cashTransaction(prisma, async (tx) => {
      const order = await tx.order.findFirst({ where: { id: req.params.id, restaurantId } });
      if (!order || order.orderType !== 'DELIVERY') throw Object.assign(new Error('Pedido a domicilio no encontrado.'), { status: 404 });
      if (order.paymentStatus === 'PAID') await assertOpenPaymentPeriod(tx, order, restaurantId);
      const employee = await tx.employee.findFirst({
        where: { id: String(req.body.employeeId || ''), locationId: order.locationId, isActive: true, location: { restaurantId } },
        select: { id: true, name: true },
      });
      if (!employee) throw Object.assign(new Error('Responsable no válido para esta sucursal.'), { status: 400 });
      const saved = await tx.order.update({ where: { id: order.id, restaurantId }, data: { deliveryDriverId: employee.id } });
      await audit.record(req, audit.AUDIT_EVENTS.DELIVERY_RESPONSIBLE, {
        resource: `order:${order.id}`, reason,
        before: { deliveryDriverId: order.deliveryDriverId }, after: { deliveryDriverId: employee.id, name: employee.name },
      }, tx);
      return saved;
    });
    res.json(updated);
  } catch (e) { res.status(e.status || 500).json({ error: e.message, code: e.code }); }
});

router.put('/:id/void-payment', authenticate, requireTenantAccess, requirePermission('reopen_table'), async (req, res) => {
  try {
    const { id } = req.params;
    const restaurantId = req.user?.restaurantId || req.restaurantId;
    const reason = requiredReason(req.body?.reason, 'Escribe el motivo de la anulación del cobro.');

    const existing = await prisma.order.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ error: 'Orden no encontrada' });
    if (existing.restaurantId !== restaurantId) {
      return res.status(403).json({ error: 'La orden pertenece a otro restaurante' });
    }
    if (existing.paymentStatus !== 'PAID') {
      return res.status(400).json({ error: 'La orden no está pagada' });
    }

    // Registrar auditoría en `notes` — el schema no tiene un log dedicado
    // para anulaciones de pago, así que preservamos la traza aquí.
    const voidedBy =
      req.user?.name || req.user?.email || `empleado#${req.user?.id}`;
    const stamp = new Date().toISOString();
    const auditNote = `[Cobro anulado por ${voidedBy} el ${stamp}: ${reason}]`;
    const notes = existing.notes ? `${existing.notes}\n${auditNote}` : auditNote;

    const updated = await cashTransaction(prisma, async (tx) => {
      const current = await tx.order.findFirst({ where: { id, restaurantId }, include: { payments: true } });
      await assertOpenPaymentPeriod(tx, current, restaurantId);
      if (current.paymentStatus !== 'PAID') throw controlError('El cobro ya cambió. Actualiza el pedido.', 'PAYMENT_CHANGED');
      // Un único renglón manual es un cobro de método único con propina (no un
      // desglose): se puede anular igual que uno sin propina.
      const rows = current.payments || [];
      const tipRow = rows.length === 1 && rows[0].gateway === 'MANUAL' && current.paymentMethod !== 'MIXED' ? rows[0] : null;
      if ((rows.length && !tipRow) || Number(current.refundedAmount || 0) > 0 || current.paymentProviderId) throw controlError('Este cobro tiene un desglose o pago de pasarela. Usa el reembolso y la conciliación.', 'PAYMENT_BREAKDOWN_LOCKED');
      if (current.deliveryDriverId) {
        const movement = await tx.driverCashMovement.findFirst({ where: { orderId: id, driverId: current.deliveryDriverId, type: 'INCOME', category: 'DELIVERY' } });
        if (movement) throw controlError('Hay efectivo registrado al repartidor. Usa la corrección o el reembolso para conservar su cuadre.', 'DRIVER_CASH_LINKED');
      }
      if (tipRow) await tx.paymentTransaction.deleteMany({ where: { orderId: id, gateway: 'MANUAL' } });
      // Si se cobró "a cuenta de empleado", anular el cargo PENDIENTE para que el
      // empleado deje de deberlo. No se toca uno ya liquidado en una raya cerrada
      // (status SETTLED): revertirlo corrompería una corrida pagada.
      await tx.employeeCharge.updateMany({
        where: { orderId: id, restaurantId, status: 'PENDING' },
        data: { status: 'CANCELLED' },
      });
      const order = await tx.order.update({
        where: { id },
        data: {
          paymentStatus: 'PENDING',
          transferVerified: false, transferVerifiedAt: null, transferVerifiedBy: null, transferVerificationReference: null,
          cardVerified: false, cardVerifiedAt: null, cardVerifiedBy: null, cardVerificationReference: null,
          cashCollected: false,
          cashCollectedAt: null,
          cashCollectedBy: null,
          paidAt: null,
          paymentMethod: 'PENDING',
          ...(tipRow ? { tip: 0 } : {}),
          notes,
        },
        include: {
          user: { select: { name: true, phone: true } },
          items: { include: { menuItem: { select: { name: true, categoryId: true } } } },
        },
      });
      await audit.record(req, audit.AUDIT_EVENTS.PAYMENT_VOID, {
        resource: `order:${id}`, reason,
        before: { paymentMethod: current.paymentMethod, paymentStatus: current.paymentStatus, shiftId: current.shiftId },
        after: { paymentStatus: 'PENDING' },
      }, tx);
      return order;
    });

    const io = req.app.get('io');
    if (io && existing.locationId) {
      io.to(`restaurant:${restaurantId}:location:${existing.locationId}:admins`)
        .emit('order:updated', updated);
    }

    res.json(updated);
  } catch (e) { res.status(e.status || 500).json({ error: e.message, ...(e.code ? { code: e.code } : {}) }); }
});

// ── PUT /:id/correct-payment-method ───────────────────────────────────────
// Corrige el MÉTODO de pago de una orden YA pagada sin reabrir el cobro. Caso
// típico: el repartidor cobró en efectivo pero quedó registrado como
// transferencia (o viceversa). El total NO se recalcula; solo cambia el método
// y se reconcilia la caja del repartidor en la MISMA transacción:
//   · pasa a CASH  → crea el movimiento DELIVERY/INCOME ligado a la orden (si
//                    no existe) para que ese efectivo entre a su corte.
//   · deja de ser CASH → borra ese movimiento, PERO solo si aún no está
//                    aprobado: un corte ya cerrado es intocable (se reporta
//                    `cashAdjusted: 'locked'` para avisar al operador).
// Misma sensibilidad que void-payment ⇒ mismo permiso (reopen_table).
const CORRECTABLE_PAYMENT_METHODS = new Set(['CASH', 'TRANSFER', 'CARD', 'OTHER']);
router.put('/:id/correct-payment-method', authenticate, requireTenantAccess, requirePermission('reopen_table'), async (req, res) => {
  try {
    const { id } = req.params;
    const restaurantId = req.user?.restaurantId || req.restaurantId;
    const reason = requiredReason(req.body?.reason, 'Escribe el motivo de la corrección del pago.');
    const newMethod = String(req.body?.paymentMethod || '').toUpperCase();
    if (!CORRECTABLE_PAYMENT_METHODS.has(newMethod)) {
      return res.status(400).json({ error: 'Método de pago inválido' });
    }

    const existing = await prisma.order.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ error: 'Orden no encontrada' });
    if (existing.restaurantId !== restaurantId) {
      return res.status(403).json({ error: 'La orden pertenece a otro restaurante' });
    }
    if (existing.paymentStatus !== 'PAID') {
      return res.status(400).json({ error: 'Solo se corrige el método de una orden ya pagada' });
    }
    if (existing.paymentMethod === newMethod) {
      return res.status(400).json({ error: 'La orden ya tiene ese método de pago' });
    }

    if (existing.paymentMethod === 'MIXED' || Number(existing.refundedAmount || 0) > 0) {
      return res.status(409).json({ error: 'Un cobro mixto o con reembolso requiere conciliación del desglose original.', code: 'PAYMENT_BREAKDOWN_LOCKED' });
    }
    const wasCash = existing.paymentMethod === 'CASH';
    const willBeCash = newMethod === 'CASH';
    const correctedBy =
      req.user?.name || req.user?.email || `empleado#${req.user?.id}`;
    const stamp = new Date().toISOString();
    const auditNote = `[Método de pago corregido de ${existing.paymentMethod || '—'} a ${newMethod} por ${correctedBy} el ${stamp}: ${reason}]`;
    const notes = existing.notes ? `${existing.notes}\n${auditNote}` : auditNote;

    // 'created' | 'exists' | 'removed' | 'locked' | null — para que la UI avise.
    let cashAdjusted = null;

    const updated = await cashTransaction(prisma, async (tx) => {
      const current = await tx.order.findFirst({ where: { id, restaurantId }, include: { payments: true } });
      await assertOpenPaymentPeriod(tx, current, restaurantId);
      if (current.paymentStatus !== 'PAID' || current.paymentMethod !== existing.paymentMethod || Number(current.total) !== Number(existing.total)) throw controlError('El cobro cambió. Actualiza antes de corregirlo.', 'PAYMENT_CHANGED');
      const order = await tx.order.update({
        where: { id },
        data: {
          paymentMethod: newMethod,
          transferVerified: false, transferVerifiedAt: null, transferVerifiedBy: null, transferVerificationReference: null,
          cardVerified: false, cardVerifiedAt: null, cardVerifiedBy: null, cardVerificationReference: null,
          // El efectivo se marca como cobrado; al dejar de ser efectivo se limpia
          // el rastro de cobro en mano (no aplica para transferencia/tarjeta).
          cashCollected: willBeCash,
          cashCollectedAt: willBeCash ? (existing.cashCollectedAt || new Date()) : null,
          cashCollectedBy: willBeCash ? existing.cashCollectedBy : null,
          notes,
        },
        include: {
          user: { select: { name: true, phone: true } },
          items: { include: { menuItem: { select: { name: true, categoryId: true } } } },
        },
      });

      await tx.paymentTransaction.updateMany({
        where: { orderId: id, status: 'PAID' }, data: { method: newMethod },
      });

      // Reconciliar la caja SOLO si la orden tiene repartidor asignado.
      if (existing.deliveryDriverId) {
        const movement = await tx.driverCashMovement.findFirst({
          where: {
            driverId: existing.deliveryDriverId,
            orderId: id,
            category: 'DELIVERY',
            type: 'INCOME',
          },
        });
        if (willBeCash && !wasCash) {
          if (movement) {
            cashAdjusted = 'exists';
          } else {
            await tx.driverCashMovement.create({
              data: {
                driverId: existing.deliveryDriverId,
                type: 'INCOME',
                category: 'DELIVERY',
                // Con propina, lo cobrado está en el renglón (total + propina).
                amount: (current.payments || []).filter((p) => p.status === 'PAID')
                  .reduce((sum, p) => sum + (Number(p.amount) || 0), 0) || Number(existing.total) || 0,
                description: `Corrección a efectivo · ${existing.orderNumber || id}`,
                orderId: id,
              },
            });
            cashAdjusted = 'created';
          }
        } else if (!willBeCash && wasCash && movement) {
          if (!movement.approved) {
            await tx.driverCashMovement.delete({ where: { id: movement.id } });
            cashAdjusted = 'removed';
          }
        }
      }

      await audit.record(req, audit.AUDIT_EVENTS.PAYMENT_METHOD_CORRECT, {
        resource: `order:${id}`, reason,
        before: { paymentMethod: current.paymentMethod, shiftId: current.shiftId },
        after: { paymentMethod: newMethod, cashAdjusted },
      }, tx);
      return order;
    });

    const io = req.app.get('io');
    if (io && existing.locationId) {
      io.to(`restaurant:${restaurantId}:location:${existing.locationId}:admins`)
        .emit('order:updated', updated);
    }

    res.json({ order: updated, cashAdjusted });
  } catch (e) { res.status(e.status || 500).json({ error: e.message, ...(e.code ? { code: e.code } : {}) }); }
});

// ── POST /:id/refund — Reembolsar un ticket YA cobrado (total o parcial) ──────
// Caso: hubo un error de cobro y hay que DEVOLVER dinero de una orden PAID.
// Distinto de void-payment (que reabre el cobro dejándola PENDIENTE) y de
// correct-payment-method (que cambia el método sin mover dinero).
//
// Diseño (alineado con CLAUDE.md · dinero):
//  · El monto SIEMPRE se valida server-side contra el total real de la orden;
//    `amount` del body nunca decide solo cuánto devolver. Sin `amount` ⇒ se
//    reembolsa el saldo restante (reembolso total).
//  · Guard atómico anti-doble-reembolso: updateMany condicional en la MISMA
//    $transaction (`paymentStatus PAID` + `refundedAmount <= total − monto`) —
//    solo gana si aún cabe ese reembolso. Mismo patrón que el consumo de
//    cupones. Si count !== 1 ⇒ 409 (ya reembolsado / carrera).
//  · Cuadre de caja en la MISMA $transaction:
//      - efectivo en mano de un repartidor (orden de delivery cobrada en
//        efectivo) → DriverCashMovement EXPENSE/DELIVERY ligado a la orden;
//        compensa el INCOME del /collect y baja su balance en el próximo corte.
//      - efectivo de mostrador → ShiftExpense (categoría REFUND) en el turno
//        ABIERTO de la sucursal: el cajón pierde ese efectivo HOY y el corte
//        resta el esperado solo (totalExpenses se recalcula de las filas). Sin
//        turno abierto ⇒ shiftAdjusted:'no_open_shift' (el reembolso igual se
//        aplica; el cuadre manual queda al operador).
//      - transferencia/tarjeta → no mueve efectivo físico (la devolución va por
//        la pasarela/banco fuera de este flujo).
//  · Inventario: en reembolso TOTAL se repone el stock vendido (reusa
//    restoreInventoryForCancelledOrder, best-effort FUERA de la tx de dinero,
//    igual que la cancelación). Parcial por monto no cancela productos concretos
//    ⇒ no repone (salvo restock:true explícito en un total).
//  · Auditoría: evento ORDER_REFUND (quién, cuánto, motivo, total/parcial).
// Permiso: el mismo que void-payment / correct-payment-method (reopen_table).
router.post('/:id/refund', authenticate, requireTenantAccess, requirePermission('reopen_table'), validateBody(refundSchema), async (req, res) => {
  try {
    const { id } = req.params;
    const restaurantId = req.user?.restaurantId || req.restaurantId;
    const { reason } = req.body;

    const existing = await prisma.order.findFirst({ where: { id, restaurantId } });
    if (!existing) return res.status(404).json({ error: 'Orden no encontrada' });
    if (existing.paymentStatus !== 'PAID') {
      return res.status(400).json({ error: 'Solo se reembolsa una orden ya pagada' });
    }

    const total = round2(existing.total);
    const already = round2(existing.refundedAmount || 0);
    const remaining = round2(total - already);
    if (remaining <= 0) {
      return res.status(409).json({ error: 'La orden ya fue reembolsada por completo', code: 'ALREADY_REFUNDED' });
    }

    // Monto server-side: sin `amount` ⇒ saldo restante (reembolso total).
    const requested = req.body.amount !== undefined ? round2(req.body.amount) : remaining;
    if (!(requested > 0)) {
      return res.status(400).json({ error: 'Monto de reembolso inválido' });
    }
    if (requested > remaining) {
      return res.status(400).json({
        error: `El reembolso ($${requested}) excede el saldo cobrado disponible ($${remaining})`,
        code: 'REFUND_EXCEEDS_TOTAL',
      });
    }

    const isFull = round2(already + requested) >= total;
    // Método del reembolso: por defecto el original. Solo CASH mueve efectivo.
    const orderMethod = String(existing.paymentMethod || '').toUpperCase();
    const refundMethod = req.body.refundMethod
      ? String(req.body.refundMethod).toUpperCase()
      : (['CASH', 'TRANSFER', 'CARD', 'OTHER'].includes(orderMethod) ? orderMethod : 'OTHER');
    const isCashRefund = refundMethod === 'CASH';
    // Efectivo en mano del repartidor: orden de delivery cobrada en efectivo.
    const driverHeldCash = Boolean(existing.deliveryDriverId) && (orderMethod === 'CASH' || existing.cashCollected === true);

    const refundedBy = req.user?.name || req.user?.email || `empleado#${req.user?.id}`;
    const stamp = new Date().toISOString();
    const auditNote = `[Reembolso ${isFull ? 'total' : 'parcial'} de $${requested} por ${refundedBy} el ${stamp} · ${reason}]`;
    const notes = existing.notes ? `${existing.notes}\n${auditNote}` : auditNote;

    let cashAdjusted = null;   // caja del repartidor: 'created' | null
    let shiftAdjusted = null;  // cajón de mostrador: 'expense_created' | 'no_open_shift' | null

    let updated;
    try {
      updated = await prisma.$transaction(async (tx) => {
        // Guard atómico: solo aplica si la orden sigue PAID y aún cabe el monto.
        const guard = await tx.order.updateMany({
          where: {
            id,
            restaurantId,
            paymentStatus: 'PAID',
            refundedAmount: { lte: round2(total - requested) + 0.005 },
          },
          data: {
            refundedAmount: { increment: requested },
            refundedAt: new Date(),
            ...(isFull ? { paymentStatus: 'REFUNDED' } : {}),
            notes,
          },
        });
        if (guard.count !== 1) {
          const err = new Error('Reembolso en conflicto (ya aplicado o monto excedido)');
          err.code = 'REFUND_CONFLICT';
          throw err;
        }

        if (isCashRefund && driverHeldCash) {
          // El efectivo está en la caja del repartidor: sale como EXPENSE que
          // compensa el INCOME del cobro y baja su balance en el próximo corte.
          await tx.driverCashMovement.create({
            data: {
              driverId: existing.deliveryDriverId,
              type: 'EXPENSE',
              category: 'DELIVERY',
              amount: requested,
              description: `Reembolso · ${existing.orderNumber || id} · ${reason}`.slice(0, 200),
              orderId: id,
            },
          });
          cashAdjusted = 'created';
        } else if (isCashRefund) {
          // Efectivo del cajón de mostrador: gasto del turno ABIERTO.
          const openShift = await tx.cashShift.findFirst({
            where: { locationId: existing.locationId, isOpen: true },
            orderBy: { openedAt: 'desc' },
            select: { id: true },
          });
          if (openShift) {
            await tx.shiftExpense.create({
              data: {
                shiftId: openShift.id,
                description: `Reembolso ${existing.orderNumber || id} · ${reason}`.slice(0, 200),
                amount: requested,
                category: 'REFUND',
              },
            });
            shiftAdjusted = 'expense_created';
          } else {
            shiftAdjusted = 'no_open_shift';
          }
        }

        return tx.order.findUnique({
          where: { id },
          include: {
            user: { select: { name: true, phone: true } },
            items: { include: { menuItem: { select: { name: true, categoryId: true } } } },
          },
        });
      });
    } catch (e) {
      if (e.code === 'REFUND_CONFLICT') {
        return res.status(409).json({ error: e.message, code: e.code });
      }
      throw e;
    }

    // Inventario: reponer el stock vendido SOLO en reembolso total (la venta se
    // deshace). Fuera de la tx de dinero y best-effort, igual que la cancelación.
    // OPTIMIZACIÓN: Se envía al background para responder rápido.
    const shouldRestock = req.body.restock !== undefined ? req.body.restock === true : isFull;
    if (shouldRestock && isFull) {
      restoreInventoryForCancelledOrder(prisma, id, existing.restaurantId).catch((e) =>
        console.error('[orders] restoreInventory al reembolsar:', e.message)
      );
    }

    // Auditoría (best-effort): acción sensible de dinero.
    audit.record(req, audit.AUDIT_EVENTS.ORDER_REFUND, {
      resource: `order:${id}`,
      reason,
      after: {
        orderNumber: existing.orderNumber,
        amount: requested,
        type: isFull ? 'FULL' : 'PARTIAL',
        refundMethod,
        refundedTotal: round2(already + requested),
        orderTotal: total,
      },
    }).catch(() => {});

    const io = req.app.get('io');
    if (io && existing.locationId) {
      io.to(`restaurant:${restaurantId}:location:${existing.locationId}:admins`)
        .emit('order:updated', updated);
    }

    res.json({
      order: updated,
      refund: { amount: requested, type: isFull ? 'FULL' : 'PARTIAL', method: refundMethod, reason },
      cashAdjusted,
      shiftAdjusted,
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── CHAT DE PEDIDO (requiere auth + tenant scope) ─────────────────────────

router.get('/:id/messages', authenticate, requireTenantAccess, async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    if (!restaurantId) {
      return res.status(400).json({ error: 'Restaurante no identificado' });
    }

    // Verifica que la orden existe y pertenece al tenant antes de exponer chat.
    const order = await prisma.order.findFirst({
      where: { id: req.params.id, restaurantId },
      select: { id: true },
    });
    if (!order) return res.status(404).json({ error: 'Pedido no encontrado' });

    const messages = await prisma.deliveryMessage.findMany({
      where: { orderId: req.params.id },
      orderBy: { createdAt: 'asc' }
    });
    res.json(messages);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/:id/messages', authenticate, requireTenantAccess, validateBody(messageSchema), async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    if (!restaurantId) {
      return res.status(400).json({ error: 'Restaurante no identificado' });
    }

    const order = await prisma.order.findFirst({
      where: { id: req.params.id, restaurantId },
      select: { id: true },
    });
    if (!order) return res.status(404).json({ error: 'Pedido no encontrado' });

    const { message, fromDriver } = req.body;

    const msg = await prisma.deliveryMessage.create({
      data: { orderId: req.params.id, message: message.trim(), fromDriver: fromDriver || false }
    });
    res.json(msg);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// `roundId` opcional del body de claim/release-kitchen-print (ronda web, ver
// order:web-round): null si no viene, false si no es una ronda de este pedido.
async function kitchenPrintRoundId(req, orderId) {
  const roundId = req.body?.roundId;
  if (roundId == null || roundId === '') return null;
  if (typeof roundId !== 'string' || roundId.length > 200) return false;
  const round = await prisma.orderRound.findFirst({ where: { id: roundId, orderId }, select: { id: true } });
  return round ? round.id : false;
}

// Reclamo "imprime-una-vez" de la comanda de cocina de un pedido web. Lo llama
// el TPV ANTES de auto-imprimir: solo la primera tablet que reclama imprime; las
// demás reciben { claimed: false } y NO imprimen (evita comandas duplicadas
// cuando hay varias pantallas de caja abiertas). El cliente es fail-open: si
// esta llamada falla por red, imprime igual (mejor un posible doble que una
// comanda perdida). Sin rol específico: cualquier sesión válida del tenant puede
// coordinar la impresión; el pedido se valida que pertenezca al restaurante.
router.post('/:id/claim-kitchen-print', authenticate, requireTenantAccess, async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const order = await prisma.order.findFirst({
      where: { id: req.params.id, restaurantId },
      select: { id: true, awaitingTableConfirmation: true },
    });
    if (!order) return res.status(404).json({ error: 'Pedido no encontrado' });
    // Pedido de mesa por confirmar: aún no va a cocina, ninguna tablet lo imprime.
    if (order.awaitingTableConfirmation) return res.json({ claimed: false, reason: 'TABLE_CONFIRMATION_PENDING' });
    // Ronda web sumada a una cuenta (order:web-round): cada ronda tiene su propio
    // reclamo, no el del pedido (que ya se imprimió al abrirse).
    const roundId = await kitchenPrintRoundId(req, order.id);
    if (roundId === false) return res.status(404).json({ error: 'Ronda no encontrada' });
    const claimed = await claimKitchenPrint(`${restaurantId}:${order.id}${roundId ? `:${roundId}` : ''}`);
    res.json({ claimed });
  } catch (e) {
    console.error('claim-kitchen-print error:', e?.message || e);
    // Fail-open: ante error, deja imprimir (no perder la comanda por este guard).
    res.json({ claimed: true });
  }
});

// Si la tablet ganó el reclamo pero la impresora falló, libera el pedido para
// que el siguiente reintento (o la otra caja) pueda mandar la comanda.
router.post('/:id/release-kitchen-print', authenticate, requireTenantAccess, async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const order = await prisma.order.findFirst({
      where: { id: req.params.id, restaurantId },
      select: { id: true },
    });
    if (!order) return res.status(404).json({ error: 'Pedido no encontrado' });
    const roundId = await kitchenPrintRoundId(req, order.id);
    if (roundId === false) return res.status(404).json({ error: 'Ronda no encontrada' });
    await releaseKitchenPrint(`${restaurantId}:${order.id}${roundId ? `:${roundId}` : ''}`);
    res.json({ released: true });
  } catch (e) {
    console.error('release-kitchen-print error:', e?.message || e);
    res.status(500).json({ error: 'No se pudo liberar la impresión' });
  }
});

module.exports = router;
// Exportar discountInventory para tests E2E sin levantar el servidor HTTP.
module.exports.discountInventory = discountInventory;
module.exports.restoreInventoryForCancelledOrder = restoreInventoryForCancelledOrder;
module.exports.resolveRecipeFlatItems = resolveRecipeFlatItems;
module.exports.openShiftIdForCobro = openShiftIdForCobro;
// Pedidos QR de la tienda que se suman a la cuenta de su mesa (store.routes).
module.exports.appendWebRoundToTab = appendWebRoundToTab;
