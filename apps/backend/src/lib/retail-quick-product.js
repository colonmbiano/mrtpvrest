'use strict';

// Alta y captura de precio desde la caja. A diferencia del panel (producto, SKU
// y conteo en tres llamadas), aquí todo entra o nada entra: un código repetido o
// un corte de red a medio camino no deja un producto vacío en el catálogo.

const { z } = require('zod');
const { prisma } = require('@mrtpvrest/database');
const { boundSoldAt } = require('./retail-shift');

const text = (max) => z.string().trim().max(max).nullish().transform((v) => v || null);

// Solo https: javascript: y data: terminarían en un <img src>.
const photo = text(1000).refine((u) => !u || /^https:\/\/[^\s]+$/i.test(u), { message: 'La foto debe ser una URL https' });
const photoSchema = z.object({ imageUrl: photo.refine(Boolean, { message: 'Falta la foto' }) });

// Los campos que se editan. `base` trae los mismos, como los veía la caja.
const FIELDS = ['name', 'category', 'brand', 'barcode', 'imageUrl', 'price', 'unitOfMeasure'];

const quickProductSchema = (units) => z.object({
  name: z.string().trim().min(1).max(200),
  category: text(120),
  brand: text(120),
  barcode: text(64),
  imageUrl: photo,
  // Se redondea ANTES de comparar: 0.001 se guardaría como $0.00.
  price: z.number().max(9999999999).transform((n) => Math.round(n * 100) / 100).refine((n) => n > 0, { message: 'El precio debe ser mayor a $0' }),
  unitOfMeasure: z.enum(units).optional(),
  // Ausente = no tocar la existencia.
  qty: z.number().nonnegative().max(999999999).optional(),
  locationId: z.string().optional(),
  // ── Captura sin internet ──
  // Id que la caja le puso al producto: con él se vende antes de sincronizar y
  // reenviar el alta no lo duplica.
  clientSkuId: z.string().uuid().optional(),
  // Cuándo se contó la existencia: lo vendido después no se borra.
  countedAt: z.string().datetime().optional(),
  // Lo que la caja veía al editar: solo se escribe lo que de verdad cambió.
  base: z.object(Object.fromEntries(FIELDS.map((k) => [k, z.union([z.string(), z.number()]).nullish()]))).nullish(),
});

const include = (locationId) => ({
  product: { select: { id: true, name: true, category: true, brand: true, imageUrl: true, isActive: true } },
  stockBalances: { where: { locationId: locationId || '' }, select: { qty: true } },
});

/** Lo que la caja necesita para mostrar o completar un producto. Sin costo. */
const toItem = (s) => ({
  skuId: s.id,
  productId: s.product.id,
  name: s.product.name,
  category: s.product.category,
  brand: s.product.brand,
  imageUrl: s.imageUrl || s.product.imageUrl,
  sku: s.sku,
  barcode: s.barcode,
  size: s.size,
  color: s.color,
  material: s.material,
  style: s.style,
  unitOfMeasure: s.unitOfMeasure,
  price: Number(s.price),
  qty: Number(s.stockBalances?.[0]?.qty ?? 0),
  isActive: Boolean(s.isActive && s.product.isActive),
});

/** Productos del negocio a los que solo les falta el precio (p. ej. los de la
 *  plantilla del giro). Un producto dado de baja no cuenta: se quitó a propósito. */
async function listPending(restaurantId, locationId) {
  const rows = await prisma.retailSku.findMany({
    where: { restaurantId, price: 0, product: { isActive: true } },
    include: include(locationId),
    orderBy: [{ product: { name: 'asc' } }, { sku: 'asc' }],
    take: 500,
  });
  return rows.map(toItem);
}

function fail(status, message, extra) {
  return Object.assign(new Error(message), { status }, extra);
}

