const DEFAULT_TIPS = [10, 15, 20];

/** Porcentajes de propina de la configuración remota (lista o texto JSON). */
export function parseTipSuggestions(raw: unknown): number[] {
  let list: unknown = raw;
  if (typeof raw === "string") {
    try { list = JSON.parse(raw); } catch { return DEFAULT_TIPS; }
  }
  if (!Array.isArray(list)) return DEFAULT_TIPS;
  const nums = list.map(Number).filter((n) => Number.isFinite(n) && n > 0 && n <= 50);
  return nums.length > 0 ? nums : DEFAULT_TIPS;
}
