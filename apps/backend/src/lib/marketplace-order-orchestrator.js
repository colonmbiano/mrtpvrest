'use strict';

const crypto = require('node:crypto');
const { assertQuoteUsable, MarketplaceQuoteError } = require('./marketplace-quote');
const { marketplaceDeliveryCoverage } = require('./marketplace-delivery-coverage');
const { createOffer, hashPin, validateDeliveryPolicy, TASK_STATUS } = require('./marketplace-dispatch');
const { decimal, MAX_CENTS } = require('./marketplace-order-money');
const { nextOrderNumber } = require('./order-number');

const TX_OPTIONS = Object.freeze({ isolationLevel: 'Serializable', maxWait: 5000, timeout: 15000 });
const KEY_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const json = value => JSON.parse(JSON.stringify(value));
const ORDER_SELECT = { id: true, restaurantId: true, locationId: true, clientOrderId: true, orderNumber: true,
  source: true, status: true, paymentStatus: true };
const PIPELINE_SELECT = { orderId: true, restaurantId: true, requestHash: true, settlement: true, dispatch: true,
  pinKeyId: true, pickupPinHash: true, deliveryPinHash: true, trackingTokenHash: true, paymentMethod: true,
  currency: true, order: { select: ORDER_SELECT } };

class MarketplaceOrderOrchestratorError extends Error {
  constructor(code, message, statusCode = 422) {
    super(message); this.name = 'MarketplaceOrderOrchestratorError'; this.code = code; this.statusCode = statusCode;
  }
}
function check(ok, code, message, status = 422) {
  if (!ok) throw new MarketplaceOrderOrchestratorError(code, message, status);
}
function text(value, max = 64) {
  return typeof value === 'string' && value.length > 0 && value.length <= max && value.trim() === value;
}
function plain(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key));
}
function normalize(body) {
  check(plain(body, ['quoteId', 'deliveryAddressId', 'paymentMethod', 'customer', 'notes', 'checkoutMode']), 'INVALID_ORDER_REQUEST', 'Solicitud invalida');
  check(text(body.quoteId), 'INVALID_QUOTE_ID', 'quoteId requerido');
  check(body.deliveryAddressId === undefined || text(body.deliveryAddressId), 'INVALID_ADDRESS', 'Direccion invalida');
  check(['ONLINE', 'CASH'].includes(body.paymentMethod), 'INVALID_PAYMENT_METHOD', 'Metodo de pago invalido');
  check(body.checkoutMode === undefined || (body.paymentMethod === 'ONLINE' && body.checkoutMode === 'CARD_BRICK'), 'INVALID_CHECKOUT_MODE', 'Modalidad de pago invalida');
  const c = body.customer;
  check(plain(c, ['name', 'phone', 'email']) && text(c.name, 100) && typeof c.phone === 'string'
    && /^\+?[0-9 ()-]{7,25}$/.test(c.phone) && c.phone.replace(/\D/g, '').length >= 7
    && (c.email === undefined || text(c.email, 254) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)),
  'INVALID_CUSTOMER', 'Datos de comprador invalidos');
  check(body.notes === undefined || typeof body.notes === 'string' && body.notes.length <= 1000, 'INVALID_NOTES', 'Notas invalidas');
  return { quoteId: body.quoteId, deliveryAddressId: body.deliveryAddressId ?? null, paymentMethod: body.paymentMethod,
    customer: { name: c.name, phone: c.phone, email: c.email ?? null }, notes: body.notes ?? null,
    ...(body.checkoutMode ? { checkoutMode: body.checkoutMode } : {}) };
}

