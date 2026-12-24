'use strict';

const { nextOrderSeq, nextOrderNumber } = require('../src/lib/order-number');

// Cliente Prisma falso: simula counter.{updateMany,findUnique,create} y
// order.{count,findMany} con una "tabla" en memoria keyed por restaurantId+scope.
function makeFakeClient(initial = {}) {
  // initial: { [restaurantId]: { counter?, orderCount?, folios?: (number|string)[] } }
  const counters = new Map(); // key `${rid}:${scope}` → { value }
  const orderCounts = new Map(); // rid → number
  const folios = new Map(); // rid → Set de orderNumber ya usados
  for (const [rid, cfg] of Object.entries(initial)) {
    if (typeof cfg.counter === 'number') counters.set(`${rid}:order`, { value: cfg.counter });
    if (typeof cfg.orderCount === 'number') orderCounts.set(rid, cfg.orderCount);
    folios.set(rid, new Set((cfg.folios || []).map(String)));
  }

  const calls = { updateMany: 0, create: 0, findUnique: 0, count: 0, findMany: 0 };

  const client = {
    counter: {
      async updateMany({ where, data }) {
        calls.updateMany++;
        const key = `${where.restaurantId}:${where.scope}`;
        const row = counters.get(key);
        if (!row) return { count: 0 };
        if (where.value !== undefined && where.value !== row.value) return { count: 0 };
        if (typeof data.value === 'number') row.value = data.value;
        else row.value += data.value.increment;
        return { count: 1 };
      },
      async findFirst({ where }) {
        calls.findUnique++;
        const { restaurantId, scope } = where;
        const row = counters.get(`${restaurantId}:${scope}`);
        return row ? { value: row.value } : null;
      },
      async create({ data }) {
        calls.create++;
        const key = `${data.restaurantId}:${data.scope}`;
        if (counters.has(key)) {
          const e = new Error('Unique constraint');
          e.code = 'P2002';
          throw e;
        }
        counters.set(key, { value: data.value });
        return { value: data.value };
      },
    },
    order: {
      async count({ where }) {
        calls.count++;
        return orderCounts.get(where.restaurantId) || 0;
      },
      async findMany({ where }) {
        calls.findMany++;
        const used = folios.get(where.restaurantId) || new Set();
        return where.orderNumber.in.filter((n) => used.has(n)).map((orderNumber) => ({ orderNumber }));
      },
    },
    __calls: calls,
    __counters: counters,
    __folios: folios,
  };
  return client;
}

describe('order-number :: nextOrderSeq', () => {
  test('camino rápido: contador existente se incrementa atómicamente', async () => {
    const client = makeFakeClient({ r1: { counter: 41 } });
    const seq = await nextOrderSeq(client, 'r1');
    expect(seq).toBe(42);
    expect(client.__calls.create).toBe(0); // no toca el camino frío
    expect(client.__calls.count).toBe(0);  // no cuenta órdenes si ya hay contador
  });

  test('camino frío: sin contador, siembra desde el histórico de órdenes', async () => {
    // 500 órdenes históricas → el primer folio nuevo es 501 (conteo continuo).
    const client = makeFakeClient({ r1: { orderCount: 500 } });
    const seq = await nextOrderSeq(client, 'r1');
    expect(seq).toBe(501);
    expect(client.__calls.create).toBe(1);
  });

  test('restaurante nuevo sin órdenes arranca en 1', async () => {
    const client = makeFakeClient({});
    const seq = await nextOrderSeq(client, 'nuevo');
    expect(seq).toBe(1);
  });

  test('folios consecutivos sin repetir (serie monótona)', async () => {
    const client = makeFakeClient({ r1: { orderCount: 0 } });
    const a = await nextOrderSeq(client, 'r1'); // siembra → 1
    const b = await nextOrderSeq(client, 'r1'); // incrementa → 2
    const c = await nextOrderSeq(client, 'r1'); // incrementa → 3
    expect([a, b, c]).toEqual([1, 2, 3]);
  });

  test('contadores independientes por restaurante (multi-tenant)', async () => {
    const client = makeFakeClient({ r1: { counter: 10 }, r2: { counter: 99 } });
    expect(await nextOrderSeq(client, 'r1')).toBe(11);
    expect(await nextOrderSeq(client, 'r2')).toBe(100);
    expect(await nextOrderSeq(client, 'r1')).toBe(12);
  });

  test('sin restaurantId lanza error', async () => {
    const client = makeFakeClient({});
    await expect(nextOrderSeq(client, '')).rejects.toThrow(/restaurantId/);
  });
});

