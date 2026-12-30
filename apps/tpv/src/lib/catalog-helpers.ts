import type { Product } from "@/store/ticketStore";

export const CATALOG_REFRESH_EVENT = "tpv:catalog:refresh";

export function itemsLabel(n: number): string {
  return `${n} ${n === 1 ? "producto" : "productos"}`;
}

// "Coca-Cola" y "coca cola" son lo mismo para quien busca.
const words = (value: unknown) => normalize(value).split(/[^a-z0-9ñ]+/).filter(Boolean);

/** Qué tan bien coincide un nombre: 0 = no coincide. Todas las palabras escritas
 *  deben estar; antes bastaba con que las letras aparecieran en orden y "coca"
 *  devolvía Baileys Chocolate. */
function matchScore(name: string, query: string[]): number {
  const own = words(name);
  const joined = own.join("");
  if (query.every((q) => own.some((w) => w.startsWith(q)))) return own[0]?.startsWith(query[0]!) ? 4 : 3;
  if (joined.includes(query.join(""))) return 2;
  return query.every((q) => q.length >= 3 && joined.includes(q)) ? 1 : 0;
}

export interface ProductMatch {
  product: Product;
  /** La marca o tamaño que coincidió, cuando el nombre por sí solo no lo dice. */
  variant?: string;
}

/** Busca por nombre y por variante (la marca de un refresco vive en la variante). */
export function searchProducts(products: Product[], text: string): ProductMatch[] {
  const query = words(text);
  if (query.length === 0) return products.map((product) => ({ product }));
  return products
    .flatMap((product): (ProductMatch & { score: number })[] => {
      const byName = matchScore(product.name, query);
      if (byName > 0) return [{ product, score: byName * 10 }];
      const best = (product.variants ?? [])
        .filter((v) => v.isAvailable !== false)
        // "coca 600": una palabra en el producto y otra en la variante también vale.
        .map((v) => ({ name: v.name, score: Math.max(matchScore(v.name, query), matchScore(`${product.name} ${v.name}`, query)) }))
        .sort((a, b) => b.score - a.score)[0];
      return best && best.score > 0 ? [{ product, score: best.score, variant: best.name }] : [];
    })
    .sort((a, b) => b.score - a.score || a.product.name.localeCompare(b.product.name))
    .map(({ product, variant }) => ({ product, variant }));
}

export function getCategoryIdOrName(category: unknown): string {
  if (typeof category === "string") return category;
  if (category && typeof category === "object") {
    if ("id" in category && typeof (category as any).id === "string") return (category as any).id;
    if ("name" in category && typeof (category as any).name === "string") return (category as any).name;
  }
  return "";
}

export function sameCategory(a: unknown, b: unknown): boolean {
  const left = normalize(a);
  const right = normalize(b);
  return left === right || left.includes(right) || right.includes(left);
}

export function normalize(value: unknown): string {
  if (typeof value === "string") {
    return value
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim();
  }
  if (value && typeof value === "object" && "name" in value) {
    return normalize((value as { name?: unknown }).name);
  }
  return "";
}

export function categoryTone(name: unknown): "food" | "wings" | "snack" | "drink" | "neutral" {
  const normalized = normalize(name);
  if (normalized.includes("bebida") || normalized.includes("agua") || normalized.includes("refresco")) return "drink";
  if (normalized.includes("alita") || normalized.includes("boneless")) return "wings";
  if (normalized.includes("antojit") || normalized.includes("taco") || normalized.includes("nacho")) return "snack";
  if (normalized.includes("hamburg") || normalized.includes("burger") || normalized.includes("comida")) return "food";
  return "neutral";
}

