import assert from "node:assert/strict";
import { test } from "node:test";
import { logoBounds } from "../src/lib/logo.ts";

/** Lienzo de w×h de un color con un rectángulo de otro. */
function canvas(w, h, bg, box, ink) {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const inside = x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h;
    px.set(inside ? ink : bg, (y * w + x) * 4);
  }
  return px;
}
const box = { x: 20, y: 30, w: 50, h: 10 };

test("quita el margen y conserva el color de fondo del logo", () => {
  assert.deepEqual(logoBounds(canvas(100, 80, [255, 255, 255, 255], box, [200, 0, 0, 255]), 100, 80), { box, background: "rgb(255,255,255)" });
  assert.deepEqual(logoBounds(canvas(100, 80, [10, 10, 11, 255], box, [255, 102, 0, 255]), 100, 80), { box, background: "rgb(10,10,11)" });
});

test("un logo transparente lleva un fondo que contrasta", () => {
  assert.deepEqual(logoBounds(canvas(100, 80, [0, 0, 0, 0], box, [20, 20, 20, 255]), 100, 80), { box, background: "#ffffff" });
  assert.deepEqual(logoBounds(canvas(100, 80, [0, 0, 0, 0], box, [255, 255, 255, 255]), 100, 80), { box, background: "#111a2b" });
});

test("una foto o una imagen de un solo color va completa", () => {
  const photo = canvas(40, 40, [90, 140, 200, 255], { x: 0, y: 0, w: 40, h: 20 }, [20, 60, 10, 255]);
  assert.deepEqual(logoBounds(photo, 40, 40).box, { x: 0, y: 0, w: 40, h: 40 });
  assert.deepEqual(logoBounds(canvas(40, 40, [255, 255, 255, 255], { x: 0, y: 0, w: 0, h: 0 }, [0, 0, 0, 0]), 40, 40).box, { x: 0, y: 0, w: 40, h: 40 });
});