describe('order-number :: folios ya ocupados', () => {
  const counterOf = (client, rid) => client.__counters.get(`${rid}:order`).value;

  test('incidente 2026-12-23: orden insertada directo en la BD sin avanzar el contador', async () => {
    const client = makeFakeClient({ r1: { counter: 8345, folios: [8344, 8345, 8346] } });
    expect(await nextOrderSeq(client, 'r1')).toBe(8347);
    expect(counterOf(client, 'r1')).toBe(8347); // queda reparado
    expect(await nextOrderSeq(client, 'r1')).toBe(8348);
  });

  test('folio libre: una sola revisión y sin tocar de más el contador', async () => {
    const client = makeFakeClient({ r1: { counter: 41, folios: [40, 41] } });
    expect(await nextOrderSeq(client, 'r1')).toBe(42);
    expect(client.__calls.findMany).toBe(1);
    expect(client.__calls.updateMany).toBe(1);
  });

  test('usa el primer hueco libre aunque haya folios ocupados más adelante', async () => {
    const client = makeFakeClient({ r1: { counter: 10, folios: [11, 12, 14] } });
    expect(await nextOrderSeq(client, 'r1')).toBe(13);
    expect(await nextOrderSeq(client, 'r1')).toBe(15);
  });

  test('salta un bloque ocupado más grande que la ventana de búsqueda', async () => {
    const folios = Array.from({ length: 120 }, (_, i) => 101 + i); // 101..220
    const client = makeFakeClient({ r1: { counter: 100, folios } });
    expect(await nextOrderSeq(client, 'r1')).toBe(221);
  });

  test('la siembra inicial también respeta folios ocupados', async () => {
    const client = makeFakeClient({ r1: { orderCount: 2, folios: [3, 'TPV-123456'] } });
    expect(await nextOrderSeq(client, 'r1')).toBe(4);
  });

  test('los folios de otro negocio no cuentan', async () => {
    const client = makeFakeClient({ r1: { counter: 5 }, r2: { counter: 5, folios: [6] } });
    expect(await nextOrderSeq(client, 'r1')).toBe(6);
    expect(await nextOrderSeq(client, 'r2')).toBe(7);
  });

  test('sin transacción: si otro avanzó el contador entretanto, no lo pisa', async () => {
    const client = makeFakeClient({ r1: { counter: 5, folios: [6] } });
    const findMany = client.order.findMany;
    client.order.findMany = async (args) => {
      const rows = await findMany(args);
      if (client.__calls.findMany === 1) client.__counters.get('r1:order').value = 9;
      return rows;
    };
    expect(await nextOrderSeq(client, 'r1')).toBe(10);
    expect(counterOf(client, 'r1')).toBe(10);
  });

  test('otras series (scope) no se comparan contra orders', async () => {
    const client = makeFakeClient({ r1: { folios: [1] } });
    expect(await nextOrderSeq(client, 'r1', 'cotizacion')).toBe(1);
    expect(client.__calls.findMany).toBe(0);
  });
});

describe('order-number :: nextOrderNumber', () => {
  test('devuelve el folio como string ("solo número")', async () => {
    const client = makeFakeClient({ r1: { counter: 999 } });
    const num = await nextOrderNumber(client, 'r1');
    expect(num).toBe('1000');
    expect(typeof num).toBe('string');
  });
});
