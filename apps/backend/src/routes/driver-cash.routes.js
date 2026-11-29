const express = require('express');
const { prisma } = require('@mrtpvrest/database');
const { authenticate, requireAdmin, requireTenantAccess, requireRole, hasValidOverride } = require('../middleware/auth.middleware');
const { localDayRange } = require('../utils/dayRange');
const { cashTransaction, cutDriverCash } = require('../lib/driver-cash-settlement');
const { digitalPaymentEntries, verifyOrderPayment, requiredReason, controlError } = require('../lib/cash-control');
const {
  getRestaurantMercadoPagoConfig,
  fetchMercadoPagoMovements,
  extractUsedMpIdsFromOrders,
  matchMercadoPagoMovements,
} = require('../lib/mercadopago-reconciliation');
const { consumePaidOrder } = require('../services/order-inventory.service');
const audit = require('../lib/audit-logger');
const multer = require('multer');
const cloudinary = require('cloudinary').v2;
const router = express.Router();

// ── GET /api/driver-cash/mercadopago/movements ──────────────────────────────
// Consulta en tiempo real los cobros recibidos en la cuenta de Mercado Pago
// conectada del restaurante (Transferencias SPEI a CLABE, cobros con Terminal
// Point y pagos en línea) y sugiere coincidencias automáticas contra pedidos
// TRANSFER / CARD pendientes de verificar.
router.get('/mercadopago/movements', authenticate, requireTenantAccess, requireDriverCashManager, async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    const { accessToken, mode, config } = await getRestaurantMercadoPagoConfig(prisma, restaurantId);
    const movements = await fetchMercadoPagoMovements(accessToken, {
      limit: Number(req.query.limit) || 40,
    });

    const driverId = req.query.driverId ? String(req.query.driverId) : null;
    const shiftId = req.query.shiftId ? String(req.query.shiftId) : null;
    const since72h = new Date(Date.now() - 72 * 60 * 60 * 1000);

    // Leemos todos los pedidos recientes del restaurante para saber qué IDs de
    // Mercado Pago ya se usaron en cualquier verificación previa.
    const recentOrders = await prisma.order.findMany({
      where: {
        restaurantId,
        createdAt: { gte: since72h },
        status: { not: 'CANCELLED' },
      },
      select: {
        id: true,
        orderNumber: true,
        customerName: true,
        ticketName: true,
        total: true,
        status: true,
        paymentMethod: true,
        paymentStatus: true,
        paymentProvider: true,
        paymentProviderId: true,
        deliveryDriverId: true,
        shiftId: true,
        paidAt: true,
        createdAt: true,
        transferVerified: true,
        transferVerificationReference: true,
        cardVerified: true,
        cardVerificationReference: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 400,
    });

    const usedMpIds = extractUsedMpIdsFromOrders(recentOrders);

    let candidateOrders = recentOrders.filter((o) =>
      (['TRANSFER', 'SPEI', 'OXXO'].includes(o.paymentMethod) && !o.transferVerified) ||
      (['CARD', 'CARD_PRESENT'].includes(o.paymentMethod) && !o.cardVerified)
    );
    if (driverId) {
      candidateOrders = candidateOrders.filter((o) => o.deliveryDriverId === driverId);
    }
    if (shiftId) {
      candidateOrders = candidateOrders.filter((o) => o.shiftId === shiftId);
    }

    const { movements: enriched, matches } = matchMercadoPagoMovements({
      movements,
      candidateOrders,
      usedMpIds,
    });

    res.json({
      account: {
        collectorId: config.collectorId || null,
        accountName: config.accountName || null,
        accountEmail: config.accountEmail || null,
        mode,
      },
      movements: enriched,
      matches,
      count: enriched.length,
      matchedCount: matches.length,
    });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, code: e.code });
  }
});

// ── POST /api/driver-cash/mercadopago/auto-verify ───────────────────────────
// Cruza y verifica automáticamente los pedidos TRANSFER y CARD sin verificar
// contra los cobros aprobados en la cuenta de Mercado Pago del restaurante.
router.post('/mercadopago/auto-verify', authenticate, requireTenantAccess, requireDriverCashManager, async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    const { accessToken } = await getRestaurantMercadoPagoConfig(prisma, restaurantId);
    const movements = await fetchMercadoPagoMovements(accessToken, {
      limit: Number(req.body?.limit) || 50,
    });

    const driverId = req.body?.driverId ? String(req.body.driverId) : null;
    const shiftId = req.body?.shiftId ? String(req.body.shiftId) : null;
    const filterOrderIds = Array.isArray(req.body?.orderIds) && req.body.orderIds.length
      ? new Set(req.body.orderIds.map(String))
      : null;
    const since72h = new Date(Date.now() - 72 * 60 * 60 * 1000);

    const recentOrders = await prisma.order.findMany({
      where: {
        restaurantId,
        createdAt: { gte: since72h },
        status: { not: 'CANCELLED' },
      },
      include: { payments: true },
      orderBy: { createdAt: 'desc' },
      take: 400,
    });

    const usedMpIds = extractUsedMpIdsFromOrders(recentOrders);

    let candidateOrders = recentOrders.filter((o) =>
      (['TRANSFER', 'SPEI', 'OXXO'].includes(o.paymentMethod) && !o.transferVerified) ||
      (['CARD', 'CARD_PRESENT'].includes(o.paymentMethod) && !o.cardVerified)
    );
    if (driverId) {
      candidateOrders = candidateOrders.filter((o) => o.deliveryDriverId === driverId);
    }
    if (shiftId) {
      candidateOrders = candidateOrders.filter((o) => o.shiftId === shiftId);
    }
    if (filterOrderIds) {
      candidateOrders = candidateOrders.filter((o) => filterOrderIds.has(o.id));
    }

    const { matches } = matchMercadoPagoMovements({
      movements,
      candidateOrders,
      usedMpIds,
    });

    const verifiedOrders = [];
    for (const match of matches) {
      try {
        const updated = await cashTransaction(prisma, async (tx) => {
          let order = await tx.order.findFirst({
            where: { id: match.orderId, restaurantId },
            include: { payments: true },
          });
          if (!order) return null;

          // Si era una transferencia pendiente de confirmar cobro (paymentStatus != PAID),
          // al existir el SPEI aprobado en Mercado Pago la marcamos pagada primero.
          if (order.paymentStatus !== 'PAID') {
            const openShift = await tx.cashShift.findFirst({
              where: { locationId: order.locationId, isOpen: true },
              orderBy: { openedAt: 'desc' },
              select: { id: true },
            });
            const paidAt = match.movement.dateApproved ? new Date(match.movement.dateApproved) : new Date();
            await tx.order.update({
              where: { id: order.id },
              data: {
                paymentStatus: 'PAID',
                paidAt,
                cashCollected: false,
                ...(openShift ? { shiftId: openShift.id } : {}),
              },
            });
            // El SPEI ya está aprobado en Mercado Pago: es un pago externo
            // confirmado, así que NO debe bloquearse por el gate de stock
            // (blockOnInsufficientStock). Sin este flag, con el gate activo y
            // stock corto, consumePaidOrder lanzaría, el catch de abajo se lo
            // tragaría con un console.warn y el cobro quedaría sin conciliar en
            // silencio. Mismo criterio que /orders/:id/mercadopago-sync.
            await consumePaidOrder(tx, order.id, restaurantId, { confirmedExternalPayment: true });
            order = await tx.order.findFirst({
              where: { id: match.orderId, restaurantId },
              include: { payments: true },
            });
          }

          return verifyOrderPayment(
            tx,
            order,
            {
              method: match.method,
              verified: true,
              reference: match.movement.referenceText,
            },
            req,
          );
        });
        if (updated) {
          verifiedOrders.push({
            orderId: match.orderId,
            orderNumber: match.orderNumber,
            method: match.method,
            amount: match.orderTotal,
            mpPaymentId: match.movement.id,
            mpAmount: match.movement.amount,
            reference: match.movement.referenceText,
          });
        }
      } catch (innerErr) {
        console.warn('[mp:auto-verify] skip order', match.orderNumber, innerErr.message);
      }
    }

    res.json({
      verifiedCount: verifiedOrders.length,
      verifiedOrders,
    });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, code: e.code });
  }
});

