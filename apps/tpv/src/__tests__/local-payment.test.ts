import { manualPaymentSnapshot, moneyCents, isManualPayment } from '@/lib/local-payment';

describe('cobros manuales locales', () => {
  it('separa efectivo, tarjeta y transferencia con exactitud de centavos', () => {
    expect(manualPaymentSnapshot({ payments: [
      { method: 'CASH', amount: 40.1 }, { method: 'CASH', amount: 10.2 },
      { method: 'CARD', amount: 49.7 }, { method: 'TRANSFER', amount: 50 },
    ] }, 150)).toEqual({ paymentMethod: 'MIXED', tip: 0, payments: [
      { method: 'CASH', amount: 50.3, status: 'PAID' },
      { method: 'CARD', amount: 49.7, status: 'PAID' },
      { method: 'TRANSFER', amount: 50, status: 'PAID' },
    ] });
  });
  it('valida el total incluyendo propina', () => {
    expect(manualPaymentSnapshot({ payments: [{ method: 'CASH', amount: 110 }], tip: 10 }, 100).tip).toBe(10);
    expect(() => manualPaymentSnapshot({ payments: [{ method: 'CASH', amount: 109.99 }], tip: 10 }, 100)).toThrow(/no cuadran/);
  });
  it.each([NaN, Infinity, -1, '', null])('rechaza importes inválidos: %s', value => {
    expect(() => moneyCents(value)).toThrow();
  });
  it('no autoriza pagos externos ni crédito de empleados', () => {
    expect(isManualPayment({ paymentMethod: 'EMPLOYEE_ACCOUNT' })).toBe(false);
    expect(isManualPayment({ paymentMethod: 'MERCADOPAGO' })).toBe(false);
    expect(() => manualPaymentSnapshot({ payments: [{ method: 'MERCADOPAGO', amount: 100 }] }, 100)).toThrow();
  });
  it('preserva el pago manual único', () => {
    expect(manualPaymentSnapshot({ paymentMethod: 'TRANSFER' }, 145).payments).toEqual([
      { method: 'TRANSFER', amount: 145, status: 'PAID' },
    ]);
  });
});
