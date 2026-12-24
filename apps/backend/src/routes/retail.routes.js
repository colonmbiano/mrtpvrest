const express = require('express');
const { z } = require('zod');
const { prisma } = require('@mrtpvrest/database');
const { localDayRange } = require('../utils/dayRange');
const { authenticate, requireTenantAccess, requireRole, userHasPermission, hasValidOverride } = require('../middleware/auth.middleware');
const { sendCashCutEmail } = require('../lib/cash-cut-mailer');
const {
  resolveShift, boundSoldAt, computeShiftTotals, shiftSnapshot, refreshClosedShift,
} = require('../lib/retail-shift');
const { chargeCredit } = require('../lib/retail-credit');
const { reverseSale } = require('../lib/retail-returns');
const { readSettings, settingsSchema } = require('../lib/retail-settings');
const { quickProductSchema, photoSchema, listPending, createQuick, completeQuick, setPhoto } = require('../lib/retail-quick-product');

const router = express.Router();

const RETAIL_ROLES = ['CASHIER', 'ADMIN', 'MANAGER', 'OWNER', 'SUPER_ADMIN'];
const ADMIN_ROLES = ['ADMIN', 'MANAGER', 'OWNER', 'SUPER_ADMIN'];

router.use(authenticate, requireTenantAccess, requireRole(...RETAIL_ROLES));

const isAdmin = (req) => ADMIN_ROLES.includes(req.user?.role);

// Correcciones de una venta ya cobrada (cancelar, devolver, registrar a la
// fuerza una venta sin conexión): administrador, cajero con el permiso
// "cancelar", o PIN de supervisor.
const canCorrectSales = (req) =>
  isAdmin(req) || userHasPermission(req, 'cancel_items') || hasValidOverride(req, 'cancel_items');

function requireCorrection(req, res, next) {
  if (canCorrectSales(req)) return next();
  return res.status(403).json({
    error: 'Hace falta la autorización de un supervisor',
    code: 'PERMISSION_REQUIRED',
    requiredPermission: 'cancel_items',
  });
}

// El costo es del dueño: un cajero no lo ve ni en el catálogo ni en las ventas.
const withoutCost = (req, sku) => {
  if (isAdmin(req)) return sku;
  const { cost, avgCost, lastCost, ...rest } = sku;
  return rest;
};
const publicSale = (req, sale) => {
  if (isAdmin(req) || !sale?.lines) return sale;
  return { ...sale, lines: sale.lines.map(({ costSnapshot, ...l }) => l) };
};

function restaurantIdFrom(req) {
  return req.restaurantId || req.user?.restaurantId;
}

function locationIdFrom(req, explicit) {
  return explicit || req.locationId || req.user?.locationId || null;
}

function toNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function assertPositiveQty(qty, label = 'qty') {
  const n = Number(qty);
  if (!Number.isFinite(n) || n <= 0) {
    const err = new Error(`${label} invalida`);
    err.status = 400;
    throw err;
  }
  return n;
}

async function assertLocation(restaurantId, locationId) {
  const location = await prisma.location.findFirst({
    where: { id: locationId, restaurantId, isActive: true },
    select: { id: true, name: true, isCentralWarehouse: true },
  });
  if (!location) {
    const err = new Error('Sucursal retail no encontrada o inactiva');
    err.status = 404;
    throw err;
  }
  return location;
}

async function getOrCreateDevice(tx, restaurantId, locationId, device) {
  if (!device?.deviceKey) return null;
  return tx.retailDevice.upsert({
    where: { restaurantId_deviceKey: { restaurantId, deviceKey: String(device.deviceKey) } },
    create: {
      restaurantId,
      locationId,
      deviceKey: String(device.deviceKey),
      name: String(device.name || 'Caja Windows'),
      platform: String(device.platform || 'WINDOWS'),
      lastSyncAt: new Date(),
    },
    update: {
      restaurantId,
      locationId,
      name: device.name ? String(device.name) : undefined,
      platform: device.platform ? String(device.platform) : undefined,
      isActive: true,
      lastSyncAt: new Date(),
    },
    select: { id: true },
  });
}

// Folio secuencial y CONTINUO por restaurante (R-1, R-2, ...). Mismo patrón
// atómico que lib/order-number.js: el UPDATE toma lock de fila dentro de la tx,
// así el folio hace rollback con la venta y dos cobros simultáneos se serializan
// (N, N+1) en vez de chocar como hacía `R-${Date.now()}`. Serie propia
// ('retail_sale'), independiente del folio de órdenes del restaurante.
async function nextRetailFolio(tx, restaurantId) {
  const scope = 'retail_sale';
  const bumped = await tx.counter.updateMany({
    where: { restaurantId, scope },
    data: { value: { increment: 1 } },
  });
  if (bumped.count > 0) {
    const c = await tx.counter.findFirst({ where: { restaurantId, scope }, select: { value: true } });
    return c.value;
  }
  // Primera venta del restaurante: sembramos desde el histórico de ventas retail.
  const seedBase = await tx.retailSale.count({ where: { restaurantId } });
  try {
    const created = await tx.counter.create({
      data: { restaurantId, scope, value: seedBase + 1 },
      select: { value: true },
    });
    return created.value;
  } catch (e) {
    if (e.code !== 'P2002') throw e;
    // Perdimos la carrera del create → la fila ya existe; incrementamos y leemos.
    await tx.counter.updateMany({ where: { restaurantId, scope }, data: { value: { increment: 1 } } });
    const c = await tx.counter.findFirst({ where: { restaurantId, scope }, select: { value: true } });
    return c.value;
  }
}

const productSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  brand: z.string().optional(),
  category: z.string().optional(),
  gender: z.string().optional(),
  season: z.string().optional(),
  imageUrl: z.string().max(1000).refine((u) => !u || /^https:\/\/[^\s]+$/i.test(u), { message: 'La foto debe ser una URL https' }).optional(),
});

// Unidad de venta del SKU. Debe coincidir con UNITS en apps/moda/src/lib/giro.ts.
const UNITS = ['PZA', 'MTS', 'KG', 'LTS', 'M3', 'CAJA', 'BULTO', 'CUBETA', 'PAQUETE'];

const skuSchema = z.object({
  productId: z.string().min(1),
  sku: z.string().min(1),
  barcode: z.string().optional(),
  size: z.string().optional(),
  color: z.string().optional(),
  material: z.string().optional(),
  style: z.string().optional(),
  price: z.number().nonnegative(),
  cost: z.number().nonnegative().optional(),
  imageUrl: z.string().max(1000).refine((u) => !u || /^https:\/\/[^\s]+$/i.test(u), { message: 'La foto debe ser una URL https' }).optional(),
  // Inventario genérico (retail multigiro · Fase 1)
  unitOfMeasure: z.enum(UNITS).optional(),
  unitsPerPackage: z.number().positive().optional(),
  binLocation: z.string().optional(),
  supplierRef: z.string().optional(),
});

const skuUpdateSchema = z.object({
  sku: z.string().min(1).optional(),
  barcode: z.string().nullable().optional(),
  size: z.string().nullable().optional(),
  color: z.string().nullable().optional(),
  material: z.string().nullable().optional(),
  style: z.string().nullable().optional(),
  price: z.number().nonnegative().optional(),
  cost: z.number().nonnegative().optional(),
  isActive: z.boolean().optional(),
  // Inventario genérico (retail multigiro · Fase 1). unitOfMeasure no es
  // nullable: la columna es NOT NULL DEFAULT 'PZA'.
  unitOfMeasure: z.enum(UNITS).optional(),
  unitsPerPackage: z.number().positive().nullable().optional(),
  binLocation: z.string().nullable().optional(),
  supplierRef: z.string().nullable().optional(),
});

const saleSchema = z.object({
  locationId: z.string().optional(),
  clientSaleId: z.string().min(6),
  device: z.object({
    deviceKey: z.string().min(4),
    name: z.string().optional(),
    platform: z.string().optional(),
  }).optional(),
  customerName: z.string().optional(),
  customerPhone: z.string().optional(),
  // Cliente registrado. Obligatorio cuando algún pago es a crédito.
  customerId: z.string().optional(),
  // Efectivo entregado por el cliente (solo para reimprimir recibido/cambio).
  cashReceived: z.number().nonnegative().optional(),
  // Hora real de una venta cobrada SIN conexión y enviada después.
  soldAt: z.string().datetime().optional(),
  // Registrar tal como se cobró una venta sin conexión que ya no cuadra (cambió
  // el precio, no hay existencia, se dio de baja el producto). La mercancía y el
  // dinero ya se movieron: exige autorización de supervisor.
  forceOffline: z.boolean().optional(),
  notes: z.string().optional(),
  isDelivery: z.boolean().optional(),
  deliveryFee: z.number().nonnegative().optional(),
  deliveryAddress: z.string().max(300).optional(),
  discount: z.number().optional(),
  tax: z.number().optional(),
  allowNegativeStock: z.boolean().optional(),
  // Lista de precios (tipo de cliente). El id NO se confía: se filtra por
  // restaurantId al leer los precios, así que uno ajeno no puede traer precios
  // de otro tenant.
  priceListId: z.string().optional(),
  lines: z.array(z.object({
    skuId: z.string(),
    quantity: z.number().positive(),
    unitPrice: z.number().nonnegative().optional(),
    discount: z.number().nonnegative().optional(),
  })).min(1),
  payments: z.array(z.object({
    method: z.enum(['CASH', 'CARD_PRESENT', 'TRANSFER', 'COURTESY', 'CREDIT']),
    amount: z.number().nonnegative(),
    reference: z.string().optional(),
  })).min(1),
});