router.get('/payments', authenticate, requireTenantAccess, requireDriverCashManager, async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    const where = { restaurantId, paymentStatus: 'PAID', status: { not: 'CANCELLED' },
      paymentMethod: { in: ['TRANSFER', 'SPEI', 'OXXO', 'CARD', 'CARD_PRESENT', 'MIXED'] },
      ...(req.locationId ? { locationId: req.locationId } : {}) };
    if (req.query.shiftId) {
      const shift = await prisma.cashShift.findFirst({
        where: { id: String(req.query.shiftId), location: { restaurantId }, ...(req.locationId ? { locationId: req.locationId } : {}) },
      });
      if (!shift) return res.status(404).json({ error: 'Turno no encontrado.' });
      where.locationId = shift.locationId;
      where.paidAt = { gte: shift.openedAt, lte: shift.closedAt || new Date() };
    }
    const orders = await prisma.order.findMany({ where,
      include: { payments: { select: { method: true, amount: true, status: true } } },
      orderBy: { paidAt: 'desc' }, take: 500,
    });
    const entries = orders.flatMap(digitalPaymentEntries);
    const items = req.query.pending === 'true' ? entries.filter((p) => !p.verified) : entries;
    res.json({ items, count: items.length, pendingCount: entries.filter((p) => !p.verified).length,
      pendingTotal: entries.filter((p) => !p.verified).reduce((n, p) => n + p.amount, 0), limited: orders.length === 500 });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

router.patch('/payments/:orderId/verify', authenticate, requireTenantAccess, requireDriverCashManager, async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    const updated = await cashTransaction(prisma, async (tx) => {
      const order = await tx.order.findFirst({
        where: { id: req.params.orderId, restaurantId, ...(req.locationId ? { locationId: req.locationId } : {}) },
        include: { payments: true },
      });
      if (!order) throw controlError('Pedido no encontrado.', 'ORDER_NOT_FOUND', 404);
      return verifyOrderPayment(tx, order, req.body || {}, req);
    });
    res.json({ id: updated.id, transferVerified: updated.transferVerified, cardVerified: updated.cardVerified });
  } catch (e) { res.status(e.status || 500).json({ error: e.message, code: e.code }); }
});

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) cb(null, true);
    else cb(new Error('Tipo de imagen no permitido'));
  },
});

function isStaff(user) {
  // Roles supervisores + cualquier empleado con el permiso granular
  // `manage_driver_cash` (típicamente un cajero al que el admin le delega
  // recibir el efectivo del repartidor — todo se consolida en una sola caja).
  return ['ADMIN', 'MANAGER', 'OWNER', 'SUPER_ADMIN'].includes(user?.role)
    || user?.canManageDriverCash === true;
}

// Gate de la caja del repartidor: recibir/cerrar el corte y ver los resúmenes
// de efectivo. Concede a los roles supervisores y, además, al empleado con el
// permiso `manage_driver_cash` (vía isStaff). Reemplaza a requireRole en las
// rutas operativas para que el flag granular surta efecto sin abrir el módulo
// a todo cajero por rol.
function requireDriverCashManager(req, res, next) {
  if (isStaff(req.user)) return next();
  return res.status(403).json({
    error: 'No tienes autorización para la caja del repartidor',
    code: 'PERMISSION_REQUIRED',
    requiredPermission: 'manage_driver_cash',
  });
}

async function assertDriverAccess(req, res) {
  const driverId = req.params.driverId;
  if (!driverId) {
    res.status(400).json({ error: 'driverId requerido' });
    return null;
  }
  if (req.user?.id !== driverId && !isStaff(req.user)) {
    res.status(403).json({ error: 'No autorizado para este repartidor' });
    return null;
  }
  const restaurantId = req.restaurantId || req.user?.restaurantId;
  const driver = await prisma.employee.findFirst({
    where: {
      id: driverId,
      role: 'DELIVERY',
      isActive: true,
      ...(req.user?.role !== 'SUPER_ADMIN' && restaurantId ? { location: { restaurantId } } : {}),
    },
    select: { id: true, name: true, locationId: true },
  });
  if (!driver) {
    res.status(404).json({ error: 'Repartidor no encontrado' });
    return null;
  }
  return driver;
}

async function uploadPhoto(buffer, folder) {
  return new Promise((resolve, reject) => {
    cloudinary.uploader.upload_stream({ folder }, (err, result) => {
      if (err) reject(err);
      else resolve(result.secure_url);
    }).end(buffer);
  });
}

router.get('/:driverId/movements', authenticate, requireTenantAccess, async (req, res) => {
  try {
    const driver = await assertDriverAccess(req, res);
    if (!driver) return;
    const { date } = req.query;
    // Por defecto mostramos lo PENDIENTE DE CORTE (movimientos no aprobados =
    // desde el último corte), NO "hoy". Los turnos cruzan la medianoche y el
    // corte se hace de madrugada; filtrar por día natural escondía las entregas
    // de antes de las 00:00 y descuadraba la caja por debajo. Si llega ?date= se
    // respeta la vista histórica por día natural de México.
    let where;
    if (date) {
      const { from, to } = localDayRange(date);
      where = { driverId: driver.id, createdAt: { gte: from, lte: to } };
    } else {
      where = { driverId: driver.id, approved: false };
    }
    const movements = await prisma.driverCashMovement.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });
    const float = movements.filter(m => m.type === 'FLOAT').reduce((s, m) => s + m.amount, 0);
    const income = movements.filter(m => m.type === 'INCOME').reduce((s, m) => s + m.amount, 0);
    const expense = movements.filter(m => m.type === 'EXPENSE').reduce((s, m) => s + m.amount, 0);
    const returned = movements.filter(m => m.type === 'RETURN').reduce((s, m) => s + m.amount, 0);
    res.json({ movements, summary: { float, income, expense, returned, balance: float + income - expense - returned } });
  } catch (e) { console.error(req.method, req.originalUrl, e); res.status(500).json({ error: 'Error interno' }); }
});

