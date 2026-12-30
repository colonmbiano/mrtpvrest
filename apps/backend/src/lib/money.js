'use strict';

// ───────────────────────────────────────────────────────────────────────────
// money.js — Lógica de dinero PURA y testeable (sin Prisma, sin I/O).
//
// Concentra los cálculos críticos donde un bug cuesta dinero real:
//   - Precio de variantes de producto.
//   - Modificadores con "N primeros gratis" (freeModifiersLimit).
//   - Subtotales de línea.
//   - Resumen de pagos por método y corte de caja (efectivo esperado / varianza).
//
// Antes esta lógica vivía duplicada e inline en orders.routes / shifts.routes,
// imposible de testear sin una BD. Extraerla aquí permite cubrirla con tests
// unitarios deterministas (apps/backend/__tests__/money.test.js) y elimina la
// duplicación entre "crear orden" y "agregar ronda".
//
// REGLA DE ORO: el precio SIEMPRE se re-lee del servidor (menuItem de DB),
// nunca del payload del cliente — previene manipulación de precios.
// ───────────────────────────────────────────────────────────────────────────

/**
 * Resuelve precio y nombre de un item según sus variantes seleccionadas.
 * Las variantes con precio >= precio base reemplazan el precio (se toma el
 * mayor); las de precio menor (>0) se suman como extra.
 *
 * @param {object} menuItem  Producto leído de DB (con .price/.promoPrice/.variants).
 * @param {object} item      Selección del cliente ({ variantId | variantIds }).
 * @returns {{ variants: object[], basePrice: number, name: string }}
 */
function resolveVariantSelection(menuItem, item) {
  const ids = Array.isArray(item.variantIds)
    ? item.variantIds.filter(Boolean)
    : item.variantId
      ? [item.variantId]
      : [];
  const variants = ids.map((variantId) => {
    const variant = (menuItem?.variants || []).find(
      (v) => v.id === variantId && v.isAvailable !== false,
    );
    if (!variant) throw new Error(`Variante ${variantId} no disponible para este producto`);
    return variant;
  });

  const defaultPrice = Number(menuItem?.promoPrice || menuItem?.price || 0);
  const fullPrice = variants
    .map((variant) => Number(variant.price || 0))
    .filter((price) => price >= defaultPrice);
  const extras = variants
    .map((variant) => Number(variant.price || 0))
    .filter((price) => price > 0 && price < defaultPrice)
    .reduce((sum, price) => sum + price, 0);

  const basePrice = Math.max(defaultPrice, ...fullPrice) + extras;
  const baseName = menuItem?.name || 'Producto';
  const name = variants.length > 0
    ? `${baseName} (${variants.map((variant) => variant.name).join(', ')})`
    : baseName;

  return { variants, basePrice, name };
}

/**
 * Resuelve la selección de un COMBO configurable contra su definición en DB.
 * Valida min/max e isAvailable por componente, re-lee el priceDelta del servidor
 * (anti-manipulación) y arma el snapshot de selección que se persiste en
 * ComboSelection. El cliente solo manda { componentId, optionId } por slot.
 *
 * @param {object} menuItem  MenuItem con isCombo + comboComponents[].options[].
 * @param {object} item      línea del pedido (item.comboSelections = [{componentId, optionId}]).
 * @returns {{ priceDelta: number, selections: object[] }}
 */
function resolveComboSelection(menuItem, item) {
  if (!menuItem?.isCombo) return { priceDelta: 0, selections: [] };
  const components = menuItem.comboComponents || [];
  const requested = Array.isArray(item.comboSelections) ? item.comboSelections : [];

  const byComponent = new Map();
  for (const sel of requested) {
    if (!sel || !sel.componentId || !sel.optionId) continue;
    const arr = byComponent.get(sel.componentId) || [];
    arr.push(sel.optionId);
    byComponent.set(sel.componentId, arr);
  }

  const selections = [];
  let priceDelta = 0;
  for (const comp of components) {
    const chosen = byComponent.get(comp.id) || [];
    if (comp.isRequired && chosen.length < (comp.minSelect || 1)) {
      throw new Error(`Elige una opción para "${comp.name}".`);
    }
    if (comp.maxSelect > 0 && chosen.length > comp.maxSelect) {
      throw new Error(`Máximo ${comp.maxSelect} en "${comp.name}".`);
    }
    for (const optId of chosen) {
      const opt = (comp.options || []).find((o) => o.id === optId);
      if (!opt || opt.isAvailable === false) {
        throw new Error(`Opción no disponible en "${comp.name}".`);
      }
      const delta = Number(opt.priceDelta || 0); // SIEMPRE de DB, nunca del cliente
      priceDelta += delta;
      selections.push({
        componentId: comp.id,
        optionId: opt.id,
        optionMenuItemId: opt.optionMenuItemId,
        name: `${comp.name}: ${opt.optionMenuItem?.name || ''}`.trim(),
        priceDelta: delta,
      });
    }
  }
  return { priceDelta, selections };
}

