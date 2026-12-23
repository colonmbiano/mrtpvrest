// Reglas del carrito: son las que tienen que dar el MISMO total que el servidor.
import assert from "node:assert/strict";
import test from "node:test";
import { addLine, cartTotals, cashSuggestions, discountAmount, itemCount, normalizeCart, unitPriceFor } from "../src/lib/cart.ts";
import { code128Widths } from "../src/lib/code128.ts";

const line = (o = {}) => ({ key: "k", id: "p1", skuId: "s1", sku: "T-1", name: "Tornillo", price: 10, priceTiers: [{ minQty: 25, price: 8 }], qty: 1, unit: "PZA", ...o });

test("25 escaneos de una pieza alcanzan el mayoreo", () => {
  let cart = [];
  for (let i = 0; i < 25; i++) cart = addLine(cart, line({ key: String(i) }));
  assert.equal(cart.length, 1);
  assert.equal(cartTotals(cart).total, 200);
});

test("capturando por caja, cada escaneo suma una caja", () => {
  const cart = addLine([line({ qty: 100, byPackage: true, unitsPerPackage: 100 })], line({ unitsPerPackage: 100 }));
  assert.equal(cart[0].qty, 200);
});

test("variantes distintas no se unen; carritos viejos sí", () => {
  assert.equal(addLine([line()], line({ skuId: "s2" })).length, 2);
  assert.deepEqual(normalizeCart([line(), line({ qty: "2" }), line({ skuId: "s2" })]).map((l) => l.qty), [3, 1]);
});

test("la lista fija el precio base y gana el más barato", () => {
  const tiers = [{ minQty: 25, price: 8 }];
  assert.equal(unitPriceFor(10, tiers, 1, { l1: 9 }, "l1"), 9);
  assert.equal(unitPriceFor(10, tiers, 25, { l1: 7 }, "l1"), 7);
  assert.equal(unitPriceFor(10, tiers, 25, { l1: 9 }, "l1"), 8);
  assert.equal(unitPriceFor(10, tiers, 1, { l1: 9 }, "otra"), 10);
});

test("descuento, envío e IVA incluido", () => {
  const t = cartTotals([line({ qty: 10, priceTiers: [] })], { discount: { type: "percent", value: 10 }, deliveryFee: 26, ivaRate: 16 });
  assert.deepEqual(t, { subtotal: 100, discount: 10, deliveryFee: 26, total: 116, iva: 16 });
  assert.equal(discountAmount({ type: "amount", value: 500 }, 100), 100);
  assert.equal(discountAmount({ type: "percent", value: 0 }, 100), 0);
});

test("a granel no cuenta kilos como artículos", () => {
  assert.equal(itemCount([line({ qty: 1.335, unit: "KG" }), line({ skuId: "s2", qty: 3 })]), 4);
});

test("billetes sugeridos: primero el exacto, sin repetir", () => {
  assert.deepEqual(cashSuggestions(57), [57, 100, 200, 500]);
  assert.deepEqual(cashSuggestions(0), []);
});

test("Code 128: suma de anchos y rechazo de texto no representable", () => {
  const w = code128Widths("7501234567890");
  assert.equal(w.reduce((a, b) => a + b, 0) % 11, 2); // símbolos de 11 módulos + alto de 13
  assert.equal(code128Widths("ñandú"), null);
});