// ── Pedidos del día asignados al repartidor ──────────────────────────────
// Lista pedido-por-pedido (folio, cliente, método de pago, total) leyendo
// directamente de orders por deliveryDriverId + fecha. Complementa el resumen
// de DriverCashMovement: aquí ves la venta real entregada aunque el cobro no
// se haya registrado como movimiento. Mismo control de acceso que movimientos.
router.get('/:driverId/orders', authenticate, requireTenantAccess, async (req, res) => {
  try {
    const driver = await assertDriverAccess(req, res);
    if (!driver) return;
    const { date } = req.query;
    const restaurantId = req.restaurantId || req.user?.restaurantId;

    // Ventana de pedidos:
    //  - Con ?date: día natural en hora de México (vista histórica).
    //  - Sin ?date: PENDIENTE DE CORTE — pedidos desde el último corte del
    //    repartidor (no por día natural: los turnos cruzan medianoche y el
    //    corte se hace de madrugada). Así "pedidos" cuadra con los movimientos
    //    (approved=false) y no se vacía después de las 00:00. Si nunca hubo
    //    corte, tope de seguridad de 7 días para no traer todo el histórico.
    let createdAtRange;
    if (date) {
      const { from, to } = localDayRange(date);
      createdAtRange = { gte: from, lte: to };
    } else {
      const lastCut = await prisma.driverCashCut.findFirst({
        where: { driverId: driver.id },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      });
      const floor = lastCut?.createdAt || new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      createdAtRange = { gt: floor };
    }

    const orders = await prisma.order.findMany({
      where: {
        deliveryDriverId: driver.id,
        createdAt: createdAtRange,
        ...(req.user?.role !== 'SUPER_ADMIN' && restaurantId ? { restaurantId } : {}),
      },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true, orderNumber: true, status: true,
        paymentMethod: true, paymentStatus: true,
        total: true, deliveryFee: true, tip: true, cashCollected: true,
        transferVerified: true, transferVerifiedAt: true,
        customerName: true, ticketName: true, customerPhone: true,
        deliveryAddress: true, createdAt: true,
        items: {
          select: {
            name: true, quantity: true, price: true, subtotal: true, notes: true,
            menuItem: { select: { categoryId: true } },
          },
        },
      },
    });

    // Desglose por método de pago para el cuadre (efectivo es lo que el
    // repartidor debe entregar en caja).
    const byMethod = orders.reduce((acc, o) => {
      const k = o.paymentMethod || 'OTHER';
      acc[k] = (acc[k] || 0) + (o.total || 0);
      return acc;
    }, {});

    // Transferencias del turno aún SIN verificar contra el banco. Es lo que el
    // admin tiene que palomear en la lista de pedidos del repartidor.
    const unverifiedTransfers = orders.filter(
      (o) => o.paymentMethod === 'TRANSFER' && !o.transferVerified,
    );

    // Desglose de ENVÍOS por variante/zona del turno (Lluvia, Noche, local, zona
    // extendida…). La variante elegida NO está en el nombre del renglón: vive en
    // la línea "Variantes: …" de las notas (que pueden ser multilínea). Se
    // detectan los renglones de envío por categoría (misma lógica que el reporte)
    // y se agrupa por esa línea, así los montos cuadran con el total de envíos sin
    // doble conteo. Los renglones de envío sin variante caen en "(sin variante)".
    const shippingCatIds = await getShippingCategoryIds(restaurantId);
    const shipMap = new Map(); // label -> { variant, count, amount }
    let shippingTotal = 0;
    for (const o of orders) {
      for (const it of (o.items || [])) {
        if (!it.menuItem || !shippingCatIds.has(it.menuItem.categoryId)) continue;
        const amt = (typeof it.subtotal === 'number' && it.subtotal > 0)
          ? it.subtotal
          : (it.price || 0) * (it.quantity || 0);
        shippingTotal += amt;
        const label = parseShippingVariant(it.notes) || '(sin variante)';
        const cur = shipMap.get(label) || { variant: label, count: 0, amount: 0 };
        cur.count += it.quantity || 1;
        cur.amount += amt;
        shipMap.set(label, cur);
      }
    }
    const shippingByVariant = [...shipMap.values()].sort((a, b) => b.amount - a.amount);

    res.json({
      // items solo se usa server-side para el desglose; no se devuelve al cliente.
      orders: orders.map(({ items: _items, ...o }) => ({ ...o, customer: o.customerName || o.ticketName || null })),
      summary: {
        count: orders.length,
        total: orders.reduce((s, o) => s + (o.total || 0), 0),
        deliveryFees: orders.reduce((s, o) => s + (o.deliveryFee || 0), 0),
        tips: orders.reduce((s, o) => s + (o.tip || 0), 0),
        byMethod,
        unverifiedTransferCount: unverifiedTransfers.length,
        unverifiedTransferTotal: unverifiedTransfers.reduce((s, o) => s + (o.total || 0), 0),
        shippingTotal,
        shippingByVariant,
      },
    });
  } catch (e) { console.error(req.method, req.originalUrl, e); res.status(500).json({ error: 'Error interno' }); }
});

// Compatibilidad: ambas vistas de transferencias usan el mismo verificador.
async function verifyTransferForRequest(req, res, driverId = null) {
  const restaurantId = req.restaurantId || req.user?.restaurantId;
  const updated = await cashTransaction(prisma, async (tx) => {
    const order = await tx.order.findFirst({
      where: { id: req.params.orderId, restaurantId, ...(driverId ? { deliveryDriverId: driverId } : {}) },
      include: { payments: true },
    });
    if (!order) throw controlError('Pedido no encontrado.', 'ORDER_NOT_FOUND', 404);
    return verifyOrderPayment(tx, order, { ...req.body, method: 'TRANSFER' }, req);
  });
  res.json(updated);
}

router.patch('/:driverId/orders/:orderId/verify-transfer', authenticate, requireTenantAccess, requireDriverCashManager, async (req, res) => {
  try {
    const driver = await assertDriverAccess(req, res);
    if (!driver) return;
    await verifyTransferForRequest(req, res, driver.id);
  } catch (e) { res.status(e.status || 500).json({ error: e.message, code: e.code }); }
});

// ── GET /api/driver-cash/transfers/pending ───────────────────────────────
// Conciliación SPEI: TODAS las transferencias PAID del restaurante aún sin
// verificar contra el banco (consolidado, no repartidor por repartidor).
// Incluye pedidos web (sin repartidor). Excluye las TRANSFER pendientes de
// cobro (paymentStatus != PAID) — esas no se concilian hasta confirmarse.
router.get('/transfers/pending', authenticate, requireTenantAccess, requireDriverCashManager, async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    const orders = await prisma.order.findMany({
      where: {
        paymentMethod: 'TRANSFER',
        paymentStatus: 'PAID',
        transferVerified: false,
        ...(req.user?.role !== 'SUPER_ADMIN' && restaurantId ? { restaurantId } : {}),
      },
      select: {
        id: true, orderNumber: true, total: true, customerName: true,
        deliveryDriverId: true, paidAt: true, createdAt: true,
      },
      orderBy: { paidAt: 'asc' }, // las más viejas primero (alertan arriba)
      take: 300,
    });

    // Order no tiene relación nombrada al repartidor; resolvemos nombres aparte.
    const driverIds = [...new Set(orders.map((o) => o.deliveryDriverId).filter(Boolean))];
    const drivers = driverIds.length
      ? await prisma.employee.findMany({ where: { id: { in: driverIds } }, select: { id: true, name: true } })
      : [];
    const driverName = Object.fromEntries(drivers.map((d) => [d.id, d.name]));

    const now = Date.now();
    const items = orders.map((o) => {
      const ref = o.paidAt || o.createdAt;
      const ageDays = ref ? Math.floor((now - new Date(ref).getTime()) / 86400000) : 0;
      return {
        id: o.id, orderNumber: o.orderNumber, total: o.total,
        customerName: o.customerName,
        driverName: o.deliveryDriverId ? (driverName[o.deliveryDriverId] || null) : null,
        paidAt: o.paidAt, createdAt: o.createdAt, ageDays,
      };
    });
    const total = items.reduce((s, i) => s + (Number(i.total) || 0), 0);
    const oldestDays = items.reduce((m, i) => Math.max(m, i.ageDays), 0);
    res.json({ items, count: items.length, total, oldestDays });
  } catch (e) { console.error(req.method, req.originalUrl, e); res.status(500).json({ error: 'Error interno' }); }
});

// ── PATCH /api/driver-cash/transfers/:orderId/verify ──────────────────────
// Verifica/desmarca una transferencia de CUALQUIER pedido del restaurante (con
// o sin repartidor — cubre tienda online). Body {verified} default true. Deja
// auditoría (quién/cuándo). No mueve caja.
router.patch('/transfers/:orderId/verify', authenticate, requireTenantAccess, requireDriverCashManager, async (req, res) => {
  try { await verifyTransferForRequest(req, res); }
  catch (e) { res.status(e.status || 500).json({ error: e.message, code: e.code }); }
});