async function assertFreeCode(restaurantId, locationId, code, exceptId) {
  if (!code) return;
  const hit = await prisma.retailSku.findFirst({
    // La caja también busca por SKU: un código igual al SKU de otro producto
    // vendería el equivocado.
    where: { restaurantId, OR: [{ barcode: code }, { sku: code }], ...(exceptId ? { id: { not: exceptId } } : {}) },
    include: include(locationId),
  });
  if (hit) throw fail(409, `Ese código ya es de "${hit.product.name}"`, { code: 'CODE_IN_USE', existing: toItem(hit) });
}

async function nextSku(restaurantId, seed) {
  const prefix = seed.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 3) || 'PRD';
  // Incluye los inactivos, que la caja no ve: su SKU también está ocupado.
  const rows = await prisma.retailSku.findMany({ where: { restaurantId, sku: { startsWith: `${prefix}-` } }, select: { sku: true } });
  const max = rows.reduce((m, r) => {
    const n = /^\d{1,9}$/.exec(r.sku.slice(prefix.length + 1));
    return n ? Math.max(m, Number(n[0])) : m;
  }, 0);
  return `${prefix}-${String(max + 1).padStart(3, '0')}`;
}

// Con fecha de captura, el conteo queda a la hora en que se contó: así un reenvío
// se reconoce y un conteo más nuevo le gana.
const countMovement = ({ restaurantId, locationId, userId }, delta, balanceAfter, notes, countedAt) => ({
  restaurantId, locationId, delta, balanceAfter, notes,
  reason: 'PHYSICAL_COUNT', refType: 'retailQuickProduct', createdById: userId || null,
  ...(countedAt ? { createdAt: countedAt } : {}),
});

/**
 * Cuánto ajustar para que la existencia quede en lo que se contó. Un conteo hecho
 * sin internet llega tarde: lo que se movió DESPUÉS de contar se conserva. Una
 * venta cuenta por la hora en que se cobró, no por la hora en que llegó.
 */
async function countDelta(tx, { restaurantId, locationId }, skuId, qty, current, countedAt) {
  if (!countedAt) return qty - current;
  const at = { restaurantId, locationId, skuId };
  const newer = await tx.retailStockMovement.findFirst({ where: { ...at, reason: 'PHYSICAL_COUNT', createdAt: { gte: countedAt } }, select: { id: true } });
  if (newer) return 0; // este mismo conteo ya se aplicó, o alguien contó después
  const moves = await tx.retailStockMovement.findMany({ where: { ...at, reason: { not: 'PHYSICAL_COUNT' }, createdAt: { gt: countedAt } }, select: { delta: true, reason: true, refId: true } });
  const saleIds = moves.filter((m) => m.reason === 'SALE' && m.refId).map((m) => m.refId);
  const earlier = new Set(saleIds.length
    ? (await tx.retailSale.findMany({ where: { restaurantId, id: { in: saleIds }, createdAt: { lte: countedAt } }, select: { id: true } })).map((s) => s.id)
    : []);
  const since = moves.reduce((n, m) => (m.reason === 'SALE' && earlier.has(m.refId) ? n : n + Number(m.delta)), 0);
  return Math.round((qty + since - current) * 1000) / 1000;
}

async function createQuick(ctx, data) {
  const { restaurantId, locationId } = ctx;
  const qty = data.qty ?? 0;
  const id = data.clientSkuId;
  for (let attempt = 1; ; attempt++) {
    // Ya llegó antes y se perdió la respuesta: se actualiza ese mismo. Va dentro
    // del ciclo por si el otro envío está entrando en este momento.
    if (id && await prisma.retailSku.findFirst({ where: { id, restaurantId }, select: { id: true } })) return completeQuick(ctx, id, data);
    await assertFreeCode(restaurantId, locationId, data.barcode);
    const sku = await nextSku(restaurantId, data.category || data.name);
    try {
      const product = await prisma.retailProduct.create({
        data: {
          ...(id ? { id } : {}),
          restaurantId, name: data.name, category: data.category, brand: data.brand, imageUrl: data.imageUrl,
          skus: {
            create: {
              ...(id ? { id } : {}),
              restaurantId, sku, barcode: data.barcode, price: data.price, unitOfMeasure: data.unitOfMeasure || 'PZA',
              stockBalances: { create: { restaurantId, locationId, qty } },
              ...(qty > 0 ? { movements: { create: countMovement(ctx, qty, qty, 'Existencia inicial (alta en caja)', boundSoldAt(data.countedAt)) } } : {}),
            },
          },
        },
        select: { skus: { include: include(locationId) } },
      });
      return toItem(product.skus[0]);
    } catch (e) {
      // Otra caja ganó el mismo consecutivo o el mismo código: la vuelta
      // siguiente toma otro SKU o responde de quién es el código.
      if (e.code !== 'P2002' || attempt >= 4) throw e;
    }
  }
}

