'use strict';

// Alta y captura de precio desde la caja: todo entra o nada entra, un código
// repetido dice de quién es, y la lista de pendientes solo la ve un encargado.

jest.mock('@mrtpvrest/database', () => {
  const prisma = {
    location: { findFirst: jest.fn() },
    restaurant: { findUnique: jest.fn() },
    restaurantConfig: { findUnique: jest.fn() },
    retailPriceList: { findMany: jest.fn() },
    retailProduct: { findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
    retailSku: { findMany: jest.fn(), findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
    retailStockByLocation: { upsert: jest.fn(), update: jest.fn() },
    retailStockMovement: { create: jest.fn() },
  };
  prisma.$transaction = jest.fn((fn) => fn(prisma));
  return { prisma };
});
let mockRole = 'ADMIN';
jest.mock('../src/middleware/auth.middleware', () => ({
  authenticate: (req, _res, next) => { req.user = { id: 'u1', role: mockRole, restaurantId: 'rest-1' }; req.restaurantId = 'rest-1'; next(); },
  requireTenantAccess: (_req, _res, next) => next(),
  requireRole: (...roles) => (req, res, next) => (roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'rol' })),
  userHasPermission: () => false,
  hasValidOverride: () => false,
}));
jest.mock('../src/lib/cash-cut-mailer', () => ({ sendCashCutEmail: jest.fn() }));

const express = require('express');
const request = require('supertest');
const { prisma } = require('@mrtpvrest/database');

const app = express();
app.use(express.json());
app.use('/v1', require('../src/routes/retail.routes'));

const row = (o = {}) => ({
  id: 'sku-1', sku: 'CEM-001', barcode: null, price: 0, isActive: false, unitOfMeasure: 'BULTO', imageUrl: null, cost: 99, productId: 'p1',
  product: { id: 'p1', name: 'Cemento', category: 'Construcción', brand: null, imageUrl: null, isActive: true }, stockBalances: [], ...o,
});
const body = (o = {}) => ({ name: 'Brocha 2"', category: 'Pinturas', price: 45, qty: 10, locationId: 'loc-1', ...o });
const create = (o) => request(app).post('/v1/catalog/quick-products').send(body(o));
const complete = (o, id = 'sku-1') => request(app).put(`/v1/catalog/quick-products/${id}`).send(body(o));
const p2002 = () => Object.assign(new Error('unique'), { code: 'P2002' });

beforeEach(() => {
  jest.resetAllMocks();
  mockRole = 'ADMIN';
  prisma.$transaction.mockImplementation((fn) => fn(prisma));
  prisma.location.findFirst.mockResolvedValue({ id: 'loc-1' });
  prisma.retailSku.findMany.mockResolvedValue([]);
  prisma.retailSku.findFirst.mockResolvedValue(null);
  prisma.retailProduct.findMany.mockResolvedValue([]);
  prisma.retailPriceList.findMany.mockResolvedValue([]);
  prisma.retailProduct.create.mockResolvedValue({ skus: [row({ price: 45, isActive: true })] });
  prisma.retailSku.update.mockResolvedValue(row({ price: 230, isActive: true }));
  prisma.retailStockByLocation.upsert.mockResolvedValue({ qty: 0 });
});