// ── Asignar fondo de cambio (caja chica) — manager de caja del repartidor ──
// El repartidor no puede asignarse fondo a sí mismo: se registra como un
// movimiento FLOAT que suma al efectivo en mano sin contar como "cobrado".
// Gate alineado con el resto de la caja del repartidor (requireDriverCashManager,
// no requireAdmin): quien asigna el fondo desde el cajón es el cajero al que el
// admin le delegó `manage_driver_cash` — el modal "Asignar fondo" del TPV vive en
// caja y el front ya lo muestra con ese permiso. Con requireAdmin el cajero
// recibía 403 aunque tuviera el permiso (el endpoint quedó fuera del modelo).
router.post('/:driverId/float', authenticate, requireTenantAccess, requireDriverCashManager, async (req, res) => {
  try {
    const driver = await assertDriverAccess(req, res);
    if (!driver) return;
    const { amount, description, source = 'CAJA', purpose = 'CAMBIO' } = req.body;
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0 || numericAmount > 50000) {
      return res.status(400).json({ error: 'amount invalido' });
    }
    if (!['CAJA', 'EXTERNO'].includes(source) || !['CAMBIO', 'COMPRAS'].includes(purpose)) {
      return res.status(400).json({ error: 'Selecciona un origen y un destino válidos para el fondo.' });
    }
    // Física del cajón según el ORIGEN del fondo (regla del dueño, 2026-07-04):
    //
    //  - 'CAJA' (default): el efectivo SALE físicamente del cajón y REGRESA en
    //    el corte del repartidor → neto cero para el cierre. NO crea ShiftCashIn:
    //    es un movimiento "simulado" que solo vive en la caja del repartidor
    //    (su corte se lo cobra: balance = cobrado − gastos + fondo). Sumarlo al
    //    turno sin registrar la salida inflaría el esperado → FALTANTE fantasma.
    //    Los gastos pagados con ese fondo sí restan (ShiftExpense) y cuadran:
    //    el repartidor devuelve fondo − gastos.
    //
    //  - 'EXTERNO': dinero que ENTRA de fuera (p.ej. la cartera del dueño). El
    //    repartidor lo devuelve al liquidar, así que el cierre DEBE esperarlo →
    //    SÍ crea ShiftCashIn. Sin él, ese efectivo entra al cajón sin estar en
    //    el esperado → SOBRANTE fantasma (caso real 2026-07-03: fondo de $400
    //    de la cartera del dueño → sobrante de +$395.35 en el cierre).
    const fromShift = source !== 'EXTERNO';
    const movement = await cashTransaction(prisma, async (tx) => {
      const openShift = await tx.cashShift.findFirst({
        where: { locationId: driver.locationId, isOpen: true },
        orderBy: { openedAt: 'desc' },
        select: { id: true },
      });
      if (!openShift) throw Object.assign(new Error('Abre un turno de caja antes de asignar fondos.'), { status: 409 });
      const mov = await tx.driverCashMovement.create({
        data: {
          driverId: driver.id,
          type: 'FLOAT',
          category: purpose,
          amount: numericAmount,
          description: `${purpose === 'COMPRAS' ? 'Compras' : 'Cambio'} · ${fromShift ? 'Desde caja' : 'Aportación externa'}${typeof description === 'string' && description.trim() ? `: ${description.trim().slice(0, 300)}` : ''}`,
          shiftId: openShift.id, fundSource: source, createdById: req.user.id,
        },
      });
      if (!fromShift) {
        await tx.shiftCashIn.create({
          data: {
            shiftId: openShift.id,
            description: `Fondo repartidor ${driver.name}${description ? `: ${description}` : ''}`,
            amount: numericAmount,
            category: 'FONDO_REPARTIDOR',
          },
        });
        await tx.cashShift.update({
          where: { id: openShift.id },
          data: { totalCashIn: { increment: numericAmount } },
        });
      }
      await audit.record(req, audit.AUDIT_EVENTS.DRIVER_FUND_ASSIGN, {
        resource: `driverCashMovement:${mov.id}`,
        after: { driverId: driver.id, shiftId: openShift.id, amount: numericAmount, source, purpose },
      }, tx);
      return mov;
    });
    const io = req.app.get('io');
    if (io) io.to(`driver:${driver.id}`).emit('cashUpdated', { driverId: driver.id });
    res.json(movement);
  } catch (e) { console.error(req.method, req.originalUrl, e); res.status(e.status || 500).json({ error: e.status ? e.message : 'Error interno' }); }
});

