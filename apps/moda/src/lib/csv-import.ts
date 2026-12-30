// Parser del alta masiva de catálogo por CSV.
//
// El archivo se lee en el dispositivo y al backend viajan filas ya tipadas
// (POST /api/retail/v1/catalog/import), así se puede revisar antes de enviar.
// Módulo puro (sin React ni alias @/) para poder probarlo con `node --test`.

export type ImportRow = {
  producto: string;
  sku: string;
  precio: number;
  categoria?: string;
  marca?: string;
  codigo_barras?: string;
  costo?: number;
  talla?: string;
  color?: string;
  material?: string;
  estilo?: string;
  unidad?: string;
  piezas_por_caja?: number;
  ubicacion?: string;
  proveedor?: string;
  existencia?: number;
  minimo?: number;
  mayoreo_desde?: number;
  mayoreo_precio?: number;
};

/** Columna `precio_<lista>` (p. ej. precio_contratista) con al menos un precio. */
export type ListColumn = { key: string; name: string };

export type ParseError = { line: number; message: string };
export type ParseResult = {
  rows: ImportRow[];
  /** Precio por lista de cada fila de `rows` (mismo índice), por `ListColumn.key`. */
  listPrices: Record<string, number>[];
  lists: ListColumn[];
  /** Línea del archivo de cada fila de `rows` (mismo índice), para reportar errores. */
  lines: number[];
  errors: ParseError[];
  ignoredColumns: string[];
};

type Col = keyof ImportRow;
const REQUIRED: Col[] = ["producto", "sku", "precio"];
const NUMERIC: ReadonlySet<Col> = new Set<Col>(["precio", "costo", "piezas_por_caja", "existencia", "minimo", "mayoreo_desde", "mayoreo_precio"]);
const POSITIVE: ReadonlySet<Col> = new Set<Col>(["piezas_por_caja", "mayoreo_desde"]);

// Debe coincidir con UNITS de giro.ts y con el enum del backend.
const UNITS = ["PZA", "MTS", "KG", "LTS", "M3", "CAJA", "BULTO", "CUBETA", "PAQUETE"];
const UNIT_ALIASES: Record<string, string> = {
  PIEZA: "PZA", PIEZAS: "PZA", PZ: "PZA", PZAS: "PZA",
  M: "MTS", MT: "MTS", METRO: "MTS", METROS: "MTS",
  KILO: "KG", KILOS: "KG", KGS: "KG",
  L: "LTS", LT: "LTS", LITRO: "LTS", LITROS: "LTS", "M³": "M3",
};

// Encabezados aceptados, ya sin acentos y con _ en vez de espacios. Incluye las
// etiquetas por giro (medida→talla, rosca→estilo, presentación→color).
const ALIASES: Record<string, Col> = {
  producto: "producto", nombre: "producto", descripcion: "producto", articulo: "producto",
  categoria: "categoria", departamento: "categoria",
  marca: "marca",
  sku: "sku", clave: "sku", codigo: "sku",
  codigo_barras: "codigo_barras", codigo_de_barras: "codigo_barras", barcode: "codigo_barras", ean: "codigo_barras",
  precio: "precio", precio_venta: "precio", precio_publico: "precio", venta: "precio",
  costo: "costo", costo_compra: "costo", compra: "costo", precio_compra: "costo", precio_costo: "costo",
  talla: "talla", medida: "talla", contenido: "talla", posicion: "talla",
  color: "color", presentacion: "color",
  material: "material", linea: "material",
  estilo: "estilo", rosca: "estilo", lado: "estilo",
  unidad: "unidad", unidad_medida: "unidad", unidad_de_medida: "unidad",
  piezas_por_caja: "piezas_por_caja", unidades_por_caja: "piezas_por_caja", unidades_por_empaque: "piezas_por_caja",
  ubicacion: "ubicacion",
  proveedor: "proveedor",
  existencia: "existencia", existencias: "existencia", stock: "existencia", cantidad: "existencia",
  minimo: "minimo", stock_minimo: "minimo", existencia_minima: "minimo",
  mayoreo_desde: "mayoreo_desde", mayoreo_precio: "mayoreo_precio", precio_mayoreo: "mayoreo_precio",
};

/** Minúsculas, sin acentos y con _ en vez de espacios: "Precio Público" → precio_publico. */
export function normalizeKey(s: string): string {
  return s.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[\s_]+/g, "_");
}

function headerToCol(h: string): Col | null {
  const key = normalizeKey(h);
  return Object.prototype.hasOwnProperty.call(ALIASES, key) ? ALIASES[key] : null;
}

/**
 * Excel en español guarda con `;` (y a veces en ANSI, no UTF-8). Si los bytes no
 * son UTF-8 válido se leen como Windows-1252, para no romper acentos y eñes.
 */
export function decodeCsv(buffer: ArrayBuffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder("windows-1252").decode(buffer);
  }
}

/** "precio_contratista" → lista "Contratista". Null si no es una columna de lista. */
function headerToList(h: string): ListColumn | null {
  const key = /^precio_(.+)$/.exec(normalizeKey(h))?.[1];
  if (!key) return null;
  const name = h.trim().replace(/^precio[\s_]+/i, "").replace(/_+/g, " ");
  return { key, name: name.charAt(0).toUpperCase() + name.slice(1) };
}

function detectSeparator(headerLine: string): string {
  const count = (sep: string) => headerLine.split(sep).length;
  return [",", ";", "\t"].reduce((best, sep) => (count(sep) > count(best) ? sep : best));
}

/**
 * Separa el texto en registros. Una comilla solo abre campo entrecomillado si es
 * lo primero de la celda: en ferretería `Tubo 1/2"` sin escapar es de lo más
 * común y, si abriera comillas, se tragaría el resto del archivo.
 */
