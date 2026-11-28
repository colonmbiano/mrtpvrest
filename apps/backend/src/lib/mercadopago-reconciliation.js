'use strict';

const { round2 } = require('./money');

function controlError(message, code, status = 409) {
  return Object.assign(new Error(message), { status, code });
}

async function getRestaurantMercadoPagoConfig(prisma, restaurantId) {
  if (!restaurantId) {
    throw controlError('Restaurante no identificado.', 'RESTAURANT_REQUIRED', 400);
  }
  const integration = await prisma.integrationConfig.findUnique({
    where: { restaurantId_type: { restaurantId, type: 'MERCADOPAGO' } },
  });
  if (!integration || !integration.enabled) {
    throw controlError(
      'Mercado Pago no está activo para este restaurante. Actívalo en Admin → Integraciones.',
      'MP_NOT_CONFIGURED',
      409,
    );
  }
  let config = {};
  try {
    config = typeof integration.config === 'string'
      ? JSON.parse(integration.config)
      : (integration.config || {});
  } catch {
    config = {};
  }
  if (!config.accessToken || typeof config.accessToken !== 'string') {
    throw controlError(
      'Falta el Access Token de Mercado Pago en Admin → Integraciones.',
      'MP_TOKEN_MISSING',
      409,
    );
  }
  return {
    accessToken: config.accessToken,
    mode: integration.mode || 'production',
    config,
  };
}

function normalizeMpPayment(p) {
  const id = String(p.id);
  const amount = round2(Number(p.transaction_amount || 0));
  const netAmount = round2(Number(p.transaction_details?.net_received_amount ?? p.transaction_amount ?? 0));
  const opType = p.operation_type || null;
  const payType = p.payment_type_id || null;
  const payMethod = p.payment_method_id || null;
  const poiType = p.point_of_interaction?.type || null;

  let channel = 'ONLINE';
  if (payType === 'bank_transfer' || payMethod === 'clabe' || poiType === 'PSP_TRANSFER') {
    channel = 'SPEI';
  } else if (opType === 'pos_payment' || poiType === 'POINT') {
    channel = 'POINT';
  }

  const orderMethod = channel === 'SPEI' ? 'TRANSFER' : 'CARD';
  const speiTrackingKey =
    p.point_of_interaction?.transaction_data?.e2e_id ||
    p.transaction_details?.transaction_id ||
    null;
  const bankTransferId = p.transaction_details?.bank_transfer_id
    ? String(p.transaction_details.bank_transfer_id)
    : null;
  const authorizationCode = p.authorization_code ? String(p.authorization_code) : null;
  const cardLastFour = p.card?.last_four_digits ? String(p.card.last_four_digits) : null;
  const deviceSerial =
    p.point_of_interaction?.device?.serial_number ||
    p.additional_info?.poi_id ||
    null;

  let referenceText = `MP #${id}`;
  if (channel === 'SPEI') {
    referenceText = `MP #${id}${speiTrackingKey ? ` · SPEI ${speiTrackingKey}` : ''}`;
  } else if (channel === 'POINT') {
    referenceText = `MP Point #${id}${authorizationCode ? ` · Aut ${authorizationCode}` : ''}${cardLastFour ? ` · *${cardLastFour}` : ''}`;
  } else {
    referenceText = `MP Online #${id}`;
  }

  return {
    id,
    status: p.status || 'unknown',
    statusDetail: p.status_detail || null,
    amount,
    netAmount,
    dateCreated: p.date_created || null,
    dateApproved: p.date_approved || p.date_created || null,
    channel,
    orderMethod,
    operationType: opType,
    paymentTypeId: payType,
    paymentMethodId: payMethod,
    speiTrackingKey,
    bankTransferId,
    authorizationCode,
    cardLastFour,
    deviceSerial,
    externalReference: p.external_reference ? String(p.external_reference) : null,
    description: p.description || null,
    referenceText: referenceText.slice(0, 240),
  };
}

async function fetchMercadoPagoMovements(accessToken, { limit = 40, fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== 'function') {
    throw controlError('Cliente HTTP no disponible.', 'HTTP_UNAVAILABLE', 503);
  }
  const safeLimit = Math.min(Math.max(Number(limit) || 40, 1), 100);
  const url = `https://api.mercadopago.com/v1/payments/search?sort=date_created&criteria=desc&limit=${safeLimit}`;
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined,
    });
  } catch {
    throw controlError('No se pudo conectar con la API de Mercado Pago.', 'MP_API_UNREACHABLE', 502);
  }
  if (!response.ok) {
    throw controlError(`Mercado Pago respondió con estado ${response.status}.`, 'MP_API_ERROR', 502);
  }
  const body = await response.json();
  const rawResults = Array.isArray(body?.results) ? body.results : [];
  return rawResults.map(normalizeMpPayment);
}

function extractUsedMpIdsFromOrders(orders) {
  const used = new Map(); // mpId -> { orderId, orderNumber }
  const re = /MP(?:\s+(?:Point|Online))?\s*#(\d{6,})/i;
  for (const o of orders || []) {
    if (o.paymentProvider === 'MERCADOPAGO' && o.paymentProviderId) {
      used.set(String(o.paymentProviderId), { orderId: o.id, orderNumber: o.orderNumber });
    }
    for (const ref of [o.transferVerificationReference, o.cardVerificationReference]) {
      if (!ref || typeof ref !== 'string') continue;
      const m = re.exec(ref);
      if (m && m[1]) {
        used.set(String(m[1]), { orderId: o.id, orderNumber: o.orderNumber });
      }
    }
  }
  return used;
}

