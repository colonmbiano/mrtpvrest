'use strict';

// Alta y captura de precio desde la caja. A diferencia del panel (producto, SKU
// y conteo en tres llamadas), aquí todo entra o nada entra: un código repetido o
// un corte de red a medio camino no deja un producto vacío en el catálogo.

const { z } = require('zod');
const { prisma } = require('@mrtpvrest/database');

const text = (max) => z.string().trim().max(max).nullish().transform((v) => v || null);

const quickProductSchema = (units) => z.object({
  name: z.string().trim().min(1).max(200),
  category: text(120),
  brand: text(120),
  barcode: text(64),
  // Solo https: javascript: y data: terminarían en un <img src>.
  imageUrl: text(1000).refine((u) => !u || /^https:\/\/[^\s]+$/i.test(u), { message: 'La foto debe ser una URL https' }),
  // Se redondea ANTES de comparar: 0.001 se guardaría como $0.00.
  price: z.number().max(9999999999).transform((n) => Math.round(n * 100) / 100).refine((n) => n > 0, { message: 'El precio debe ser mayor a $0' }),
  unitOfMeasure: z.enum(units).optional(),
  // Ausente = no tocar la existencia.
  qty: z.number().nonnegative().max(999999999).optional(),
  locationId: z.string().optional(),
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

const countMovement = ({ restaurantId, locationId, userId }, delta, balanceAfter, notes) => ({
  restaurantId, locationId, delta, balanceAfter, notes,
  reason: 'PHYSICAL_COUNT', refType: 'retailQuickProduct', createdById: userId || null,
});

async function createQuick(ctx, data) {
  const { restaurantId, locationId } = ctx;
  const qty = data.qty ?? 0;
  for (let attempt = 1; ; attempt++) {
    await assertFreeCode(restaurantId, locationId, data.barcode);
    const sku = await nextSku(restaurantId, data.category || data.name);
    try {
      const product = await prisma.retailProduct.create({
        data: {
          restaurantId, name: data.name, category: data.category, brand: data.brand, imageUrl: data.imageUrl,
          skus: {
            create: {
              restaurantId, sku, barcode: data.barcode, price: data.price, unitOfMeasure: data.unitOfMeasure || 'PZA',
              stockBalances: { create: { restaurantId, locationId, qty } },
              ...(qty > 0 ? { movements: { create: countMovement(ctx, qty, qty, 'Existencia inicial (alta en caja)') } } : {}),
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
  const current = await prisma.retailSku.findFirst({ where: { id: skuId, restaurantId }, select: { id: true, productId: true, imageUrl: true, product: { select: { imageUrl: true } } } });
  if (!current) throw fail(404, 'Ese producto ya no existe');
  await assertFreeCode(restaurantId, locationId, data.barcode, skuId);
  // La foto propia de una variante tapa a la del producto: si aquí se cambió, se quita.
  const newPhoto = data.imageUrl !== (current.imageUrl || current.product.imageUrl);
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.retailProduct.update({
        where: { id: current.productId },
        data: { name: data.name, category: data.category, brand: data.brand, isActive: true, ...(newPhoto ? { imageUrl: data.imageUrl } : {}) },
      });
      const key = { locationId_skuId: { locationId, skuId } };
      const stock = await tx.retailStockByLocation.upsert({
        where: key, create: { restaurantId, locationId, skuId, qty: 0 }, update: {}, select: { qty: true },
      });
      const delta = data.qty === undefined ? 0 : data.qty - Number(stock.qty);
      if (delta !== 0) {
        await tx.retailStockByLocation.update({ where: key, data: { qty: data.qty } });
        await tx.retailStockMovement.create({ data: { skuId, ...countMovement(ctx, delta, data.qty, 'Existencia capturada en caja') } });
      }
      const sku = await tx.retailSku.update({
        where: { id: skuId },
        data: { price: data.price, barcode: data.barcode, isActive: true, ...(newPhoto ? { imageUrl: null } : {}), ...(data.unitOfMeasure ? { unitOfMeasure: data.unitOfMeasure } : {}) },
        include: include(locationId),
      });
      return toItem(sku);
    });
  } catch (e) {
    if (e.code === 'P2002') await assertFreeCode(restaurantId, locationId, data.barcode, skuId);
    throw e;
  }
}

module.exports = { quickProductSchema, listPending, createQuick, completeQuick };
