'use strict';

// Dinero del cobro en el TPV:
//  · La propina de un cobro de MÉTODO ÚNICO entra a caja (antes se perdía).
//  · Una cortesía exige permiso de descuento o PIN de supervisor.
// Cubre los dos caminos: cobrar una cuenta (PUT /payment) y crear-y-cobrar (POST /tpv).

jest.mock('../src/services/order-inventory.service', () => ({
  ...jest.requireActual('../src/services/order-inventory.service'),
  consumePaidOrder: jest.fn().mockResolvedValue(undefined),
}));

// Modelos de Prisma "vacíos": cualquier método devuelve null salvo lo que se
// configure en cada prueba.
jest.mock('@mrtpvrest/database', () => {
  const model = () => new Proxy({}, {
    get(t, k) {
      if (typeof k !== 'string') return undefined;
      if (!t[k]) t[k] = jest.fn(async () => (k === 'findMany' ? [] : null));
      return t[k];
    },
  });
  const client = () => new Proxy({}, {
    get(t, k) {
      if (typeof k !== 'string' || k === 'then') return undefined;
      if (!t[k]) t[k] = model();
      return t[k];
    },
  });
  const tx = client();
  const prisma = client();
  prisma.$transaction = jest.fn(async (fn) => fn(tx));
  prisma.__tx = tx;
  return { prisma };
});

const mockAuth = { permission: true, override: false };
jest.mock('../src/middleware/auth.middleware', () => ({
  authenticate: (req, _res, next) => {
    req.user = { id: 'u1', name: 'Cajero', restaurantId: 'r1', tenantId: 't1', role: 'CASHIER' };
    req.restaurantId = 'r1';
    req.locationId = 'loc1';
    next();
  },
  requireAdmin: (_req, _res, next) => next(),
  requireTenantAccess: (_req, _res, next) => next(),
  requireRole: () => (_req, _res, next) => next(),
  requirePermission: () => (_req, _res, next) => next(),
  userHasPermission: () => mockAuth.permission,
  hasValidOverride: () => mockAuth.override,
}));
jest.mock('../src/middleware/shift.middleware', () => ({
  requireActiveShift: (req, _res, next) => { req.shiftId = 's1'; next(); },
}));
jest.mock('../src/lib/order-number', () => ({ nextOrderNumber: jest.fn(async () => '1001') }));
jest.mock('../src/lib/audit-logger', () => ({
  AUDIT_EVENTS: new Proxy({}, { get: (_t, k) => String(k) }), record: jest.fn(async () => {}),
}));

const express = require('express');
const request = require('supertest');
const { prisma } = require('@mrtpvrest/database');
const { summarizePayments, singleMethodTipTender, isCourtesyCharge } = require('../src/lib/money');
const orderRoutes = require('../src/routes/orders.routes');

const tx = prisma.__tx;
const app = express();
app.use(express.json());
app.use('/api/orders', orderRoutes);

const OPEN = { id: 'o1', restaurantId: 'r1', locationId: 'loc1', source: 'TPV', status: 'OPEN',
  paymentStatus: 'PENDING', orderType: 'TAKEOUT', total: 1045, deliveryDriverId: null };
const rowsWritten = () => tx.paymentTransaction.createMany.mock.calls.flatMap(([arg]) => arg.data);
const pay = (body) => request(app).put('/api/orders/o1/payment').send(body);

beforeEach(() => {
  mockAuth.permission = true;
  mockAuth.override = false;
  for (const m of ['findFirst', 'update', 'create', 'findUnique']) tx.order[m].mockReset();
  tx.paymentTransaction.createMany.mockClear();
  tx.paymentTransaction.deleteMany.mockClear();
  tx.driverCashMovement.findFirst.mockReset().mockResolvedValue(null);
  tx.cashShift.findFirst.mockReset().mockResolvedValue({ id: 's1' });
  prisma.order.findFirst.mockReset().mockResolvedValue({ ...OPEN });
  tx.order.findFirst.mockResolvedValue({ ...OPEN });
  tx.order.update.mockImplementation(async ({ data }) => ({ ...OPEN, ...data }));
});

