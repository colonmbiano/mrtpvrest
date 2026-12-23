// Parser del CSV de catálogo. Correr: pnpm --filter @mrtpvrest/moda test
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { decodeCsv, parseCatalogCsv } from "../src/lib/csv-import.ts";

test("la plantilla pública se importa sin errores ni columnas ignoradas", () => {
  const buf = fs.readFileSync(new URL("../public/plantilla-catalogo.csv", import.meta.url));
  const r = parseCatalogCsv(decodeCsv(buf));
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.ignoredColumns, []);
  assert.equal(r.rows.length, 2);
  assert.deepEqual(r.rows[0], {
    producto: 'Tornillo hexagonal 1/4" x 2"', categoria: "Tornillería", marca: "Truper", sku: "TOR-HEX-14-2",
    precio: 2.5, costo: 1.1, talla: '1/4"', color: "Pieza", material: "Acero", estilo: "Estándar", unidad: "PZA",
    piezas_por_caja: 100, ubicacion: "A3-B1", proveedor: "PROV-44", existencia: 500, minimo: 100,
    mayoreo_desde: 100, mayoreo_precio: 1.8,
  });
  assert.deepEqual(r.lists, [{ key: "contratista", name: "Contratista" }]);
  assert.deepEqual(r.listPrices, [{ contratista: 2.2 }, { contratista: 13.2 }]);
  assert.equal(r.rows[1].existencia, 250.5);
});

test("Excel en español: separador ; y codificación ANSI", () => {
  const r = parseCatalogCsv(decodeCsv(Buffer.from("Descripción;Código;Precio público;Medida\r\nCañería ½;C-1;$1,299.50;1/2\r\n", "latin1")));
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.rows, [{ producto: "Cañería ½", sku: "C-1", precio: 1299.5, talla: "1/2" }]);
});

test("una pulgada sin escapar no se traga las filas siguientes", () => {
  const r = parseCatalogCsv('producto,sku,precio\nTubo 1/2",T-1,30\nCodo 3/4",C-1,8\n');
  assert.deepEqual(r.rows.map((x) => x.producto), ['Tubo 1/2"', 'Codo 3/4"']);
});

test("celda con salto de línea: la línea reportada sigue siendo la del archivo", () => {
  const r = parseCatalogCsv('producto,sku,precio\n"Pintura\nblanca",P-1,90\nBrocha,B-1,\n');
  assert.deepEqual(r.lines, [2]);
  assert.equal(r.errors[0].line, 4);
});

test("las celdas vacías no viajan, para no borrar datos al actualizar", () => {
  const r = parseCatalogCsv("producto,sku,precio,costo,codigo_barras,existencia,piezas_por_caja\nA,A-1,10,,,0,0\n");
  assert.deepEqual(r.rows, [{ producto: "A", sku: "A-1", precio: 10, existencia: 0 }]);
});

test("rechaza lo ambiguo en vez de adivinar", () => {
  const r = parseCatalogCsv([
    "producto;sku;precio;codigo_barras;unidad",
    "Coma decimal;X-1;12,50;;",
    "Barras dañadas;X-2;10;7.50123E+12;",
    "Unidad rara;X-3;10;;docena",
    "Negativo;X-4;-5;;",
    "Bien;X-5;10;7501234567890;metros",
    "Repetido;X-5;11;;",
  ].join("\n"));
  assert.deepEqual(r.rows, [{ producto: "Bien", sku: "X-5", precio: 10, codigo_barras: "7501234567890", unidad: "MTS" }]);
  assert.deepEqual(r.errors.map((e) => e.line), [2, 3, 4, 5, 7]);
  assert.match(r.errors[1].message, /Excel dañó/);
});

test("avisa si falta una columna o si es un .xlsx", () => {
  assert.match(parseCatalogCsv("producto,sku\nA,1\n").errors[0].message, /precio/);
  assert.match(parseCatalogCsv("PK\u0003\u0004").errors[0].message, /Excel/);
  assert.equal(parseCatalogCsv("").errors.length, 1);
});

test("listas de precio: cada columna precio_X es una lista; vacías no cuentan", () => {
  const r = parseCatalogCsv("producto;sku;Precio público;Precio Obra Pública;precio_vip;precio_compra\nA;A-1;10;9.5;;4\nB;B-1;20;;;\n");
  assert.deepEqual(r.lists, [{ key: "obra_publica", name: "Obra Pública" }]);
  assert.deepEqual(r.listPrices, [{ obra_publica: 9.5 }, {}]);
  assert.equal(r.rows[0].precio, 10);
  assert.equal(r.rows[0].costo, 4);
});

test("mayoreo incompleto o más caro que el precio normal se rechaza", () => {
  const r = parseCatalogCsv("producto,sku,precio,mayoreo_desde,mayoreo_precio\nA,A-1,10,100,\nB,B-1,10,100,12\nC,C-1,10,100,8\n");
  assert.deepEqual(r.errors.map((e) => e.line), [2, 3]);
  assert.deepEqual(r.rows.map((x) => x.sku), ["C-1"]);
});
