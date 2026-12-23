const express = require('express');
const { z } = require('zod');
const { prisma } = require('@mrtpvrest/database');
const { findOpenShiftId } = require('../lib/retail-shift');
const { fail, payCredit } = require('../lib/retail-credit');

const text = (max) => z.string().trim().max(max).nullable().optional();
const customerSchema = z.object({
  name: z.string().trim().min(2, 'Escribe el nombre del cliente').max(160),
  phone: text(30),
  email: z.string().trim().email('Correo inválido').nullable().optional().or(z.literal('')),
  notes: text(500),
  rfc: z.string().trim().toUpperCase().regex(/^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/, 'RFC inválido').nullable().optional().or(z.literal('')),
  legalName: text(250),
  taxRegime: text(3),
  postalCode: text(5),
  cfdiUse: text(4),
  priceListId: z.string().nullable().optional(),
  creditLimit: z.number().nonnegative().max(10_000_000).optional(),
  isActive: z.boolean().optional(),
});

const paymentSchema = z.object({
  amount: z.number().positive(),
  method: z.enum(['CASH', 'CARD_PRESENT', 'TRANSFER']),
  clientEntryId: z.string().min(6).max(100),
  reference: z.string().trim().max(120).optional(),
  locationId: z.string().optional(),
});

// '' → null, y el teléfono a puros dígitos: es la llave para no duplicar.
function normalize(data) {
  const out = {};
  for (const [k, v] of Object.entries(data)) if (v !== undefined) out[k] = v === '' ? null : v;
  if (out.phone) out.phone = out.phone.replace(/\D/g, '') || null;
  return out;
}

const sendError = (res, e) => {
  if (e instanceof z.ZodError) return res.status(400).json({ error: e.issues?.[0]?.message || 'Datos inválidos' });
  if (e.code === 'P2002') return res.status(409).json({ error: 'Ya hay un cliente con ese teléfono' });
  return res.status(e.status || 500).json({ error: e.message, ...(e.status && e.code ? { code: e.code } : {}) });
};

/** Se monta DENTRO de retail.routes: hereda su autenticación, tenant y roles. */
module.exports = ({ ADMIN_ROLES, restaurantIdFrom, locationIdFrom, assertLocation }) => {
  const router = express.Router();
  const isAdmin = (req) => ADMIN_ROLES.includes(req.user?.role);
  const rid = (req) => {
    const id = restaurantIdFrom(req);
    if (!id) throw fail(400, 'Restaurante no identificado');
    return id;
  };

  // Lista de precios ajena = no se guarda.
  const assertPriceList = async (restaurantId, priceListId) => {
    if (!priceListId) return;
    const pl = await prisma.retailPriceList.findFirst({ where: { id: priceListId, restaurantId }, select: { id: true } });
    if (!pl) throw fail(404, 'Lista de precios no encontrada');
  };

  // El límite de crédito y la baja son decisión del dueño.
  const assertAdminFields = (req, data) => {
    if (isAdmin(req)) return;
    if (data.creditLimit !== undefined || data.isActive !== undefined) {
      throw fail(403, 'Solo un administrador puede cambiar el crédito');
    }
  };

  router.get('/', async (req, res) => {
    try {
      const restaurantId = rid(req);
      const q = String(req.query.q || '').trim().slice(0, 60);
      const digits = q.replace(/\D/g, '');
      const where = { restaurantId };
      if (req.query.all !== '1') where.isActive = true;
      if (req.query.debt === '1') where.balance = { gt: 0 };
      if (q) {
        where.OR = [
          { name: { contains: q, mode: 'insensitive' } },
          { rfc: { contains: q, mode: 'insensitive' } },
          ...(digits ? [{ phone: { contains: digits } }] : []),
        ];
      }
      const customers = await prisma.retailCustomer.findMany({
        where,
        orderBy: { name: 'asc' },
        take: Math.min(Number(req.query.limit) || 50, 500),
      });
      res.json(customers);
    } catch (e) { sendError(res, e); }
  });

  router.post('/', async (req, res) => {
    try {
      const restaurantId = rid(req);
      const data = normalize(customerSchema.parse(req.body));
      assertAdminFields(req, data);
      await assertPriceList(restaurantId, data.priceListId);
      res.status(201).json(await prisma.retailCustomer.create({ data: { ...data, restaurantId } }));
    } catch (e) { sendError(res, e); }
  });

  router.put('/:id', async (req, res) => {
    try {
      const restaurantId = rid(req);
      const data = normalize(customerSchema.partial().parse(req.body));
      assertAdminFields(req, data);
      await assertPriceList(restaurantId, data.priceListId);
      const current = await prisma.retailCustomer.findFirst({
        where: { id: req.params.id, restaurantId },
        select: { id: true, balance: true },
      });
      if (!current) throw fail(404, 'Cliente no encontrado');
      if (data.isActive === false && Number(current.balance) > 0) {
        throw fail(409, 'No se puede dar de baja a un cliente que todavía debe');
      }
      res.json(await prisma.retailCustomer.update({ where: { id: current.id }, data }));
    } catch (e) { sendError(res, e); }
  });

  // Estado de cuenta.
  router.get('/:id', async (req, res) => {
    try {
      const restaurantId = rid(req);
      const customer = await prisma.retailCustomer.findFirst({ where: { id: req.params.id, restaurantId } });
      if (!customer) throw fail(404, 'Cliente no encontrado');
      const entries = await prisma.retailCreditEntry.findMany({
        where: { restaurantId, customerId: customer.id },
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: { sale: { select: { id: true, folio: true } } },
      });
      res.json({ customer, entries });
    } catch (e) { sendError(res, e); }
  });

  // Abono. En efectivo exige caja abierta: ese dinero entra al cajón y tiene que
  // salir en el corte.
  router.post('/:id/payments', async (req, res) => {
    try {
      const restaurantId = rid(req);
      const body = paymentSchema.parse(req.body);
      const amount = Number(body.amount.toFixed(2));
      const locationId = locationIdFrom(req, body.locationId);
      if (!locationId) throw fail(400, 'Sucursal requerida');
      await assertLocation(restaurantId, locationId);

      const previous = () => prisma.retailCreditEntry.findFirst({
        where: { restaurantId, clientEntryId: body.clientEntryId },
      });
      const respond = async (entry, idempotent) => {
        const customer = await prisma.retailCustomer.findFirst({ where: { id: entry.customerId, restaurantId } });
        return res.status(idempotent ? 200 : 201).json({ entry, customer, idempotent });
      };
      const done = await previous();
      if (done) return await respond(done, true);

      try {
        const entry = await prisma.$transaction(async (tx) => {
          const shiftId = await findOpenShiftId(tx, restaurantId, locationId);
          if (body.method === 'CASH' && !shiftId) throw fail(409, 'Abre la caja antes de recibir un abono en efectivo', 'SHIFT_REQUIRED');
          return payCredit(tx, {
            restaurantId,
            customerId: req.params.id,
            amount,
            method: body.method,
            clientEntryId: body.clientEntryId,
            reference: body.reference || null,
            shiftId,
            locationId,
            createdById: req.user?.id || null,
            createdByName: req.user?.name || null,
          });
        });
        return await respond(entry, false);
      } catch (e) {
        if (e.code === 'P2002') {
          const dup = await previous();
          if (dup) return await respond(dup, true);
        }
        throw e;
      }
    } catch (e) { sendError(res, e); }
  });

  return router;
};