router.post('/:driverId/movements', authenticate, requireTenantAccess, upload.single('photo'), async (req, res) => {
  try {
    const driver = await assertDriverAccess(req, res);
    if (!driver) return;
    const { type, amount, description, orderId, supplierId, dueDate, pending } = req.body;
    const category = ({ GASOLINE: 'GASOLINA', OTHER: 'OTROS', EMERGENCY_PURCHASE: 'COMPRAS' })[req.body.category] || req.body.category;
    const numericAmount = Number(amount);
    if (!['INCOME', 'EXPENSE', 'RETURN'].includes(type)) return res.status(400).json({ error: 'type invalido' });
    if (type === 'INCOME' && category !== 'DELIVERY') {
      return res.status(409).json({
        error: 'Para entregar dinero al repartidor usa Asignar fondos y selecciona su origen.',
        code: 'USE_ASSIGN_FUNDS',
      });
    }
    if (!Number.isFinite(numericAmount) || numericAmount <= 0 || numericAmount > 50000) {
      return res.status(400).json({ error: 'amount invalido' });
    }
    if (type === 'EXPENSE' && numericAmount > 5000 && !isStaff(req.user) && !hasValidOverride(req, 'manage_driver_cash')) {
      return res.status(402).json({ error: 'Este gasto requiere autorización del responsable de caja.', code: 'ADMIN_AUTH_REQUIRED', requiredPermission: 'manage_driver_cash', limit: 5000 });
    }

    // Idempotencia: evita que un doble-tap o reintento de red cree movimientos
    // duplicados. Si ya existe un movimiento idéntico en los últimos 30s, lo
    // devolvemos en vez de crear otro.
    const dedupeFrom = new Date(Date.now() - 30 * 1000);
    const duplicate = await prisma.driverCashMovement.findFirst({
      where: {
        driverId: driver.id,
        type, category, amount: numericAmount,
        // Incluir la descripción evita bloquear dos compras distintas del mismo
        // monto (p.ej. "Cilantro" $50 y "Limón" $50) hechas en menos de 30s.
        description: description || null,
        orderId: orderId || null,
        createdAt: { gte: dedupeFrom },
      },
    });
    if (duplicate) return res.json(duplicate);

    if (orderId) {
      const order = await prisma.order.findFirst({
        where: {
          id: orderId,
          deliveryDriverId: driver.id,
          ...(req.user?.role !== 'SUPER_ADMIN' ? { restaurantId: req.restaurantId || req.user?.restaurantId } : {}),
        },
        select: { id: true },
      });
      if (!order) return res.status(404).json({ error: 'Orden no encontrada para este repartidor' });
    }

    const photoUrl = req.file ? await uploadPhoto(req.file.buffer, 'driver-cash') : null;

    // ── Gasto PENDIENTE de pago (cuenta por pagar) ──
    // Cuando el repartidor compra a crédito (p.ej. "pago pendiente con Pepe"),
    // NO salió efectivo: no debe bajar su balance ni el efectivo esperado de la
    // caja. En lugar de un DriverCashMovement EXPENSE (que restaría su corte Y
    // espejearía a ShiftExpense), lo registramos como deuda del restaurante
    // (OperatingExpense PENDING) para liquidarse luego vía /api/payables. Así su
    // corte queda intacto y la deuda no se pierde.
    if (type === 'EXPENSE' && (pending === true || pending === 'true')) {
      const restaurantId = req.restaurantId || req.user?.restaurantId;
      const locationId = driver.locationId || req.locationId || req.user?.locationId;
      if (!locationId) return res.status(400).json({ error: 'locationId requerido para registrar la deuda' });

      // Tope: una deuda grande creada por el propio repartidor requiere
      // autorización de admin (mismo espíritu que CASHIER_LIMIT en /api/expenses).
      // El staff (admin/manager o manage_driver_cash) no tiene tope.
      const DRIVER_PAYABLE_LIMIT = 5000;
      if (numericAmount > DRIVER_PAYABLE_LIMIT && !isStaff(req.user) && !hasValidOverride(req, 'manage_driver_cash')) {
        return res.status(402).json({
          error: `La deuda excede el límite del repartidor ($${DRIVER_PAYABLE_LIMIT}). Se requiere autorización de admin.`,
          code: 'ADMIN_AUTH_REQUIRED',
          limit: DRIVER_PAYABLE_LIMIT,
        });
      }

      if (supplierId) {
        const sup = await prisma.supplier.findFirst({
          where: { id: supplierId, restaurantId },
          select: { id: true },
        });
        if (!sup) return res.status(400).json({ error: 'Proveedor no pertenece a este restaurant' });
      }

      const concept = (description && description.trim()) || `Gasto pendiente · ${driver.name}`;
      // Idempotencia: esta rama NO crea DriverCashMovement, así que el dedup de
      // arriba (que consulta esa tabla) no la cubre. Dedup propio contra
      // OperatingExpense recientes para que un doble-tap o replay offline no
      // duplique la deuda (se pagaría dos veces vía /api/payables).
      const since = new Date(Date.now() - 30 * 1000);
      const dup = await prisma.operatingExpense.findFirst({
        where: {
          restaurantId, locationId, concept,
          amount: numericAmount,
          settlementStatus: 'PENDING',
          supplierId: supplierId || null,
          createdAt: { gte: since },
        },
      });
      if (dup) return res.json({ pending: true, payable: dup, deduped: true });

      const payable = await prisma.operatingExpense.create({
        data: {
          restaurantId,
          locationId,
          concept,
          amount: numericAmount,
          paymentMethod: 'CASH_DRAWER', // método previsto al liquidar
          settlementStatus: 'PENDING',
          supplierId: supplierId || null,
          dueDate: dueDate ? new Date(dueDate) : null,
          photoUrl,
          notes: `Repartidor ${driver.name}`,
        },
      });
      return res.json({ pending: true, payable });
    }

    // Reflejo en el corte de la CAJA PRINCIPAL según el tipo de movimiento.
    // Regla de oro (modelo de una sola caja, sin doble gasto ni doble ingreso):
    //
    //  - GASTO del repartidor → ShiftExpense (resta del efectivo esperado): ese
    //    gasto se cubre con efectivo de la caja (fondo entregado o efectivo de
    //    entregas que el cierre espera de vuelta), así que debe restar.
    //
    //  - Fondos de cambio/compras se asignan SOLO por /float, con su origen.
    //    Un fondo desde caja no crea ingreso nuevo; uno externo sí lo crea.
    //  - Cobro de entrega (INCOME category 'DELIVERY') → NO se refleja aquí: ya
    //    está contado vía totalCash de la venta de la orden; reflejarlo sería
    //    DOBLE INGRESO. (Además esos llegan por POST /collect, no por aquí.)
    const mirrorsExpense = type === 'EXPENSE';
    let openShift = null;
    if (mirrorsExpense && driver.locationId) {
      openShift = await prisma.cashShift.findFirst({
        where: { locationId: driver.locationId, isOpen: true },
        orderBy: { openedAt: 'desc' },
        select: { id: true },
      });
    }

    const movement = await prisma.$transaction(async (tx) => {
      const mov = await tx.driverCashMovement.create({
        data: {
          driverId: driver.id,
          type,
          category,
          amount: numericAmount,
          description: description || null,
          photoUrl,
          orderId: orderId || null,
          shiftId: openShift?.id || null, createdById: req.user.id,
          receiptStatus: photoUrl ? 'ATTACHED' : 'PENDING',
        },
      });
      if (openShift && mirrorsExpense) {
        await tx.shiftExpense.create({
          data: {
            shiftId: openShift.id,
            description: `Repartidor ${driver.name}${description ? `: ${description}` : ''}`,
            amount: numericAmount,
            category: category || 'REPARTIDOR',
          },
        });
        await tx.cashShift.update({
          where: { id: openShift.id },
          data: { totalExpenses: { increment: numericAmount } },
        });
      }
      if (type === 'EXPENSE') await audit.record(req, audit.AUDIT_EVENTS.DRIVER_EXPENSE, {
        resource: `driverCashMovement:${mov.id}`,
        after: { driverId: driver.id, amount: numericAmount, category, shiftId: openShift?.id || null, hasReceipt: Boolean(photoUrl) },
      }, tx);
      return mov;
    });
    res.json(movement);
  } catch (e) { console.error(req.method, req.originalUrl, e); res.status(500).json({ error: 'Error interno' }); }
});

router.post('/:driverId/collect', authenticate, requireTenantAccess, async (req, res) => {
  try {
    const driver = await assertDriverAccess(req, res);
    if (!driver) return;
    const { orderId, amount, orderNumber } = req.body;
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0 || numericAmount > 50000) {
      return res.status(400).json({ error: 'amount invalido' });
    }
    if (orderId) {
      const order = await prisma.order.findFirst({
        where: {
          id: orderId,
          deliveryDriverId: driver.id,
          ...(req.user?.role !== 'SUPER_ADMIN' ? { restaurantId: req.restaurantId || req.user?.restaurantId } : {}),
        },
        select: { id: true },
      });
      if (!order) return res.status(404).json({ error: 'Orden no encontrada para este repartidor' });
      // Idempotencia por orden: un solo cobro de entrega por pedido.
      const existing = await prisma.driverCashMovement.findFirst({
        where: { driverId: driver.id, orderId, category: 'DELIVERY', type: 'INCOME' },
      });
      if (existing) return res.json(existing);
    } else {
      // Sin orderId: dedup por ventana de 30s para frenar reintentos.
      const dup = await prisma.driverCashMovement.findFirst({
        where: {
          driverId: driver.id, category: 'DELIVERY', type: 'INCOME',
          amount: numericAmount, orderId: null,
          createdAt: { gte: new Date(Date.now() - 30 * 1000) },
        },
      });
      if (dup) return res.json(dup);
    }
    const movement = await prisma.driverCashMovement.create({
      data: {
        driverId: driver.id,
        type: 'INCOME',
        category: 'DELIVERY',
        amount: numericAmount,
        description: 'Cobro entrega ' + (orderNumber || orderId || ''),
        orderId: orderId || null,
      },
    });
    res.json(movement);
  } catch (e) { console.error(req.method, req.originalUrl, e); res.status(500).json({ error: 'Error interno' }); }
});