async function createRetailSale(input, req) {
  const restaurantId = restaurantIdFrom(req);
  if (!restaurantId) {
    const err = new Error('Restaurante no identificado');
    err.status = 400;
    throw err;
  }
  const body = saleSchema.parse(input);
  const locationId = locationIdFrom(req, body.locationId);
  if (!locationId) {
    const err = new Error('Sucursal requerida para la venta retail');
    err.status = 400;
    throw err;
  }

  await assertLocation(restaurantId, locationId);

  const existing = await prisma.retailSale.findFirst({
    where: { restaurantId, clientSaleId: body.clientSaleId },
    include: { lines: true, payments: true },
  });
  if (existing) return { sale: publicSale(req, existing), idempotent: true };

  const soldAt = boundSoldAt(body.soldAt);
  const force = Boolean(body.forceOffline && body.soldAt);
  if (force && !canCorrectSales(req)) {
    const err = new Error('Hace falta la autorización de un supervisor');
    err.status = 403;
    err.code = 'PERMISSION_REQUIRED';
    throw err;
  }

  const skuIds = [...new Set(body.lines.map((line) => line.skuId))];
  const skus = await prisma.retailSku.findMany({
    where: { restaurantId, id: { in: skuIds }, ...(force ? {} : { isActive: true }) },
    include: { product: true },
  });
  if (skus.length !== skuIds.length) {
    const err = new Error('Uno o mas SKUs no existen o estan inactivos');
    err.status = 400;
    throw err;
  }
  const skuMap = new Map(skus.map((sku) => [sku.id, sku]));

  // Precio por volumen (mayoreo · Fase 3) y por tipo de cliente (lista). Ambos
  // se resuelven aquí, server-side: el cliente nunca manda precio.
  const [tiers, listItems] = await Promise.all([
    prisma.retailPriceTier.findMany({
      where: { restaurantId, skuId: { in: skuIds } },
      orderBy: { minQty: 'asc' },
    }),
    // Solo si la venta declara lista. Se valida que sea del tenant vía el where:
    // un priceListId ajeno simplemente no trae filas ⇒ cae a precio de catálogo,
    // nunca a los precios de otro restaurante.
    body.priceListId
      ? prisma.retailPriceListItem.findMany({
        where: { restaurantId, priceListId: body.priceListId, skuId: { in: skuIds } },
        select: { skuId: true, price: true },
      })
      : Promise.resolve([]),
  ]);
  const tiersBySku = new Map();
  for (const t of tiers) {
    if (!tiersBySku.has(t.skuId)) tiersBySku.set(t.skuId, []);
    tiersBySku.get(t.skuId).push(t);
  }
  const listPriceBySku = new Map(listItems.map((i) => [i.skuId, Number(i.price)]));

  // Precio SIEMPRE del catálogo (server-side truth); nunca confiar en el
  // unitPrice del cliente.
  //
  // Regla: la LISTA fija el precio base de ese cliente (un SKU sin fila en la
  // lista usa el de catálogo); el ESCALÓN por cantidad compite con él y gana el
  // más barato para el cliente. Son ortogonales — la lista depende de quién
  // compra, el escalón de cuánto lleva — y sin el min() un contratista que
  // compra volumen podría pagar MÁS que el público, que es lo que nadie espera
  // de un mostrador.
  //
  // Una sola función para todo el archivo A PROPÓSITO: el precio se usa dos
  // veces (el subtotal de la venta y cada RetailSaleLine). Si las dos rutas
  // resolvieran por separado, un tier aplicado en una y no en la otra dejaría
  // el total sin cuadrar contra la suma de sus líneas.
  const priceFor = (sku, quantity) => {
    const base = listPriceBySku.has(sku.id) ? listPriceBySku.get(sku.id) : Number(sku.price);
    const applicable = (tiersBySku.get(sku.id) || []).filter((t) => quantity >= Number(t.minQty));
    if (!applicable.length) return base;
    // Ordenados por minQty asc ⇒ el último aplicable es el de mayor mínimo.
    return Math.min(base, Number(applicable[applicable.length - 1].price));
  };
  // Única excepción a "el precio lo pone el servidor": una venta sin conexión ya
  // cobrada que un supervisor manda registrar tal cual.
  const linePriceFor = (line, sku) => (
    force && line.unitPrice != null ? line.unitPrice : priceFor(sku, line.quantity)
  );

  const totals = body.lines.reduce((acc, line) => {
    const sku = skuMap.get(line.skuId);
    const price = linePriceFor(line, sku);
    const gross = line.quantity * price;
    const discount = Math.min(Math.max(toNumber(line.discount), 0), gross);
    return {
      subtotal: acc.subtotal + (gross - discount),
      cost: acc.cost + line.quantity * Number(sku.cost || 0),
    };
  }, { subtotal: 0, cost: 0 });
  const saleDiscount = Math.min(Math.max(toNumber(body.discount), 0), totals.subtotal);
  const tax = Math.max(toNumber(body.tax), 0);
  const deliveryFee = body.isDelivery ? Number(Math.max(toNumber(body.deliveryFee), 0).toFixed(2)) : 0;
  const deliveryAddress = body.isDelivery && body.deliveryAddress ? body.deliveryAddress.trim() : null;
  const deliveryNote = body.isDelivery
    ? `[ENVÍO $${deliveryFee.toFixed(2)}${deliveryAddress ? ` · ${deliveryAddress}` : ''}]`
    : null;
  const combinedNotes = [body.notes ? body.notes.trim() : null, deliveryNote].filter(Boolean).join('\n') || null;
  const total = Number((totals.subtotal - saleDiscount + tax + deliveryFee).toFixed(2));

  // Descuento requiere permiso REAL (apply_discount): el actor lo tiene, es admin,
  // o trae un override token de supervisor. El clamp [0,subtotal] solo evitaba un
  // total negativo, no un descuento NO autorizado de un cliente modificado.
  const anyDiscount = saleDiscount > 0 || body.lines.some((l) => toNumber(l.discount) > 0);
  if (anyDiscount && !(force || userHasPermission(req, 'apply_discount') || hasValidOverride(req, 'apply_discount'))) {
    const err = new Error('No tienes permiso para aplicar descuentos');
    err.status = 403;
    throw err;
  }

  // Cortesía = regalar la mercancía. Equivale a un descuento del 100%, así que
  // exige el MISMO permiso que el descuento: sin esto un cajero cobraba el total
  // como COURTESY, la venta cuadraba y el stock salía sin cobrarse.
  const anyCourtesy = body.payments.some((p) => p.method === 'COURTESY' && toNumber(p.amount) > 0);
  if (anyCourtesy && !(force || userHasPermission(req, 'apply_discount') || hasValidOverride(req, 'apply_discount'))) {
    const err = new Error('No tienes permiso para registrar cortesías');
    err.status = 403;
    throw err;
  }

  // Sobreventa (stock negativo) solo para administradores; un cajero NO puede
  // saltarse el control de stock pasando allowNegativeStock.
  const allowNeg = force || (Boolean(body.allowNegativeStock) && isAdmin(req));

  const creditAmount = Number(body.payments
    .filter((p) => p.method === 'CREDIT')
    .reduce((sum, p) => sum + p.amount, 0).toFixed(2));
  if (creditAmount > 0 && !body.customerId) {
    const err = new Error('Elige al cliente que se lleva la venta a crédito');
    err.status = 400;
    throw err;
  }
  let customer = null;
  if (body.customerId) {
    customer = await prisma.retailCustomer.findFirst({
      where: { id: body.customerId, restaurantId },
      select: { id: true, name: true, phone: true },
    });
    if (!customer) {
      const err = new Error('Cliente no encontrado');
      err.status = 404;
      throw err;
    }
  }
  const cashAmount = body.payments.filter((p) => p.method === 'CASH').reduce((sum, p) => sum + p.amount, 0);
  const cashReceived = cashAmount > 0 && body.cashReceived >= cashAmount ? body.cashReceived : null;

  const paid = body.payments.reduce((sum, p) => sum + toNumber(p.amount), 0);
  if (Math.abs(paid - total) > 0.01) {
    const err = new Error(`Pagos no cuadran con total retail (${paid} vs ${total})`);
    err.status = 400;
    throw err;
  }

  try {
    return await prisma.$transaction(async (tx) => {
    const device = await getOrCreateDevice(tx, restaurantId, locationId, body.device);
    const folio = `R-${await nextRetailFolio(tx, restaurantId)}`;
    // Venta sin conexión: entra al turno que estaba abierto cuando se cobró, no
    // al que esté abierto cuando por fin llega.
    const shift = await resolveShift(tx, restaurantId, locationId, soldAt);
    const shiftId = shift?.id || null;

    const sale = await tx.retailSale.create({
      data: {
        restaurantId,
        locationId,
        deviceId: device?.id || null,
        shiftId,
        clientSaleId: body.clientSaleId,
        folio,
        subtotal: Number(totals.subtotal.toFixed(2)),
        discount: saleDiscount,
        tax,
        total,
        customerId: customer?.id || null,
        customerName: body.customerName || customer?.name || null,
        customerPhone: body.customerPhone || customer?.phone || null,
        cashReceived,
        cashChange: cashReceived == null ? null : Number((cashReceived - cashAmount).toFixed(2)),
        notes: combinedNotes,
        // Solo si la lista trajo precios de ESTE tenant: guardar un id ajeno
        // dejaría el ticket citando una lista que no explica su total (y la FK
        // lo rechazaría). listItems ya se filtró por restaurantId.
        priceListId: listItems.length ? body.priceListId : null,
        createdById: req.user?.id || null,
        createdByName: req.user?.name || null,
        syncedAt: new Date(),
        ...(soldAt ? { createdAt: soldAt } : {}),
      },
    });

    for (const line of body.lines) {
      const sku = skuMap.get(line.skuId);
      const quantity = assertPositiveQty(line.quantity, 'quantity');
      // Mismo linePriceFor que el subtotal de arriba: si divergieran, el total de la
      // venta no cuadraría contra la suma de sus líneas.
      const unitPrice = linePriceFor(line, sku);
      const lineDiscount = Math.min(Math.max(toNumber(line.discount), 0), quantity * unitPrice);
      const subtotal = Number((quantity * unitPrice - lineDiscount).toFixed(2));
      const costSnapshot = Number((quantity * Number(sku.cost || 0)).toFixed(4));
      // El label de variante ya no asume ropa: incluye style y respeta que las
      // columnas son genéricas (el giro las reetiqueta en la UI).
      const variantLabel = [sku.size, sku.color, sku.material, sku.style].filter(Boolean).join(' / ') || null;

      const current = await tx.retailStockByLocation.upsert({
        where: { locationId_skuId: { locationId, skuId: sku.id } },
        create: { restaurantId, locationId, skuId: sku.id, qty: 0, minQty: 0 },
        update: {},
        select: { id: true },
      });

      // Decremento atómico y guardado contra la carrera (dos cobros del mismo SKU
      // a la vez): la condición qty>=cantidad va en el WHERE, no en un read previo,
      // así Postgres serializa y nunca sobre-vende. allowNegativeStock lo omite.
      if (allowNeg) {
        await tx.retailStockByLocation.update({ where: { id: current.id }, data: { qty: { decrement: quantity } } });
      } else {
        const dec = await tx.retailStockByLocation.updateMany({
          where: { id: current.id, qty: { gte: quantity } },
          data: { qty: { decrement: quantity } },
        });
        if (dec.count === 0) {
          const err = new Error(`Stock insuficiente para ${sku.sku}`);
          err.status = 409;
          throw err;
        }
      }
      const updated = await tx.retailStockByLocation.findUnique({ where: { id: current.id }, select: { qty: true } });

      await tx.retailSaleLine.create({
        data: {
          saleId: sale.id,
          skuId: sku.id,
          skuCode: sku.sku,
          productName: sku.product.name,
          variantLabel,
          quantity,
          unitPrice,
          discount: lineDiscount,
          subtotal,
          costSnapshot,
        },
      });

      await tx.retailStockMovement.create({
        data: {
          restaurantId,
          locationId,
          skuId: sku.id,
          delta: -quantity,
          reason: 'SALE',
          refType: 'retailSale',
          refId: sale.id,
          balanceAfter: Number(updated.qty),
          unitCostAtMove: Number(sku.cost || 0),
          createdById: req.user?.id || null,
          notes: `Venta retail ${sale.folio}`,
        },
      });
    }

    await tx.retailPayment.createMany({
      data: body.payments.map((payment) => ({
        saleId: sale.id,
        method: payment.method,
        amount: payment.amount,
        reference: payment.reference || null,
        shiftId,
      })),
    });

    if (creditAmount > 0) {
      await chargeCredit(tx, {
        restaurantId,
        customerId: customer.id,
        amount: creditAmount,
        saleId: sale.id,
        shiftId,
        locationId,
        notes: `Venta ${folio}`,
        createdById: req.user?.id || null,
        createdByName: req.user?.name || null,
      });
    }

    if (shift?.status === 'CLOSED') {
      await refreshClosedShift(tx, shift.id, `${folio}: venta sin conexión registrada después del corte`);
    }

    const fullSale = await tx.retailSale.findUnique({
      where: { id: sale.id },
      include: { lines: true, payments: true },
    });
    return { sale: publicSale(req, fullSale), idempotent: false };
    }, { timeout: 30000, maxWait: 10000 });
  } catch (e) {
    // Carrera concurrente (multi-tap / reintento del outbox): el UNIQUE
    // (restaurantId, clientSaleId) gana y el segundo intento revienta con P2002.
    // No hubo doble descuento de stock (rollback de la tx) → devolvemos la venta
    // ya registrada como idempotente en vez de un 500.
    if (e.code === 'P2002') {
      const dup = await prisma.retailSale.findFirst({
        where: { restaurantId, clientSaleId: body.clientSaleId },
        include: { lines: true, payments: true },
      });
      if (dup) return { sale: publicSale(req, dup), idempotent: true };
    }
    throw e;
  }
}

