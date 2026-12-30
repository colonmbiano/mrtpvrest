const request = require('supertest');
const express = require('express');

// Auth simulada: el rol y los permisos llegan por cabeceras de prueba.
jest.mock('../src/middleware/auth.middleware', () => ({
  authenticate: (req, _res, next) => {
    req.user = {
      id: 'u1',
      restaurantId: 'rest-a',
      role: req.headers['x-test-role'] || 'CASHIER',
      canApplyDiscounts: req.headers['x-test-discount'] === '1',
    };
    next();
  },
  requireTenantAccess: (req, _res, next) => { req.restaurantId = 'rest-a'; next(); },
  requireRole: (...roles) => (req, res, next) => (roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'rol' })),
  userHasPermission: (req) => ['OWNER', 'ADMIN', 'SUPER_ADMIN'].includes(req.user.role) || req.user.canApplyDiscounts,
  hasValidOverride: () => false,
}));
jest.mock('../src/lib/cash-cut-mailer', () => ({ sendCashCutEmail: jest.fn() }));

const mockPrisma = {
  location: { findFirst: jest.fn() },
  retailSale: { findFirst: jest.fn() },
  retailSku: { findMany: jest.fn(), findFirst: jest.fn(), count: jest.fn() },
  retailProduct: { findFirst: jest.fn(), update: jest.fn() },
  retailPriceTier: { findMany: jest.fn() },
  retailPriceListItem: { findMany: jest.fn() },
  retailCashShift: { findFirst: jest.fn() },
  retailCashMovement: { create: jest.fn() },
  $transaction: jest.fn(),
};
jest.mock('@mrtpvrest/database', () => ({ prisma: mockPrisma }));

const app = express();
app.use(express.json());
app.use('/retail', require('../src/routes/retail.routes'));

beforeEach(() => {
  jest.clearAllMocks();
  mockPrisma.location.findFirst.mockResolvedValue({ id: 'loc-a', name: 'Matriz', isCentralWarehouse: false });
  mockPrisma.retailSale.findFirst.mockResolvedValue(null);
  mockPrisma.retailSku.findMany.mockResolvedValue([{ id: 'sku-1', sku: 'A1', price: 100, cost: 50, product: { name: 'Bulto' } }]);
  mockPrisma.retailPriceTier.findMany.mockResolvedValue([]);
  mockPrisma.retailPriceListItem.findMany.mockResolvedValue([]);
  mockPrisma.$transaction.mockRejectedValue(new Error('no debería llegar a la transacción'));
});

const sale = (payments) => ({
  clientSaleId: 'cs-test-0001',
  locationId: 'loc-a',
  lines: [{ skuId: 'sku-1', quantity: 1 }],
  payments,
});

describe('cortesía', () => {
  test('un cajero sin permiso no puede cobrar como cortesía', async () => {
    const r = await request(app).post('/retail/sales').send(sale([{ method: 'COURTESY', amount: 100 }]));
    expect(r.status).toBe(403);
    expect(r.body.error).toMatch(/cortes/i);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  test('un cajero con permiso de descuento sí pasa el control', async () => {
    const r = await request(app).post('/retail/sales').set('x-test-discount', '1').send(sale([{ method: 'COURTESY', amount: 100 }]));
    expect(r.status).not.toBe(403);
    expect(mockPrisma.$transaction).toHaveBeenCalled();
  });

  test('un pago normal en efectivo no se ve afectado', async () => {
    const r = await request(app).post('/retail/sales').send(sale([{ method: 'CASH', amount: 100 }]));
    expect(r.status).not.toBe(403);
    expect(mockPrisma.$transaction).toHaveBeenCalled();
  });
});

describe('movimientos de caja', () => {
  beforeEach(() => {
    mockPrisma.retailCashShift.findFirst.mockResolvedValue({ id: 'sh-1', status: 'OPEN' });
    mockPrisma.retailCashMovement.create.mockImplementation(({ data }) => Promise.resolve({ id: 'mv-1', ...data }));
  });

  test('una salida sin motivo se rechaza', async () => {
    const r = await request(app).post('/retail/shifts/sh-1/cash-movement').send({ type: 'CASH_OUT', amount: 200 });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/motivo/i);
    expect(mockPrisma.retailCashMovement.create).not.toHaveBeenCalled();
  });

  test('una salida con motivo pasa y se guarda recortado', async () => {
    const r = await request(app).post('/retail/shifts/sh-1/cash-movement').send({ type: 'EXPENSE', amount: 200, reason: '  papelería ' });
    expect(r.status).toBe(201);
    expect(r.body.reason).toBe('papelería');
  });

  test('una entrada puede ir sin motivo', async () => {
    const r = await request(app).post('/retail/shifts/sh-1/cash-movement').send({ type: 'CASH_IN', amount: 50 });
    expect(r.status).toBe(201);
  });
});

describe('editar producto', () => {
  test('un producto de otro tenant da 404', async () => {
    mockPrisma.retailProduct.findFirst.mockResolvedValue(null);
    const r = await request(app).put('/retail/catalog/products/ajeno').set('x-test-role', 'ADMIN').send({ name: 'X' });
    expect(r.status).toBe(404);
    expect(mockPrisma.retailProduct.update).not.toHaveBeenCalled();
  });

  test('solo cambia lo que viene y null limpia la foto', async () => {
    mockPrisma.retailProduct.findFirst.mockResolvedValue({ id: 'p1' });
    mockPrisma.retailProduct.update.mockImplementation(({ data }) => Promise.resolve({ id: 'p1', ...data }));
    const r = await request(app).put('/retail/catalog/products/p1').set('x-test-role', 'ADMIN').send({ name: ' Cemento gris ', imageUrl: null });
    expect(r.status).toBe(200);
    expect(mockPrisma.retailProduct.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { name: 'Cemento gris', imageUrl: null } });
  });

  test('un cajero no puede editar productos', async () => {
    const r = await request(app).put('/retail/catalog/products/p1').send({ name: 'X' });
    expect(r.status).toBe(403);
  });

  test('una foto que no es URL se rechaza', async () => {
    const r = await request(app).put('/retail/catalog/products/p1').set('x-test-role', 'ADMIN').send({ imageUrl: 'javascript:alert(1)' });
    expect(r.status).toBe(400);
  });
});

describe('conteos', () => {
  test('un SKU ajeno no se puede contar', async () => {
    mockPrisma.retailSku.count.mockResolvedValue(0);
    const r = await request(app).post('/retail/counts').set('x-test-role', 'ADMIN').send({ locationId: 'loc-a', items: [{ skuId: 'ajeno', countedQty: 5 }] });
    expect(r.status).toBe(404);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });
});
