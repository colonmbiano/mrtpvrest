const { summarizeShift, boundSoldAt } = require('../src/lib/retail-shift');
const { planReturn, allocateRefund } = require('../src/lib/retail-returns');
const { readSettings } = require('../src/lib/retail-settings');

const line = (id, quantity, subtotal, returnedQty = 0) => ({ id, skuId: id, skuCode: id, productName: id, quantity, subtotal, returnedQty });

describe('corte de caja', () => {
  const base = { shiftId: 's2', openingFloat: 500, creditPayments: [], movements: [], salesCount: 0 };

  test('devolver en efectivo una venta de otro turno baja el esperado de HOY', () => {
    const t = summarizeShift({ ...base, payments: [{ method: 'CASH', amount: -100, shiftId: 's2', sale: { shiftId: 's1' } }] });
    expect(t.expectedCash).toBe(400);
    expect(t.totalCashRefunds).toBe(100);
    expect(t.totalCashSales).toBe(0);
  });

  test('vender y devolver en el mismo turno deja el cajón igual', () => {
    const sale = { shiftId: 's2' };
    const t = summarizeShift({ ...base, payments: [
      { method: 'CASH', amount: 250, shiftId: 's2', sale }, { method: 'CASH', amount: -250, shiftId: 's2', sale },
    ] });
    expect(t.expectedCash).toBe(500);
    expect(t.totalCashRefunds).toBe(0);
  });

  test('el crédito no entra al cajón, el abono en efectivo sí', () => {
    const t = summarizeShift({
      ...base,
      payments: [{ method: 'CREDIT', amount: 900, shiftId: 's2', sale: { shiftId: 's2' } }],
      creditPayments: [{ method: 'CASH', amount: 300 }, { method: 'TRANSFER', amount: 50 }],
      movements: [{ type: 'CASH_IN', amount: 20 }, { type: 'EXPENSE', amount: 70.5 }],
    });
    expect(t.totalCreditSales).toBe(900);
    expect(t.totalCreditPaid).toBe(350);
    expect(t.expectedCash).toBe(749.5);
  });

  test('QR y meses se distinguen sin salirse de su total', () => {
    const sale = { shiftId: 's2' };
    const t = summarizeShift({ ...base, payments: [
      { method: 'TRANSFER', amount: 100, reference: 'QR', shiftId: 's2', sale },
      { method: 'TRANSFER', amount: 40, shiftId: 's2', sale },
      { method: 'CARD_PRESENT', amount: 600, reference: 'MSI 3', shiftId: 's2', sale },
    ] });
    expect(t).toMatchObject({ totalTransferSales: 140, totalQrSales: 100, totalCardSales: 600, totalMsiSales: 600 });
  });
});

describe('devolución', () => {
  const sale = {
    subtotal: 300, discount: 30, tax: 0, total: 320, returnedTotal: 0, // 270 de mercancía + 50 de envío
    lines: [line('a', 3, 100), line('b', 1, 200)],
  };

  test('una parte devuelve lo proporcional, con su descuento', () => {
    const p = planReturn(sale, [{ lineId: 'a', quantity: 1 }]);
    expect(p.total).toBe(30); // 100/3 × 0.9
    expect(p.complete).toBe(false);
  });

  test('en partes o completa, siempre se devuelve exactamente el total', () => {
    let returned = 0;
    const s = { ...sale, lines: sale.lines.map((l) => ({ ...l })) };
    for (const [id, q] of [['a', 1], ['a', 1], ['b', 1], ['a', 1]]) {
      const p = planReturn({ ...s, returnedTotal: returned }, [{ lineId: id, quantity: q }]);
      returned = Math.round((returned + p.total) * 100) / 100;
      s.lines.find((l) => l.id === id).returnedQty += q;
    }
    expect(returned).toBe(320);
    expect(planReturn(sale, null)).toMatchObject({ total: 320, complete: true });
  });

  test('no se devuelve de más, ni dos veces la misma línea, ni líneas ajenas', () => {
    expect(() => planReturn(sale, [{ lineId: 'a', quantity: 4 }])).toThrow(/solo quedan 3/);
    expect(() => planReturn(sale, [{ lineId: 'a', quantity: 1 }, { lineId: 'a', quantity: 1 }])).toThrow(/inválido/);
    expect(() => planReturn(sale, [{ lineId: 'zz', quantity: 1 }])).toThrow(/inválido/);
  });

  test('a granel respeta los tres decimales', () => {
    const s = { subtotal: 44.5, discount: 0, tax: 0, total: 44.5, returnedTotal: 0, lines: [line('kg', 1.335, 44.5)] };
    expect(planReturn(s, [{ lineId: 'kg', quantity: 1.335 }])).toMatchObject({ total: 44.5, complete: true });
  });

  test('pago mixto: primero baja la deuda y luego sale efectivo', () => {
    const pays = [{ method: 'CARD_PRESENT', amount: 100 }, { method: 'CASH', amount: 50 }, { method: 'CREDIT', amount: 30 }];
    expect(allocateRefund(pays, 70)).toEqual([{ method: 'CREDIT', amount: 30 }, { method: 'CASH', amount: 40 }]);
    expect(allocateRefund([...pays, { method: 'CASH', amount: -50 }], 100)).toEqual([{ method: 'CREDIT', amount: 30 }, { method: 'CARD_PRESENT', amount: 70 }]);
    expect(() => allocateRefund(pays, 181)).toThrow(/mayor/);
  });
});

describe('fecha de una venta sin conexión', () => {
  const now = new Date('2026-12-23T18:00:00Z');
  test('acepta el pasado reciente; ignora futuro, basura y lo muy viejo', () => {
    expect(boundSoldAt('2026-12-23T15:00:00Z', now)).toEqual(new Date('2026-12-23T15:00:00Z'));
    expect(boundSoldAt('2026-12-24T15:00:00Z', now)).toBeNull();
    expect(boundSoldAt('2026-10-01T15:00:00Z', now)).toBeNull();
    expect(boundSoldAt('hola', now)).toBeNull();
    expect(boundSoldAt(undefined, now)).toBeNull();
  });
});

test('ajustes: lo inválido o ausente cae al valor por omisión', () => {
  expect(readSettings(null)).toMatchObject({ blindClose: false, ivaRate: 16, autoLockMinutes: 10 });
  expect(readSettings({ ivaRate: 99, blindClose: true, x: 1 })).toMatchObject({ ivaRate: 16, blindClose: true });
});