const returnSchema = z.object({
  // Sin lines = todo lo que falta por devolver.
  lines: z.array(z.object({ lineId: z.string().min(1), quantity: z.number().positive() })).min(1).optional(),
  notes: z.string().max(500).optional(),
  restock: z.boolean().optional(),
  clientReturnId: z.string().min(6).max(100).optional(),
});

async function reverseRetailSale(req, action) {
  const restaurantId = restaurantIdFrom(req);
  if (!restaurantId) {
    const err = new Error('Restaurante no identificado');
    err.status = 400;
    throw err;
  }
  const body = returnSchema.parse(req.body || {});
  const result = await reverseSale(prisma, {
    restaurantId,
    saleId: req.params.saleId,
    action,
    lines: body.lines || null,
    notes: (body.notes || '').trim(),
    restock: body.restock !== false,
    clientReturnId: body.clientReturnId || null,
    actor: { id: req.user?.id, name: req.user?.name },
    // Un cajero solo corrige ventas de su propia sucursal.
    onlyLocationId: isAdmin(req) ? null : (req.user?.locationId || null),
  });
  return { ...result, sale: publicSale(req, result.sale) };
}

router.get('/catalog', async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    const locationId = locationIdFrom(req, req.query.locationId);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });

    // El giro viaja con el catálogo (retail multigiro · Fase 1): es la primera
    // llamada del POS y ya va en cada arranque, así que la app lo obtiene sin
    // un round-trip extra. Ver apps/moda/src/lib/giro.ts.
    const [products, restaurant, config, location, priceLists, pending] = await Promise.all([
      prisma.retailProduct.findMany({
        where: { restaurantId, isActive: true },
        orderBy: [{ category: 'asc' }, { name: 'asc' }],
        include: {
          skus: {
            where: { isActive: true },
            orderBy: [{ sku: 'asc' }],
            include: {
              // Los escalones viajan al POS para que pueda COTIZAR el mismo
              // precio que este backend va a cobrar. No es aflojar el
              // "dinero server-side": el precio se sigue resolviendo aquí y
              // POST /sales rechaza la venta si los pagos no cuadran con el
              // total del servidor. Sin esto, el POS cotizaba lista, el backend
              // cobraba mayoreo, y la venta reventaba con
              // "Pagos no cuadran con total retail" — el mayoreo era
              // imposible de cobrar.
              priceTiers: { orderBy: { minQty: 'asc' }, select: { minQty: true, price: true } },
              // Precios por lista, por el mismo motivo que los tiers: el POS
              // tiene que poder cotizar lo que el backend va a cobrar.
              // El `id` no lo usa el POS: lo necesita el admin de listas, que se
              // arma con este mismo catálogo y borra un precio por id.
              priceListItems: { select: { id: true, priceListId: true, price: true } },
              ...(locationId
                ? { stockBalances: { where: { locationId }, select: { qty: true, minQty: true } } }
                : {}),
            },
          },
        },
      }),
      prisma.restaurant.findUnique({
        where: { id: restaurantId },
        select: { name: true, logoUrl: true },
      }),
      prisma.restaurantConfig.findUnique({
        where: { restaurantId },
        select: {
          retailGiro: true,
          address: true,
          phone: true,
          whatsappNumber: true,
          deliveryFee: true,
          deliveryMode: true,
          currency: true,
          timezone: true,
          retailSettings: true,
        },
      }),
      locationId
        ? prisma.location.findFirst({
          where: { id: locationId, restaurantId },
          select: {
            id: true,
            name: true,
            address: true,
            phone: true,
            hasDelivery: true,
            ticketConfig: {
              select: {
                businessName: true,
                header: true,
                subheader: true,
                address: true,
                phone: true,
                rfc: true,
                businessType: true,
                footer: true,
              },
            },
          },
        })
        : Promise.resolve(null),
      prisma.retailPriceList.findMany({
        where: { restaurantId },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { id: true, name: true, isDefault: true },
      }),
      // Solo a quien puede ponerles precio.
      isAdmin(req) ? listPending(restaurantId, locationId) : [],
    ]);

    const tc = location?.ticketConfig || null;
    const storeInfo = {
      logoUrl: restaurant?.logoUrl || null,
      businessName: tc?.businessName || restaurant?.name || 'MRTPV Retail',
      branchName: location?.name || '',
      header: tc?.header || restaurant?.name || '',
      subheader: tc?.subheader || '',
      address: tc?.address || location?.address || config?.address || '',
      phone: tc?.phone || location?.phone || config?.whatsappNumber || config?.phone || '',
      whatsappNumber: config?.whatsappNumber || config?.phone || tc?.phone || '',
      rfc: tc?.rfc || '',
      footer: tc?.footer || 'Gracias por su preferencia',
      hasDelivery: location ? Boolean(location.hasDelivery) : true,
      deliveryFee: Number(config?.deliveryFee || 0),
      deliveryMode: config?.deliveryMode || 'FLAT',
      currency: config?.currency || 'MXN',
      timezone: config?.timezone || 'America/Mexico_City',
    };

    // Un tenant sin fila de config todavía opera como ropa (default del schema).
    res.json({
      products: isAdmin(req) ? products : products.map((p) => ({ ...p, skus: p.skus.map((k) => withoutCost(req, k)) })),
      giro: config?.retailGiro || 'ROPA',
      priceLists,
      pending,
      // La caja solo guarda productos sin internet si el servidor sabe recibirlos
      // (con su propio id): si no, reenviar un alta la duplicaría.
      offlineProducts: true,
      storeInfo,
      settings: readSettings(config?.retailSettings),
      serverTime: new Date().toISOString(),
    });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

router.post('/catalog/products', requireRole(...ADMIN_ROLES), async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const data = productSchema.parse(req.body);
    const product = await prisma.retailProduct.create({
      data: {
        restaurantId,
        name: data.name.trim(),
        description: data.description || null,
        brand: data.brand || null,
        category: data.category || null,
        gender: data.gender || null,
        season: data.season || null,
        imageUrl: data.imageUrl || null,
      },
    });
    res.status(201).json(product);
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: 'Payload de producto invalido', details: e.errors });
    res.status(e.status || 500).json({ error: e.message });
  }
});

// Edición del producto (nombre, categoría, marca, foto…). Antes solo existía la
// edición del SKU, así que un nombre mal escrito o una foto no se podían
// corregir. Parche parcial: solo cambia lo que viene; null limpia un opcional.
const productUpdateSchema = z.object({
  name: z.string().trim().min(1).optional(),
  description: z.string().nullable().optional(),
  brand: z.string().nullable().optional(),
  category: z.string().nullable().optional(),
  gender: z.string().nullable().optional(),
  season: z.string().nullable().optional(),
  // Solo https: z.url() acepta javascript: y data:, que terminarían en un <img src>.
  imageUrl: z.string().max(1000).refine((u) => /^https:\/\/[^\s]+$/i.test(u), { message: 'La foto debe ser una URL https' }).nullable().optional(),
  isActive: z.boolean().optional(),
});

router.put('/catalog/products/:id', requireRole(...ADMIN_ROLES), async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const data = productUpdateSchema.parse(req.body);
    await assertOwnedProduct(restaurantId, req.params.id);

    const patch = {};
    if (data.name !== undefined) patch.name = data.name;
    for (const f of ['description', 'brand', 'category', 'gender', 'season', 'imageUrl']) {
      if (data[f] !== undefined) patch[f] = data[f] ? String(data[f]).trim() || null : null;
    }
    if (data.isActive !== undefined) patch.isActive = data.isActive;

    const product = await prisma.retailProduct.update({ where: { id: req.params.id }, data: patch });
    res.json(product);
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: 'Payload de producto invalido', details: e.errors });
    res.status(e.status || 500).json({ error: e.message });
  }
});

router.post('/catalog/skus', requireRole(...ADMIN_ROLES), async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const data = skuSchema.parse(req.body);
    const product = await prisma.retailProduct.findFirst({
      where: { id: data.productId, restaurantId },
      select: { id: true },
    });
    if (!product) return res.status(404).json({ error: 'Producto retail no encontrado' });

    const sku = await prisma.retailSku.create({
      data: {
        restaurantId,
        productId: product.id,
        sku: data.sku.trim(),
        barcode: data.barcode || null,
        size: data.size || null,
        color: data.color || null,
        material: data.material || null,
        style: data.style || null,
        price: data.price,
        cost: toNumber(data.cost),
        imageUrl: data.imageUrl || null,
        unitOfMeasure: data.unitOfMeasure || 'PZA',
        unitsPerPackage: data.unitsPerPackage ?? null,
        binLocation: data.binLocation || null,
        supplierRef: data.supplierRef || null,
      },
    });
    res.status(201).json(sku);
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: 'Payload de SKU invalido', details: e.errors });
    if (e.code === 'P2002') return res.status(409).json({ error: 'SKU o codigo de barras ya existe' });
    res.status(e.status || 500).json({ error: e.message });
  }
});

// Editar un SKU existente (precio, costo, código, variante, activo). Soft-delete
// vía isActive=false. Mapeo explícito (anti mass-assignment); solo toca campos enviados.
router.put('/catalog/skus/:id', requireRole(...ADMIN_ROLES), async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const data = skuUpdateSchema.parse(req.body);
    const existing = await prisma.retailSku.findFirst({ where: { id: req.params.id, restaurantId }, select: { id: true } });
    if (!existing) return res.status(404).json({ error: 'SKU retail no encontrado' });

    const patch = {};
    if (data.sku !== undefined) patch.sku = data.sku.trim();
    for (const f of ['barcode', 'size', 'color', 'material', 'style', 'binLocation', 'supplierRef']) {
      if (data[f] !== undefined) patch[f] = data[f] || null;
    }
    if (data.price !== undefined) patch.price = data.price;
    if (data.cost !== undefined) patch.cost = data.cost;
    if (data.isActive !== undefined) patch.isActive = data.isActive;
    // unitOfMeasure es NOT NULL: un '' del cliente no debe volverlo null.
    if (data.unitOfMeasure !== undefined) patch.unitOfMeasure = data.unitOfMeasure;
    // unitsPerPackage sí es nullable (null = "no aplica"); ?? preserva el null
    // explícito, que || convertiría en null igual pero también mataría un 0.
    if (data.unitsPerPackage !== undefined) patch.unitsPerPackage = data.unitsPerPackage ?? null;

    const sku = await prisma.retailSku.update({ where: { id: existing.id }, data: patch });
    res.json(sku);
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: 'Payload de SKU invalido', details: e.errors });
    if (e.code === 'P2002') return res.status(409).json({ error: 'SKU o codigo de barras ya existe' });
    res.status(e.status || 500).json({ error: e.message });
  }
});