function isOrderUnverifiedForMethod(order, method) {
  if (!order || order.status === 'CANCELLED') return false;
  if (method === 'TRANSFER') {
    return ['TRANSFER', 'SPEI', 'OXXO'].includes(order.paymentMethod) && !order.transferVerified;
  }
  if (method === 'CARD') {
    return ['CARD', 'CARD_PRESENT'].includes(order.paymentMethod) && !order.cardVerified;
  }
  return false;
}

/**
 * Empareja movimientos aprobados de Mercado Pago con órdenes sin verificar.
 * Reglas:
 *  1. Un movimiento de MP que ya fue usado en otra orden (`usedMpIds`) jamás se reutiliza.
 *  2. Prioridad 1: `externalReference === order.id`.
 *  3. Prioridad 2: mismo método (`SPEI` -> `TRANSFER`, `POINT/ONLINE` -> `CARD`),
 *     diferencia de montoexacta (`<= $0.05`) o tolerancia de redondeo SPEI (`<= $1.00`),
 *     y menor distancia temporal entre `dateApproved` y `order.paidAt || order.createdAt`
 *     (máximo 18 horas de diferencia).
 */
function matchMercadoPagoMovements({ movements, candidateOrders, usedMpIds = new Map() }) {
  const availableMovements = (movements || []).filter(
    (m) => m.status === 'approved' && !usedMpIds.has(String(m.id)),
  );
  const claimedMovementIds = new Set();
  const claimedOrderIds = new Set();
  const matches = [];

  // Paso 1: Match exacto por externalReference === order.id
  for (const order of candidateOrders || []) {
    if (claimedOrderIds.has(order.id)) continue;
    const direct = availableMovements.find(
      (m) => !claimedMovementIds.has(m.id) && m.externalReference === order.id,
    );
    if (direct && isOrderUnverifiedForMethod(order, direct.orderMethod)) {
      claimedMovementIds.add(direct.id);
      claimedOrderIds.add(order.id);
      matches.push({
        orderId: order.id,
        orderNumber: order.orderNumber,
        customerName: order.customerName || order.ticketName || null,
        orderTotal: round2(Number(order.total || 0)),
        method: direct.orderMethod,
        movement: direct,
        matchType: 'EXTERNAL_REFERENCE',
        amountDiff: round2(Math.abs(direct.amount - Number(order.total || 0))),
      });
    }
  }

  // Paso 2: Match por monto exacto (<= $0.05), luego tolerancia SPEI (<= $1.00, ej. $425.70 -> transfirió $425 o $426)
  for (const maxTolerance of [0.05, 1.0]) {
    for (const order of candidateOrders || []) {
      if (claimedOrderIds.has(order.id)) continue;
      const targetMethod = ['TRANSFER', 'SPEI', 'OXXO'].includes(order.paymentMethod)
        ? 'TRANSFER'
        : ['CARD', 'CARD_PRESENT'].includes(order.paymentMethod)
          ? 'CARD'
          : null;
      if (!targetMethod || !isOrderUnverifiedForMethod(order, targetMethod)) continue;

      const orderTotal = round2(Number(order.total || 0));
      const orderTime = new Date(order.paidAt || order.createdAt || Date.now()).getTime();
      const MAX_TIME_DIFF_MS = 18 * 60 * 60 * 1000;

      let best = null;
      let bestScore = Infinity;

      for (const m of availableMovements) {
        if (claimedMovementIds.has(m.id)) continue;
        if (m.orderMethod !== targetMethod) continue;
        const diff = Math.abs(m.amount - orderTotal);
        if (diff > maxTolerance) continue;
        const movTime = new Date(m.dateApproved || m.dateCreated || Date.now()).getTime();
        const timeDiff = Math.abs(movTime - orderTime);
        if (timeDiff > MAX_TIME_DIFF_MS) continue;
        const score = diff * 100000000 + timeDiff;
        if (score < bestScore) {
          bestScore = score;
          best = m;
        }
      }

      if (best) {
        claimedMovementIds.add(best.id);
        claimedOrderIds.add(order.id);
        matches.push({
          orderId: order.id,
          orderNumber: order.orderNumber,
          customerName: order.customerName || order.ticketName || null,
          orderTotal,
          method: targetMethod,
          movement: best,
          matchType: Math.abs(best.amount - orderTotal) <= 0.05 ? 'EXACT_AMOUNT' : 'ROUNDED_AMOUNT',
          amountDiff: round2(Math.abs(best.amount - orderTotal)),
        });
      }
    }
  }

  const enrichedMovements = (movements || []).map((m) => {
    const usedBy = usedMpIds.get(String(m.id)) || null;
    const suggestedMatch = matches.find((mt) => mt.movement.id === m.id) || null;
    return {
      ...m,
      alreadyVerifiedOrder: usedBy,
      suggestedOrder: suggestedMatch
        ? {
            orderId: suggestedMatch.orderId,
            orderNumber: suggestedMatch.orderNumber,
            customerName: suggestedMatch.customerName,
            orderTotal: suggestedMatch.orderTotal,
            matchType: suggestedMatch.matchType,
          }
        : null,
    };
  });

  return {
    movements: enrichedMovements,
    matches,
  };
}

module.exports = {
  getRestaurantMercadoPagoConfig,
  normalizeMpPayment,
  fetchMercadoPagoMovements,
  extractUsedMpIdsFromOrders,
  matchMercadoPagoMovements,
};
