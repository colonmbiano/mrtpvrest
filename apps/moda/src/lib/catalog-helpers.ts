// Helpers del alta de productos, compartidos por el panel (/admin/catalogo) y
// la alta rápida de la caja.

export type VariantKey = "size" | "color" | "material" | "style";

// Variantes: "CH, M, G" en un atributo crea una variante por valor; varios
// atributos con valores se combinan (talla × color). Tope para no crear cientos
// de SKUs por un dedazo.
export const MAX_VARIANTS = 60;

export const splitValues = (raw: string) => Array.from(new Set(raw.split(",").map((v) => v.trim()).filter(Boolean)));

/** Alterna un valor dentro de una lista separada por comas (para los chips). */
export function toggleValue(raw: string, value: string): string {
  const vals = splitValues(raw);
  const i = vals.findIndex((v) => v.toLowerCase() === value.toLowerCase());
  if (i >= 0) vals.splice(i, 1);
  else vals.push(value);
  return vals.join(", ");
}

export function variantCombos(keys: VariantKey[], values: Partial<Record<VariantKey, string>>) {
  let combos: Array<Partial<Record<VariantKey, string>>> = [{}];
  for (const k of keys) {
    const vals = splitValues(values[k] || "");
    if (!vals.length) continue;
    combos = combos.flatMap((c) => vals.map((v) => ({ ...c, [k]: v })));
  }
  return combos;
}

export const skuToken = (raw: string, max = 8) =>
  raw.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9]+/g, "").slice(0, max);

/** SKU automático: prefijo de la categoría (o del nombre) + consecutivo libre. */
export function autoSku(seed: string, existing: string[]) {
  const prefix = skuToken(seed, 3) || "PRD";
  const re = new RegExp(`^${prefix}-(\\d+)$`);
  const max = existing.reduce((m, s) => { const x = re.exec(s); return x ? Math.max(m, Number(x[1])) : m; }, 0);
  return `${prefix}-${String(max + 1).padStart(3, "0")}`;
}
