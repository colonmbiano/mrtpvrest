'use strict';

const {
  normalizeMpPayment,
  extractUsedMpIdsFromOrders,
  matchMercadoPagoMovements,
} = require('../src/lib/mercadopago-reconciliation');

describe('mercadopago-reconciliation', () => {
  test('normalizeMpPayment clasifica SPEI (clabe/bank_transfer) y Terminal Point (pos_payment)', () => {
    const spei = normalizeMpPayment({
      id: 192230018110,
      status: 'approved',
      status_detail: 'accredited',
      transaction_amount: 335,
      operation_type: 'account_fund',
      payment_type_id: 'bank_transfer',
      payment_method_id: 'clabe',
      date_created: '2026-11-28T18:29:36.000-04:00',
      date_approved: '2026-11-28T18:29:36.000-04:00',
      transaction_details: {
        net_received_amount: 335,
        bank_transfer_id: 130611463329,
        transaction_id: 'SPEI4001220261130_MBAN01002611300053245052',
      },
      point_of_interaction: {
        type: 'PSP_TRANSFER',
        transaction_data: {
          e2e_id: 'MBAN01002611300053245052',
        },
      },
    });

    expect(spei.channel).toBe('SPEI');
    expect(spei.orderMethod).toBe('TRANSFER');
    expect(spei.amount).toBe(335);
    expect(spei.speiTrackingKey).toBe('MBAN01002611300053245052');
    expect(spei.referenceText).toContain('MP #192230018110');
    expect(spei.referenceText).toContain('SPEI MBAN01002611300053245052');

    const point = normalizeMpPayment({
      id: 192101412176,
      status: 'approved',
      transaction_amount: 275,
      operation_type: 'pos_payment',
      payment_type_id: 'debit_card',
      payment_method_id: 'debmaster',
      authorization_code: '073982',
      card: { last_four_digits: '5214' },
      transaction_details: { net_received_amount: 263.83 },
      point_of_interaction: {
        type: 'POINT',
        device: { serial_number: 'N950NCB700992473' },
      },
    });

    expect(point.channel).toBe('POINT');
    expect(point.orderMethod).toBe('CARD');
    expect(point.amount).toBe(275);
    expect(point.netAmount).toBe(263.83);
    expect(point.cardLastFour).toBe('5214');
    expect(point.authorizationCode).toBe('073982');
    expect(point.referenceText).toBe('MP Point #192101412176 · Aut 073982 · *5214');
  });

  test('matchMercadoPagoMovements empareja SPEI y Point sin reutilizar un mismo ID de MP', () => {
    const movements = [
      normalizeMpPayment({
        id: 190978563579,
        status: 'approved',
        transaction_amount: 425,
        operation_type: 'account_fund',
        payment_type_id: 'bank_transfer',
        payment_method_id: 'clabe',
        date_approved: '2026-11-28T02:50:24.000Z',
        point_of_interaction: {
          type: 'PSP_TRANSFER',
          transaction_data: { e2e_id: 'MBAN7086' },
        },
      }),
      normalizeMpPayment({
        id: 192101412176,
        status: 'approved',
        transaction_amount: 275,
        operation_type: 'pos_payment',
        payment_type_id: 'debit_card',
        payment_method_id: 'debmaster',
        authorization_code: '073982',
        card: { last_four_digits: '5214' },
        date_approved: '2026-11-28T05:07:40.000Z',
        point_of_interaction: { type: 'POINT' },
      }),
    ];

    const alreadyVerifiedOrder = {
      id: 'ord-already',
      orderNumber: '7001',
      paymentMethod: 'TRANSFER',
      transferVerified: true,
      transferVerificationReference: 'MP #999999999 · SPEI XYZ',
    };
    const usedMpIds = extractUsedMpIdsFromOrders([alreadyVerifiedOrder]);
    expect(usedMpIds.has('999999999')).toBe(true);

    const candidateOrders = [
      {
        id: 'ord-7086',
        orderNumber: '7086',
        customerName: 'Jonatan Solis',
        total: 425.7,
        status: 'DELIVERED',
        paymentMethod: 'TRANSFER',
        paymentStatus: 'PAID',
        transferVerified: false,
        paidAt: '2026-11-28T05:38:58.000Z',
      },
      {
        id: 'ord-card-1',
        orderNumber: '7101',
        customerName: 'Cliente Tarjeta',
        total: 275,
        status: 'DELIVERED',
        paymentMethod: 'CARD',
        paymentStatus: 'PAID',
        cardVerified: false,
        paidAt: '2026-11-28T05:08:00.000Z',
      },
    ];

    const { matches, movements: enriched } = matchMercadoPagoMovements({
      movements,
      candidateOrders,
      usedMpIds,
    });

    expect(matches).toHaveLength(2);
    const transferMatch = matches.find((m) => m.orderNumber === '7086');
    expect(transferMatch).toBeDefined();
    expect(transferMatch.movement.id).toBe('190978563579');
    expect(transferMatch.matchType).toBe('ROUNDED_AMOUNT');

    const cardMatch = matches.find((m) => m.orderNumber === '7101');
    expect(cardMatch).toBeDefined();
    expect(cardMatch.movement.id).toBe('192101412176');
    expect(cardMatch.matchType).toBe('EXACT_AMOUNT');

    expect(enriched[0].suggestedOrder.orderNumber).toBe('7086');
    expect(enriched[1].suggestedOrder.orderNumber).toBe('7101');
  });
});
