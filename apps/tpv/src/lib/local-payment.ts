// Manual tenders only. Integrated payments, employee credit and delivery
// collections need external confirmation and are not eligible for this path.
const MANUAL_METHODS = new Set(['CASH', 'CARD', 'CARD_PRESENT', 'TRANSFER', 'SPEI']);
export function moneyCents(value: unknown): number {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) {
    throw new Error('Importe inválido');
  }
  const amount = Number(value);
  const cents = Math.round((amount + Number.EPSILON) * 100);
  if (!Number.isFinite(amount) || amount < 0 || !Number.isSafeInteger(cents)) throw new Error('Importe inválido');
  return cents;
}

export function manualPaymentSnapshot(body: Record<string, any>, total: unknown) {
  const expected = moneyCents(total);
  const tip = moneyCents(body.tip ?? 0);
  if (Array.isArray(body.payments) && body.payments.length) {
    const totals = new Map<string, number>();
    for (const row of body.payments) {
      const method = String(row?.method ?? '').trim().toUpperCase();
      if (!MANUAL_METHODS.has(method)) throw new Error('Método de pago requiere confirmación externa');
      const amount = moneyCents(row.amount);
      if (amount <= 0) throw new Error('El pago debe ser mayor a cero');
      totals.set(method, (totals.get(method) ?? 0) + amount);
    }
    const sum = [...totals.values()].reduce((a, b) => a + b, 0);
    if (sum !== expected + tip) throw new Error('Los pagos no cuadran con el importe del ticket y la propina');
    const payments = [...totals].map(([method, amount]) => ({ method, amount: amount / 100, status: 'PAID' }));
    return { paymentMethod: payments.length > 1 ? 'MIXED' : payments[0]!.method, payments, tip: tip / 100 };
  }
  const method = String(body.paymentMethod ?? '').trim().toUpperCase();
  if (!MANUAL_METHODS.has(method)) throw new Error('Método de pago requiere confirmación externa');
  // A single-method request has no explicit tender breakdown; do not invent
  // tip collection that the server may not record for that legacy endpoint.
  if (tip !== 0) throw new Error('Registra la propina en el desglose de pagos');
  return { paymentMethod: method, payments: [{ method, amount: expected / 100, status: 'PAID' }], tip: 0 };
}

export function isManualPayment(body: Record<string, any>): boolean {
  if (Array.isArray(body.payments) && body.payments.length) {
    return body.payments.every((row: any) => MANUAL_METHODS.has(String(row?.method ?? '').trim().toUpperCase()));
  }
  return MANUAL_METHODS.has(String(body.paymentMethod ?? '').trim().toUpperCase());
}
