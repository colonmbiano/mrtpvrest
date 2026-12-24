'use strict';

const logger = require('./logger')('order-number');

// ───────────────────────────────────────────────────────────────────────────
// order-number.js — Folio secuencial y CONTINUO por restaurante (1, 2, 3...).
//
// Reemplaza el viejo 'TPV-' + fragmento del timestamp, que no contaba nada real
// y podía colisionar (mismo milisegundo) o saltarse números. Ahora el folio es
// el N-ésimo de la vida del negocio, venga del canal que venga (TPV, web,
// kiosko, WhatsApp). El canal de origen sigue guardándose en Order.source.
//
// CONCURRENCIA: el número se asigna con un UPDATE atómico sobre la fila del
// contador (model Counter, único por [restaurantId, scope]). Postgres toma un
// lock de fila en el incremento que se sostiene hasta el commit de la
// transacción; un segundo cobro simultáneo se serializa detrás y obtiene N+1.
// Por eso DEBE llamarse con el MISMO `tx` que crea la orden cuando se crea
// dentro de una $transaction: así el folio hace rollback junto con la orden si
// algo falla (sin huecos por creaciones abortadas).
//
// Para canales que crean la orden sin transacción (kiosko/WhatsApp) se puede
// pasar el cliente `prisma` normal: el folio es igual de único, con el único
// matiz de que una creación que falle DESPUÉS de pedir folio dejaría un hueco
// en la serie. Es aceptable (un hueco no es un error de integridad).
//
// AUTORREPARACIÓN: si alguien inserta una orden directo en la BD sin avanzar el
// contador, el siguiente folio ya está ocupado. Como el incremento hace rollback
// junto con la orden, el mismo folio se reintentaba para siempre y el negocio
// dejaba de poder crear pedidos (incidente 2026-12-23). Por eso, antes de
// entregar el folio se verifica que esté libre y, si no, se salta al siguiente.
// ───────────────────────────────────────────────────────────────────────────

// Folios que se revisan por consulta al buscar uno libre, y tope de rondas para
// no iterar sin fin si los datos están corruptos.
const FOLIO_WINDOW = 50;
const MAX_ROUNDS = 40;

/**
 * Asigna y devuelve el siguiente folio (entero) LIBRE para un restaurante.
 * @param {import('@prisma/client').Prisma.TransactionClient|object} client - `tx` (preferido) o `prisma`.
 * @param {string} restaurantId
 * @param {string} [scope='order'] - serie del contador (por ahora siempre 'order').
 * @returns {Promise<number>} el folio asignado (>= 1).
 */
async function nextOrderSeq(client, restaurantId, scope = 'order') {
  if (!restaurantId) throw new Error('nextOrderSeq: restaurantId requerido');

  let seq = await bumpCounter(client, restaurantId, scope);
  // Solo la serie 'order' vive en Order.orderNumber.
  if (scope !== 'order') return seq;

  const wanted = seq;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const candidates = Array.from({ length: FOLIO_WINDOW }, (_, i) => String(seq + i));
    const rows = await client.order.findMany({
      where: { restaurantId, orderNumber: { in: candidates } },
      select: { orderNumber: true },
    });
    const taken = new Set(rows.map((r) => r.orderNumber));
    if (!taken.has(String(seq))) {
      if (seq !== wanted) {
        logger.warn('folio_taken_skipped', { restaurantId, wanted, assigned: seq });
      }
      return seq;
    }

    // Ocupado → mover el contador al primer libre de la ventana (o al que
    // sigue de la ventana si está llena; la siguiente ronda lo verifica). El
    // `value: seq` evita pisar a otro que haya avanzado el contador entretanto,
    // posible solo en los canales que piden folio sin transacción.
    const free = candidates.find((n) => !taken.has(n));
    const target = free ? Number(free) : seq + FOLIO_WINDOW;
    const moved = await client.counter.updateMany({
      where: { restaurantId, scope, value: seq },
      data: { value: target },
    });
    seq = moved.count > 0 ? target : await bumpCounter(client, restaurantId, scope);
  }
  throw new Error('nextOrderSeq: no se encontró un folio libre');
}

// Incrementa el contador (o lo siembra la primera vez) y devuelve su valor.
async function bumpCounter(client, restaurantId, scope) {
  // Camino rápido: el contador ya existe → incremento atómico y leemos nuestro
  // propio write dentro de la transacción.
  const bumped = await client.counter.updateMany({
    where: { restaurantId, scope },
    data: { value: { increment: 1 } },
  });
  if (bumped.count > 0) {
    const c = await client.counter.findFirst({
      where: { restaurantId, scope },
      select: { value: true },
    });
    return c.value;
  }

  // Camino frío: primera vez para este restaurante. Sembramos desde el histórico
  // para que la serie sea CONTINUA (incluye órdenes con folio viejo 'TPV-xxxxxx').
  const seedBase = await client.order.count({ where: { restaurantId } });
  try {
    const created = await client.counter.create({
      data: { restaurantId, scope, value: seedBase + 1 },
      select: { value: true },
    });
    return created.value;
  } catch (e) {
    // Perdimos la carrera del create (otra creación sembró primero) → la fila ya
    // existe; incrementamos y leemos.
    const retry = await client.counter.updateMany({
      where: { restaurantId, scope },
      data: { value: { increment: 1 } },
    });
    if (retry.count > 0) {
      const c = await client.counter.findUnique({
        where: { restaurantId_scope: { restaurantId, scope } },
        select: { value: true },
      });
      return c.value;
    }
    throw e;
  }
}

/**
 * Igual que nextOrderSeq pero devuelve el folio ya formateado como string para
 * guardar en Order.orderNumber. Hoy es el número pelón ("501"); si algún día se
 * quiere prefijo por sucursal, se centraliza aquí.
 * @returns {Promise<string>}
 */
async function nextOrderNumber(client, restaurantId, scope = 'order') {
  const seq = await nextOrderSeq(client, restaurantId, scope);
  return String(seq);
}

module.exports = { nextOrderSeq, nextOrderNumber };