describe('alta', () => {
  test('producto, SKU, existencia y movimiento van en una sola escritura del tenant', async () => {
    prisma.retailSku.findMany.mockResolvedValue([{ sku: 'PIN-001' }, { sku: 'PIN-007' }, { sku: 'PIN-ROJA' }]);
    const r = await create({ barcode: ' 7501 ' }).expect(201);
    expect(prisma.retailProduct.create).toHaveBeenCalledTimes(1);
    const { data } = prisma.retailProduct.create.mock.calls[0][0];
    expect(data).toMatchObject({ restaurantId: 'rest-1', name: 'Brocha 2"' });
    expect(data.skus.create).toMatchObject({
      restaurantId: 'rest-1', sku: 'PIN-008', barcode: '7501', price: 45,
      stockBalances: { create: { restaurantId: 'rest-1', locationId: 'loc-1', qty: 10 } },
      movements: { create: { restaurantId: 'rest-1', locationId: 'loc-1', delta: 10, balanceAfter: 10, createdById: 'u1' } },
    });
    expect(r.body.item).not.toHaveProperty('cost');
  });

  test('sin existencia no inventa un movimiento', async () => {
    await create({ qty: undefined }).expect(201);
    expect(prisma.retailProduct.create.mock.calls[0][0].data.skus.create).not.toHaveProperty('movements');
  });

  test('un código ajeno responde de quién es y no crea nada', async () => {
    prisma.retailSku.findFirst.mockResolvedValue(row({ barcode: '7501' }));
    const r = await create({ barcode: '7501' }).expect(409);
    expect(r.body).toMatchObject({ code: 'CODE_IN_USE', existing: { skuId: 'sku-1', name: 'Cemento' } });
    expect(r.body.error).toMatch(/Cemento/);
    expect(prisma.retailSku.findFirst.mock.calls[0][0].where.restaurantId).toBe('rest-1');
    expect(prisma.retailProduct.create).not.toHaveBeenCalled();
  });

  test('si otra caja ganó el consecutivo, toma el siguiente', async () => {
    prisma.retailSku.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{ sku: 'PIN-001' }]);
    prisma.retailProduct.create.mockRejectedValueOnce(p2002());
    await create().expect(201);
    expect(prisma.retailProduct.create.mock.calls.map((c) => c[0].data.skus.create.sku)).toEqual(['PIN-001', 'PIN-002']);
  });

  test.each([[{ price: 0 }], [{ price: 0.001 }], [{ price: '45' }], [{ name: '  ' }], [{ qty: -1 }], [{ imageUrl: 'javascript:alert(1)' }]])('rechaza %j', async (o) => {
    await create(o).expect(400);
    expect(prisma.retailProduct.create).not.toHaveBeenCalled();
  });

  test('un cajero no puede', async () => {
    mockRole = 'CASHIER';
    await create().expect(403);
    await complete().expect(403);
  });
});

describe('completar', () => {
  beforeEach(() => prisma.retailSku.findFirst.mockResolvedValueOnce(row()));

  test('pone precio, activa y registra la existencia en una transacción', async () => {
    prisma.retailStockByLocation.upsert.mockResolvedValue({ qty: 4 });
    await complete({ price: 230, qty: 10 }).expect(200);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.retailSku.update.mock.calls[0][0].data).toMatchObject({ price: 230, isActive: true });
    expect(prisma.retailProduct.update.mock.calls[0][0].data.isActive).toBe(true);
    expect(prisma.retailStockMovement.create.mock.calls[0][0].data).toMatchObject({ skuId: 'sku-1', restaurantId: 'rest-1', delta: 6, balanceAfter: 10 });
  });

  test('sin existencia capturada no toca la que hay', async () => {
    await complete({ qty: undefined }).expect(200);
    expect(prisma.retailStockByLocation.update).not.toHaveBeenCalled();
    expect(prisma.retailStockMovement.create).not.toHaveBeenCalled();
  });

  test('la foto solo se escribe si cambió', async () => {
    await complete().expect(200);
    expect(prisma.retailProduct.update.mock.calls[0][0].data).not.toHaveProperty('imageUrl');
  });
});

test('completar un producto de otro negocio da 404', async () => {
  await complete({}, 'ajeno').expect(404);
  expect(prisma.retailSku.findFirst.mock.calls[0][0].where).toEqual({ id: 'ajeno', restaurantId: 'rest-1' });
  expect(prisma.$transaction).not.toHaveBeenCalled();
});

describe('pendientes en el catálogo', () => {
  test('el encargado los recibe, sin costo y sin los dados de baja', async () => {
    prisma.retailSku.findMany.mockResolvedValue([row()]);
    const r = await request(app).get('/v1/catalog?locationId=loc-1').expect(200);
    expect(r.body.pending).toEqual([expect.objectContaining({ skuId: 'sku-1', name: 'Cemento', price: 0 })]);
    expect(r.body.pending[0]).not.toHaveProperty('cost');
    expect(prisma.retailSku.findMany.mock.calls[0][0].where).toEqual({ restaurantId: 'rest-1', price: 0, product: { isActive: true } });
  });

  test('el cajero no', async () => {
    mockRole = 'CASHIER';
    const r = await request(app).get('/v1/catalog?locationId=loc-1').expect(200);
    expect(r.body.pending).toEqual([]);
    expect(prisma.retailSku.findMany).not.toHaveBeenCalled();
  });
});
