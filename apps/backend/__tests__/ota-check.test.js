// POST /api/ota/check: qué versión se le ofrece a cada APK.
const mockFindFirst = jest.fn();
jest.mock('@mrtpvrest/database', () => ({ prisma: { otaBundle: { findFirst: mockFindFirst } } }));
jest.mock('../src/middleware/auth.middleware', () => ({ authenticate: (_req, _res, next) => next() }));
jest.mock('../src/lib/supabase-storage', () => ({
  uploadBundle: jest.fn(),
  deleteBundle: jest.fn(),
  createSignedDownloadUrl: jest.fn().mockResolvedValue('https://storage.test/bundle.zip'),
}));

const express = require('express');
const request = require('supertest');

const app = express();
app.use(express.json());
app.use('/api/ota', require('../src/routes/ota.routes'));

const check = (version) => request(app)
  .post('/api/ota/check')
  .send({ app_id: 'com.mrtpvrest.moda', version_name: version, defaultChannel: 'production' });

beforeEach(() => {
  mockFindFirst.mockResolvedValue({ version: '1.0.67', storagePath: 'x.zip', checksum: 'abc' });
});

test.each(['1.0', '1', '1.0.0', '1.0.66', 'builtin', undefined])('ofrece la 1.0.67 a un APK %s', async (version) => {
  const res = await check(version);
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ version: '1.0.67', url: 'https://storage.test/bundle.zip', checksum: 'abc' });
});

test.each(['1.0.67', '1.0.68', '1.1', '2.0'])('no ofrece nada a un APK %s', async (version) => {
  const res = await check(version);
  expect(res.body).toEqual({});
});
