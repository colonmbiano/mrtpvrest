// Recorte del margen de un logo. Aparte de image-upload para poder probarlo sin navegador.

export interface LogoBounds { box: { x: number; y: number; w: number; h: number }; background: string }

/** Rectángulo que ocupa el dibujo y el color que debe llevar detrás. `px` es RGBA. */
export function logoBounds(px: Uint8ClampedArray, w: number, h: number): LogoBounds {
  const at = (x: number, y: number) => (y * w + x) * 4;
  const corners = [at(0, 0), at(w - 1, 0), at(0, h - 1), at(w - 1, h - 1)];
  const clear = corners.some((i) => px[i + 3] < 128);
  const ref = corners[0];
  const far = (i: number, j: number) => Math.abs(px[i] - px[j]) + Math.abs(px[i + 1] - px[j + 1]) + Math.abs(px[i + 2] - px[j + 2]);
  // Sin esquinas del mismo color es una foto, no un logo con margen: va completa.
  const plain = !clear && corners.every((i) => far(i, ref) < 40);
  let x0 = w, y0 = h, x1 = -1, y1 = -1, light = 0, solid = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = at(x, y);
      if (px[i + 3] >= 128) { solid++; if (px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114 > 200) light++; }
      if (clear ? px[i + 3] < 24 : plain && far(i, ref) < 48) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  const box = x1 < 0 ? { x: 0, y: 0, w, h } : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  const background = clear ? (solid > 0 && light / solid > 0.6 ? "#111a2b" : "#ffffff") : plain ? `rgb(${px[ref]},${px[ref + 1]},${px[ref + 2]})` : "#ffffff";
  return { box, background };
}
