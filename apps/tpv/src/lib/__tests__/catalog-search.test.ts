import { searchProducts } from "../catalog-helpers";
import type { Product } from "@/store/ticketStore";

const product = (name: string, variants: string[] = []): Product => ({
  id: name, name, price: 10, category: "x",
  variants: variants.map((v, i) => ({ id: `${name}-${i}`, name: v, price: 10 })) as Product["variants"],
});
const menu = [
  product("Baileys Chocolate"),
  product("Pasta con camarones 1 kg"),
  product("Coctel camaron"),
  product("Refresco 600 ml", ["Coca-Cola", "Sprite", "Fanta"]),
  product("Hamburguesa Hawaiiana"),
  product("Doble Hamburguesa"),
  product("Té helado", ["Limón"]),
];
const names = (text: string) => searchProducts(menu, text).map((m) => m.product.name);

describe("buscador del catálogo", () => {
  it("coca encuentra el refresco por su marca y nada más", () => {
    expect(searchProducts(menu, "coca")).toEqual([{ product: menu[3], variant: "Coca-Cola" }]);
  });

  it.each(["coca-cola", "coca cola", "cocacola", "COCA", "refresco coca", "coca 600"])("'%s' también lo encuentra", (text) => {
    expect(names(text)).toEqual(["Refresco 600 ml"]);
  });

  it("ignora acentos y pone primero lo que empieza igual", () => {
    expect(names("limon")).toEqual(["Té helado"]);
    expect(names("camarón")).toEqual(["Coctel camaron", "Pasta con camarones 1 kg"]);
    expect(names("hambur")).toEqual(["Hamburguesa Hawaiiana", "Doble Hamburguesa"]);
  });

  it("sin coincidencias no inventa resultados; sin texto devuelve todo", () => {
    expect(names("sushi")).toEqual([]);
    expect(names("  ")).toHaveLength(menu.length);
  });
});
