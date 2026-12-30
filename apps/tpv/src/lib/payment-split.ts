/**
 * Cuentas del cobro, en centavos para que ninguna suma se quede corta o pase de
 * más: lo que pagan todas las personas SIEMPRE da el total exacto.
 */
const toCents = (n: number) => Math.round(n * 100);

/** Parte iguales. Los centavos que no caben van en la última parte (igual que
 *  los tickets de printEqualSplitReceipts). */
export function splitEqual(total: number, parts: number): number[] {
  const n = Math.max(1, Math.floor(parts || 1));
  const cents = toCents(total);
  const base = Math.floor(cents / n);
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? cents - base * (n - 1) : base) / 100);
}

/** Reparte el total según lo que consumió cada quien; así descuento, propina y
 *  envío quedan prorrateados. */
export function splitByWeight(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, w) => a + w, 0);
  if (weights.length === 0 || sum <= 0) return splitEqual(total, weights.length);
  const cents = toCents(total);
  const parts = weights.map((w) => Math.floor((cents * w) / sum));
  const used = parts.reduce((a, p) => a + p, 0);
  parts[parts.length - 1]! += cents - used;
  return parts.map((p) => p / 100);
}

/** Junta lo pagado con el mismo método: el servidor guarda un renglón por método. */
export function groupTenders(
  tenders: { method: string; amount: number }[],
): { method: string; amount: number }[] {
  const byMethod = new Map<string, number>();
  for (const t of tenders) {
    byMethod.set(t.method, (byMethod.get(t.method) ?? 0) + toCents(t.amount));
  }
  return [...byMethod].map(([method, cents]) => ({ method, amount: cents / 100 }));
}

/** Billetes con los que probablemente paga: redondeos hacia arriba del total. */
export function billSuggestions(total: number, max = 4): number[] {
  const next = [50, 100, 200, 500, 1000].map((b) => (Math.floor(total / b) + 1) * b);
  return [...new Set(next)].sort((a, b) => a - b).slice(0, max);
}

/** Aplica una tecla ("0"-"9", "." o "back") a un monto tecleado. */
export function typeAmount(entry: string, key: string): string {
  if (key === "back") return entry.slice(0, -1);
  if (key === ".") return entry.includes(".") ? entry : `${entry || "0"}.`;
  const next = entry === "0" ? key : entry + key;
  return /^\d{0,7}(\.\d{0,2})?$/.test(next) ? next : entry;
}
