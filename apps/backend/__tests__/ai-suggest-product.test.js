const request = require('supertest');
const express = require('express');

jest.mock('../src/middleware/auth.middleware', () => ({
  authenticate: (req, _res, next) => { req.user = { id: 'u1', restaurantId: 'r1', role: req.headers['x-test-role'] || 'ADMIN' }; next(); },
  requireTenantAccess: (_req, _res, next) => next(),
  requireAdmin: (_req, _res, next) => next(),
  requireRole: (...roles) => (req, res, next) => (roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'rol' })),
}));
const mockSuggest = jest.fn();
jest.mock('../src/services/ai.service', () => {
  const actual = jest.requireActual('../src/services/ai.service');
  return { ...actual, suggestProductFromImage: (...a) => mockSuggest(...a) };
});
jest.mock('../src/services/ai-key.service', () => ({ resolveGeminiKey: () => ({ apiKey: 'k' }) }));
jest.mock('../src/services/assistant.service', () => ({ runAssistant: jest.fn() }));
jest.mock('../src/services/voice-agent.service', () => ({ runVoiceAgent: jest.fn() }));
jest.mock('../src/services/order-dictation.service', () => ({ runOrderDictationSmart: jest.fn() }));
jest.mock('@mrtpvrest/database', () => ({ prisma: {} }));
jest.mock('../src/lib/rate-limiters', () => ({ aiLimiter: (_q, _s, n) => n() }));

const { normalizeProductSuggestion } = jest.requireActual('../src/services/ai.service');
const app = express();
app.use(express.json());
app.use('/ai', require('../src/routes/ai.routes'));
const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

beforeEach(() => mockSuggest.mockReset());

test('devuelve la sugerencia y pasa giro y categorías', async () => {
  mockSuggest.mockResolvedValue({ name: 'Pegazulejo Crest 20 kg', category: 'Cementos y morteros', brand: 'Crest' });
  const r = await request(app).post('/ai/suggest-product')
    .field('giro', 'FERRETERIA').field('categories', JSON.stringify(['Cementos y morteros', 'Aceros']))
    .attach('image', jpg, { filename: 'p.jpg', contentType: 'image/jpeg' });
  expect(r.status).toBe(200);
  expect(r.body.name).toBe('Pegazulejo Crest 20 kg');
  expect(mockSuggest.mock.calls[0][2]).toEqual({ giro: 'FERRETERIA', categories: ['Cementos y morteros', 'Aceros'] });
});

test('un cajero no puede usarla', async () => {
  const r = await request(app).post('/ai/suggest-product').set('x-test-role', 'CASHIER').attach('image', jpg, { filename: 'p.jpg', contentType: 'image/jpeg' });
  expect(r.status).toBe(403);
});

test('sin foto responde 400 y un fallo de la IA 503', async () => {
  expect((await request(app).post('/ai/suggest-product')).status).toBe(400);
  mockSuggest.mockRejectedValue(new Error('gemini caído'));
  const r = await request(app).post('/ai/suggest-product').attach('image', jpg, { filename: 'p.jpg', contentType: 'image/jpeg' });
  expect(r.status).toBe(503);
});

test('un giro desconocido cae a ROPA', async () => {
  mockSuggest.mockResolvedValue({ name: '', category: '', brand: '' });
  await request(app).post('/ai/suggest-product').field('giro', 'HACK').attach('image', jpg, { filename: 'p.jpg', contentType: 'image/jpeg' });
  expect(mockSuggest.mock.calls[0][2].giro).toBe('ROPA');
});

test('normaliza: recorta, limita y reusa la categoría existente', () => {
  const out = normalizeProductSuggestion({ name: '  Varilla   3/8  ', category: 'aceros', brand: null }, ['Aceros']);
  expect(out).toEqual({ name: 'Varilla 3/8', category: 'Aceros', brand: '' });
  expect(normalizeProductSuggestion({ name: 'x'.repeat(300) }).name).toHaveLength(120);
});
