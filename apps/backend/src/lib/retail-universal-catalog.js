// Catálogo de referencia, nunca inventario ni precios de un tenant.
// Datos: Minepacman/codigos-barras-mx y Open Food Facts (ODbL 1.0 / DbCL 1.0).
const fs = require('node:fs/promises');
const SOURCE = 'https://raw.githubusercontent.com/Minepacman/codigos-barras-mx/main/datos/catalogo-mx.jsonl';
const ATTRIBUTION = 'Contiene información de Open Food Facts, disponible bajo la Open Database License (ODbL).';
const TTL = 24 * 60 * 60 * 1000;
const MAX_BYTES = 20 * 1024 * 1024;
function normalizeBarcode(value) {
  if (typeof value !== 'string') return null;
  let code = value.trim();
  if (!/^(?:\d{8}|\d{12}|\d{13})$/.test(code)) return null;
  if (code.length === 12) code = '0' + code;
  const digits = [...code].map(Number);
  const check = digits.pop();
  const sum = digits.reverse().reduce((s, n, i) => s + n * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - sum % 10) % 10 === check ? code : null;
}
function clean(value, max = 250) {
  return typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, max) : '';
}
function parseCatalog(text) {
  const index = new Map();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    const barcode = normalizeBarcode(row.codigo);
    const name = clean(row.nombre);
    if (!barcode || !name || !/\p{L}/u.test(name) || index.has(barcode)) continue;
    index.set(barcode, {
      barcode, name, brand: clean(row.marca), category: clean(row.categoria),
      content: clean(row.contenido), source: clean(row.fuente, 20),
      updatedAt: clean(row.actualizado, 20),
    });
  }
  if (!index.size) throw new Error('Catálogo vacío');
  return index;
}
async function readBounded(response) {
  if (!response.ok || !response.body) throw new Error('Fuente no disponible');
  const reader = response.body.getReader();
  let total = 0;
  const chunks = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BYTES) throw new Error('Catálogo demasiado grande');
      chunks.push(Buffer.from(value));
    }
  } finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks).toString('utf8');
}
function createCatalog({ fetcher = globalThis.fetch, localPath = process.env.RETAIL_UNIVERSAL_CATALOG_FILE, now = Date.now } = {}) {
  let cache = null, loadedAt = 0, pending = null, retryAt = 0;
  async function refresh() {
    let text;
    if (localPath) {
      const info = await fs.stat(localPath);
      if (!info.isFile() || info.size > MAX_BYTES) throw new Error('Archivo de catálogo inválido');
      text = await fs.readFile(localPath, 'utf8');
    } else {
      const response = await fetcher(SOURCE, { signal: AbortSignal.timeout(12000), redirect: 'error' });
      text = await readBounded(response);
    }
    const next = parseCatalog(text);
    // Evita reemplazar una versión completa con una descarga truncada.
    if (next.size < 1000 || (cache && next.size < cache.size * 0.75)) throw new Error('Catálogo incompleto');
    cache = next;
    loadedAt = now();
  }
  return {
    async lookup(value) {
      const barcode = normalizeBarcode(value);
      if (!barcode) return { status: 'invalid' };
      if ((!cache || now() - loadedAt >= TTL) && now() >= retryAt) {
        if (!pending) pending = refresh().catch(() => { retryAt = now() + 60000; }).finally(() => { pending = null; });
        await pending;
      }
      if (!cache) return { status: 'unavailable' };
      const product = cache.get(barcode);
      return { status: product ? 'found' : 'not_found', product: product || null, stale: now() - loadedAt >= TTL, attribution: ATTRIBUTION };
    },
  };
}
module.exports = { normalizeBarcode, parseCatalog, createCatalog, catalog: createCatalog(), ATTRIBUTION, SOURCE };
