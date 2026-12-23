"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { Plus, Sparkles, X } from "lucide-react";
import PhotoPicker from "@/components/admin/PhotoPicker";
import { apiFetch } from "@/lib/api";
import { getTenant } from "@/lib/tenant";
import { autoSku } from "@/lib/catalog-helpers";
import { giroConfig, isBulkUnit, unitLabel, UNITS, type Giro } from "@/lib/giro";

export interface QuickAddResult { skuId: string; sku: string; barcode: string; name: string }

/**
 * Alta rápida dentro de la caja. Un encargado escanea un código que no existe y
 * lo da de alta ahí mismo con su sesión de PIN — sin el login del panel —
 * con foto (y sugerencia de la IA), nombre, precio y existencia.
 *
 * Usa los tokens del panel (`.moda-admin`) para verse igual que el alta de
 * /admin/catalogo: es la misma pantalla en versión corta.
 */
export default function QuickAddSheet({
  barcode,
  giro,
  categories,
  existingSkus,
  onClose,
  onCreated,
}: {
  barcode: string;
  giro: Giro;
  categories: string[];
  existingSkus: string[];
  onClose: () => void;
  onCreated: (r: QuickAddResult) => void;
}) {
  const cfg = giroConfig(giro);
  const [code, setCode] = useState(barcode);
  const [name, setName] = useState("");
  const [category, setCategory] = useState("");
  const [brand, setBrand] = useState("");
  const [price, setPrice] = useState("");
  const [qty, setQty] = useState("");
  const [unit, setUnit] = useState("PZA");
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [aiNote, setAiNote] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // Si el producto ya se creó y falló el SKU, el reintento se cuelga de él.
  const [productId, setProductId] = useState<string | null>(null);
  // Valores actuales para la sugerencia de la IA, que llega async: solo llena
  // lo que siga vacío en ese momento.
  const current = useRef({ name, category, brand });
  useEffect(() => { current.current = { name, category, brand }; }, [name, category, brand]);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    if (uploading) { setError("Espera a que termine de subir la foto."); return; }
    if (!name.trim()) { setError("Escribe el nombre del producto."); return; }
    const p = Number(price);
    if (!Number.isFinite(p) || p <= 0) { setError("Ponle un precio mayor a $0."); return; }
    setSaving(true);
    try {
      let pid = productId;
      if (!pid) {
        const prod = await apiFetch<{ id: string }>("/api/retail/v1/catalog/products", {
          method: "POST",
          body: JSON.stringify({ name: name.trim(), category: category.trim() || undefined, brand: brand.trim() || undefined, imageUrl: imageUrl || undefined }),
        });
        pid = prod.id;
        setProductId(pid);
      }
      const skuCode = autoSku(category || name, existingSkus);
      const sku = await apiFetch<{ id: string; sku: string }>("/api/retail/v1/catalog/skus", {
        method: "POST",
        body: JSON.stringify({ productId: pid, sku: skuCode, barcode: code.trim() || undefined, price: p, cost: 0, unitOfMeasure: unit }),
      });
      // Existencia inicial: crea la fila de stock de esta sucursal (si no, el
      // producto no aparece en el inventario y la venta lo rechaza por stock).
      const { locationId } = getTenant();
      if (locationId) {
        await apiFetch("/api/retail/v1/counts", {
          method: "POST",
          body: JSON.stringify({
            locationId,
            clientCountId: `caja-alta-${Date.now()}`,
            items: [{ skuId: sku.id, countedQty: Math.max(Number(qty) || 0, 0) }],
            notes: "Existencia inicial (alta rápida en caja)",
          }),
        });
      }
      onCreated({ skuId: sku.id, sku: sku.sku || skuCode, barcode: code.trim(), name: name.trim() });
    } catch (err) {
      const status = (err as { status?: number })?.status;
      setError(status === 403 ? "Tu usuario no puede dar de alta productos." : status === 409 ? "Ese código de barras ya existe en otro producto." : (err instanceof Error ? err.message : "No se pudo guardar."));
    } finally {
      setSaving(false);
    }
  };

  const input = "h-12 w-full rounded-xl border bg-[var(--surf-1)] px-3.5 text-[15px] text-[var(--tx-hi)] outline-none focus:border-[var(--brand-primary)]";
  const lbl = "mb-1.5 block text-[12px] font-semibold text-[var(--tx-mut)]";

  return (
    <div className="moda-admin fixed inset-0 z-[70] flex items-start justify-center overflow-y-auto overscroll-contain bg-black/40 sm:p-4" role="dialog" aria-modal="true" aria-label="Alta rápida de producto" style={{ background: "rgba(0,0,0,.4)" }}>
      <form onSubmit={submit} className="min-h-full w-full bg-[var(--surf-1)] sm:my-6 sm:min-h-0 sm:max-w-md sm:rounded-[18px] sm:shadow-2xl">
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b bg-[var(--surf-1)] px-5 pb-3 sm:rounded-t-[20px]" style={{ borderColor: "var(--bd-1)", paddingTop: "max(0.75rem, env(safe-area-inset-top))" }}>
          <div className="min-w-0">
            <h2 className="truncate text-[17px] font-bold text-[var(--tx-hi)]">Alta rápida</h2>
            <p className="truncate text-[12px] text-[var(--tx-mut)]">Se agrega al catálogo y al ticket</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Cerrar" className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-[var(--tx-mut)]"><X size={20} /></button>
        </div>

        <div className="space-y-3.5 px-5 pt-4 pb-5">
          <PhotoPicker
            auth="caja"
            value={imageUrl}
            onChange={setImageUrl}
            onUploadingChange={setUploading}
            suggest={{
              giro,
              categories,
              onSuggestion: (s) => {
                const now = current.current;
                let used = false;
                if (s.name && !now.name.trim()) { setName(s.name); used = true; }
                if (s.category && !now.category.trim()) { setCategory(s.category); used = true; }
                if (s.brand && !now.brand.trim()) setBrand(s.brand);
                if (used) setAiNote(true);
              },
            }}
          />
          {aiNote && (
            <p className="flex items-start gap-1.5 rounded-xl px-3 py-2 text-[12px] text-[var(--brand-dark)]" style={{ background: "var(--iris-soft)" }} role="status">
              <Sparkles size={14} className="mt-px shrink-0" /> Sugerido por la foto. Revísalo antes de guardar.
            </p>
          )}

          <label className="block">
            <span className={lbl}>Nombre</span>
            <input className={input} style={{ borderColor: "var(--bd-1)" }} value={name} onChange={(e) => setName(e.target.value)} placeholder={cfg.productPlaceholder} enterKeyHint="next" />
          </label>

          <div role="group" aria-label="Categoría">
            <span className={lbl}>Categoría</span>
            {categories.length > 0 && (
              <div className="mb-2 flex gap-1.5 overflow-x-auto pb-1" style={{ scrollbarWidth: "none" }}>
                {categories.slice(0, 12).map((c) => {
                  const on = category.toLowerCase() === c.toLowerCase();
                  return (
                    <button key={c} type="button" aria-pressed={on} onClick={() => setCategory(on ? "" : c)}
                      className="min-h-10 shrink-0 rounded-full border px-3 text-[13px] font-semibold"
                      style={{ borderColor: on ? "var(--brand-primary)" : "var(--bd-1)", background: on ? "var(--iris-soft)" : "var(--surf-1)", color: on ? "var(--brand-dark)" : "var(--tx-mid)" }}>
                      {c}
                    </button>
                  );
                })}
              </div>
            )}
            <input aria-label="Categoría: otra" className={input} style={{ borderColor: "var(--bd-1)" }} value={category} onChange={(e) => setCategory(e.target.value)} placeholder="Otra categoría" />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className={lbl}>Precio</span>
              <input type="number" min="0.01" step="0.01" inputMode="decimal" className={input} style={{ borderColor: "var(--bd-1)" }} value={price} onChange={(e) => setPrice(e.target.value)} placeholder="0.00" />
            </label>
            <label className="block">
              <span className={lbl}>Existencia ({unitLabel(unit)})</span>
              <input type="number" min="0" step={isBulkUnit(unit) ? "0.001" : "1"} inputMode="decimal" className={input} style={{ borderColor: "var(--bd-1)" }} value={qty} onChange={(e) => setQty(e.target.value)} placeholder="0" />
            </label>
          </div>

          {cfg.unitOfMeasure && (
            <label className="block">
              <span className={lbl}>Unidad</span>
              <select className={input} style={{ borderColor: "var(--bd-1)" }} value={unit} onChange={(e) => setUnit(e.target.value)}>
                {UNITS.map((u) => <option key={u} value={u}>{unitLabel(u)}</option>)}
              </select>
            </label>
          )}

          <label className="block">
            <span className={lbl}>Código de barras</span>
            <input className={input} style={{ borderColor: "var(--bd-1)" }} value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" />
          </label>

          {error && <p className="rounded-xl px-3 py-2 text-[13px] font-semibold text-[var(--err)]" style={{ background: "var(--err-soft)" }} role="alert">{error}</p>}
        </div>

        <div className="sticky bottom-0 z-10 flex gap-2 border-t bg-[var(--surf-1)] px-5 pt-3 sm:rounded-b-[20px]" style={{ borderColor: "var(--bd-1)", paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}>
          <button type="button" onClick={onClose} className="h-12 flex-1 rounded-xl border text-[14px] font-semibold text-[var(--tx-mut)]" style={{ borderColor: "var(--bd-1)" }}>Cancelar</button>
          <button type="submit" disabled={saving || uploading} className="inline-flex h-12 flex-[2] items-center justify-center gap-2 rounded-xl text-[14px] font-bold text-white disabled:opacity-50" style={{ background: "var(--brand-primary)" }}>
            <Plus size={16} /> {saving ? "Guardando…" : "Guardar y agregar"}
          </button>
        </div>
      </form>
    </div>
  );
}