// ── Solicitar cierre de turno ────────────────────────────────────────────
// El repartidor avisa al admin que quiere cerrar turno. No ejecuta el corte
// (eso sigue siendo requireAdmin); sólo crea una solicitud PENDING que el admin
// ve en /admin/caja-repartidores. Dedupe: una sola solicitud PENDING por driver.
router.post('/:driverId/shift-request', authenticate, requireTenantAccess, async (req, res) => {
  try {
    const driver = await assertDriverAccess(req, res);
    if (!driver) return;

    const restaurantId = req.restaurantId || req.user?.restaurantId;
    const emp = await prisma.employee.findUnique({
      where: { id: driver.id },
      select: { locationId: true },
    });

    // Balance PENDIENTE DE CORTE (mismo criterio que la pantalla de caja y que
    // el corte real): movimientos no aprobados desde el último corte. No por
    // día, para no esconder turnos que cruzan medianoche.
    const movements = await prisma.driverCashMovement.findMany({
      where: { driverId: driver.id, approved: false },
    });
    const float = movements.filter(m => m.type === 'FLOAT').reduce((s, m) => s + m.amount, 0);
    const income = movements.filter(m => m.type === 'INCOME').reduce((s, m) => s + m.amount, 0);
    const expense = movements.filter(m => m.type === 'EXPENSE').reduce((s, m) => s + m.amount, 0);
    const returned = movements.filter(m => m.type === 'RETURN').reduce((s, m) => s + m.amount, 0);
    const balance = float + income - expense - returned;

    const existing = await prisma.driverShiftRequest.findFirst({
      where: { driverId: driver.id, status: 'PENDING' },
    });
    const request = existing
      ? await prisma.driverShiftRequest.update({ where: { id: existing.id }, data: { balance } })
      : await prisma.driverShiftRequest.create({
          data: {
            restaurantId,
            locationId: emp?.locationId || null,
            driverId: driver.id,
            driverName: driver.name || 'Repartidor',
            balance,
          },
        });

    const io = req.app.get('io');
    if (io && restaurantId) {
      io.to(`restaurant:${restaurantId}:admins`).emit('driverShiftRequest', { request });
      io.to(`restaurant:${restaurantId}`).emit('driverShiftRequest', { request });
    }

    res.json(request);
  } catch (e) { console.error(req.method, req.originalUrl, e); res.status(500).json({ error: 'Error interno' }); }
});

// ── Solicitudes de cierre pendientes (admin) ─────────────────────────────
router.get('/shift-requests', authenticate, requireTenantAccess, requireDriverCashManager, async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    const requests = await prisma.driverShiftRequest.findMany({
      where: { status: 'PENDING', ...(restaurantId ? { restaurantId } : {}) },
      orderBy: { createdAt: 'asc' },
    });
    res.json(requests);
  } catch (e) { console.error(req.method, req.originalUrl, e); res.status(500).json({ error: 'Error interno' }); }
});

router.post('/:driverId/cut', authenticate, requireTenantAccess, requireDriverCashManager, async (req, res) => {
  try {
    const driver = await assertDriverAccess(req, res);
    if (!driver) return;
    const { notes, countedCash, differenceReason } = req.body;
    const cut = await cashTransaction(prisma, async (tx) => {
      const shift = await tx.cashShift.findFirst({
        where: { locationId: driver.locationId, isOpen: true },
        orderBy: { openedAt: 'desc' }, select: { id: true },
      });
      return cutDriverCash(tx, driver, {
        restaurantId: req.restaurantId || req.user?.restaurantId,
        shiftId: shift?.id, notes: notes || null,
        countedCash, differenceReason, auditContext: req,
      });
    });
    res.json(cut || { alreadyClosed: true, movements: 0, balance: 0 });
  } catch (e) { console.error(req.method, req.originalUrl, e); res.status(e.status || 500).json({ error: e.status ? e.message : 'Error interno', ...(e.code ? { code: e.code } : {}) }); }
});

router.post('/:driverId/movements/:movementId/receipt', authenticate, requireTenantAccess, upload.single('photo'), async (req, res) => {
  try {
    const driver = await assertDriverAccess(req, res);
    if (!driver) return;
    const existing = await prisma.driverCashMovement.findFirst({
      where: { id: req.params.movementId, driverId: driver.id, type: 'EXPENSE' },
    });
    if (!existing) return res.status(404).json({ error: 'Gasto no encontrado.' });
    if (!req.file && !isStaff(req.user)) return res.status(403).json({ error: 'Solo el responsable de caja puede autorizar una excepción de comprobante.' });
    const reason = req.file ? null : requiredReason(req.body.reason, 'Explica por qué se autoriza este gasto sin comprobante.');
    const photoUrl = req.file ? await uploadPhoto(req.file.buffer, 'driver-cash') : null;
    const movement = await cashTransaction(prisma, async (tx) => {
      const saved = await tx.driverCashMovement.update({
        where: { id: existing.id },
        data: photoUrl ? { photoUrl, receiptStatus: 'ATTACHED', receiptReason: null }
          : { receiptStatus: 'EXCEPTION', receiptReason: reason },
      });
      await audit.record(req, audit.AUDIT_EVENTS.DRIVER_RECEIPT, {
        resource: `driverCashMovement:${existing.id}`, reason,
        before: { receiptStatus: existing.receiptStatus },
        after: { receiptStatus: saved.receiptStatus, hasPhoto: Boolean(saved.photoUrl) },
      }, tx);
      return saved;
    });
    res.json(movement);
  } catch (e) { res.status(e.status || 500).json({ error: e.message, code: e.code }); }
});

router.get('/cuts', authenticate, requireTenantAccess, requireAdmin, async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    const drivers = await prisma.employee.findMany({
      where: {
        role: 'DELIVERY',
        ...(req.user?.role !== 'SUPER_ADMIN' && restaurantId ? { location: { restaurantId } } : {}),
      },
      select: { id: true },
    });
    const cuts = await prisma.driverCashCut.findMany({
      where: { driverId: { in: drivers.map(d => d.id) } },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    res.json(cuts);
  } catch (e) { console.error(req.method, req.originalUrl, e); res.status(500).json({ error: 'Error interno' }); }
});

router.get('/summary/today', authenticate, requireTenantAccess, requireDriverCashManager, async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    const drivers = await prisma.employee.findMany({
      where: {
        role: 'DELIVERY',
        isActive: true,
        ...(req.user?.role !== 'SUPER_ADMIN' && restaurantId ? { location: { restaurantId } } : {}),
      },
    });
    const driverIds = drivers.map(d => d.id);
    // Pendiente de corte (no "hoy"): ver nota en GET /:driverId/movements. Así el
    // resumen del panel coincide con lo que el corte realmente va a tomar.
    const movements = await prisma.driverCashMovement.findMany({
      where: { driverId: { in: driverIds }, approved: false },
    });
    const summary = drivers.map(d => {
      const dm = movements.filter(m => m.driverId === d.id);
      return {
        driver: { id: d.id, name: d.name, photo: d.photo },
        float: dm.filter(m => m.type === 'FLOAT').reduce((s, m) => s + m.amount, 0),
        income: dm.filter(m => m.type === 'INCOME').reduce((s, m) => s + m.amount, 0),
        expense: dm.filter(m => m.type === 'EXPENSE').reduce((s, m) => s + m.amount, 0),
        returned: dm.filter(m => m.type === 'RETURN').reduce((s, m) => s + m.amount, 0),
        deliveries: dm.filter(m => m.category === 'DELIVERY').length,
      };
    });
    res.json(summary);
  } catch (e) { console.error(req.method, req.originalUrl, e); res.status(500).json({ error: 'Error interno' }); }
});

