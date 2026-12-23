'use strict';

// POST /api/retail/v1/catalog/import (alta masiva por CSV). El parseo del archivo
// vive en apps/moda/src/lib/csv-import.ts; aquí llegan filas ya tipadas.

jest.mock('@mrtpvrest/database', () => ({
  prisma: {
    location: { findFirst: jest.fn() },
    retailProduct: { findMany: jest.fn(), create: jest.fn() },
    retailSku: { findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
    retailStockByLocation: { upsert: jest.fn() },
    retailStockMovement: { findMany: jest.fn(), create: jest.fn() },
    retailPriceList: { count: jest.fn() },
    retailPriceListItem: { upsert: jest.fn() },
    retailPriceTier: { findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
    $transaction: jest.fn((ops) => Promise.all(ops)),
  },
}));

let mockRole = 'ADMIN';
jest.mock('../src/middleware/auth.middleware', () => ({
  authenticate: (req, _res, next) => {
    req.user = { id: 'user-1', role: mockRole, restaurantId: 'rest-1' };
    req.restaurantId = 'rest-1';
    next();
  },
  requireTenantAccess: (_req, _res, next) => next(),
  requireRole: (...roles) => (req, res, next) => (
    roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'Sin permiso' })
  ),
  userHasPermission: () => true,
  hasValidOverride: () => false,
}));

const express = require('express');
const request = require('supertest');
const { prisma } = require('@mrtpvrest/database');

const app = express();
app.use(express.json());
app.use('/api/retail/v1', require('../src/routes/retail.routes'));

const send = (rows, extra = { locationId: 'loc-1' }) =>
  request(app).post('/api/retail/v1/catalog/import').send({ rows, ...extra });

beforeEach(() => {
  jest.clearAllMocks();
  mockRole = 'ADMIN';
  prisma.location.findFirst.mockResolvedValue({ id: 'loc-1' });
  prisma.retailProduct.findMany.mockResolvedValue([]);
  prisma.retailProduct.create.mockResolvedValue({ id: 'prod-1' });
  prisma.retailSku.findMany.mockResolvedValue([]);
  prisma.retailSku.create.mockResolvedValue({ id: 'sku-1' });
  prisma.retailStockMovement.findMany.mockResolvedValue([]);
  prisma.retailPriceTier.findMany.mockResolvedValue([]);
  prisma.retailPriceList.count.mockResolvedValue(1);
});

test('crea producto, SKU, existencia inicial y su movimiento, todo del tenant', async () => {
  const res = await send([{ producto: 'Cable THW', sku: 'CAB-12', precio: 14.5, costo: 9, unidad: 'MTS', existencia: 250.5, minimo: 50 }]).expect(200);
  expect(res.body).toEqual({ productsCreated: 1, skusCreated: 1, skusUpdated: 0, stockSet: 1, stockSkipped: 0, listPrices: 0, tiers: 0, errors: [] });
  const { data } = prisma.retailSku.create.mock.calls[0][0];
  expect(data).toMatchObject({ restaurantId: 'rest-1', productId: 'prod-1', sku: 'CAB-12', price: 14.5, cost: 9, unitOfMeasure: 'MTS' });
  expect(data.stockBalances.create).toEqual({ restaurantId: 'rest-1', locationId: 'loc-1', qty: 250.5, minQty: 50 });
  expect(data.movements.create).toMatchObject({ restaurantId: 'rest-1', locationId: 'loc-1', delta: 250.5, balanceAfter: 250.5, reason: 'PHYSICAL_COUNT' });
  for (const m of [prisma.retailSku, prisma.retailProduct, prisma.retailStockMovement]) {
    for (const [args] of m.findMany.mock.calls) expect(args.where.restaurantId).toBe('rest-1');
  }
});

test('sin existencia igual crea la fila de stock en 0 (si no, no aparece en el inventario)', async () => {
  await send([{ producto: 'A', sku: 'A-1', precio: 10 }]).expect(200);
  const { data } = prisma.retailSku.create.mock.calls[0][0];
  expect(data.stockBalances.create).toMatchObject({ qty: 0, minQty: 0 });
  expect(data.movements).toBeUndefined();
});

test('varias filas con el mismo producto lo crean una sola vez', async () => {
  prisma.retailSku.create.mockResolvedValueOnce({ id: 's1' }).mockResolvedValueOnce({ id: 's2' });
  const res = await send([
    { producto: 'Tubo PVC', sku: 'T-1', precio: 30, talla: '1/2"' },
    { producto: 'Tubo PVC', sku: 'T-2', precio: 45, talla: '3/4"' },
  ]).expect(200);
  expect(res.body).toMatchObject({ productsCreated: 1, skusCreated: 2 });
  expect(prisma.retailProduct.create).toHaveBeenCalledTimes(1);
});

test('al actualizar solo toca las columnas que vienen y no crea producto', async () => {
  prisma.retailSku.findMany.mockResolvedValue([{ id: 'sku-x', sku: 'TOR-14' }]);
  const res = await send([{ producto: 'Otro nombre', sku: 'TOR-14', precio: 3 }]).expect(200);
  expect(res.body).toMatchObject({ productsCreated: 0, skusCreated: 0, skusUpdated: 1, stockSet: 0 });
  expect(prisma.retailSku.update).toHaveBeenCalledWith({ where: { id: 'sku-x' }, data: { price: 3 } });
  expect(prisma.retailProduct.create).not.toHaveBeenCalled();
  expect(prisma.retailStockByLocation.upsert.mock.calls[0][0].update).toEqual({});
});