/**
 * Aplica `freeModifiersLimit` por grupo: dentro de cada grupo, los modificadores
 * más baratos van gratis primero (los primeros `free` no se cobran).
 *
 * @param {Map<string, object[]>} selectedByGroup  groupId → modificadores elegidos.
 * @param {Map<string, object>}   groupsById       groupId → grupo (con freeModifiersLimit).
 * @returns {{ unitExtra: number, flatMods: {modifierId,name,priceAdd}[] }}
 */
function applyFreeModifiers(selectedByGroup, groupsById) {
  let unitExtra = 0;
  const flatMods = [];
  for (const [groupId, mods] of selectedByGroup.entries()) {
    const free = groupsById.get(groupId)?.freeModifiersLimit || 0;
    const sorted = [...mods].sort((a, b) => a.priceAdd - b.priceAdd);
    sorted.forEach((m, idx) => {
      const charge = idx >= free ? m.priceAdd : 0;
      unitExtra += charge;
      flatMods.push({ modifierId: m.id, name: m.name, priceAdd: charge });
    });
  }
  return { unitExtra, flatMods };
}

/** Subtotal de una línea = precio unitario × cantidad. */
function lineSubtotal(unitPrice, quantity) {
  return Number(unitPrice) * Number(quantity);
}

/** Redondeo contable a 2 decimales (evita el clásico 0.1+0.2 de floats). */
function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

/**
 * Totales de una orden a partir de sus líneas YA RESUELTAS EN SERVIDOR.
 *
 * FUENTE DE VERDAD DEL COBRO: nunca se confía en el subtotal/total del cliente.
 * Cada `item.subtotal` ya incluye el delta de los modificadores con precio
 * (`priceAdd`), porque se calculó como `lineSubtotal(basePrice + ΣpriceAdd, qty)`.
 * Antes el create-order persistía el total del payload del TPV; si el cliente lo
 * calculaba mal (p.ej. omitía un modificador) la orden se cobraba de menos. Este
 * helper se usa tanto al crear la orden como al agregar rondas para que ambas
 * rutas no puedan desincronizarse jamás.
 *
 *   subtotal      = Σ(item.subtotal)
 *   promoDiscount = clamp(promoDiscount, 0, subtotal)            (promo NxM, automática)
 *   discount      = clamp(discount, 0, subtotal − promoDiscount) (descuento manual del cajero)
 *   total         = max(0, subtotal − discount − promoDiscount + deliveryFee)
 *
 * La promo se acota PRIMERO y el descuento manual sobre el remanente, así nunca
 * se descuenta más que el subtotal aunque ambos coincidan en una orden chica.
 *
 * @param {{subtotal:number}[]} items  Líneas resueltas (cada una con su subtotal).
 * @param {object} [opts]
 * @param {number} [opts.discount=0]       Descuento manual (se acota a [0, subtotal − promo]).
 * @param {number} [opts.deliveryFee=0]    Cargo de envío.
 * @param {number} [opts.promoDiscount=0]  Descuento automático por promos NxM (ver lib/bulk-promo.js).
 * @returns {{subtotal:number, discount:number, promoDiscount:number, total:number}}
 */
function computeOrderTotals(items, { discount = 0, deliveryFee = 0, promoDiscount = 0 } = {}) {
  const subtotal = round2((items || []).reduce((sum, item) => sum + Number(item?.subtotal || 0), 0));
  const safePromo = round2(Math.min(Math.max(0, Number(promoDiscount) || 0), subtotal));
  const safeDiscount = round2(Math.min(Math.max(0, Number(discount) || 0), subtotal - safePromo));
  const total = round2(Math.max(0, subtotal - safeDiscount - safePromo + (Number(deliveryFee) || 0)));
  return { subtotal, discount: safeDiscount, promoDiscount: safePromo, total };
}

/**
 * Cobro "a cuenta de empleado": aplica el descuento de empleado sobre el subtotal
 * (después de la promo automática) y devuelve el descuento y el total a cargar a
 * su cuenta. Server-side y puro — el TPV nunca decide el monto. El % se acota a
 * [0, 100] y el total nunca queda por debajo de 0.
 *
 *   base     = max(0, subtotal − promoDiscount)
 *   discount = round2(base × pct/100)
 *   total    = max(0, subtotal − promoDiscount − discount + deliveryFee)
 *
 * @param {object} p
 * @param {number} [p.subtotal=0]
 * @param {number} [p.promoDiscount=0]
 * @param {number} [p.deliveryFee=0]
 * @param {number} [p.discountPct=0]   Descuento de empleado en % (0-100).
 * @returns {{discount:number, total:number}}
 */