// GET /api/driver-cash/pending-collection
// Pedidos ENTREGADOS pero sin cobrar (paidAt = null): efectivo que el
// repartidor aún trae o entregas "por cobrar". Quedan abiertos hasta que la
// caja confirme el cobro (PUT /api/orders/:id/confirm-cash).
router.get('/pending-collection', authenticate, requireTenantAccess, requireDriverCashManager, async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    const orders = await prisma.order.findMany({
      where: {
        status: 'DELIVERED',
        paidAt: null,
        paymentStatus: { not: 'PAID' },
        ...(req.user?.role !== 'SUPER_ADMIN' && restaurantId ? { restaurantId } : {}),
      },
      select: {
        id: true, orderNumber: true, total: true, paymentMethod: true,
        customerName: true, deliveryAddress: true, deliveryDriverId: true,
        updatedAt: true,
      },
      orderBy: { updatedAt: 'desc' },
      take: 100,
    });

    // Order no tiene relación nombrada al repartidor (solo deliveryDriverId),
    // así que resolvemos los nombres en una sola consulta.
    const driverIds = [...new Set(orders.map(o => o.deliveryDriverId).filter(Boolean))];
    const drivers = driverIds.length
      ? await prisma.employee.findMany({ where: { id: { in: driverIds } }, select: { id: true, name: true } })
      : [];
    const driverName = Object.fromEntries(drivers.map(d => [d.id, d.name]));

    res.json(orders.map(o => ({
      id: o.id,
      orderNumber: o.orderNumber,
      total: o.total,
      paymentMethod: o.paymentMethod,
      customerName: o.customerName,
      deliveryAddress: o.deliveryAddress,
      driverName: o.deliveryDriverId ? (driverName[o.deliveryDriverId] || null) : null,
      updatedAt: o.updatedAt,
    })));
  } catch (e) { console.error(req.method, req.originalUrl, e); res.status(500).json({ error: 'Error interno' }); }
});

// ── Lista de repartidores activos (admin) ────────────────────────────────
// Alimenta el selector del reporte de repartidores. Devuelve los DELIVERY
// activos de la sucursal/restaurante (todos, para poder consultar días
// históricos), pero ORDENADOS por actividad de hoy: los que tienen pedidos
// primero, así el selector arranca en uno con datos y no en un repartidor
// inactivo (que mostraba "Sin pedidos" engañoso). Incluye `ordersToday`.
router.get('/drivers', authenticate, requireTenantAccess, requireDriverCashManager, async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    const scoped = req.user?.role !== 'SUPER_ADMIN' && restaurantId;
    const drivers = await prisma.employee.findMany({
      where: {
        role: 'DELIVERY',
        isActive: true,
        ...(scoped ? { location: { restaurantId } } : {}),
      },
      select: { id: true, name: true, photo: true, locationId: true },
    });

    // Conteo de pedidos de HOY por repartidor (día natural MX) para ordenar.
    const { from, to } = localDayRange();
    const ids = drivers.map((d) => d.id);
    const counts = ids.length
      ? await prisma.order.groupBy({
          by: ['deliveryDriverId'],
          where: {
            deliveryDriverId: { in: ids },
            createdAt: { gte: from, lte: to },
            ...(scoped ? { restaurantId } : {}),
          },
          _count: { id: true },
        })
      : [];
    const countByDriver = Object.fromEntries(counts.map((c) => [c.deliveryDriverId, c._count.id]));

    const enriched = drivers
      .map((d) => ({ ...d, ordersToday: countByDriver[d.id] || 0 }))
      .sort((a, b) => b.ordersToday - a.ordersToday || a.name.localeCompare(b.name));
    res.json(enriched);
  } catch (e) { console.error(req.method, req.originalUrl, e); res.status(500).json({ error: 'Error interno' }); }
});

// Detecta las categorías de "envío" del restaurante por nombre (Envíos,
// Domicilio, Flete, Reparto…). Es por-tenant y tolerante a acentos/variantes,
// así no dependemos de adivinar por el nombre del producto (que es libre:
// "Local", "San juan", "envio rincon sifon"…). Memoizar no hace falta: una
// consulta por reporte es barata.
async function getShippingCategoryIds(restaurantId) {
  if (!restaurantId) return new Set();
  const cats = await prisma.category.findMany({
    where: {
      restaurantId,
      OR: [
        { name: { contains: 'nvio', mode: 'insensitive' } },  // Envio / Envío (sin la E inicial para cubrir acento)
        { name: { contains: 'nvío', mode: 'insensitive' } },
        { name: { contains: 'omicilio', mode: 'insensitive' } },
        { name: { contains: 'lete', mode: 'insensitive' } },  // Flete / Fletes
        { name: { contains: 'eparto', mode: 'insensitive' } },
      ],
    },
    select: { id: true },
  });
  return new Set(cats.map(c => c.id));
}

// Extrae la variante/zona elegida de la línea "Variantes: …" de las notas de un
// renglón. Las notas pueden ser multilínea ("Complementos: Aderezo\nVariantes:
// Lluvia") e incluso traer texto libre que NO es la variante ("Lluvia\nVariantes:
// zona extendida" → la variante real es "zona extendida"), por eso parseamos la
// línea, no el texto completo. Devuelve el valor tal cual ("Lluvia", "local,
// Lluvia", "zona extendida") o null si no hay línea de variante.
function parseShippingVariant(notes) {
  if (!notes) return null;
  const m = /variantes?\s*:\s*([^\n\r]+)/i.exec(notes);
  return m ? (m[1].trim() || null) : null;
}

