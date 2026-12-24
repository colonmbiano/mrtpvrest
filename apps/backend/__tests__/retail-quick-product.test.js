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
    retailStockMovement: { create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn() },
    retailSale: { findMany: jest.fn() },
  };
  prisma.$transaction = jest.fn();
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
  prisma.$transaction.mockImplementation((fn) => (typeof fn === 'function' ? fn(prisma) : Promise.all(fn)));
  prisma.retailStockByLocation.update.mockResolvedValue({ qty: 10 });
  prisma.retailStockMovement.findFirst.mockResolvedValue(null);
  prisma.retailStockMovement.findMany.mockResolvedValue([]);
  prisma.retailSale.findMany.mockResolvedValue([]);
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

describe('capturado sin internet', () => {
  const ID = '3f2b8c1e-5d47-4a90-9c61-0b7e2a4d8f13';
  const at = new Date(Date.now() - 3600000).toISOString();
  const delta = () => prisma.retailStockByLocation.update.mock.calls[0]?.[0].data.qty.increment;

  test('el alta usa el id de la caja y el conteo queda a su hora', async () => {
    await create({ clientSkuId: ID, countedAt: at }).expect(201);
    const { data } = prisma.retailProduct.create.mock.calls[0][0];
    expect([data.id, data.skus.create.id]).toEqual([ID, ID]);
    expect(data.skus.create.movements.create.createdAt).toEqual(new Date(at));
  });

  test('reenviar un alta que ya llegó no crea otro ni repite la existencia', async () => {
    prisma.retailSku.findFirst.mockImplementation(async ({ where }) => (where.id === ID ? row({ id: ID }) : null));
    prisma.retailStockMovement.findFirst.mockResolvedValue({ id: 'conteo' });
    prisma.retailStockByLocation.upsert.mockResolvedValue({ qty: 7 });
    await create({ clientSkuId: ID, countedAt: at }).expect(201);
    expect(prisma.retailProduct.create).not.toHaveBeenCalled();
    expect(prisma.retailStockByLocation.update).not.toHaveBeenCalled();
    expect(prisma.retailSku.findFirst.mock.calls[0][0].where).toEqual({ id: ID, restaurantId: 'rest-1' });
  });

  test('si los dos envíos entran a la vez, el segundo actualiza al primero', async () => {
    let created = false;
    prisma.retailSku.findFirst.mockImplementation(async ({ where }) => (where.id === ID && created ? row({ id: ID }) : null));
    prisma.retailProduct.create.mockImplementationOnce(async () => { created = true; throw p2002(); });
    await create({ clientSkuId: ID, countedAt: at }).expect(201);
    expect(prisma.retailProduct.create).toHaveBeenCalledTimes(1);
    expect(prisma.retailSku.update).toHaveBeenCalledTimes(1);
  });

  test('el conteo respeta lo vendido después y no resta dos veces lo de antes', async () => {
    prisma.retailSku.findFirst.mockResolvedValue(row());
    // Hay 15 en el sistema; se contaron 10; después se vendieron 2 y entraron 5.
    // Una venta de 3 se cobró ANTES de contar pero llegó después.
    prisma.retailStockByLocation.upsert.mockResolvedValue({ qty: 15 });
    prisma.retailStockMovement.findMany.mockResolvedValue([
      { delta: -2, reason: 'SALE', refId: 'despues' }, { delta: -3, reason: 'SALE', refId: 'antes' }, { delta: 5, reason: 'TRANSFER_IN', refId: 't1' },
    ]);
    prisma.retailSale.findMany.mockResolvedValue([{ id: 'antes' }]);
    await complete({ barcode: null, qty: 10, countedAt: at }).expect(200);
    expect(delta()).toBe(-2); // 15 → 13
    expect(prisma.retailStockMovement.findMany.mock.calls[0][0].where).toMatchObject({ restaurantId: 'rest-1', locationId: 'loc-1', skuId: 'sku-1' });
    expect(prisma.retailSale.findMany.mock.calls[0][0].where.restaurantId).toBe('rest-1');
  });

  test('solo escribe lo que la caja cambió', async () => {
    prisma.retailSku.findFirst.mockResolvedValue(row());
    const seen = { name: 'Brocha 2"', category: 'Pinturas', brand: null, barcode: '750', imageUrl: null, price: 40, unitOfMeasure: 'PZA' };
    await complete({ ...seen, price: 45, qty: undefined, base: seen }).expect(200);
    expect(prisma.retailSku.update.mock.calls[0][0].data).toEqual({ price: 45, isActive: true });
    expect(prisma.retailProduct.update.mock.calls[0][0].data).toEqual({ isActive: true });
  });

  test('la foto llega después, solo https y solo del negocio', async () => {
    const photo = (id, imageUrl) => request(app).put(`/v1/catalog/quick-products/${id}/photo`).send({ imageUrl });
    await photo('ajeno', 'https://x/a.jpg').expect(404);
    prisma.retailSku.findFirst.mockResolvedValue({ id: 'sku-1', productId: 'p1' });
    await photo('sku-1', 'blob:x').expect(400);
    await photo('sku-1', null).expect(400);
    await photo('sku-1', 'https://x/a.jpg').expect(200);
    expect(prisma.retailProduct.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { imageUrl: 'https://x/a.jpg' } });
    mockRole = 'CASHIER';
    await photo('sku-1', 'https://x/a.jpg').expect(403);
  });

  test('un id que no es de la caja se rechaza', async () => {
    await create({ clientSkuId: 'sku-1' }).expect(400);
  });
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