// Alta y captura de precio desde la caja (ver lib/retail-quick-product.js).
const quickSchema = quickProductSchema(UNITS);
const saveQuick = (save) => async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const { locationId: explicit, ...data } = quickSchema.parse(req.body);
    const locationId = locationIdFrom(req, explicit);
    if (!locationId) return res.status(400).json({ error: 'Sucursal requerida' });
    await assertLocation(restaurantId, locationId);
    const item = await save({ restaurantId, locationId, userId: req.user?.id }, data, req.params.skuId);
    res.status(req.method === 'POST' ? 201 : 200).json({ item });
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: 'Revisa los datos del producto', details: e.errors });
    if (e.code === 'P2002') return res.status(409).json({ error: 'No se pudo asignar un código libre. Inténtalo de nuevo.' });
    res.status(e.status || 500).json({ error: e.message, ...(e.existing ? { code: e.code, existing: e.existing } : {}) });
  }
};
router.post('/catalog/quick-products', requireRole(...ADMIN_ROLES), saveQuick((ctx, data) => createQuick(ctx, data)));
router.put('/catalog/quick-products/:skuId', requireRole(...ADMIN_ROLES), saveQuick((ctx, data, id) => completeQuick(ctx, id, data)));
router.put('/catalog/quick-products/:skuId/photo', requireRole(...ADMIN_ROLES), async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const { imageUrl } = photoSchema.parse(req.body);
    await setPhoto({ restaurantId }, req.params.skuId, imageUrl);
    res.json({ ok: true });
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: 'La foto no es válida' });
    res.status(e.status || 500).json({ error: e.message });
  }
});

// ── Import masivo de catálogo (CSV) ─────────────────────────────────────────
// El front parsea el archivo (apps/moda/src/lib/csv-import.ts) y manda filas ya
// tipadas. Reglas:
//  - UPSERT por SKU. Al actualizar solo se tocan las columnas que vienen en la
//    fila: un CSV de "sku,precio" no debe borrar costos ni códigos de barras.
//  - `existencia` es la INICIAL: solo se aplica si el SKU no tiene movimientos en
//    la sucursal. Reimportar un archivo viejo para cambiar precios no debe pisar
//    el stock que ya movieron las ventas (para eso está el conteo físico).
//  - `mayoreo` es UN escalón: reemplaza al que tenga el SKU si solo hay uno. Dejar
//    el viejo junto al nuevo cobraría de más (gana el de mayor mínimo). Si el SKU
//    tiene varios, se armaron a mano: solo se actualiza el del mismo mínimo.
//  - Una fila mala no tumba el lote: se reporta en `errors` con su posición.
const qty3 = z.number().nonnegative().max(999999999);
const importRowSchema = z.object({
  producto: z.string().trim().min(1).max(200),
  categoria: z.string().trim().max(120).optional(),
  marca: z.string().trim().max(120).optional(),
  sku: z.string().trim().min(1).max(120),
  codigo_barras: z.string().trim().max(64).optional(),
  precio: z.number().nonnegative().max(9999999999),
  costo: z.number().nonnegative().max(9999999999).optional(),
  talla: z.string().trim().max(60).optional(),
  color: z.string().trim().max(60).optional(),
  material: z.string().trim().max(60).optional(),
  estilo: z.string().trim().max(60).optional(),
  unidad: z.enum(UNITS).optional(),
  piezas_por_caja: z.number().positive().max(999999999).optional(),
  ubicacion: z.string().trim().max(60).optional(),
  proveedor: z.string().trim().max(120).optional(),
  existencia: qty3.optional(),
  minimo: qty3.optional(),
  precios: z.array(z.object({
    priceListId: z.string().min(1),
    precio: z.number().nonnegative().max(9999999999),
  })).max(20).optional(),
  mayoreo: z.object({
    desde: z.number().positive().max(999999999),
    precio: z.number().nonnegative().max(9999999999),
  }).optional(),
});
// Las filas se validan una por una más abajo, para poder reportar cada error.
const importSchema = z.object({
  locationId: z.string().optional(),
  rows: z.array(z.unknown()).min(1).max(500),
});
// Columna del CSV → campo de RetailSku.
const IMPORT_SKU_FIELDS = {
  codigo_barras: 'barcode', precio: 'price', costo: 'cost',
  talla: 'size', color: 'color', material: 'material', estilo: 'style',
  unidad: 'unitOfMeasure', piezas_por_caja: 'unitsPerPackage',
  ubicacion: 'binLocation', proveedor: 'supplierRef',
};