function assertSnapshot(quote) {
  const s = quote.priceSnapshot; const lines = quote.itemsSnapshot;
  const money = ['subtotalCents', 'deliveryFeeCents', 'commissionCents', 'merchantPayoutCents', 'courierPayoutCents', 'totalCents'];
  check(quote.currency === 'MXN' && ['DELIVERY', 'PICKUP'].includes(quote.fulfillment) && text(quote.merchantId)
    && s && money.every(key => Number.isSafeInteger(s[key]) && s[key] >= 0 && s[key] <= MAX_CENTS)
    && s.subtotalCents > 0 && Number.isInteger(s.commissionBps) && s.commissionBps >= 0 && s.commissionBps <= 10000
    && s.subtotalCents + s.deliveryFeeCents === s.totalCents
    && s.commissionCents + s.merchantPayoutCents === s.subtotalCents && s.courierPayoutCents === s.deliveryFeeCents
    && (quote.fulfillment !== 'PICKUP' || s.deliveryFeeCents === 0), 'QUOTE_INTEGRITY_ERROR', 'Snapshot de cotizacion inconsistente', 503);
  // C4: un producto puede repetirse con opciones distintas; variante y modificadores son opcionales
  // (las cotizaciones anteriores no los tienen).
  let sum = 0;
  check(Array.isArray(lines) && lines.length > 0 && lines.length <= 50, 'QUOTE_INTEGRITY_ERROR', 'Articulos inconsistentes', 503);
  for (const line of lines) {
    const mods = line?.modifiers ?? [];
    check(line && text(line.menuItemId) && text(line.name, 200)
      && Number.isInteger(line.quantity) && line.quantity >= 1 && line.quantity <= 99
      && Number.isSafeInteger(line.unitPriceCents) && line.unitPriceCents > 0 && line.unitPriceCents <= MAX_CENTS
      && Number.isSafeInteger(line.lineCents) && line.lineCents === line.unitPriceCents * line.quantity
      && (line.variantId === undefined || text(line.variantId))
      && Array.isArray(mods) && mods.length <= 30 && mods.every(mod => mod && text(mod.modifierId) && text(mod.name, 200)
        && Number.isSafeInteger(mod.priceAddCents) && mod.priceAddCents >= 0 && mod.priceAddCents <= line.unitPriceCents),
    'QUOTE_INTEGRITY_ERROR', 'Articulo cotizado inconsistente', 503);
    sum += line.lineCents;
  }
  check(sum === s.subtotalCents, 'QUOTE_INTEGRITY_ERROR', 'Subtotal cotizado inconsistente', 503);
}

// Pure preparation port: returns JSON for persistence, never publishes into a
// live dispatch store before commit.
// C7: la tarea nace en WAITING_READY y SIN oferta, sea cual sea la política. Un pedido del
// Mercadito primero lo acepta el comercio (PENDING_MERCHANT) y la red lo empieza a ofertar cuando
// la caja lo marca LISTO (marketplace-network-prisma: la semilla y tick()). Antes nacía OFFERING
// con una oferta que la red nunca leía y el comprador veía "buscando repartidor" sin que la tienda
// hubiera aceptado. La tarea se liga a la fila de la red del comercio (dispatchMerchantId), que es
// donde viven su política y sus afiliaciones; sin ella, al restaurante (MANUAL).
function prepareDispatch({ orderId, quote, merchant, pickupPinHash, deliveryPinHash, at }) {
  const policy = validateDeliveryPolicy({ deliveryPolicy: merchant.deliveryPolicy ?? 'MANUAL',
    fallbackSeconds: merchant.fallbackSeconds ?? 30, maxDistanceKm: merchant.maxDistanceKm ?? 10 });
  const result = createOffer({ orderId, restaurantId: merchant.restaurantId,
    payoutAmount: quote.priceSnapshot.courierPayoutCents / 100, pickupPinHash, deliveryPinHash, now: at });
  const source = policy.deliveryPolicy === 'SHARED_ONLY'
    || policy.deliveryPolicy === 'OWN_THEN_SHARED' && policy.fallbackSeconds === 0 ? 'SHARED' : 'OWN';
  Object.assign(result.task, policy, { merchantId: merchant.dispatchMerchantId ?? merchant.id, locationId: merchant.locationId,
    status: TASK_STATUS.WAITING_READY, dispatchMode: policy.deliveryPolicy === 'MANUAL' ? null : source, version: 0,
    // C8: el repartidor se lleva el 100% del envío.
    payoutAmount: quote.priceSnapshot.courierPayoutCents / 100, currency: quote.currency });
  result.offer = null;
  return result;
}

