'use strict';

// Crédito de tienda. El saldo del cliente y su estado de cuenta se mueven
// SIEMPRE en la misma transacción, y el límite se re-chequea en el WHERE del
// UPDATE: dos ventas simultáneas no pueden pasarse juntas del límite.

function fail(status, message, code) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

async function writeEntry(tx, entry) {
  const c = await tx.retailCustomer.findUnique({ where: { id: entry.customerId }, select: { balance: true } });
  return tx.retailCreditEntry.create({ data: { ...entry, balanceAfter: Number(c.balance) } });
}

/** Carga una venta a la cuenta del cliente. Sin límite suficiente no pasa. */
async function chargeCredit(tx, { restaurantId, customerId, amount, ...rest }) {
  const customer = await tx.retailCustomer.findFirst({
    where: { id: customerId, restaurantId, isActive: true },
    select: { id: true, name: true, creditLimit: true, balance: true },
  });
  if (!customer) throw fail(404, 'Cliente no encontrado o inactivo');
  const limit = Number(customer.creditLimit);
  if (limit <= 0) throw fail(409, `${customer.name} no tiene crédito autorizado`, 'CREDIT_NOT_ALLOWED');
  const ok = await tx.retailCustomer.updateMany({
    where: { id: customerId, restaurantId, isActive: true, balance: { lte: Number((limit - amount).toFixed(2)) } },
    data: { balance: { increment: amount } },
  });
  if (ok.count === 0) {
    const free = Math.max(0, limit - Number(customer.balance));
    throw fail(409, `Crédito insuficiente: ${customer.name} tiene $${free.toFixed(2)} disponibles`, 'CREDIT_LIMIT');
  }
  return writeEntry(tx, { restaurantId, customerId, type: 'CHARGE', amount, ...rest });
}

/** Abono del cliente: baja el saldo, nunca más de lo que debe. */
async function payCredit(tx, { restaurantId, customerId, amount, ...rest }) {
  const ok = await tx.retailCustomer.updateMany({
    where: { id: customerId, restaurantId, balance: { gte: amount } },
    data: { balance: { decrement: amount } },
  });
  if (ok.count === 0) {
    const c = await tx.retailCustomer.findFirst({ where: { id: customerId, restaurantId }, select: { balance: true } });
    if (!c) throw fail(404, 'Cliente no encontrado');
    throw fail(409, `El abono es mayor que el saldo ($${Number(c.balance).toFixed(2)})`, 'PAYMENT_OVER_BALANCE');
  }
  return writeEntry(tx, { restaurantId, customerId, type: 'PAYMENT', amount, ...rest });
}

/** Devolución de una venta a crédito. Si ya la había pagado queda saldo a favor. */
async function refundCredit(tx, { restaurantId, customerId, amount, ...rest }) {
  await tx.retailCustomer.updateMany({ where: { id: customerId, restaurantId }, data: { balance: { decrement: amount } } });
  return writeEntry(tx, { restaurantId, customerId, type: 'REFUND', amount, ...rest });
}

module.exports = { fail, chargeCredit, payCredit, refundCredit };