function computeEmployeeDiscount({ subtotal = 0, promoDiscount = 0, deliveryFee = 0, discountPct = 0 } = {}) {
  const sub = round2(Number(subtotal) || 0);
  const promo = round2(Math.min(Math.max(0, Number(promoDiscount) || 0), sub));
  const pct = Math.min(Math.max(0, Number(discountPct) || 0), 100);
  const base = Math.max(0, sub - promo);
  const discount = round2(base * (pct / 100));
  const total = round2(Math.max(0, sub - promo - discount + (Number(deliveryFee) || 0)));
  return { discount, total };
}

// Mapa por defecto de método de pago → bucket del corte de caja.
const PAYMENT_METHOD_MAP = {
  CASH: 'totalCash',
  CASH_ON_DELIVERY: 'totalCash',
  CARD_PRESENT: 'totalCard',
  CARD: 'totalCard',
  TRANSFER: 'totalTransfer',
  SPEI: 'totalTransfer',
  OXXO: 'totalTransfer',
  COURTESY: 'totalCourtesy',
};

/**
 * Agrupa los totales de órdenes por método de pago (buckets del corte de caja).
 *
 * COBRO MIXTO: si la orden trae `payments[]` (renglones de payment_transactions,
 * un pago por método), se suma cada renglón a su bucket — así la porción en
 * efectivo de un pago mixto entra al efectivo esperado y la de tarjeta no. Si no
 * trae payments (el caso común: un solo método, sin renglones), cae al método
 * único `order.paymentMethod` con el total completo — backward compatible con
 * todas las órdenes históricas. Las órdenes MIXED SIEMPRE tienen payments; si la
 * query que las trajo olvidó incluirlas, NO se cuentan (MIXED no está en el mapa)
 * — por eso las queries del corte deben hacer `include: { payments }`.
 *
 * @param {{paymentMethod:string,total:number|string,payments?:{method:string,amount:number|string,status?:string}[]}[]} orders
 * @param {object} [pmMap] Mapa método→bucket (default PAYMENT_METHOD_MAP).
 * @returns {{totalCash:number,totalCard:number,totalTransfer:number,totalCourtesy:number}}
 */
function summarizePayments(orders, pmMap = PAYMENT_METHOD_MAP) {
  const totals = { totalCash: 0, totalCard: 0, totalTransfer: 0, totalCourtesy: 0 };
  for (const order of orders || []) {
    // Solo cuentan los pagos efectivamente acreditados (un FAILED/REFUNDED no
    // entra a caja). Los renglones manuales del TPV se crean ya en PAID.
    const tenders = Array.isArray(order.payments)
      ? order.payments.filter((p) => p && p.status !== 'FAILED' && p.status !== 'REFUNDED')
      : [];
    if (tenders.length > 0) {
      for (const p of tenders) {
        const key = pmMap[p.method];
        if (key) totals[key] += Number(p.amount) || 0;
      }
    } else {
      const key = pmMap[order.paymentMethod];
      if (key) totals[key] += Number(order.total) || 0;
    }
  }
  return totals;
}

/**
 * Valida y normaliza los renglones de un cobro mixto (split-tender) server-side.
 * REGLA DE DINERO: nunca se confía en el cliente — la suma de los pagos debe
 * cuadrar con el total que la orden tiene en la BD (más la propina, que solo
 * AÑADE dinero que el cliente paga, nunca reduce lo que debe → no es exploit).
 *
 * - Colapsa renglones del mismo método (CASH+CASH → un solo CASH).
 * - Ignora montos <= 0 y métodos vacíos.
 * - Lanza Error con .code='TENDER_MISMATCH' si la suma no cuadra (± tolerance).
 *
 * @param {{method:string,amount:number|string}[]} payments
 * @param {number} orderTotal  Total de la orden en BD (sin propina).
 * @param {object} [opts]
 * @param {number} [opts.tip=0]         Propina que el cliente paga además del total.
 * @param {number} [opts.tolerance=1]   Holgura de redondeo permitida (en pesos).
 * @returns {null | {tenders:{method:string,amount:number}[], primaryMethod:string, isMixed:boolean, cashCollected:boolean, sum:number}}
 *          null si no hay renglones válidos (el caller cae al método único).
 */
