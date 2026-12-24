'use strict';

// Logo de la tienda desde la caja: solo un encargado, solo https y siempre
// sobre el restaurante de la sesión, nunca sobre uno que mande el cliente.

jest.mock('@mrtpvrest/database', () => ({
  prisma: {
    restaurant: { findUnique: jest.fn(), update: jest.fn() },
    restaurantConfig: { findUnique: jest.fn(), upsert: jest.fn() },
    retailProduct: { findMany: jest.fn() },
    retailSku: { findMany: jest.fn() },
    retailPriceList: { findMany: jest.fn() },
    ticketConfig: { upsert: jest.fn() },
  },
}));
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
const put = (body) => request(app).put('/v1/config/store').send(body);
const URL_OK = 'https://res.cloudinary.com/x/image/upload/v1/logo.jpg';

beforeEach(() => {
  jest.resetAllMocks();
  mockRole = 'ADMIN';
  prisma.retailProduct.findMany.mockResolvedValue([]);
  prisma.retailSku.findMany.mockResolvedValue([]);
  prisma.retailPriceList.findMany.mockResolvedValue([]);
});

test('guarda y quita el logo del restaurante de la sesión, sin tocar el ticket', async () => {
  await put({ logoUrl: URL_OK, restaurantId: 'otro' }).expect(200);
  await put({ logoUrl: null }).expect(200);
  expect(prisma.restaurant.update.mock.calls.map(([a]) => [a.where, a.data])).toEqual([
    [{ id: 'rest-1' }, { logoUrl: URL_OK }], [{ id: 'rest-1' }, { logoUrl: null }],
  ]);
  expect(prisma.ticketConfig.upsert).not.toHaveBeenCalled();
});

test('guardar otra cosa no borra el logo', async () => {
  await put({ settings: { blindClose: true } }).expect(200);
  expect(prisma.restaurant.update).not.toHaveBeenCalled();
});

test.each(['http://x.com/a.png', 'javascript:alert(1)', 'data:image/png;base64,AAAA', 'https://x.com/a"onerror=1'])('rechaza %s', async (logoUrl) => {
  await put({ logoUrl }).expect(400);
  expect(prisma.restaurant.update).not.toHaveBeenCalled();
});

test('un cajero no puede cambiarlo', async () => {
  mockRole = 'CASHIER';
  await put({ logoUrl: URL_OK }).expect(403);
  expect(prisma.restaurant.update).not.toHaveBeenCalled();
});

test('el catálogo lo manda a la caja, y null si no hay', async () => {
  prisma.restaurant.findUnique.mockResolvedValueOnce({ name: 'Tienda', logoUrl: URL_OK }).mockResolvedValueOnce({ name: 'Tienda', logoUrl: null });
  expect((await request(app).get('/v1/catalog').expect(200)).body.storeInfo.logoUrl).toBe(URL_OK);
  expect((await request(app).get('/v1/catalog').expect(200)).body.storeInfo.logoUrl).toBeNull();
});