router.post('/catalog/import', requireRole(...ADMIN_ROLES), async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const body = importSchema.parse(req.body);
    const locationId = locationIdFrom(req, body.locationId);
    if (!locationId) return res.status(400).json({ error: 'Sucursal requerida' });
    await assertLocation(restaurantId, locationId);

    const summary = { productsCreated: 0, skusCreated: 0, skusUpdated: 0, stockSet: 0, stockSkipped: 0, listPrices: 0, tiers: 0, errors: [] };
    const valid = [];
    body.rows.forEach((raw, i) => {
      const parsed = importRowSchema.safeParse(raw);
      if (parsed.success) { valid.push({ row: parsed.data, pos: i + 1 }); return; }
      const issue = parsed.error.issues[0];
      summary.errors.push({
        row: i + 1,
        sku: typeof raw?.sku === 'string' ? raw.sku : undefined,
        message: `Dato inválido en "${issue.path.join('.') || 'fila'}"`,
      });
    });

    // Lo existente se lee de una vez por lote (y no por fila): con miles de SKUs
    // las consultas por fila harían expirar la petición.
    const [skus, products] = await Promise.all([
      prisma.retailSku.findMany({
        where: { restaurantId, sku: { in: [...new Set(valid.map((v) => v.row.sku))] } },
        select: { id: true, sku: true },
      }),
      prisma.retailProduct.findMany({
        where: { restaurantId, isActive: true, name: { in: [...new Set(valid.map((v) => v.row.producto))] } },
        select: { id: true, name: true },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    // Una lista ajena o borrada se rechaza antes de escribir nada.
    const listIds = [...new Set(valid.flatMap((v) => (v.row.precios || []).map((p) => p.priceListId)))];
    if (listIds.length) {
      const owned = await prisma.retailPriceList.count({ where: { restaurantId, id: { in: listIds } } });
      if (owned !== listIds.length) return res.status(404).json({ error: 'Una de las listas de precio ya no existe' });
    }
    const skuIdByCode = new Map(skus.map((s) => [s.sku, s.id]));
    const productIdByName = new Map();
    for (const p of products) if (!productIdByName.has(p.name)) productIdByName.set(p.name, p.id);
    const existingIds = skus.map((s) => s.id);
    const [moved, tiers] = existingIds.length
      ? await Promise.all([
        prisma.retailStockMovement.findMany({
          where: { restaurantId, locationId, skuId: { in: existingIds } },
          distinct: ['skuId'],
          select: { skuId: true },
        }),
        prisma.retailPriceTier.findMany({
          where: { restaurantId, skuId: { in: existingIds } },
          select: { id: true, skuId: true, minQty: true },
        }),
      ])
      : [[], []];
    const withHistory = new Set(moved.map((m) => m.skuId));
    const tiersBySku = new Map();
    for (const t of tiers) tiersBySku.set(t.skuId, [...(tiersBySku.get(t.skuId) || []), t]);

    const initialMovement = (qty, cost) => ({
      restaurantId,
      locationId,
      delta: qty,
      reason: 'PHYSICAL_COUNT',
      refType: 'retailCatalogImport',
      balanceAfter: qty,
      unitCostAtMove: cost ?? null,
      createdById: req.user?.id || null,
      notes: 'Existencia inicial al importar catálogo',
    });

    for (const { row, pos } of valid) {
      try {
        const skuData = {};
        for (const [col, field] of Object.entries(IMPORT_SKU_FIELDS)) {
          if (row[col] !== undefined && row[col] !== '') skuData[field] = row[col];
        }
        const qty = row.existencia;
        const prices = [...new Map((row.precios || []).map((p) => [p.priceListId, p.precio]))];
        const tierData = row.mayoreo && { minQty: row.mayoreo.desde, price: row.mayoreo.precio };
        const existingId = skuIdByCode.get(row.sku);

        if (existingId) {
          const setQty = qty !== undefined && !withHistory.has(existingId);
          const stock = {
            ...(setQty ? { qty } : {}),
            ...(row.minimo !== undefined ? { minQty: row.minimo } : {}),
          };
          let tierOp = [];
          if (tierData) {
            const current = tiersBySku.get(existingId) || [];
            const target = current.length === 1
              ? current[0]
              : current.find((t) => Number(t.minQty) === tierData.minQty);
            if (!target && current.length > 1) {
              summary.errors.push({ row: pos, sku: row.sku, message: 'Tiene varios precios de mayoreo: edítalos desde el botón Mayoreo' });
              continue;
            }
            tierOp = [target
              ? prisma.retailPriceTier.update({ where: { id: target.id }, data: tierData })
              : prisma.retailPriceTier.create({ data: { restaurantId, skuId: existingId, ...tierData } })];
          }
          await prisma.$transaction([
            prisma.retailSku.update({ where: { id: existingId }, data: skuData }),
            ...tierOp,
            ...prices.map(([priceListId, price]) => prisma.retailPriceListItem.upsert({
              where: { priceListId_skuId: { priceListId, skuId: existingId } },
              update: { price },
              create: { restaurantId, priceListId, skuId: existingId, price },
            })),
            // Sin fila de stock el SKU no aparece en el inventario de la sucursal.
            prisma.retailStockByLocation.upsert({
              where: { locationId_skuId: { locationId, skuId: existingId } },
              create: { restaurantId, locationId, skuId: existingId, qty: 0, minQty: 0, ...stock },
              update: stock,
            }),
            ...(setQty && qty > 0
              ? [prisma.retailStockMovement.create({ data: { skuId: existingId, ...initialMovement(qty, row.costo) } })]
              : []),
          ]);
          if (setQty && qty > 0) withHistory.add(existingId);
          if (setQty) summary.stockSet++;
          else if (qty !== undefined) summary.stockSkipped++;
          summary.skusUpdated++;
          summary.listPrices += prices.length;
          if (tierData) summary.tiers++;
          continue;
        }

        let productId = productIdByName.get(row.producto);
        if (!productId) {
          const product = await prisma.retailProduct.create({
            data: { restaurantId, name: row.producto, brand: row.marca || null, category: row.categoria || null },
            select: { id: true },
          });
          productId = product.id;
          productIdByName.set(row.producto, productId);
          summary.productsCreated++;
        }
        // Escritura anidada = una sola transacción: no puede quedar un SKU con
        // existencia y sin el movimiento que la explica.
        const created = await prisma.retailSku.create({
          data: {
            restaurantId,
            productId,
            sku: row.sku,
            ...skuData,
            stockBalances: { create: { restaurantId, locationId, qty: qty ?? 0, minQty: row.minimo ?? 0 } },
            ...(qty > 0 ? { movements: { create: initialMovement(qty, row.costo) } } : {}),
            ...(tierData ? { priceTiers: { create: { restaurantId, ...tierData } } } : {}),
            ...(prices.length
              ? { priceListItems: { create: prices.map(([priceListId, price]) => ({ restaurantId, priceListId, price })) } }
              : {}),
          },
          select: { id: true },
        });
        skuIdByCode.set(row.sku, created.id);
        if (qty > 0) withHistory.add(created.id);
        if (qty !== undefined) summary.stockSet++;
        summary.skusCreated++;
        summary.listPrices += prices.length;
        if (tierData) summary.tiers++;
      } catch (e) {
        if (e.code !== 'P2002') console.error('[retail import] fila', pos, e.message);
        summary.errors.push({
          row: pos,
          sku: row.sku,
          message: e.code === 'P2002' ? 'SKU o código de barras ya usado por otro producto' : 'No se pudo guardar esta fila',
        });
      }
    }
    summary.errors.sort((a, b) => a.row - b.row);
    res.json(summary);
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: 'Formato de importación inválido', details: e.errors.slice(0, 20) });
    res.status(e.status || 500).json({ error: e.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// RETAIL MULTIGIRO · mayoreo, compatibilidad y equivalencias
// Ver docs/plan-retail-multigiro.md (Fases 3 y 4).
// ═══════════════════════════════════════════════════════════════════════════

// Verifica que el SKU/producto sea del tenant ANTES de colgarle nada. El guard
// filtra por restaurantId, pero un id ajeno daría 500 por FK en vez de un 404
// claro — y confirmar la pertenencia es lo que impide escribir en otro tenant.
async function assertOwnedSku(restaurantId, skuId) {
  const sku = await prisma.retailSku.findFirst({ where: { id: skuId, restaurantId }, select: { id: true } });
  if (!sku) { const e = new Error('SKU retail no encontrado'); e.status = 404; throw e; }
  return sku;
}
async function assertOwnedProduct(restaurantId, productId) {
  const p = await prisma.retailProduct.findFirst({ where: { id: productId, restaurantId }, select: { id: true } });
  if (!p) { const e = new Error('Producto retail no encontrado'); e.status = 404; throw e; }
  return p;
}

// ── Fase 5 · Giro del tenant ────────────────────────────────────────────────
// Giros válidos. Debe coincidir con el tipo Giro de apps/moda/src/lib/giro.ts.
// La columna es texto libre (agregar un giro no cuesta migración), pero la
// ESCRITURA sí se valida: un valor arbitrario dejaría a la app cayendo al
// default ROPA sin explicar por qué.
const GIROS = ['ROPA', 'FERRETERIA', 'REFACCIONARIA', 'ABARROTES'];

router.put('/config/giro', requireRole(...ADMIN_ROLES), async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const { giro } = req.body || {};
    if (!GIROS.includes(giro)) {
      return res.status(400).json({ error: `giro invalido. Valores permitidos: ${GIROS.join(', ')}` });
    }
    // upsert: un tenant recién creado puede no tener fila de config todavía.
    const config = await prisma.restaurantConfig.upsert({
      where: { restaurantId },
      update: { retailGiro: giro },
      create: { restaurantId, retailGiro: giro },
      select: { retailGiro: true },
    });
    res.json({ giro: config.retailGiro });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// Datos de la tienda (salen en el ticket) y ajustes de la caja. Antes la
// pantalla de Configuración mostraba valores de muestra y "Guardar" no hacía
// nada; esto es lo que lee y escribe de verdad.
const storeConfigSchema = z.object({
  locationId: z.string().optional(),
  store: z.object({
    businessName: z.string().trim().min(1).max(120),
    address: z.string().trim().max(300),
    phone: z.string().trim().max(40),
    rfc: z.string().trim().max(13),
    footer: z.string().trim().max(300),
  }).partial().optional(),
  settings: settingsSchema.partial().optional(),
  logoUrl: z.string().trim().max(1000).regex(/^https:\/\/[^\s"'<>]+$/i, 'El logo debe ser una URL https').nullable().optional(),
});

router.put('/config/store', requireRole(...ADMIN_ROLES), async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const data = storeConfigSchema.parse(req.body);
    const locationId = locationIdFrom(req, data.locationId);
    if (data.store) {
      if (!locationId) return res.status(400).json({ error: 'Sucursal requerida' });
      const location = await assertLocation(restaurantId, locationId);
      await prisma.ticketConfig.upsert({
        where: { locationId },
        create: { locationId, ...data.store, businessName: data.store.businessName || location.name },
        update: data.store,
      });
    }
    if (data.logoUrl !== undefined) {
      await prisma.restaurant.update({ where: { id: restaurantId }, data: { logoUrl: data.logoUrl }, select: { id: true } });
    }
    let settings = null;
    if (data.settings) {
      const current = await prisma.restaurantConfig.findUnique({ where: { restaurantId }, select: { retailSettings: true } });
      settings = { ...readSettings(current?.retailSettings), ...data.settings };
      await prisma.restaurantConfig.upsert({
        where: { restaurantId },
        create: { restaurantId, retailSettings: settings },
        update: { retailSettings: settings },
      });
    }
    res.json({ ok: true, ...(settings ? { settings } : {}) });
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: 'Revisa los datos de la tienda', details: e.errors });
    res.status(e.status || 500).json({ error: e.message });
  }
});

// ── Listas de precio (tipo de cliente: Público / Contratista / …) ───────────
const priceListSchema = z.object({
  name: z.string().min(1),
  isDefault: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});
const priceListUpdateSchema = z.object({
  name: z.string().min(1).optional(),
  isDefault: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});
const priceListItemSchema = z.object({
  priceListId: z.string().min(1),
  skuId: z.string().min(1),
  price: z.number().nonnegative(),
});
// Alta masiva: "contratista = 8% abajo de catálogo" son N precios de un jalón.
// El cliente manda cada precio ya calculado en vez de un % — la regla de
// redondeo se ve en pantalla antes de escribir, y el servidor no adivina.
const priceListBulkSchema = z.object({
  priceListId: z.string().min(1),
  items: z.array(z.object({
    skuId: z.string().min(1),
    price: z.number().nonnegative(),
  })).min(1).max(500),
});

async function assertOwnedPriceList(restaurantId, priceListId) {
  const l = await prisma.retailPriceList.findFirst({ where: { id: priceListId, restaurantId }, select: { id: true } });
  if (!l) { const e = new Error('Lista de precios no encontrada'); e.status = 404; throw e; }
  return l;
}

router.get('/catalog/price-lists', async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const lists = await prisma.retailPriceList.findMany({
      where: { restaurantId },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    res.json(lists);
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

router.post('/catalog/price-lists', requireRole(...ADMIN_ROLES), async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const data = priceListSchema.parse(req.body);
    // Solo una default por restaurante: si ésta lo es, las demás dejan de serlo.
    // En transacción para que no queden dos (o cero) si algo falla en medio.
    const list = await prisma.$transaction(async (tx) => {
      if (data.isDefault) {
        await tx.retailPriceList.updateMany({ where: { restaurantId }, data: { isDefault: false } });
      }
      return tx.retailPriceList.create({
        data: {
          restaurantId,
          name: data.name.trim(),
          isDefault: data.isDefault ?? false,
          sortOrder: data.sortOrder ?? 0,
        },
      });
    });
    res.status(201).json(list);
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: 'Payload de lista invalido', details: e.errors });
    if (e.code === 'P2002') return res.status(409).json({ error: 'Ya existe una lista con ese nombre' });
    res.status(e.status || 500).json({ error: e.message });
  }
});

// Renombrar / reordenar / cambiar cuál preselecciona el POS. Sin esto la lista
// quedaba congelada en como se creó: `isDefault` solo se podía fijar al crearla.
router.put('/catalog/price-lists/:id', requireRole(...ADMIN_ROLES), async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const data = priceListUpdateSchema.parse(req.body);
    const { id } = req.params;

    const list = await prisma.$transaction(async (tx) => {
      const patch = {};
      if (data.name !== undefined) patch.name = data.name.trim();
      if (data.isDefault !== undefined) patch.isDefault = data.isDefault;
      if (data.sortOrder !== undefined) patch.sortOrder = data.sortOrder;

      // Solo una default por restaurante. Dentro de la transacción para que no
      // queden dos si algo falla entre el updateMany y el update.
      if (data.isDefault) {
        await tx.retailPriceList.updateMany({
          where: { restaurantId, id: { not: id } },
          data: { isDefault: false },
        });
      }
      // updateMany con restaurantId en el WHERE (no update by id): un id de otro
      // restaurante no matchea y sale 404, sin un read previo que sea TOCTOU.
      const { count } = await tx.retailPriceList.updateMany({ where: { id, restaurantId }, data: patch });
      if (!count) { const e = new Error('Lista no encontrada'); e.status = 404; throw e; }
      return tx.retailPriceList.findFirst({ where: { id, restaurantId } });
    });
    res.json(list);
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: 'Payload de lista invalido', details: e.errors });
    if (e.code === 'P2002') return res.status(409).json({ error: 'Ya existe una lista con ese nombre' });
    res.status(e.status || 500).json({ error: e.message });
  }
});

router.delete('/catalog/price-lists/:id', requireRole(...ADMIN_ROLES), async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const { count } = await prisma.retailPriceList.deleteMany({ where: { id: req.params.id, restaurantId } });
    if (!count) return res.status(404).json({ error: 'Lista no encontrada' });
    res.json({ ok: true });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// Precio de un SKU dentro de una lista. Upsert: capturar dos veces el mismo SKU
// es corregir el precio, no un error que deba dar 409.
router.put('/catalog/price-list-items', requireRole(...ADMIN_ROLES), async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const data = priceListItemSchema.parse(req.body);
    await Promise.all([
      assertOwnedPriceList(restaurantId, data.priceListId),
      assertOwnedSku(restaurantId, data.skuId),
    ]);
    const item = await prisma.retailPriceListItem.upsert({
      where: { priceListId_skuId: { priceListId: data.priceListId, skuId: data.skuId } },
      update: { price: data.price },
      create: { restaurantId, priceListId: data.priceListId, skuId: data.skuId, price: data.price },
    });
    res.json(item);
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: 'Payload de precio invalido', details: e.errors });
    res.status(e.status || 500).json({ error: e.message });
  }
});

// Escribe muchos precios de una lista en UNA transacción: o entra la tarifa
// completa o no entra nada. Un fallo a media captura dejaría a un contratista
// con la mitad del catálogo a precio de público.
router.put('/catalog/price-list-items/bulk', requireRole(...ADMIN_ROLES), async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const data = priceListBulkSchema.parse(req.body);
    await assertOwnedPriceList(restaurantId, data.priceListId);

    // Último gana: dos filas del mismo SKU en el payload es una corrección, no
    // un error — y así el upsert no compite consigo mismo dentro de la tx.
    const bySku = new Map(data.items.map((i) => [i.skuId, i.price]));

    // Propiedad de TODOS los SKUs en una sola consulta: 500 assertOwnedSku
    // secuenciales serían 500 round-trips.
    const owned = await prisma.retailSku.findMany({
      where: { restaurantId, id: { in: [...bySku.keys()] } },
      select: { id: true },
    });
    if (owned.length !== bySku.size) return res.status(404).json({ error: 'Algun SKU no pertenece a este restaurante' });

    await prisma.$transaction(
      [...bySku].map(([skuId, price]) => prisma.retailPriceListItem.upsert({
        where: { priceListId_skuId: { priceListId: data.priceListId, skuId } },
        update: { price },
        create: { restaurantId, priceListId: data.priceListId, skuId, price },
      })),
    );
    res.json({ ok: true, count: bySku.size });
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: 'Payload de precios invalido', details: e.errors });
    res.status(e.status || 500).json({ error: e.message });
  }
});

router.delete('/catalog/price-list-items/:id', requireRole(...ADMIN_ROLES), async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const { count } = await prisma.retailPriceListItem.deleteMany({ where: { id: req.params.id, restaurantId } });
    if (!count) return res.status(404).json({ error: 'Precio no encontrado' });
    res.json({ ok: true });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// ── Fase 3 · Precios por volumen (mayoreo) ──────────────────────────────────
const tierSchema = z.object({
  skuId: z.string().min(1),
  minQty: z.number().positive(),
  price: z.number().nonnegative(),
});

router.get('/catalog/skus/:id/price-tiers', async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    await assertOwnedSku(restaurantId, req.params.id);
    const tiers = await prisma.retailPriceTier.findMany({
      where: { restaurantId, skuId: req.params.id },
      orderBy: { minQty: 'asc' },
    });
    res.json(tiers);
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

router.post('/catalog/price-tiers', requireRole(...ADMIN_ROLES), async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const data = tierSchema.parse(req.body);
    await assertOwnedSku(restaurantId, data.skuId);
    const tier = await prisma.retailPriceTier.create({
      data: { restaurantId, skuId: data.skuId, minQty: data.minQty, price: data.price },
    });
    res.status(201).json(tier);
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: 'Payload de tier invalido', details: e.errors });
    if (e.code === 'P2002') return res.status(409).json({ error: 'Ya existe un precio para esa cantidad minima' });
    res.status(e.status || 500).json({ error: e.message });
  }
});