function normalizeTenders(payments, orderTotal, { tip = 0, tolerance = 1 } = {}) {
  const list = (Array.isArray(payments) ? payments : [])
    .map((p) => ({ method: String(p?.method || '').toUpperCase().trim(), amount: round2(Number(p?.amount) || 0) }))
    .filter((p) => p.method && p.amount > 0);
  if (list.length === 0) return null;

  const expected = round2((Number(orderTotal) || 0) + (Number(tip) || 0));
  const sum = round2(list.reduce((s, p) => s + p.amount, 0));
  if (Math.abs(sum - expected) > tolerance) {
    const err = new Error(`Los pagos ($${sum.toFixed(2)}) no cuadran con el total a cobrar ($${expected.toFixed(2)})`);
    err.code = 'TENDER_MISMATCH';
    throw err;
  }

  // Colapsa por método para no duplicar renglones del mismo tipo.
  const byMethod = new Map();
  for (const p of list) byMethod.set(p.method, round2((byMethod.get(p.method) || 0) + p.amount));
  const tenders = [...byMethod.entries()].map(([method, amount]) => ({ method, amount }));

  const isMixed = tenders.length > 1;
  const cashCollected = tenders.some((p) => p.method === 'CASH' || p.method === 'CASH_ON_DELIVERY');
  const primaryMethod = isMixed ? 'MIXED' : tenders[0].method;
  return { tenders, primaryMethod, isMixed, cashCollected, sum };
}

// Métodos que sí mueven dinero y por tanto pueden llevar propina. COURTESY queda
// fuera a propósito: una cortesía no cobra nada, así que tampoco cobra propina.
const TIPPABLE_METHODS = new Set(Object.keys(PAYMENT_METHOD_MAP).filter((m) => m !== 'COURTESY'));

/**
 * Renglón de un cobro de MÉTODO ÚNICO con propina: total de la orden + propina.
 *
 * Sin renglón, el corte (summarizePayments) usa `order.total`, que no incluye la
 * propina: el cajero la recibe pero el efectivo esperado no la cuenta. Con el
 * renglón, la propina entra a caja igual que en el cobro mixto. No se suma
 * `order.tip` en el corte porque los pedidos de tienda ya la traen en `total`.
 *
 * @returns {null | {method:string, amount:number, tip:number}} null si no aplica
 *          (sin propina o método que no cobra) → el caller sigue sin renglón.
 */
function singleMethodTipTender(method, orderTotal, tip) {
  const tipAmount = round2(Number(tip) || 0);
  const m = String(method || '').toUpperCase().trim();
  if (!(tipAmount > 0) || !TIPPABLE_METHODS.has(m)) return null;
  return { method: m, amount: round2((Number(orderTotal) || 0) + tipAmount), tip: tipAmount };
}

/** ¿El cobro (método único o algún renglón) se registra como cortesía? */
function isCourtesyCharge(paymentMethod, payments) {
  const isCourtesy = (m) => String(m || '').toUpperCase().trim() === 'COURTESY';
  if (Array.isArray(payments) && payments.length > 0) return payments.some((p) => isCourtesy(p?.method));
  return isCourtesy(paymentMethod);
}

/**
 * Corte de caja: efectivo esperado y varianza.
 *   expectedCash = openingFloat + totalCash + totalCashIn − totalExpenses
 *   variance     = countedCash − expectedCash   (negativo = faltante)
 *
 * @param {object} p
 * @param {number} p.openingFloat   Fondo de apertura.
 * @param {number} p.totalCash      Ventas en efectivo del turno.
 * @param {number} p.totalExpenses  Gastos pagados de la caja.
 * @param {number} [p.totalCashIn]  Ingresos de efectivo a caja (cambio/feria).
 * @param {number} [p.countedCash]  Efectivo contado al cierre (closingFloat).
 * @returns {{expectedCash:number, variance:number|null}}
 */
function cashCutSummary({ openingFloat = 0, totalCash = 0, totalExpenses = 0, totalCashIn = 0, countedCash } = {}) {
  const expectedCash = Number(openingFloat) + Number(totalCash) + Number(totalCashIn) - Number(totalExpenses);
  const variance =
    countedCash === undefined || countedCash === null
      ? null
      : Number(countedCash) - expectedCash;
  return { expectedCash, variance };
}

module.exports = {
  resolveVariantSelection,
  resolveComboSelection,
  applyFreeModifiers,
  lineSubtotal,
  round2,
  computeOrderTotals,
  computeEmployeeDiscount,
  summarizePayments,
  normalizeTenders,
  singleMethodTipTender,
  isCourtesyCharge,
  cashCutSummary,
  PAYMENT_METHOD_MAP,
};
