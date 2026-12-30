// Productos sin internet: el orden, los precios y las existencias tienen que salir
// bien aunque se edite, se venda o choque un código antes de sincronizar.
import assert from "node:assert/strict";
import { test } from "node:test";
import { absorbItem, addOp, applyTimeline, itemOf, mergeInto, ownerOf, timeline } from "../src/lib/offline-products.ts";

const input = (o = {}) => ({ name: "Brocha", category: "Pinturas", brand: null, barcode: null, imageUrl: null, price: 45, unitOfMeasure: "PZA", ...o });
const op = (o = {}) => ({ key: "k1", skuId: "n1", kind: "new", base: null, at: 100, countedAt: 100, attempts: 0, ...o, input: input(o.input) });
const sale = (createdAt, quantity, skuId = "n1", o = {}) => ({ createdAt, payload: { lines: [{ skuId, quantity }] }, ...o });
const item = (o = {}) => ({ skuId: "s1", productId: "p1", name: "Cemento", category: "Obra", brand: "Cruz Azul", imageUrl: "https://x/c.jpg", sku: "CEM-001", barcode: "750", size: null, color: null, material: null, style: null, unitOfMeasure: "BULTO", price: 230, qty: 20, isActive: true, ...o });
const empty = { products: [], pending: [] };
const rows = absorbItem(empty, item());
const sku = (r, id) => r.products.flatMap((p) => p.skus).find((s) => s.id === id);
const qty = (r, id) => sku(r, id).stockBalances[0].qty;

test("un producto nuevo se ve con precio y baja con lo que se vende", () => {
  const r = applyTimeline(empty, [op({ input: { qty: 10 } })], [sale(200, 2), sale(300, 1.5)]);
  assert.equal(r.products[0].name, "Brocha");
  assert.deepEqual([sku(r, "n1").price, qty(r, "n1"), sku(r, "n1").unsynced], [45, 6.5, "wait"]);
});

test("no toca el catálogo original y sin pendientes es el mismo", () => {
  assert.equal(applyTimeline(rows, [], []), rows);
  const before = JSON.stringify(rows);
  applyTimeline(rows, [op({ skuId: "s1", kind: "edit", base: item(), input: { ...item(), price: 250, qty: 3 } })], [sale(200, 1, "s1")]);
  assert.equal(JSON.stringify(rows), before);
});

test("poner precio lo saca de pendientes y conserva su medida", () => {
  const p = item({ price: 0, size: '1/2"' });
  const r = applyTimeline({ products: [], pending: [p] }, [op({ skuId: "s1", kind: "edit", base: p, input: { ...p, qty: undefined, price: 99 } })], []);
  assert.equal(r.pending.length, 0);
  assert.deepEqual([sku(r, "s1").price, sku(r, "s1").size, qty(r, "s1")], [99, '1/2"', 20]);
});

test("lo que cambió en el panel y aquí no se tocó se respeta", () => {
  const nuevo = absorbItem(empty, item({ price: 260, name: "Cemento gris" }));
  const r = applyTimeline(nuevo, [op({ skuId: "s1", kind: "edit", base: item(), input: { ...item(), qty: undefined, barcode: "999" } })], []);
  assert.deepEqual([sku(r, "s1").price, r.products[0].name, sku(r, "s1").barcode], [260, "Cemento gris", "999"]);
});

test("corregir antes de vender edita la misma captura", () => {
  const list = addOp([op({ input: { qty: 10 } })], op({ key: "k2", kind: "edit", base: item(), at: 200, countedAt: 200, input: { price: 50 } }), []);
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].kind, list[0].base, list[0].key, list[0].input.price, list[0].input.qty], ["new", null, "k2", 50, 10]);
});

test("cambiar el precio después de vender va aparte: la venta conserva el suyo", () => {
  const sales = [sale(150, 1)];
  const list = addOp([op()], op({ key: "k2", kind: "edit", at: 200, base: itemOf(op()), input: { price: 50 } }), sales);
  assert.deepEqual(timeline(list, [...sales, sale(250, 1)]).map((s) => s.op?.input.price ?? "venta"), [45, "venta", 50, "venta"]);
});

test("corregir uno rechazado que ya se vendió: contar ahora no descuenta doble", () => {
  const list = addOp([op({ rejected: true, input: { qty: 10 } })], op({ key: "k2", kind: "edit", at: 300, countedAt: 300, input: { barcode: "1", qty: 8 } }), [sale(200, 2)]);
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].input.qty, list[0].countedAt, list[0].at, Boolean(list[0].rejected)], [10, 100, 100, false]);
  assert.equal(qty(applyTimeline(empty, list, [sale(200, 2)]), "n1"), 8);
});

test("una foto pendiente no estorba y la captura nueva la reemplaza", () => {
  const photo = op({ photoOnly: true, photoId: "f1", base: item({ skuId: "n1" }), input: { qty: undefined } });
  const r = applyTimeline(absorbItem(empty, item({ skuId: "n1" })), [photo], [], (id) => `blob:${id}`);
  assert.deepEqual([r.products[0].imageUrl, sku(r, "n1").unsynced, sku(r, "n1").price], ["blob:f1", undefined, 230]);
  assert.deepEqual(addOp([photo], op({ key: "k2", kind: "edit" }), []).map((o) => o.key), ["k2"]);
});

test("mismo código, mis datos: las ventas pasan al otro y no se borra lo suyo", () => {
  const o = op({ rejected: true, existing: item(), input: { barcode: "750", category: null, qty: 5 } });
  const r = mergeInto([o, op({ key: "k9", kind: "edit", at: 300 })], [sale(200, 1), sale(200, 1, "otro")], o, "mine", "k2");
  assert.deepEqual(r.ops.map((x) => [x.skuId, x.kind]), [["s1", "edit"], ["s1", "edit"]]);
  assert.deepEqual([r.ops[0].input.category, r.ops[0].input.brand, r.ops[0].input.imageUrl, r.ops[0].input.price, r.ops[0].rejected], ["Obra", "Cruz Azul", "https://x/c.jpg", 45, false]);
  assert.deepEqual(r.sales.map((s) => [s.payload.lines[0].skuId, Boolean(s.force)]), [["s1", false], ["otro", false]]);
});

test("mismo código, el que ya estaba: se registra como se cobró", () => {
  const o = op({ rejected: true, existing: item() });
  const r = mergeInto([o], [sale(200, 1), sale(200, 1, "otro")], o, "theirs", "k2");
  assert.equal(r.ops.length, 0);
  assert.deepEqual(r.sales.map((s) => [s.payload.lines[0].skuId, Boolean(s.force)]), [["s1", true], ["otro", false]]);
});

test("encuentra de quién es un código, también entre lo capturado sin internet", () => {
  const live = applyTimeline(rows, [op({ input: { barcode: "ABC" } })], []);
  assert.equal(ownerOf(live, "abc")?.skuId, "n1");
  assert.equal(ownerOf(live, "cem-001")?.skuId, "s1");
  assert.equal(ownerOf(live, "abc", "n1"), null);
  assert.equal(ownerOf(live, " "), null);
});