router.delete('/catalog/price-tiers/:id', requireRole(...ADMIN_ROLES), async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const { count } = await prisma.retailPriceTier.deleteMany({ where: { id: req.params.id, restaurantId } });
    if (!count) return res.status(404).json({ error: 'Tier no encontrado' });
    res.json({ ok: true });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// ── Fase 4 · Compatibilidad (fitment) ───────────────────────────────────────
const fitmentSchema = z.object({
  productId: z.string().min(1),
  make: z.string().min(1),
  model: z.string().optional(),
  yearFrom: z.number().int().optional(),
  yearTo: z.number().int().optional(),
  engine: z.string().optional(),
}).refine((d) => d.yearFrom == null || d.yearTo == null || d.yearFrom <= d.yearTo, {
  message: 'yearFrom no puede ser mayor que yearTo',
});

router.post('/catalog/fitments', requireRole(...ADMIN_ROLES), async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const data = fitmentSchema.parse(req.body);
    await assertOwnedProduct(restaurantId, data.productId);
    const fitment = await prisma.retailFitment.create({
      data: {
        restaurantId,
        productId: data.productId,
        make: data.make.trim(),
        model: data.model?.trim() || null,
        yearFrom: data.yearFrom ?? null,
        yearTo: data.yearTo ?? null,
        engine: data.engine?.trim() || null,
      },
    });
    res.status(201).json(fitment);
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: 'Payload de compatibilidad invalido', details: e.errors });
    res.status(e.status || 500).json({ error: e.message });
  }
});

router.delete('/catalog/fitments/:id', requireRole(...ADMIN_ROLES), async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const { count } = await prisma.retailFitment.deleteMany({ where: { id: req.params.id, restaurantId } });
    if (!count) return res.status(404).json({ error: 'Compatibilidad no encontrada' });
    res.json({ ok: true });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// ── Fase 4 · Equivalencias (cross-reference) ────────────────────────────────
const crossRefSchema = z.object({
  skuId: z.string().min(1),
  brand: z.string().optional(),
  partNumber: z.string().min(1),
});

router.post('/catalog/cross-refs', requireRole(...ADMIN_ROLES), async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const data = crossRefSchema.parse(req.body);
    await assertOwnedSku(restaurantId, data.skuId);
    const ref = await prisma.retailCrossRef.create({
      data: {
        restaurantId,
        skuId: data.skuId,
        brand: data.brand?.trim() || null,
        partNumber: data.partNumber.trim(),
      },
    });
    res.status(201).json(ref);
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: 'Payload de equivalencia invalido', details: e.errors });
    if (e.code === 'P2002') return res.status(409).json({ error: 'Esa equivalencia ya existe para el SKU' });
    res.status(e.status || 500).json({ error: e.message });
  }
});

router.delete('/catalog/cross-refs/:id', requireRole(...ADMIN_ROLES), async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const { count } = await prisma.retailCrossRef.deleteMany({ where: { id: req.params.id, restaurantId } });
    if (!count) return res.status(404).json({ error: 'Equivalencia no encontrada' });
    res.json({ ok: true });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// ── Fase 4 · Búsqueda por equivalencia o compatibilidad ─────────────────────
// El mostrador de una refaccionaria busca por número de parte de OTRA marca o
// por el coche del cliente. Es server-side (a diferencia del escaneo del POS,
// que filtra el catálogo ya cargado en memoria) porque estas tablas no viajan
// en GET /catalog: crecen mucho más que el catálogo.
router.get('/catalog/search', async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const { partNumber, make, model, year } = req.query;

    if (partNumber) {
      const refs = await prisma.retailCrossRef.findMany({
        where: { restaurantId, partNumber: { equals: String(partNumber), mode: 'insensitive' } },
        include: { sku: { include: { product: true } } },
        take: 50,
      });
      return res.json({ skus: refs.map((r) => withoutCost(req, r.sku)) });
    }

    if (make) {
      const yearNum = year ? Number(year) : null;
      const fitments = await prisma.retailFitment.findMany({
        where: {
          restaurantId,
          make: { equals: String(make), mode: 'insensitive' },
          ...(model ? { model: { equals: String(model), mode: 'insensitive' } } : {}),
          // Rango abierto por ambos lados: null = "aplica siempre por ese lado".
          ...(Number.isFinite(yearNum) && yearNum
            ? {
              AND: [
                { OR: [{ yearFrom: null }, { yearFrom: { lte: yearNum } }] },
                { OR: [{ yearTo: null }, { yearTo: { gte: yearNum } }] },
              ],
            }
            : {}),
        },
        include: { product: { include: { skus: { where: { isActive: true } } } } },
        take: 50,
      });
      return res.json({ skus: fitments.flatMap((f) => f.product.skus.map((k) => withoutCost(req, k))) });
    }

    return res.status(400).json({ error: 'Indica partNumber o make' });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

router.get('/stock', async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    const locationId = locationIdFrom(req, req.query.locationId);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const where = { restaurantId };
    if (locationId) where.locationId = locationId;
    const rows = await prisma.retailStockByLocation.findMany({
      where,
      include: {
        location: { select: { id: true, name: true, isCentralWarehouse: true } },
        sku: { include: { product: true } },
      },
      orderBy: [{ locationId: 'asc' }, { skuId: 'asc' }],
    });
    res.json(isAdmin(req) ? rows : rows.map((r) => ({ ...r, sku: withoutCost(req, r.sku) })));
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

// Configurar existencia mínima por SKU y sucursal (alertas de stock bajo).
const minQtySchema = z.object({
  locationId: z.string().optional(),
  skuId: z.string().min(1),
  minQty: z.number().nonnegative(),
});

router.put('/stock/min-qty', requireRole(...ADMIN_ROLES), async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const data = minQtySchema.parse(req.body);
    const locationId = locationIdFrom(req, data.locationId);
    if (!locationId) return res.status(400).json({ error: 'Sucursal requerida' });
    await Promise.all([
      assertLocation(restaurantId, locationId),
      assertOwnedSku(restaurantId, data.skuId),
    ]);
    const row = await prisma.retailStockByLocation.upsert({
      where: { locationId_skuId: { locationId, skuId: data.skuId } },
      create: { restaurantId, locationId, skuId: data.skuId, qty: 0, minQty: data.minQty },
      update: { minQty: data.minQty },
    });
    res.json(row);
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: 'Payload de stock minimo invalido', details: e.errors });
    res.status(e.status || 500).json({ error: e.message });
  }
});

router.post('/sales', async (req, res) => {
  try {
    const result = await createRetailSale(req.body, req);
    res.status(result.idempotent ? 200 : 201).json(result);
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: 'Payload de venta invalido', details: e.errors });
    res.status(e.status || 500).json({ error: e.message, ...(typeof e.code === 'string' && e.status ? { code: e.code } : {}) });
  }
});

router.get('/sales', async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    const locationId = locationIdFrom(req, req.query.locationId);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const where = { restaurantId };
    if (locationId) where.locationId = locationId;

    // Filtro por día NATURAL en hora local (America/Mexico_City), no UTC. Sin
    // esto el dashboard calculaba "hoy" con new Date().toISOString(): después de
    // las 18:00 de México el día UTC ya saltó, así que la venta de la tarde caía
    // en "mañana" y desaparecía de "Ventas del día". `day=today` o `day=YYYY-MM-DD`.
    // El cliente ya NO filtra ni suma una lista truncada — el corte del día lo
    // hace la BD, que es la única forma de no perder ventas cuando pasan de 200.
    // Solo 'today' o 'YYYY-MM-DD'. Cualquier otra cosa se ignora en vez de
    // reventar: localDayRange('basura') hace new Date('basura') → Invalid Date y
    // formatToParts tira RangeError. Validar aquí evita un 500 por un query param
    // malformado (y que un fuzz de la URL tumbe el listado).
    let dayFilter = false;
    const dayParam = req.query.day === 'today' ? undefined
      : /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.day || '')) ? String(req.query.day)
      : null; // marca "param presente pero inválido"
    if (req.query.day && dayParam !== null) {
      const { from, to } = localDayRange(dayParam);
      where.createdAt = { gte: from, lte: to };
      dayFilter = true;
    }

    // Búsqueda en el servidor: un ticket de hace un mes no está en "las últimas
    // 40", que era lo único donde se podía buscar para devolver o reimprimir.
    const q = String(req.query.q || '').trim().slice(0, 60);
    if (q) {
      where.OR = [
        { folio: { contains: q, mode: 'insensitive' } },
        { customerName: { contains: q, mode: 'insensitive' } },
        { customerPhone: { contains: q } },
      ];
    }
    if (req.query.invoice === 'REQUESTED') where.invoiceStatus = 'REQUESTED';

    const sales = await prisma.retailSale.findMany({
      where,
      include: { lines: true, payments: true, returns: true, location: { select: { id: true, name: true } } },
      orderBy: { createdAt: 'desc' },
      // Con filtro de día el universo ya está acotado a un día ⇒ tope alto para no
      // truncar el total (el bug de "solo las primeras 40" de "Ventas del día").
      // Sin filtro (p. ej. la pantalla de devoluciones) sigue el tope conservador.
      take: dayFilter ? 2000 : Math.min(Number(req.query.limit) || 80, 200),
    });
    res.json(sales.map((sale) => publicSale(req, sale)));
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

router.post('/sales/:saleId/cancel', requireCorrection, async (req, res) => {
  try {
    res.json(await reverseRetailSale(req, 'cancel'));
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: 'Datos de cancelación inválidos', details: e.errors });
    res.status(e.status || 500).json({ error: e.message, ...(e.status && e.code ? { code: e.code } : {}) });
  }
});

router.post('/sales/:saleId/return', requireCorrection, async (req, res) => {
  try {
    res.json(await reverseRetailSale(req, 'return'));
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: 'Datos de devolución inválidos', details: e.errors });
    res.status(e.status || 500).json({ error: e.message, ...(e.status && e.code ? { code: e.code } : {}) });
  }
});

// ── Factura ──────────────────────────────────────────────────────────────────
// La caja captura los datos fiscales y la venta queda "por facturar". El timbre
// lo hace el contador o el portal del negocio: aquí NO se emite CFDI. Cuando ya
// existe, un administrador guarda el folio fiscal (UUID).
const invoiceSchema = z.object({
  rfc: z.string().trim().toUpperCase().regex(/^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/, 'RFC inválido'),
  legalName: z.string().trim().min(2).max(250),
  taxRegime: z.string().trim().regex(/^\d{3}$/, 'Régimen fiscal inválido'),
  postalCode: z.string().trim().regex(/^\d{5}$/, 'Código postal inválido'),
  cfdiUse: z.string().trim().toUpperCase().regex(/^[A-Z]{1,2}\d{2}$/, 'Uso de CFDI inválido'),
  email: z.string().trim().email('Correo inválido').optional().or(z.literal('')),
});

