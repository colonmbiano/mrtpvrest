'use strict';

// PUT /api/tpv/config/payments — antes la pantalla de Pagos del TPV decía
// "guardado" pero el servidor ignoraba todos sus campos.

let mockUser;
jest.mock('@mrtpvrest/database', () => ({
  prisma: {
    location: { findFirst: jest.fn(), findUnique: jest.fn() },
    tpvRemoteConfig: { findUnique: jest.fn(), upsert: jest.fn() },
  },
}));
jest.mock('../src/middleware/auth.middleware', () => {
  const real = jest.requireActual('../src/middleware/auth.middleware');
  return { ...real, authenticate: (req, _res, next) => { req.user = mockUser; next(); } };
});

const express = require('express');
const request = require('supertest');
const { prisma } = require('@mrtpvrest/database');

const app = express();
app.use(express.json());
app.use((req, _res, next) => { req.locationId = 'loc1'; req.restaurant = { tenantId: 't1' }; next(); });
app.use('/api/tpv/config', require('../src/routes/tpv-config.routes'));

const valid = { methods: ['CASH', 'COURTESY'], tipSuggestions: [15, 10, 10], printReceipt: true };
const put = (body) => request(app).put('/api/tpv/config/payments').send(body);

beforeEach(() => {
  jest.clearAllMocks();
  mockUser = { id: 'e1', role: 'ADMIN', tenantId: 't1' };
  prisma.location.findFirst.mockResolvedValue({ id: 'loc1' });
  prisma.tpvRemoteConfig.findUnique.mockResolvedValue({ extra: { voiceOrderDictationEnabled: true, tipSuggestions: [5] } });
  prisma.tpvRemoteConfig.upsert.mockImplementation(async ({ update }) => update);
});

describe('ajustes de cobro de la sucursal', () => {
  it('guarda sin borrar los demás ajustes', async () => {
    const res = await put(valid).expect(200);
    const saved = {
      voiceOrderDictationEnabled: true, paymentMethods: ['CASH', 'COURTESY'], tipSuggestions: [10, 15], printReceipt: true,
    };
    expect(res.body.extra).toEqual(saved);
    expect(prisma.tpvRemoteConfig.upsert).toHaveBeenCalledWith({
      where: { locationId: 'loc1' }, update: { extra: saved }, create: { locationId: 'loc1', extra: saved },
    });
  });

  it('la sucursal se busca dentro del negocio del usuario', async () => {
    prisma.location.findFirst.mockResolvedValue(null);
    await put(valid).expect(404);
    expect(prisma.location.findFirst.mock.calls[0][0].where).toEqual({ id: 'loc1', restaurant: { tenantId: 't1' } });
    expect(prisma.tpvRemoteConfig.upsert).not.toHaveBeenCalled();
  });

  it.each(['CASHIER', 'WAITER', 'DELIVERY'])('%s no puede cambiarlos', async (role) => {
    mockUser.role = role;
    await put(valid).expect(403);
    expect(prisma.tpvRemoteConfig.upsert).not.toHaveBeenCalled();
  });

  it('otro negocio no puede cambiarlos', async () => {
    mockUser.tenantId = 't2';
    await put(valid).expect(403);
  });

  it.each([
    ['sin ningún método que reciba dinero', { ...valid, methods: ['COURTESY'] }],
    ['un método desconocido', { ...valid, methods: ['CASH', 'BITCOIN'] }],
    ['una propina fuera de rango', { ...valid, tipSuggestions: [10, 80] }],
    ['cuerpo vacío', {}],
  ])('rechaza %s', async (_name, body) => {
    const res = await put(body).expect(400);
    expect(res.body.error).toBeTruthy();
    expect(prisma.tpvRemoteConfig.upsert).not.toHaveBeenCalled();
  });
});