function splitRecords(text: string, sep: string): { line: number; cells: string[] }[] {
  const out: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cur = "";
  let quoted = false;
  let line = 1;
  let start = 1;
  const endRecord = () => {
    cells.push(cur.trim());
    if (cells.some((c) => c !== "")) out.push({ line: start, cells });
    cells = [];
    cur = "";
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\n") line++;
    if (quoted) {
      if (c !== '"') cur += c;
      else if (text[i + 1] === '"') { cur += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && cur.trim() === "") { quoted = true; cur = ""; }
    else if (c === sep) { cells.push(cur.trim()); cur = ""; }
    else if (c === "\n") { endRecord(); start = line; }
    else if (c !== "\r") cur += c;
  }
  endRecord();
  return out;
}

/** "$1,299.50" → 1299.5. NaN si no es un número claro (p. ej. "12,50"). */
function toNumber(raw: string): number {
  const s = raw.replace(/[$\s]/g, "");
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) return Number(s.replace(/,/g, ""));
  return /^(\d+\.?\d*|\.\d+)$/.test(s) ? Number(s) : NaN;
}

export function parseCatalogCsv(text: string): ParseResult {
  const result: ParseResult = { rows: [], listPrices: [], lists: [], lines: [], errors: [], ignoredColumns: [] };
  const clean = text.replace(/^\uFEFF/, "");
  if (clean.startsWith("PK")) {
    result.errors.push({ line: 0, message: "Es un archivo de Excel. Guárdalo como CSV e inténtalo de nuevo." });
    return result;
  }
  const firstLine = clean.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  const records = splitRecords(clean, detectSeparator(firstLine));
  if (!records.length) {
    result.errors.push({ line: 0, message: "El archivo está vacío." });
    return result;
  }

  // Si dos encabezados apuntan a la misma columna (nombre y descripción), gana el
  // primero y el otro se informa como ignorado, en vez de pisarse en silencio.
  const seen = new Set<Col>();
  const listCols: (ListColumn | null)[] = [];
  const cols = records[0].cells.map((h, i) => {
    const col = headerToCol(h);
    const list = col ? null : headerToList(h);
    if (list && !listCols.some((l) => l?.key === list.key)) { listCols[i] = list; return null; }
    if (col && !seen.has(col)) { seen.add(col); return col; }
    if (h) result.ignoredColumns.push(h);
    return null;
  });
  for (const req of REQUIRED) {
    if (!seen.has(req)) result.errors.push({ line: records[0].line, message: `Falta la columna obligatoria "${req}".` });
  }
  if (result.errors.length) return result;

  const skuLine = new Map<string, number>();
  for (const { line, cells } of records.slice(1)) {
    const row: Partial<Record<Col, string | number>> = {};
    const listPrices: Record<string, number> = {};
    const problems: string[] = [];
    cols.forEach((col, i) => {
      const raw = cells[i] ?? "";
      const list = listCols[i];
      if (list && raw !== "") {
        const n = toNumber(raw);
        if (Number.isNaN(n)) problems.push(`el precio de la lista "${list.name}" no es un número válido (${raw})`);
        else listPrices[list.key] = n;
      }
      if (!col || raw === "") return;
      if (NUMERIC.has(col)) {
        const n = toNumber(raw);
        if (Number.isNaN(n)) problems.push(`"${col}" no es un número válido (${raw})`);
        else if (!POSITIVE.has(col) || n > 0) row[col] = n;
      } else if (col === "unidad") {
        const up = raw.toUpperCase().replace(/\.$/, "");
        const unit = UNIT_ALIASES[up] ?? up;
        if (UNITS.includes(unit)) row.unidad = unit;
        else problems.push(`unidad "${raw}" no válida (usa ${UNITS.join(", ")})`);
      } else if ((col === "codigo_barras" || col === "sku") && /^\d([.,]\d+)?E\+\d+$/i.test(raw)) {
        // Excel convierte 7501234567890 en 7.50123E+12 y pierde los dígitos.
        problems.push(`Excel dañó "${col}" (${raw}): pon esa columna como Texto y vuelve a guardar`);
      } else row[col] = raw;
    });
    for (const req of REQUIRED) {
      if (row[req] === undefined && !problems.some((p) => p.startsWith(`"${req}"`) || p.includes(`dañó "${req}"`))) problems.push(`falta "${req}"`);
    }
    if ((row.mayoreo_desde === undefined) !== (row.mayoreo_precio === undefined)) {
      problems.push('el mayoreo necesita "mayoreo_desde" y "mayoreo_precio"');
    } else if (Number(row.mayoreo_precio) > Number(row.precio)) {
      problems.push('"mayoreo_precio" es mayor que "precio"');
    }
    const sku = String(row.sku ?? "");
    if (sku && skuLine.has(sku)) problems.push(`el SKU ${sku} ya está en la línea ${skuLine.get(sku)}`);
    if (problems.length) {
      result.errors.push({ line, message: `Línea ${line}: ${problems.join("; ")}.` });
      continue;
    }
    skuLine.set(sku, line);
    result.rows.push(row as ImportRow);
    result.listPrices.push(listPrices);
    result.lines.push(line);
  }
  result.lists = listCols.filter((l): l is ListColumn => Boolean(l && result.listPrices.some((p) => l.key in p)));
  return result;
}

// Plantilla: archivo estático en public/. La misma URL sirve en web y desde el
// APK, donde el WebView no puede guardar un Blob. Si cambian las columnas,
// actualizar también ese archivo.
export const TEMPLATE_FILE = "plantilla-catalogo.csv";

// Lotes chicos: cada petición termina rápido y se puede mostrar el avance.
export const IMPORT_BATCH_SIZE = 100;