test('reimportar no pisa la existencia de un SKU que ya tuvo movimientos', async () => {
  prisma.retailSku.findMany.mockResolvedValue([{ id: 'con', sku: 'CON' }, { id: 'sin', sku: 'SIN' }]);
  prisma.retailStockMovement.findMany.mockResolvedValue([{ skuId: 'con' }]);
  const res = await send([
    { producto: 'A', sku: 'CON', precio: 3, existencia: 500, minimo: 5 },
    { producto: 'B', sku: 'SIN', precio: 3, existencia: 20 },
  ]).expect(200);
  expect(res.body).toMatchObject({ skusUpdated: 2, stockSet: 1, stockSkipped: 1 });
  const [con, sin] = prisma.retailStockByLocation.upsert.mock.calls.map(([a]) => a.update);
  expect(con).toEqual({ minQty: 5 });
  expect(sin).toEqual({ qty: 20 });
  expect(prisma.retailStockMovement.create).toHaveBeenCalledTimes(1);
});

test('una fila inválida o duplicada se reporta y las demás se guardan', async () => {
  prisma.retailSku.create
    .mockResolvedValueOnce({ id: 'ok' })
    .mockRejectedValueOnce(Object.assign(new Error('unique'), { code: 'P2002' }));
  const res = await send([
    { producto: 'A', sku: 'OK-1', precio: 10 },
    { producto: 'A', sku: 'DUP', precio: 10, codigo_barras: '750' },
    { producto: 'A', sku: 'MAL' },
  ]).expect(200);
  expect(res.body.skusCreated).toBe(1);
  expect(res.body.errors).toEqual([
    { row: 2, sku: 'DUP', message: 'SKU o código de barras ya usado por otro producto' },
    { row: 3, sku: 'MAL', message: 'Dato inválido en "precio"' },
  ]);
});

test('exige filas, sucursal propia y rol de administrador', async () => {
  const row = { producto: 'A', sku: 'A-1', precio: 1 };
  await send([]).expect(400);
  await send([row], {}).expect(400);
  prisma.location.findFirst.mockResolvedValue(null);
  expect((await send([row])).status).toBeGreaterThanOrEqual(400);
  mockRole = 'CASHIER';
  await send([row]).expect(403);
  expect(prisma.retailSku.create).not.toHaveBeenCalled();
});

describe('listas de precio y mayoreo', () => {
  const row = {
    producto: 'Tornillo', sku: 'TOR', precio: 2.5,
    precios: [{ priceListId: 'lst-1', precio: 2.2 }], mayoreo: { desde: 100, precio: 1.8 },
  };
  const existing = (tiers) => {
    prisma.retailSku.findMany.mockResolvedValue([{ id: 'sku-x', sku: 'TOR' }]);
    prisma.retailPriceTier.findMany.mockResolvedValue(tiers.map((minQty, i) => ({ id: `t${i}`, skuId: 'sku-x', minQty })));
  };

  test('SKU nuevo: se crean junto con él', async () => {
    const res = await send([row]).expect(200);
    expect(res.body).toMatchObject({ skusCreated: 1, listPrices: 1, tiers: 1, errors: [] });
    const { data } = prisma.retailSku.create.mock.calls[0][0];
    expect(data.priceTiers.create).toEqual({ restaurantId: 'rest-1', minQty: 100, price: 1.8 });
    expect(data.priceListItems.create).toEqual([{ restaurantId: 'rest-1', priceListId: 'lst-1', price: 2.2 }]);
  });

  test('SKU con un escalón: lo reemplaza, no deja el viejo cobrando de más', async () => {
    existing([200]);
    await send([row]).expect(200);
    expect(prisma.retailPriceTier.update).toHaveBeenCalledWith({ where: { id: 't0' }, data: { minQty: 100, price: 1.8 } });
    expect(prisma.retailPriceTier.create).not.toHaveBeenCalled();
    expect(prisma.retailPriceListItem.upsert.mock.calls[0][0].create).toMatchObject({ restaurantId: 'rest-1', skuId: 'sku-x', price: 2.2 });
  });

  test('SKU con varios escalones: solo actualiza el del mismo mínimo', async () => {
    existing([50, 100]);
    await send([row]).expect(200);
    expect(prisma.retailPriceTier.update.mock.calls[0][0].where).toEqual({ id: 't1' });
    jest.clearAllMocks();
    existing([50, 500]);
    const res = await send([row]).expect(200);
    expect(res.body.errors[0].message).toMatch(/varios precios de mayoreo/);
    expect(prisma.retailSku.update).not.toHaveBeenCalled();
  });

  test('una lista de otro restaurante se rechaza sin escribir nada', async () => {
    prisma.retailPriceList.count.mockResolvedValue(0);
    await send([row]).expect(404);
    expect(prisma.retailPriceList.count.mock.calls[0][0].where.restaurantId).toBe('rest-1');
    expect(prisma.retailSku.create).not.toHaveBeenCalled();
  });
});