router.post('/sales/:saleId/invoice-request', async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const data = invoiceSchema.parse(req.body);
    const upd = await prisma.retailSale.updateMany({
      where: {
        id: req.params.saleId,
        restaurantId,
        status: { in: ['COMPLETED', 'PARTIAL_RETURN'] },
        // Una factura ya emitida no se pisa con otra solicitud.
        OR: [{ invoiceStatus: null }, { invoiceStatus: 'REQUESTED' }],
      },
      data: { invoiceStatus: 'REQUESTED', invoiceData: data },
    });
    if (upd.count === 0) return res.status(409).json({ error: 'Esta venta no se puede facturar: no existe, está devuelta o ya tiene factura' });
    res.json({ ok: true, invoiceStatus: 'REQUESTED' });
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: e.issues?.[0]?.message || 'Datos fiscales inválidos' });
    res.status(e.status || 500).json({ error: e.message });
  }
});

router.put('/sales/:saleId/invoice', requireRole(...ADMIN_ROLES), async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const { uuid } = z.object({ uuid: z.string().trim().uuid('El folio fiscal no es válido') }).parse(req.body);
    const upd = await prisma.retailSale.updateMany({
      where: { id: req.params.saleId, restaurantId, invoiceStatus: 'REQUESTED' },
      data: { invoiceStatus: 'ISSUED', invoiceUuid: uuid.toUpperCase() },
    });
    if (upd.count === 0) return res.status(409).json({ error: 'La venta no tiene una factura pendiente' });
    res.json({ ok: true, invoiceStatus: 'ISSUED' });
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: e.issues?.[0]?.message || 'Folio fiscal inválido' });
    res.status(e.status || 500).json({ error: e.message });
  }
});