async function completeQuick(ctx, skuId, data) {
  const { restaurantId, locationId } = ctx;
  const countedAt = boundSoldAt(data.countedAt);
  const current = await prisma.retailSku.findFirst({ where: { id: skuId, restaurantId }, select: { id: true, productId: true, imageUrl: true, product: { select: { imageUrl: true } } } });
  if (!current) throw fail(404, 'Ese producto ya no existe');
  // Lo que la caja no tocó se queda como esté: pudo cambiar en el panel mientras
  // ella no tenía internet.
  const kept = new Set(data.base ? FIELDS.filter((k) => (data[k] ?? null) === (data.base[k] ?? null)) : []);
  const only = (o) => Object.fromEntries(Object.entries(o).filter(([k, v]) => v !== undefined && !kept.has(k)));
  if (!kept.has('barcode')) await assertFreeCode(restaurantId, locationId, data.barcode, skuId);
  // La foto propia de una variante tapa a la del producto: si aquí se cambió, se quita.
  const newPhoto = !kept.has('imageUrl') && data.imageUrl !== (current.imageUrl || current.product.imageUrl);
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.retailProduct.update({
        where: { id: current.productId },
        data: { ...only({ name: data.name, category: data.category, brand: data.brand }), isActive: true, ...(newPhoto ? { imageUrl: data.imageUrl } : {}) },
      });
      const key = { locationId_skuId: { locationId, skuId } };
      const stock = await tx.retailStockByLocation.upsert({
        where: key, create: { restaurantId, locationId, skuId, qty: 0 }, update: {}, select: { qty: true },
      });
      const delta = data.qty === undefined ? 0 : await countDelta(tx, ctx, skuId, data.qty, Number(stock.qty), countedAt);
      if (delta !== 0) {
        // Se suma la diferencia en vez de fijar el número: una venta que entre en
        // este instante no se pierde.
        const after = await tx.retailStockByLocation.update({ where: key, data: { qty: { increment: delta } }, select: { qty: true } });
        await tx.retailStockMovement.create({ data: { skuId, ...countMovement(ctx, delta, Number(after.qty), 'Existencia capturada en caja', countedAt) } });
      }
      const sku = await tx.retailSku.update({
        where: { id: skuId },
        data: { ...only({ price: data.price, barcode: data.barcode, unitOfMeasure: data.unitOfMeasure }), isActive: true, ...(newPhoto ? { imageUrl: null } : {}) },
        include: include(locationId),
      });
      return toItem(sku);
    });
  } catch (e) {
    if (e.code === 'P2002') await assertFreeCode(restaurantId, locationId, data.barcode, skuId);
    throw e;
  }
}

/** Foto tomada sin internet: se sube después, cuando el producto ya se vende. */
async function setPhoto({ restaurantId }, skuId, imageUrl) {
  const sku = await prisma.retailSku.findFirst({ where: { id: skuId, restaurantId }, select: { id: true, productId: true } });
  if (!sku) throw fail(404, 'Ese producto ya no existe');
  await prisma.$transaction([
    prisma.retailProduct.update({ where: { id: sku.productId }, data: { imageUrl } }),
    prisma.retailSku.update({ where: { id: sku.id }, data: { imageUrl: null } }),
  ]);
}

module.exports = { quickProductSchema, photoSchema, listPending, createQuick, completeQuick, setPhoto };