describe('PUT /:id/payment · propina en método único', () => {
  test.each([['CASH', 'totalCash'], ['CARD', 'totalCard'], ['TRANSFER', 'totalTransfer']])(
    '%s: guarda la propina y el corte la cuenta', async (method, bucket) => {
      const res = await pay({ paymentMethod: method, tip: 156.75 });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ paymentMethod: method, tip: 156.75, paymentStatus: 'PAID' });
      expect(rowsWritten()).toEqual([expect.objectContaining({ orderId: 'o1', method, amount: 1201.75, status: 'PAID', gateway: 'MANUAL' })]);
      const cut = summarizePayments([{ paymentMethod: method, total: 1045, payments: rowsWritten() }]);
      expect(cut[bucket]).toBe(1201.75);
      expect(Object.values(cut).reduce((a, b) => a + b, 0)).toBe(1201.75);
    });

  test('sin propina no escribe renglones ni toca tip', async () => {
    const res = await pay({ paymentMethod: 'CASH' });
    expect(res.status).toBe(200);
    expect(rowsWritten()).toEqual([]);
    expect(tx.order.update.mock.calls[0][0].data).not.toHaveProperty('tip');
  });

  test('si el total cambió mientras se cobraba, no cierra con un renglón viejo', async () => {
    await pay({ paymentMethod: 'CASH', tip: 10 });
    expect(tx.order.update.mock.calls[0][0].where.total).toBe(1045);
  });

  test('pedido ya liquidado por el repartidor: se cierra sin sumar propina a su corte', async () => {
    tx.order.findFirst.mockResolvedValue({ ...OPEN, orderType: 'DELIVERY', deliveryDriverId: 'd1' });
    tx.driverCashMovement.findFirst.mockResolvedValue({ amount: 1045, approved: true, approvedAt: new Date() });
    const res = await pay({ paymentMethod: 'CASH', tip: 50 });
    expect(res.status).toBe(200);
    expect(rowsWritten()).toEqual([]);
    expect(tx.order.update.mock.calls[0][0].data).not.toHaveProperty('tip');
  });
});

describe('PUT /:id/payment · cortesía', () => {
  test.each([
    ['método único', { paymentMethod: 'COURTESY' }],
    ['dentro de un cobro mixto', { payments: [{ method: 'CASH', amount: 45 }, { method: 'COURTESY', amount: 1000 }] }],
    ['en minúsculas', { paymentMethod: 'courtesy' }],
  ])('sin permiso ni PIN → 403 y no se cierra (%s)', async (_name, body) => {
    mockAuth.permission = false;
    const res = await pay(body);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'PERMISSION_REQUIRED', requiredPermission: 'apply_discount' });
    expect(tx.order.update).not.toHaveBeenCalled();
  });

  test('con PIN de supervisor sí, y sin propina', async () => {
    mockAuth.permission = false;
    mockAuth.override = true;
    const res = await pay({ paymentMethod: 'COURTESY', tip: 100 });
    expect(res.status).toBe(200);
    expect(rowsWritten()).toEqual([]);
    expect(tx.order.update.mock.calls[0][0].data).not.toHaveProperty('tip');
  });

  test('un cajero sin permiso de descuento sigue cobrando normal', async () => {
    mockAuth.permission = false;
    expect((await pay({ paymentMethod: 'CASH' })).status).toBe(200);
  });
});

describe('POST /tpv · crear y cobrar', () => {
  const create = (extra) => request(app).post('/api/orders/tpv')
    .send({ orderType: 'TAKEOUT', status: 'DELIVERED', items: [{ menuItemId: 'm1', quantity: 2 }], ...extra });
  beforeEach(() => {
    const item = { id: 'm1', restaurantId: 'r1', name: 'Hamburguesa', price: 100, isAvailable: true,
      variants: [], modifierGroups: [], comboComponents: [], categoryId: 'c1' };
    prisma.menuItem.findUnique.mockReset().mockResolvedValue(item);
    prisma.menuItem.findFirst.mockReset().mockResolvedValue(item);
    prisma.menuItem.findMany.mockReset().mockResolvedValue([item]);
    tx.order.create.mockImplementation(async ({ data }) => ({ id: 'n1', ...data }));
    tx.order.findUnique.mockImplementation(async () => ({ id: 'n1', ...tx.order.create.mock.calls[0][0].data }));
  });

  test('propina en efectivo: queda en la orden y en la caja', async () => {
    const res = await create({ paymentMethod: 'CASH', tip: 20 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ total: 200, tip: 20, paymentMethod: 'CASH', paymentStatus: 'PAID', cashCollected: true });
    expect(rowsWritten()).toEqual([expect.objectContaining({ orderId: 'n1', method: 'CASH', amount: 220 })]);
  });

  test('cortesía sin permiso ni PIN → 403 y no crea la orden', async () => {
    mockAuth.permission = false;
    const res = await create({ paymentMethod: 'COURTESY' });
    expect(res.status).toBe(403);
    expect(tx.order.create).not.toHaveBeenCalled();
  });

  test('cortesía con PIN sí se crea', async () => {
    mockAuth.permission = false;
    mockAuth.override = true;
    const res = await create({ paymentMethod: 'COURTESY' });
    expect(res.status).toBe(200);
    expect(res.body.paymentMethod).toBe('COURTESY');
  });
});