// ── Reporte consolidado por repartidor y día (admin) ─────────────────────
// Una sola llamada devuelve todo lo que la pantalla de "Reporte de
// Repartidores" necesita, ya cuadrado server-side:
//  - cashSummary: lo PENDIENTE DE CORTE (movimientos approved=false), igual
//    criterio que el corte real, para que el número coincida con lo que se va
//    a cortar (no por día — los turnos cruzan medianoche).
//  - lastCut: si el repartidor ya tuvo un corte EN ESE día natural, para
//    explicar el desfase cuando la caja ya se cortó pero los pedidos siguen
//    abiertos (caso real visto en operación).
//  - orders: los pedidos del día natural (TZ México), pedido por pedido.
//  - shipping: desglose de las líneas de la categoría "Envíos" por zona.
// Mismo control de acceso que el resto del módulo (assertDriverAccess).
router.get('/:driverId/report', authenticate, requireTenantAccess, async (req, res) => {
  try {
    const driver = await assertDriverAccess(req, res);
    if (!driver) return;
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    const scoped = req.user?.role !== 'SUPER_ADMIN' && restaurantId;
    const { from, to } = localDayRange(req.query.date);

    const [orders, pendingMovements, cuts, shippingCatIds] = await Promise.all([
      prisma.order.findMany({
        where: {
          deliveryDriverId: driver.id,
          createdAt: { gte: from, lte: to },
          ...(scoped ? { restaurantId } : {}),
        },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true, orderNumber: true, status: true,
          paymentMethod: true, paymentStatus: true,
          total: true, deliveryFee: true, tip: true, cashCollected: true, paidAt: true,
          customerName: true, ticketName: true, customerPhone: true,
          deliveryAddress: true, createdAt: true,
          items: {
            select: {
              name: true, quantity: true, price: true, subtotal: true,
              menuItem: { select: { categoryId: true } },
            },
          },
        },
      }),
      // Pendiente de corte: independiente del día (ver nota en GET /movements).
      prisma.driverCashMovement.findMany({ where: { driverId: driver.id, approved: false } }),
      // Cortes hechos dentro del día consultado.
      prisma.driverCashCut.findMany({
        where: { driverId: driver.id, createdAt: { gte: from, lte: to } },
        orderBy: { createdAt: 'desc' },
      }),
      getShippingCategoryIds(restaurantId),
    ]);

    // ── Resumen de caja PENDIENTE DE CORTE ──────────────────────────────
    const cashSummary = {
      float: pendingMovements.filter(m => m.type === 'FLOAT').reduce((s, m) => s + m.amount, 0),
      income: pendingMovements.filter(m => m.type === 'INCOME').reduce((s, m) => s + m.amount, 0),
      expense: pendingMovements.filter(m => m.type === 'EXPENSE').reduce((s, m) => s + m.amount, 0),
      returned: pendingMovements.filter(m => m.type === 'RETURN').reduce((s, m) => s + m.amount, 0),
      movements: pendingMovements.length,
    };
    cashSummary.balance = cashSummary.float + cashSummary.income - cashSummary.expense - cashSummary.returned;

    // ── Pedidos + clasificación de líneas de envío ──────────────────────
    const lineAmount = (it) => (typeof it.subtotal === 'number' && it.subtotal > 0)
      ? it.subtotal
      : (it.price || 0) * (it.quantity || 0);

    const zoneTotals = new Map(); // zona -> { zone, count, amount }
    let shippingTotal = 0;
    const ordersWithoutShipping = [];

    const outOrders = orders.map(o => {
      const shipItems = o.items.filter(it => it.menuItem && shippingCatIds.has(it.menuItem.categoryId));
      let orderShipping = 0;
      for (const it of shipItems) {
        const amt = lineAmount(it);
        orderShipping += amt;
        const zone = (it.name || 'Envío').trim();
        const cur = zoneTotals.get(zone) || { zone, count: 0, amount: 0 };
        cur.count += it.quantity || 1;
        cur.amount += amt;
        zoneTotals.set(zone, cur);
      }
      shippingTotal += orderShipping;
      if (shipItems.length === 0) ordersWithoutShipping.push(o.orderNumber);
      return {
        id: o.id,
        orderNumber: o.orderNumber,
        customer: o.customerName || o.ticketName || null,
        phone: o.customerPhone || null,
        address: o.deliveryAddress || null,
        paymentMethod: o.paymentMethod || null,
        paymentStatus: o.paymentStatus || null,
        status: o.status,
        total: o.total || 0,
        deliveryFee: o.deliveryFee || 0,
        tip: o.tip || 0,
        cashCollected: o.cashCollected,
        paidAt: o.paidAt,
        createdAt: o.createdAt,
        shipping: orderShipping,
        shippingZones: shipItems.map(it => it.name),
      };
    });

    // ── Resumen de pedidos (cuadre) ─────────────────────────────────────
    const byMethod = {};
    const byStatus = {};
    let paidTotal = 0, pendingTotal = 0;
    for (const o of outOrders) {
      const m = o.paymentMethod || 'OTHER';
      byMethod[m] = (byMethod[m] || 0) + o.total;
      byStatus[o.status] = (byStatus[o.status] || 0) + 1;
      if (o.paymentStatus === 'PAID') paidTotal += o.total;
      else pendingTotal += o.total;
    }

    res.json({
      driver: { id: driver.id, name: driver.name },
      date: req.query.date || null,
      range: { from, to },
      cashSummary,
      lastCut: cuts[0] || null,
      orders: outOrders,
      ordersSummary: {
        count: outOrders.length,
        total: outOrders.reduce((s, o) => s + o.total, 0),
        paid: paidTotal,
        pending: pendingTotal,
        deliveryFees: outOrders.reduce((s, o) => s + o.deliveryFee, 0),
        tips: outOrders.reduce((s, o) => s + o.tip, 0),
        byMethod,
        byStatus,
      },
      shipping: {
        total: shippingTotal,
        byZone: [...zoneTotals.values()].sort((a, b) => b.amount - a.amount),
        ordersWithoutShipping,
      },
    });
  } catch (e) { console.error(req.method, req.originalUrl, e); res.status(500).json({ error: 'Error interno' }); }
});

// ── Inventariar una COMPRA de repartidor (entrada de stock, SIN dinero) ───
// La COMPRAS del repartidor ya quedó como gasto en efectivo (DriverCashMovement
// EXPENSE, que reduce su corte). Esto agrega SOLO el inventario: incrementa
// Ingredient.stock + crea StockMovement, sin tocar dinero (NO crea PurchaseOrder
// ni ShiftExpense) → cero doble conteo en los reportes de gasto.
// Idempotente por movementId (un inventariado por movimiento): si ya se hizo,
// devuelve alreadyDone. Esto lo hace seguro contra el replay offline del TPV
// (mismo Idempotency-Key reentra sin duplicar stock).
router.post('/inventory-in', authenticate, requireTenantAccess, requireRole('ADMIN', 'MANAGER', 'OWNER', 'SUPER_ADMIN'), async (req, res) => {
  try {
    const restaurantId = req.restaurantId || req.user?.restaurantId;
    const scoped = req.user?.role !== 'SUPER_ADMIN' && restaurantId;
    const { movementId, items } = req.body || {};
    if (!movementId) return res.status(400).json({ error: 'movementId requerido' });
    if (!Array.isArray(items) || items.length === 0) return res.status(400).json({ error: 'items requerido (mínimo 1)' });

    // El movimiento debe ser un EXPENSE de un repartidor del restaurante.
    const movement = await prisma.driverCashMovement.findUnique({
      where: { id: movementId },
      select: { id: true, driverId: true, type: true },
    });
    if (!movement || movement.type !== 'EXPENSE') {
      return res.status(404).json({ error: 'Movimiento de gasto no encontrado' });
    }
    const driver = await prisma.employee.findFirst({
      where: { id: movement.driverId, role: 'DELIVERY', ...(scoped ? { location: { restaurantId } } : {}) },
      select: { id: true, name: true, locationId: true },
    });
    if (!driver) return res.status(404).json({ error: 'Repartidor no encontrado' });

    // Idempotencia natural: un solo inventariado por movimiento. Sobrevive a
    // reinicios del server (a diferencia del Idempotency-Key in-memory).
    const already = await prisma.stockMovement.findFirst({
      where: { refType: 'driverExpense', refId: movementId },
      select: { id: true },
    });
    if (already) return res.json({ ok: true, alreadyDone: true });

    // Validar ingredientes (que pertenezcan al restaurante) y cantidades.
    const ids = [...new Set(items.map((i) => i.ingredientId).filter(Boolean))];
    const ingredients = await prisma.ingredient.findMany({
      where: { id: { in: ids }, ...(scoped ? { restaurantId } : {}) },
      select: { id: true, name: true, baseUnit: true, locationId: true },
    });
    const ingMap = new Map(ingredients.map((i) => [i.id, i]));
    const normalized = [];
    for (const it of items) {
      const ing = ingMap.get(it.ingredientId);
      const qty = Number(it.qty);
      if (!ing) return res.status(400).json({ error: `Ingrediente no válido: ${it.ingredientId}` });
      if (!Number.isFinite(qty) || qty <= 0 || qty > 1000000) return res.status(400).json({ error: 'qty inválida' });
      normalized.push({ ing, qty });
    }

    const created = await prisma.$transaction(async (tx) => {
      const out = [];
      for (const { ing, qty } of normalized) {
        const updated = await tx.ingredient.update({
          where: { id: ing.id },
          data: { stock: { increment: qty } },
          select: { stock: true },
        });
        await tx.stockMovement.create({
          data: {
            ingredientId: ing.id,
            locationId: ing.locationId || driver.locationId,
            delta: qty,
            unit: ing.baseUnit,
            reason: 'PURCHASE',
            refType: 'driverExpense',
            refId: movementId,
            balanceAfter: Number(updated.stock),
            userId: null, // El TPV autentica como Employee, no User (FK a users rompe).
            notes: `Compra repartidor ${driver.name}`,
          },
        });
        out.push(ing.name);
      }
      return out;
    });

    res.json({ ok: true, inventoried: created });
  } catch (e) { console.error(req.method, req.originalUrl, e); res.status(500).json({ error: 'Error interno' }); }
});

module.exports = router;