/** Ports (all persistence operations MUST enlist in the supplied Prisma tx):
 * quoteStore.findById({quoteId, accountId, tx}) -> quote|null
 * quoteStore.findOrderReference({accountId, requestKeyHash, tx}) -> {orderId,restaurantId}|null
 * quoteStore.consume({quoteId,accountId,orderId,restaurantId,requestKeyHash,at,tx}) -> {count:1}
 *   CAS ACTIVE + unexpired; also records the durable account/key -> order reference.
 *   Consumption and the reference must roll back with Order/Pipeline on failure.
 * merchants.resolve(merchantId,{tx}) -> server-owned restaurant/location/slug mapping
 * addresses.resolve(accountId,addressId,{tx}) -> owned {id,accountId,address,lat?,lng?}
 * dispatchEngine.prepareTask(args) -> pure serializable {task,offer}; no external writes.
 * Optional outbox.append({event,tx}) adds a transactional notification record. A
 * durable pending event is also retained in the pipeline when no outbox port exists.
 * No default database, customer session, gateway, environment loader or network.
 */
function createMarketplaceOrderOrchestrator({ quoteStore, prismaClient, merchants, addresses,
  dispatchEngine = { prepareTask: prepareDispatch }, outbox, pinSecrets,
  activePinKeyId = process.env.MARKETPLACE_PIN_KEY_ID || 'v1', now = () => new Date(),
  orderNumber = nextOrderNumber, newId = () => crypto.randomUUID() } = {}) {
  function at() {
    const value = now();
    check(value instanceof Date && Number.isFinite(value.getTime()), 'INVALID_CLOCK', 'Reloj no disponible', 503);
    return new Date(value);
  }
  function credentials(orderId, accountId, keyId) {
    check(text(keyId), 'PIN_KEY_UNAVAILABLE', 'Identificador de clave de PIN invalido', 503);
    const secret = pinSecrets ? pinSecrets[keyId] : keyId === activePinKeyId ? process.env.MARKETPLACE_PIN_SECRET : undefined;
    check(typeof secret === 'string' && Buffer.byteLength(secret) >= 32, 'PIN_KEY_UNAVAILABLE', 'Clave de PIN no disponible', 503);
    const hmac = purpose => crypto.createHmac('sha256', secret).update(JSON.stringify(['marketplace-order-v1', purpose, accountId, orderId])).digest();
    const pickup = hmac('pickup').readUInt32BE(0) % 1000000;
    let delivery = hmac('delivery').readUInt32BE(0) % 1000000;
    if (delivery === pickup) delivery = (delivery + 1) % 1000000;
    return { pickupPin: String(pickup).padStart(6, '0'), deliveryPin: String(delivery).padStart(6, '0'), trackingToken: hmac('tracking').toString('hex') };
  }
  function publicView(row, accountId, requestKeyHash, requestHash, idempotent) {
    const meta = row?.settlement?.orchestration; const order = row?.order;
    check(meta?.version === 1 && meta.accountId === accountId && meta.requestKeyHash === requestKeyHash
      && order?.source === 'MARKETPLACE' && order.restaurantId === row.restaurantId && order.id === row.orderId,
    'ORDER_INTEGRITY_ERROR', 'Orden persistente inconsistente', 503);
    check(row.requestHash === requestHash, 'IDEMPOTENCY_CONFLICT', 'La clave ya pertenece a otra solicitud', 409);
    check(order.clientOrderId === `marketplace-v1:${requestKeyHash}`, 'ORDER_INTEGRITY_ERROR', 'Idempotencia persistente inconsistente', 503);
    const c = credentials(order.id, accountId, row.pinKeyId);
    check(hashPin(c.pickupPin) === row.pickupPinHash && hashPin(c.deliveryPin) === row.deliveryPinHash
      && hash(c.trackingToken) === row.trackingTokenHash, 'PIN_KEY_UNAVAILABLE', 'Clave original de PIN no disponible', 503);
    const s = row.settlement;
    assertSnapshot({ currency: row.currency, fulfillment: meta.fulfillment, merchantId: meta.merchantId,
      priceSnapshot: s, itemsSnapshot: meta.itemsSnapshot });
    return { orderId: order.id, quoteId: meta.quoteId, merchantId: meta.merchantId, fulfillment: meta.fulfillment,
      orderNumber: order.orderNumber, status: order.status, paymentMethod: row.paymentMethod, paymentStatus: order.paymentStatus,
      currency: row.currency, ...c, ...(meta.checkoutMode ? { checkoutMode: meta.checkoutMode } : {}), items: meta.itemsSnapshot.map(line => ({ menuItemId: line.menuItemId, name: line.name,
        quantity: line.quantity, unitPrice: decimal(line.unitPriceCents), lineTotal: decimal(line.lineCents),
        ...(line.modifiers?.length ? { modifiers: line.modifiers.map(mod => ({ name: mod.name, priceAdd: decimal(mod.priceAddCents) })) } : {}) })),
      subtotal: decimal(s.subtotalCents), deliveryFee: decimal(s.deliveryFeeCents), discount: '0.00', tip: '0.00',
      commissionBps: s.commissionBps, commission: decimal(s.commissionCents), merchantPayout: decimal(s.merchantPayoutCents),
      courierPayout: decimal(s.courierPayoutCents), total: decimal(s.totalCents),
      dispatch: row.dispatch ? { taskId: row.dispatch.task.id, status: row.dispatch.task.status } : null, idempotent };
  }
  async function existing(tx, accountId, requestKeyHash, requestHash) {
    const ref = await quoteStore.findOrderReference({ accountId, requestKeyHash, tx });
    if (!ref) return null;
    check(text(ref.orderId) && text(ref.restaurantId), 'ORDER_INTEGRITY_ERROR', 'Referencia de orden inconsistente', 503);
    const row = await tx.marketplaceOrderPipeline.findFirst({ where: { orderId: ref.orderId, restaurantId: ref.restaurantId }, select: PIPELINE_SELECT });
    return publicView(row, accountId, requestKeyHash, requestHash, true);
  }
  async function createOrder({ accountId, idempotencyKey, body } = {}) {
    check(text(accountId), 'UNAUTHENTICATED', 'Cuenta de comprador requerida', 401);
    check(typeof idempotencyKey === 'string' && KEY_PATTERN.test(idempotencyKey), 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key invalido');
    const request = normalize(body);
    check(prismaClient && typeof prismaClient.$transaction === 'function'
      && ['findById', 'findOrderReference', 'consume'].every(method => typeof quoteStore?.[method] === 'function')
      && typeof merchants?.resolve === 'function' && typeof addresses?.resolve === 'function'
      && typeof dispatchEngine?.prepareTask === 'function' && (!outbox || typeof outbox.append === 'function'),
    'ORDERS_UNAVAILABLE', 'Adaptadores transaccionales no disponibles', 503);
    const requestHash = hash(JSON.stringify(request));
    const requestKeyHash = hash(JSON.stringify([accountId, idempotencyKey]));
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await prismaClient.$transaction(async tx => {
          const replay = await existing(tx, accountId, requestKeyHash, requestHash);
          if (replay) return replay;
          const loaded = await quoteStore.findById({ quoteId: request.quoteId, accountId, tx });
          check(loaded && loaded.id === request.quoteId && loaded.accountId === accountId, 'QUOTE_NOT_FOUND', 'Cotizacion no encontrada', 404);
          const quote = json(loaded);
          check(quote.status !== 'EXPIRED', 'QUOTE_EXPIRED', 'La cotizacion expiro; solicita una nueva', 409);
          assertQuoteUsable(quote, at()); assertSnapshot(quote);
          check(quote.fulfillment === 'DELIVERY' ? request.deliveryAddressId === quote.deliveryAddressId && text(request.deliveryAddressId)
            : request.deliveryAddressId === null && quote.deliveryAddressId === null, 'QUOTE_ADDRESS_MISMATCH', 'La direccion no coincide con la cotizacion', 409);
          const merchant = await merchants.resolve(quote.merchantId, { tx });
          check(merchant?.id === quote.merchantId && merchant.status === 'ACTIVE' && text(merchant.restaurantId)
            && text(merchant.locationId) && text(merchant.slug, 100), 'MERCHANT_NOT_FOUND', 'Comercio no disponible', 404);
          const restaurant = await tx.restaurant.findFirst({ where: { id: merchant.restaurantId, isActive: true }, select: { id: true, slug: true } });
          const location = await tx.location.findFirst({ where: { id: merchant.locationId, restaurantId: merchant.restaurantId, isActive: true },
            select: { id: true, restaurantId: true } });
          check(restaurant?.id === merchant.restaurantId && restaurant.slug === merchant.slug
            && location?.restaurantId === merchant.restaurantId && location.id === merchant.locationId,
          'MERCHANT_NOT_FOUND', 'Sucursal no disponible', 404);
          const itemIds = [...new Set(quote.itemsSnapshot.map(line => line.menuItemId))];
          const items = await tx.menuItem.findMany({ where: { restaurantId: merchant.restaurantId,
            id: { in: itemIds } }, select: { id: true, restaurantId: true } });
          check(items.length === itemIds.length && new Set(items.map(item => item.id)).size === items.length
            && items.every(item => item.restaurantId === merchant.restaurantId && itemIds.includes(item.id)),
          'QUOTE_ITEMS_UNAVAILABLE', 'Articulos cotizados no disponibles', 409);
          // Un modificador borrado del menú entre la cotización y la orden conserva su nombre y precio
          // en el pedido (snapshot) sin enlace, como OrderItemModifier.modifierId con SetNull.
          const modifierIds = [...new Set(quote.itemsSnapshot.flatMap(line => (line.modifiers ?? []).map(mod => mod.modifierId)))];
          const liveModifiers = modifierIds.length === 0 ? new Set() : new Set((await tx.modifier.findMany({
            where: { id: { in: modifierIds }, group: { is: { menuItem: { is: { restaurantId: merchant.restaurantId } } } } },
            select: { id: true } })).map(mod => mod.id));
          let address = null;
          if (quote.fulfillment === 'DELIVERY') {
            address = await addresses.resolve(accountId, request.deliveryAddressId, { tx });
            check(address?.id === request.deliveryAddressId && address.accountId === accountId && text(address.address, 500)
              && ((address.lat == null && address.lng == null) || Number.isFinite(address.lat) && Number.isFinite(address.lng)
                && Math.abs(address.lat) <= 90 && Math.abs(address.lng) <= 180), 'ADDRESS_NOT_FOUND', 'Direccion no encontrada', 404);
          }
          if (quote.fulfillment === 'DELIVERY') {
            const coverage = marketplaceDeliveryCoverage(merchant.delivery, address);
            check(!coverage.error, coverage.error, 'Fuera de cobertura o ubicacion no disponible', 409);
          }
          const date = at(); assertQuoteUsable(quote, date);
          const orderId = newId(); check(text(orderId), 'INVALID_ORDER_ID', 'Identificador no disponible', 503);
          const pins = credentials(orderId, accountId, activePinKeyId);
          const pinHashes = { pickupPinHash: hashPin(pins.pickupPin), deliveryPinHash: hashPin(pins.deliveryPin) };
          const s = quote.priceSnapshot;
          const dispatch = quote.fulfillment === 'DELIVERY' ? await dispatchEngine.prepareTask({ orderId, quote: json(quote), merchant: json(merchant),
            paymentMethod: request.paymentMethod, ...pinHashes, at: date, tx }) : null;
          if (quote.fulfillment === 'DELIVERY') {
            const task = dispatch?.task; const offer = dispatch?.offer;
            check(dispatch?.task?.orderId === orderId && dispatch.task.restaurantId === merchant.restaurantId
              && task.merchantId === (merchant.dispatchMerchantId ?? merchant.id) && task.locationId === merchant.locationId
              && text(dispatch.task.id) && [TASK_STATUS.WAITING_READY, TASK_STATUS.OFFERING].includes(dispatch.task.status)
              && (request.paymentMethod === 'CASH' || dispatch.task.status === TASK_STATUS.WAITING_READY)
              && !task.currentAssignmentId && !task.currentAssignment && !task.pickedUpAt
              && task.payoutAmount === s.courierPayoutCents / 100 && task.currency === quote.currency
              && task.pickupPinHash === pinHashes.pickupPinHash && task.deliveryPinHash === pinHashes.deliveryPinHash
              && (!offer || task.status === TASK_STATUS.OFFERING && task.dispatchMode === 'SHARED'
                && offer.taskId === task.id && offer.merchantId === merchant.id && offer.restaurantId === merchant.restaurantId
                && offer.source === 'SHARED' && offer.status === 'OFFERED' && offer.currency === quote.currency
                && offer.payoutAmount === s.courierPayoutCents / 100 && offer.dispatchVersion === task.version
                && new Date(offer.expiresAt) > date),
            'DISPATCH_INTEGRITY_ERROR', 'Tarea de despacho inconsistente', 503);
          }
          const event = { id: `marketplace-order:${orderId}:created`, type: 'MarketplaceOrderCreated', status: 'PENDING',
            orderId, merchantId: merchant.id, restaurantId: merchant.restaurantId, locationId: merchant.locationId,
            room: `restaurant:${merchant.restaurantId}:location:${merchant.locationId}`, createdAt: date.toISOString() };
          const order = await tx.order.create({ data: { id: orderId, restaurantId: merchant.restaurantId, locationId: merchant.locationId,
            clientOrderId: `marketplace-v1:${requestKeyHash}`, orderNumber: await orderNumber(tx, merchant.restaurantId),
            source: 'MARKETPLACE', orderType: quote.fulfillment === 'DELIVERY' ? 'DELIVERY' : 'TAKEOUT',
            status: request.paymentMethod === 'ONLINE' ? 'PENDING_PAYMENT' : 'PENDING_MERCHANT',
            paymentMethod: request.paymentMethod === 'ONLINE' ? 'CARD' : 'CASH', paymentStatus: 'PENDING',
            subtotal: s.subtotalCents / 100, deliveryFee: s.deliveryFeeCents / 100, total: s.totalCents / 100, discount: 0, tip: 0,
            customerName: request.customer.name, customerPhone: request.customer.phone, customerEmail: request.customer.email,
            notes: request.notes, deliveryAddress: address?.address ?? null, deliveryLat: address?.lat ?? null, deliveryLng: address?.lng ?? null,
            items: { create: quote.itemsSnapshot.map(line => ({ menuItemId: line.menuItemId, name: line.name, quantity: line.quantity,
              price: line.unitPriceCents / 100, subtotal: line.lineCents / 100,
              ...(line.modifiers?.length ? { modifiers: { create: line.modifiers.map(mod => ({
                modifierId: liveModifiers.has(mod.modifierId) ? mod.modifierId : null,
                name: mod.name, priceAdd: mod.priceAddCents / 100 })) } } : {}) })) } }, select: ORDER_SELECT });
          const settlement = { ...json(s), tipCents: 0, platformFeeCents: s.commissionCents,
            commissionRate: s.commissionBps / 10000, commissionFixedCents: 0,
            orchestration: { version: 1, accountId, quoteId: quote.id, merchantId: quote.merchantId, requestKeyHash,
              deliveryAddressId: quote.deliveryAddressId, fulfillment: quote.fulfillment,
              ...(request.checkoutMode ? { checkoutMode: request.checkoutMode } : {}), itemsSnapshot: json(quote.itemsSnapshot), outbox: [event] } };
          const pipeline = { orderId, restaurantId: merchant.restaurantId, storeSlug: merchant.slug, requestHash,
            trackingTokenHash: hash(pins.trackingToken), trackingExpiresAt: new Date(date.getTime() + 14 * 86400000),
            pinKeyId: activePinKeyId, ...pinHashes, paymentMethod: request.paymentMethod, currency: quote.currency,
            settlement, dispatch: dispatch ? json(dispatch) : undefined };
          await tx.marketplaceOrderPipeline.create({ data: pipeline });
          if (outbox) await outbox.append({ event, tx });
          const consumedAt = at(); assertQuoteUsable(quote, consumedAt);
          const consumed = await quoteStore.consume({ quoteId: quote.id, accountId, orderId, restaurantId: merchant.restaurantId, requestKeyHash, at: consumedAt, tx });
          check(consumed?.count === 1, 'QUOTE_CONFLICT', 'La cotizacion ya fue consumida o expiro', 409);
          return publicView({ ...pipeline, order }, accountId, requestKeyHash, requestHash, false);
        }, TX_OPTIONS);
      } catch (error) {
        if (error instanceof MarketplaceQuoteError) throw new MarketplaceOrderOrchestratorError(error.code, error.message, error.statusCode);
        if (!['P2002', 'P2034', 'P2028'].includes(error?.code)) throw error;
        if (attempt === 2) throw new MarketplaceOrderOrchestratorError('ORDER_CONFLICT', 'La orden cambio; repite con el mismo Idempotency-Key', 409);
      }
    }
  }
  // Mis pedidos: los códigos de recoger y entregar de una orden activa, solo para la
  // cuenta dueña (la de la cotización que se volvió esta orden). Son los mismos que
  // devolvió la orden: se derivan de la clave y se comprueban contra sus hashes.
  async function codesForAccount({ accountId, orderId } = {}) {
    check(text(accountId) && !accountId.startsWith('guest:') && text(orderId), 'ORDER_NOT_FOUND', 'Orden no encontrada', 404);
    check(prismaClient, 'ORDERS_UNAVAILABLE', 'Ordenes no disponibles', 503);
    const owned = await prismaClient.marketplaceQuote.findFirst({ where: { orderId, accountId }, select: { id: true } });
    check(owned, 'ORDER_NOT_FOUND', 'Orden no encontrada', 404);
    const row = await prismaClient.marketplaceOrderPipeline.findFirst({ where: { orderId },
      select: { pinKeyId: true, pickupPinHash: true, deliveryPinHash: true, order: { select: { id: true, source: true, status: true } } } });
    check(row?.order?.id === orderId && row.order.source === 'MARKETPLACE', 'ORDER_NOT_FOUND', 'Orden no encontrada', 404);
    // Entregada o cancelada: el código ya no sirve y no se vuelve a mostrar.
    check(!['DELIVERED', 'CANCELLED'].includes(row.order.status), 'ORDER_CLOSED', 'La orden ya termino', 409);
    const c = credentials(orderId, accountId, row.pinKeyId);
    check(hashPin(c.pickupPin) === row.pickupPinHash && hashPin(c.deliveryPin) === row.deliveryPinHash,
      'PIN_KEY_UNAVAILABLE', 'Clave original de PIN no disponible', 503);
    return { orderId, pickupPin: c.pickupPin, deliveryPin: c.deliveryPin };
  }
  return { createOrder, codesForAccount };
}

module.exports = { MarketplaceOrderOrchestratorError, createMarketplaceOrderOrchestrator, prepareDispatch };