router.post('/transfers', requireRole(...ADMIN_ROLES), async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const fromLocationId = locationIdFrom(req, req.body.fromLocationId);
    if (!fromLocationId) return res.status(400).json({ error: 'Sucursal origen requerida' });
    await assertLocation(restaurantId, fromLocationId);

    const items = Array.isArray(req.body.items) ? req.body.items : [];
    if (!items.length) return res.status(400).json({ error: 'items requerido' });

    const skuIds = [...new Set(items.map((it) => it.skuId))];
    const toLocationIds = [...new Set(items.map((it) => it.toLocationId))];
    const [skus, destLocations] = await Promise.all([
      prisma.retailSku.findMany({ where: { restaurantId, id: { in: skuIds }, isActive: true } }),
      prisma.location.findMany({ where: { restaurantId, id: { in: toLocationIds }, isActive: true }, select: { id: true } }),
    ]);
    if (skus.length !== skuIds.length) return res.status(400).json({ error: 'Uno o mas SKUs no pertenecen al restaurante' });
    if (destLocations.length !== toLocationIds.length) return res.status(400).json({ error: 'Una o mas sucursales destino son invalidas' });
    const skuMap = new Map(skus.map((sku) => [sku.id, sku]));

    const needed = new Map();
    for (const item of items) {
      if (item.toLocationId === fromLocationId) return res.status(400).json({ error: 'Origen y destino no pueden ser iguales' });
      const qty = assertPositiveQty(item.qty);
      needed.set(item.skuId, (needed.get(item.skuId) || 0) + qty);
    }

    for (const [skuId, qty] of needed) {
      const balance = await prisma.retailStockByLocation.findUnique({
        where: { locationId_skuId: { locationId: fromLocationId, skuId } },
        select: { qty: true },
      });
      if (!balance || Number(balance.qty) < qty) {
        return res.status(409).json({ error: `Stock insuficiente para SKU ${skuMap.get(skuId)?.sku || skuId}` });
      }
    }

    const result = await prisma.$transaction(async (tx) => {
      const transfer = await tx.retailTransfer.create({
        data: {
          restaurantId,
          fromLocationId,
          notes: req.body.notes || null,
          totalCost: items.reduce((sum, item) => sum + assertPositiveQty(item.qty) * Number(skuMap.get(item.skuId)?.cost || 0), 0),
          createdById: req.user?.id || null,
          completedAt: new Date(),
        },
      });

      for (const item of items) {
        const sku = skuMap.get(item.skuId);
        const qty = assertPositiveQty(item.qty);
        const dec = await tx.retailStockByLocation.updateMany({
          where: { locationId: fromLocationId, skuId: sku.id, qty: { gte: qty } },
          data: { qty: { decrement: qty } },
        });
        if (dec.count === 0) {
          const err = new Error(`Stock insuficiente para ${sku.sku}`);
          err.status = 409;
          throw err;
        }
        const out = await tx.retailStockByLocation.findUnique({
          where: { locationId_skuId: { locationId: fromLocationId, skuId: sku.id } },
          select: { qty: true },
        });
        await tx.retailStockMovement.create({
          data: {
            restaurantId,
            locationId: fromLocationId,
            skuId: sku.id,
            delta: -qty,
            reason: 'TRANSFER_OUT',
            refType: 'retailTransfer',
            refId: transfer.id,
            balanceAfter: Number(out.qty),
            unitCostAtMove: Number(sku.cost || 0),
            createdById: req.user?.id || null,
            notes: `Traspaso retail a ${item.toLocationId}`,
          },
        });

        const dest = await tx.retailStockByLocation.upsert({
          where: { locationId_skuId: { locationId: item.toLocationId, skuId: sku.id } },
          create: { restaurantId, locationId: item.toLocationId, skuId: sku.id, qty: 0, minQty: 0 },
          update: {},
          select: { id: true },
        });
        const incoming = await tx.retailStockByLocation.update({
          where: { id: dest.id },
          data: { qty: { increment: qty } },
          select: { qty: true },
        });
        await tx.retailStockMovement.create({
          data: {
            restaurantId,
            locationId: item.toLocationId,
            skuId: sku.id,
            delta: qty,
            reason: 'TRANSFER_IN',
            refType: 'retailTransfer',
            refId: transfer.id,
            balanceAfter: Number(incoming.qty),
            unitCostAtMove: Number(sku.cost || 0),
            createdById: req.user?.id || null,
            notes: 'Traspaso retail recibido',
          },
        });
        await tx.retailTransferItem.create({
          data: {
            transferId: transfer.id,
            skuId: sku.id,
            toLocationId: item.toLocationId,
            qty,
            unitCostAtMove: Number(sku.cost || 0),
          },
        });
      }

      return tx.retailTransfer.findUnique({
        where: { id: transfer.id },
        include: { items: true },
      });
    });

    res.status(201).json(result);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

router.post('/counts', requireRole(...ADMIN_ROLES), async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    const locationId = locationIdFrom(req, req.body.locationId);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    if (!locationId) return res.status(400).json({ error: 'Sucursal requerida' });
    await assertLocation(restaurantId, locationId);
    const items = Array.isArray(req.body.items) ? req.body.items : [];
    if (!items.length) return res.status(400).json({ error: 'items requerido' });
    // Cada SKU contado debe ser del tenant: sin esto un skuId ajeno creaba una
    // fila de stock propia apuntando al SKU de otro restaurante.
    const countSkuIds = [...new Set(items.map((i) => String(i.skuId || '')))];
    const ownedCount = await prisma.retailSku.count({ where: { restaurantId, id: { in: countSkuIds } } });
    if (ownedCount !== countSkuIds.length) return res.status(404).json({ error: 'Uno o mas SKUs no existen' });

    const result = await prisma.$transaction(async (tx) => {
      const movements = [];
      for (const item of items) {
        const countedQty = Math.max(toNumber(item.countedQty), 0);
        const balance = await tx.retailStockByLocation.upsert({
          where: { locationId_skuId: { locationId, skuId: item.skuId } },
          create: { restaurantId, locationId, skuId: item.skuId, qty: 0, minQty: 0 },
          update: {},
          select: { id: true, qty: true },
        });
        const delta = countedQty - Number(balance.qty);
        const updated = await tx.retailStockByLocation.update({
          where: { id: balance.id },
          data: { qty: countedQty },
          select: { qty: true },
        });
        const movement = await tx.retailStockMovement.create({
          data: {
            restaurantId,
            locationId,
            skuId: item.skuId,
            delta,
            reason: 'PHYSICAL_COUNT',
            refType: 'retailPhysicalCount',
            refId: req.body.clientCountId || null,
            balanceAfter: Number(updated.qty),
            createdById: req.user?.id || null,
            notes: req.body.notes || null,
          },
        });
        movements.push(movement);
      }
      return movements;
    });

    res.status(201).json({ movements: result });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

router.post('/devices/register', async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    const locationId = locationIdFrom(req, req.body.locationId);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    if (!locationId) return res.status(400).json({ error: 'Sucursal requerida' });
    await assertLocation(restaurantId, locationId);
    if (!req.body.deviceKey) return res.status(400).json({ error: 'deviceKey requerido' });

    const device = await prisma.retailDevice.upsert({
      where: { restaurantId_deviceKey: { restaurantId, deviceKey: String(req.body.deviceKey) } },
      create: {
        restaurantId,
        locationId,
        deviceKey: String(req.body.deviceKey),
        name: String(req.body.name || 'Caja Windows'),
        platform: String(req.body.platform || 'WINDOWS'),
        lastSyncAt: new Date(),
      },
      update: {
        restaurantId,
        locationId,
        name: req.body.name ? String(req.body.name) : undefined,
        platform: req.body.platform ? String(req.body.platform) : undefined,
        isActive: true,
        lastSyncAt: new Date(),
      },
    });
    res.status(201).json(device);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

router.get('/sync/bootstrap', async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    const locationId = locationIdFrom(req, req.query.locationId);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    if (!locationId) return res.status(400).json({ error: 'Sucursal requerida' });
    await assertLocation(restaurantId, locationId);

    const [products, stock, employees] = await Promise.all([
      prisma.retailProduct.findMany({
        where: { restaurantId, isActive: true },
        include: { skus: { where: { isActive: true } } },
      }),
      prisma.retailStockByLocation.findMany({ where: { restaurantId, locationId } }),
      prisma.employee.findMany({
        where: { locationId, isActive: true },
        // offlinePin (SHA256) basta para validar el PIN offline en la caja.
        // NUNCA exponer el hash bcrypt `pin` a los dispositivos (mismo criterio
        // que employees.routes.js, que lo strippea antes de responder).
        select: { id: true, name: true, role: true, offlinePin: true },
      }),
    ]);

    res.json({
      products: isAdmin(req) ? products : products.map((p) => ({ ...p, skus: p.skus.map((k) => withoutCost(req, k)) })),
      stock, employees, serverTime: new Date().toISOString(),
    });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

router.post('/sync/outbox', async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const events = Array.isArray(req.body.events) ? req.body.events : [];
    if (!events.length) return res.status(400).json({ error: 'events requerido' });

    const results = [];
    for (const event of events) {
      if (!event.clientEventId || !event.eventType) {
        results.push({ ok: false, error: 'Evento incompleto' });
        continue;
      }
      const existing = await prisma.retailSyncOutbox.findFirst({
        where: { restaurantId, clientEventId: String(event.clientEventId) },
      });
      if (existing?.status === 'APPLIED') {
        results.push({ ok: true, clientEventId: event.clientEventId, idempotent: true });
        continue;
      }

      await prisma.retailSyncOutbox.upsert({
        where: { restaurantId_clientEventId: { restaurantId, clientEventId: String(event.clientEventId) } },
        create: {
          restaurantId,
          clientEventId: String(event.clientEventId),
          eventType: String(event.eventType),
          payload: event.payload || {},
        },
        update: { attempts: { increment: 1 }, lastError: null },
      });

      try {
        let applied = null;
        if (event.eventType === 'retail.sale.completed') {
          applied = await createRetailSale(event.payload, req);
        } else {
          throw new Error(`eventType no soportado: ${event.eventType}`);
        }
        await prisma.retailSyncOutbox.update({
          where: { restaurantId_clientEventId: { restaurantId, clientEventId: String(event.clientEventId) } },
          data: { status: 'APPLIED', appliedAt: new Date(), lastError: null },
        });
        results.push({ ok: true, clientEventId: event.clientEventId, applied });
      } catch (applyErr) {
        await prisma.retailSyncOutbox.update({
          where: { restaurantId_clientEventId: { restaurantId, clientEventId: String(event.clientEventId) } },
          data: { status: 'FAILED', lastError: applyErr.message },
        });
        results.push({ ok: false, clientEventId: event.clientEventId, error: applyErr.message });
      }
    }

    res.json({ results });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

// ── Clientes, crédito y abonos ───────────────────────────────────────────────
router.use('/customers', require('./retail-customers.routes')({ ADMIN_ROLES, restaurantIdFrom, locationIdFrom, assertLocation }));

// ── Caja / turno retail ──────────────────────────────────────────────────────

// Corte ciego: con cualquiera de estas cifras el cajero deduce cuánto "debe"
// haber en el cajón, así que se ocultan todas juntas.
function hideBlind(data) {
  const {
    expectedCash, difference, totalCashSales, totalCardSales, totalTransferSales, totalCourtesySales,
    totalCreditSales, totalQrSales, totalMsiSales, totalCreditPaid, totalCreditPaidCash, totalCashRefunds,
    totalCardRefunds, totalTransferRefunds, ...rest
  } = data;
  return { ...rest, blindHidden: true };
}

// Salidas y gastos sacan dinero del cajón: el motivo es obligatorio para que el
// corte se pueda auditar. Las entradas (feria, cambio) pueden ir sin motivo.
const cashMovementSchema = z.object({
  type: z.enum(['CASH_IN', 'CASH_OUT', 'EXPENSE']),
  amount: z.number().positive(),
  reason: z.string().optional(),
  category: z.string().optional(),
}).refine((d) => d.type === 'CASH_IN' || (d.reason || '').trim().length >= 3, {
  message: 'El motivo es obligatorio para salidas y gastos (mínimo 3 caracteres)',
  path: ['reason'],
});

// Abre una caja para la sucursal. Una sola ABIERTA por sucursal a la vez.
router.post('/shifts/open', async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    const locationId = locationIdFrom(req, req.body.locationId);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    if (!locationId) return res.status(400).json({ error: 'Sucursal requerida' });
    await assertLocation(restaurantId, locationId);

    const existing = await prisma.retailCashShift.findFirst({
      where: { restaurantId, locationId, status: 'OPEN' },
      select: { id: true },
    });
    if (existing) return res.status(409).json({ error: 'Ya hay una caja abierta en esta sucursal', shiftId: existing.id });

    let deviceId = null;
    if (req.body.deviceId) {
      const device = await prisma.retailDevice.findFirst({ where: { id: req.body.deviceId, restaurantId }, select: { id: true } });
      deviceId = device?.id || null;
    } else if (req.body.device?.deviceKey) {
      const device = await getOrCreateDevice(prisma, restaurantId, locationId, req.body.device);
      deviceId = device?.id || null;
    }

    const config = await prisma.restaurantConfig.findUnique({ where: { restaurantId }, select: { retailSettings: true } });
    const settings = readSettings(config?.retailSettings);

    const shift = await prisma.retailCashShift.create({
      data: {
        restaurantId,
        locationId,
        deviceId,
        openedById: req.user?.id || null,
        openedByName: req.user?.name || null,
        openingFloat: Math.max(toNumber(req.body.openingFloat), 0),
        // El corte ciego lo decide el dueño: a un cajero no se le pregunta si
        // quiere que lo revisen a ciegas.
        blindClose: isAdmin(req) && req.body.blindClose !== undefined
          ? Boolean(req.body.blindClose)
          : settings.blindClose,
      },
    });
    res.status(201).json(shift);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

// Caja abierta de la sucursal (para reanudar al entrar a la app).
router.get('/shifts/active', async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    const locationId = locationIdFrom(req, req.query.locationId);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    if (!locationId) return res.status(400).json({ error: 'Sucursal requerida' });
    const shift = await prisma.retailCashShift.findFirst({
      where: { restaurantId, locationId, status: 'OPEN' },
      include: { movements: { orderBy: { createdAt: 'asc' } } },
    });
    res.json({ shift: shift || null });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

// Entrada / salida / gasto de efectivo durante el turno.
router.post('/shifts/:id/cash-movement', async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const data = cashMovementSchema.parse(req.body);
    const shift = await prisma.retailCashShift.findFirst({
      where: { id: req.params.id, restaurantId },
      select: { id: true, status: true },
    });
    if (!shift) return res.status(404).json({ error: 'Caja no encontrada' });
    if (shift.status !== 'OPEN') return res.status(409).json({ error: 'La caja ya esta cerrada' });
    const movement = await prisma.retailCashMovement.create({
      data: {
        shiftId: shift.id,
        type: data.type,
        amount: data.amount,
        reason: data.reason ? data.reason.trim() : null,
        category: data.category || null,
        createdById: req.user?.id || null,
      },
    });
    res.status(201).json(movement);
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: e.errors?.[0]?.message || 'Movimiento invalido', details: e.errors });
    res.status(e.status || 500).json({ error: e.message });
  }
});

// Cierra la caja: calcula esperado (float + ventas efectivo + entradas - salidas)
// vs contado y congela snapshots. Solo en la transición real OPEN → CLOSED.
// El cajero entrega su propia caja: puede cerrar el turno de SU sucursal.
router.post('/shifts/:id/close', async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const countedCash = Math.max(toNumber(req.body.countedCash), 0);
    const closeNotes = String(req.body.notes || '').trim();

    const result = await prisma.$transaction(async (tx) => {
      const shift = await tx.retailCashShift.findFirst({ where: { id: req.params.id, restaurantId } });
      const foreign = shift && !isAdmin(req) && req.user?.locationId && shift.locationId !== req.user.locationId;
      if (!shift || foreign) { const e = new Error('Caja no encontrada'); e.status = 404; throw e; }
      if (shift.status !== 'OPEN') { const e = new Error('La caja ya esta cerrada'); e.status = 409; throw e; }

      // Mismo cálculo que el corte en vivo (fuente única). Las ventas canceladas/
      // devueltas quedan fuera (su par +/- neteaba a 0 en la gaveta de todos modos).
      const t = await computeShiftTotals(tx, shift.id, shift.openingFloat);
      const difference = Number((countedCash - t.expectedCash).toFixed(2));

      // UPDATE guardado contra doble cierre concurrente: solo cierra si SIGUE OPEN.
      // El check de arriba es read-then-act; este updateMany condicional serializa.
      const guard = await tx.retailCashShift.updateMany({
        where: { id: shift.id, status: 'OPEN' },
        data: {
          status: 'CLOSED',
          closedAt: new Date(),
          closedById: req.user?.id || null,
          countedCash,
          difference,
          ...shiftSnapshot(t),
          notes: [shift.notes, closeNotes].filter(Boolean).join('\n') || null,
        },
      });
      if (guard.count === 0) { const e = new Error('La caja ya esta cerrada'); e.status = 409; throw e; }
      return tx.retailCashShift.findUnique({ where: { id: shift.id }, include: { movements: true } });
    });

    // Correo del corte de TIENDA al dueño (best-effort, no se await-ea). Mismo
    // mecanismo/config que el restaurante (cashCutEmailEnabled + cashCutEmails),
    // mapeando los campos del corte retail. El cierre ya está confirmado: un
    // fallo de correo nunca debe bloquear la respuesta ni revertir el cierre.
    sendCashCutEmail({
      restaurantId: result.restaurantId,
      locationId: result.locationId,
      closedByName: req.user?.name || result.openedByName || 'Cajero',
      closedAt: result.closedAt,
      moduleLabel: 'Tienda',
      adminUrl: null, // los cortes de retail se ven en la app de tienda, no en /admin
      cut: {
        ordersCount: result.salesCount,
        totalCash: result.totalCashSales,
        totalCard: result.totalCardSales,
        totalTransfer: result.totalTransferSales,
        totalCourtesy: 0,
        totalSales:
          Number(result.totalCashSales) + Number(result.totalCardSales) + Number(result.totalTransferSales)
          + Number(result.totalCreditSales),
        openingFloat: result.openingFloat,
        // Los abonos en efectivo son entrada de caja; lo devuelto de ventas
        // anteriores, salida. Así el correo cuadra con el esperado.
        totalCashIn: Number(result.totalCashIn) + Number(result.totalCreditPaidCash),
        totalExpenses: Number(result.totalCashOut) + Number(result.totalCashRefunds),
        expectedCash: result.expectedCash,
        closingFloat: result.countedCash,
        variance: result.difference == null ? null : Number(result.difference),
        notes: result.notes,
      },
    }).catch((e) => console.error('[cash-cut-email][retail]', e?.message || e));

    // Corte ciego: el cajero no ve esperado/diferencia al cerrar; el supervisor
    // los consulta con GET /shifts/:id.
    if (result.blindClose && !isAdmin(req)) return res.json({ shift: hideBlind(result) });
    res.json({ shift: result });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

// Lista de cajas (reporte).
router.get('/shifts', async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    const locationId = locationIdFrom(req, req.query.locationId);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const where = { restaurantId };
    if (locationId) where.locationId = locationId;
    if (req.query.status) where.status = String(req.query.status);
    const shifts = await prisma.retailCashShift.findMany({
      where,
      orderBy: { openedAt: 'desc' },
      take: Math.min(Number(req.query.limit) || 50, 200),
    });
    res.json(shifts.map((s) => (s.blindClose && !isAdmin(req) ? hideBlind(s) : s)));
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

// Detalle de una caja (incluye esperado/diferencia aunque sea corte ciego).
router.get('/shifts/:id', async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const shift = await prisma.retailCashShift.findFirst({
      where: { id: req.params.id, restaurantId },
      include: {
        movements: { orderBy: { createdAt: 'asc' } },
        location: { select: { id: true, name: true } },
      },
    });
    if (!shift) return res.status(404).json({ error: 'Caja no encontrada' });
    // Corte ciego: el cajero NO ve esperado/diferencia/ventas; solo un admin. Cierra
    // la fuga por la que un CASHIER leía aquí lo que el cierre ciego le ocultaba.
    if (shift.blindClose && !isAdmin(req)) return res.json(hideBlind(shift));
    res.json(shift);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

// Corte EN VIVO de la caja (totales calculados, no snapshot): para mostrar el
// turno en curso y el esperado antes de cerrar. Respeta el corte ciego.
router.get('/shifts/:id/summary', async (req, res) => {
  try {
    const restaurantId = restaurantIdFrom(req);
    if (!restaurantId) return res.status(400).json({ error: 'Restaurante no identificado' });
    const shift = await prisma.retailCashShift.findFirst({
      where: { id: req.params.id, restaurantId },
      include: { movements: { orderBy: { createdAt: 'asc' } }, location: { select: { id: true, name: true } } },
    });
    if (!shift) return res.status(404).json({ error: 'Caja no encontrada' });
    const totals = await computeShiftTotals(prisma, shift.id, shift.openingFloat);
    if (shift.blindClose && !isAdmin(req)) {
      return res.json({ shift: hideBlind(shift), totals: hideBlind(totals) });
    }
    res.json({ shift, totals });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

module.exports = router;