describe('anular y corregir un cobro con propina', () => {
  const PAID = { ...OPEN, status: 'DELIVERED', paymentStatus: 'PAID', paymentMethod: 'CASH', tip: 55, paidAt: new Date(), notes: null };
  const row = { id: 'p1', method: 'CASH', amount: 1100, status: 'PAID', gateway: 'MANUAL' };
  beforeEach(() => {
    prisma.order.findUnique.mockReset().mockResolvedValue({ ...PAID });
    tx.cashShift.findFirst.mockResolvedValue(null); // ningún turno cerrado
  });
  const voidIt = () => request(app).put('/api/orders/o1/void-payment').send({ reason: 'Error de captura' });

  test('método único con propina se puede anular y limpia renglón y propina', async () => {
    tx.order.findFirst.mockResolvedValue({ ...PAID, payments: [row] });
    const res = await voidIt();
    expect(res.status).toBe(200);
    expect(tx.paymentTransaction.deleteMany).toHaveBeenCalledWith({ where: { orderId: 'o1', gateway: 'MANUAL' } });
    expect(res.body).toMatchObject({ paymentStatus: 'PENDING', tip: 0 });
  });

  test.each([
    ['mixto', { paymentMethod: 'MIXED', payments: [row, { ...row, method: 'CARD' }] }],
    ['pasarela', { payments: [{ ...row, gateway: 'MERCADOPAGO' }] }],
  ])('un cobro %s sigue sin poder anularse', async (_n, extra) => {
    tx.order.findFirst.mockResolvedValue({ ...PAID, ...extra });
    const res = await voidIt();
    expect(res.body.code).toBe('PAYMENT_BREAKDOWN_LOCKED');
    expect(tx.order.update).not.toHaveBeenCalled();
  });

  test('corregir a efectivo le carga al repartidor lo cobrado con propina', async () => {
    const card = { ...PAID, paymentMethod: 'CARD', orderType: 'DELIVERY', deliveryDriverId: 'd1' };
    prisma.order.findUnique.mockResolvedValue(card);
    tx.order.findFirst.mockResolvedValue({ ...card, payments: [{ ...row, method: 'CARD' }] });
    tx.driverCashMovement.create.mockClear();
    const res = await request(app).put('/api/orders/o1/correct-payment-method')
      .send({ paymentMethod: 'CASH', reason: 'Pagó en efectivo' });
    expect(res.status).toBe(200);
    expect(tx.driverCashMovement.create.mock.calls[0][0].data.amount).toBe(1100);
  });
});

describe('reglas puras', () => {
  test('singleMethodTipTender', () => {
    expect(singleMethodTipTender('cash', 99.99, 9.999)).toEqual({ method: 'CASH', amount: 109.99, tip: 10 });
    for (const m of ['COURTESY', 'EMPLOYEE_ACCOUNT', 'PENDING', undefined]) expect(singleMethodTipTender(m, 100, 10)).toBeNull();
    for (const t of [0, -5, undefined, 'x']) expect(singleMethodTipTender('CASH', 100, t)).toBeNull();
  });
  test('isCourtesyCharge', () => {
    expect(isCourtesyCharge('COURTESY')).toBe(true);
    expect(isCourtesyCharge('CASH', [])).toBe(false);
    expect(isCourtesyCharge(undefined, [{ method: 'CARD' }, { method: 'Courtesy' }])).toBe(true);
  });
});
