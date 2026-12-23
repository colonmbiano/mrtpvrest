"use client";

import { createElement, FormEvent, ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import {
  Search, Filter, ChevronDown, PackagePlus, Pencil, ArrowLeftRight, ClipboardCheck,
  AlertTriangle, Shirt, Wrench, Car, Boxes, DollarSign, RefreshCw, X, Plus, Layers, Trash2, Camera,
  ScanBarcode, ChevronUp, CheckCircle2, Sparkles, Upload,
} from "lucide-react";
import api from "@/lib/admin-api";
import { money, num } from "@/lib/admin-format";
import { StatCard, DataCard, StatusBadge } from "@/components/admin/atoms";
import AdminTopbar from "@/components/admin/AdminTopbar";
import BarcodeScannerModal from "@/components/BarcodeScannerModal";
import PhotoPicker from "@/components/admin/PhotoPicker";
import CatalogImport from "@/components/admin/CatalogImport";
import {
  DEFAULT_GIRO, giroConfig, isGiro, UNITS, unitLabel, toneFor,
  canEnterByPackage, packagesToBase, baseToPackages, isBulkUnit, round3,
  type Giro, type SkuAttrKey,
} from "@/lib/giro";
import { setGiro as cacheGiro } from "@/lib/tenant";
import { MAX_VARIANTS, autoSku, skuToken, splitValues, toggleValue, variantCombos } from "@/lib/catalog-helpers";

type Location = { id: string; name: string; isCentralWarehouse?: boolean };
type RetailSku = {
  id: string; sku: string; barcode?: string | null;
  size?: string | null; color?: string | null; material?: string | null; style?: string | null;
  price: number; cost: number; isActive: boolean;
  unitOfMeasure?: string | null; unitsPerPackage?: number | string | null;
  binLocation?: string | null; supplierRef?: string | null;
};
type RetailProduct = { id: string; name: string; brand?: string | null; category?: string | null; imageUrl?: string | null; skus: RetailSku[] };
type PriceTier = { id: string; skuId: string; minQty: number | string; price: number | string };
type StockRow = { id: string; locationId: string; skuId: string; qty: number; minQty: number; location: Location; sku: RetailSku & { product: RetailProduct } };

const inputCls = "h-11 w-full rounded-xl border bg-[var(--surf-1)] px-3.5 text-[13px] text-[var(--tx-hi)] outline-none focus:border-[var(--brand-primary)]";
// Los atributos se muestran en el orden que define el giro, no en un "talla /
// color / material" fijo.
const variantLabelFor = (giro: Giro, s: Partial<Record<SkuAttrKey, string | null | undefined>>) =>
  giroConfig(giro).attrs.map((a) => s[a.key]).filter(Boolean).join(" / ") || "Variante única";
// Ícono por giro. Mapa explícito: lucide no resuelve por nombre en runtime sin
// arrastrar el paquete entero al bundle.
const GIRO_ICON = { Shirt, Wrench, Car, Boxes } as const;
const giroIcon = (giro: Giro) => GIRO_ICON[giroConfig(giro).icon as keyof typeof GIRO_ICON] ?? Shirt;
const errMsg = (e: unknown) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || (e instanceof Error ? e.message : "No se pudo completar la acción");
const stockStatus = (qty: number, minQty: number) => (qty <= 0 ? "sin_stock" : minQty > 0 && qty <= minQty ? "stock_bajo" : "disponible");
const statusLabel: Record<string, string> = { sin_stock: "Sin stock", stock_bajo: "Stock bajo", disponible: "Disponible" };

const emptyProduct = {
  name: "", category: "", brand: "", sku: "", barcode: "",
  size: "", color: "", material: "", style: "",
  price: "", cost: "", initialQty: "",
  unitOfMeasure: "PZA", unitsPerPackage: "", binLocation: "", supplierRef: "",
};

// Un producto "pendiente" no aparece en la caja: está inhabilitado o sin precio.
// Es el estado en que llegan los productos de plantilla de una tienda nueva.
const isPending = (s: RetailSku) => !s.isActive || Number(s.price) <= 0;


export default function CatalogoPage() {
  const [activeLocationId, setActiveLocationId] = useState(() => (typeof window !== "undefined" ? localStorage.getItem("moda-admin-locationId") || "" : ""));
  const [giro, setGiroState] = useState<Giro>(DEFAULT_GIRO);
  const [locations, setLocations] = useState<Location[]>([]);
  const [products, setProducts] = useState<RetailProduct[]>([]);
  const [stock, setStock] = useState<StockRow[]>([]);
  const [query, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [stockFilter, setStockFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [modal, setModal] = useState<null | "product" | "edit" | "transfer" | "count" | "tiers" | "import">(null);
  const [importing, setImporting] = useState(false);
  const [form, setForm] = useState({ ...emptyProduct });
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [existingId, setExistingId] = useState("");
  const [editSku, setEditSku] = useState<RetailSku | null>(null);
  const [editForm, setEditForm] = useState({ price: "", cost: "", barcode: "", unitOfMeasure: "PZA", minQty: "0", isActive: true });
  const [editProduct, setEditProduct] = useState<RetailProduct | null>(null);
  const [editProdForm, setEditProdForm] = useState({ name: "", category: "", brand: "", imageUrl: null as string | null });
  const [scanTarget, setScanTarget] = useState<null | "create" | "edit" | "lookup">(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [showMore, setShowMore] = useState(false);
  // Campos que llenó la IA a partir de la foto (se marcan para que el dueño los revise).
  const [aiFilled, setAiFilled] = useState<{ name?: string; category?: string; brand?: string } | null>(null);
  const [pendingOnly, setPendingOnly] = useState(false);
  const [toast, setToast] = useState<{ msg: string; tone: "ok" | "err" } | null>(null);
  const notify = useCallback((msg: string, tone: "ok" | "err" = "err") => setToast({ msg, tone }), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.tone === "err" ? 6000 : 3500);
    return () => clearTimeout(t);
  }, [toast]);
  const [tForm, setTForm] = useState({ skuId: "", toLocationId: "", qty: "1" });
  const [cForm, setCForm] = useState({ skuId: "", qty: "" });
  // Mayoreo (Fase 3). El backend ya resolvía el escalón al cobrar, pero los tiers
  // solo se podían crear por API: sin esta pantalla el mayoreo era inalcanzable.
  const [tierSku, setTierSku] = useState<RetailSku | null>(null);
  const [tiers, setTiers] = useState<PriceTier[]>([]);
  const [tiersLoading, setTiersLoading] = useState(false);
  const [tierForm, setTierForm] = useState({ minQty: "", price: "" });

  const load = useCallback(async () => {
    setLoading(true);
    const q = activeLocationId ? `?locationId=${encodeURIComponent(activeLocationId)}` : "";
    try {
      const [loc, cat, stk] = await Promise.all([
        api.get<Location[]>("/api/admin/locations"),
        api.get<{ products: RetailProduct[]; giro?: string }>(`/api/retail/v1/catalog${q}`),
        api.get<StockRow[]>(`/api/retail/v1/stock${q}`),
      ]);
      const locs = Array.isArray(loc.data) ? loc.data : [];
      setLocations(locs);
      // El giro llega con el catálogo (Fase 1). Un backend anterior a la
      // migración no lo manda ⇒ se queda en ROPA, que es el comportamiento previo.
      if (isGiro(cat.data.giro)) { setGiroState(cat.data.giro); cacheGiro(cat.data.giro); }
      setProducts(cat.data.products || []);
      setStock(Array.isArray(stk.data) ? stk.data : []);
      if (!activeLocationId && locs[0]?.id) { localStorage.setItem("moda-admin-locationId", locs[0].id); setActiveLocationId(locs[0].id); }
    } catch { /* noop */ } finally { setLoading(false); }
  }, [activeLocationId]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const h = () => setActiveLocationId(localStorage.getItem("moda-admin-locationId") || "");
    window.addEventListener("locationChanged", h);
    return () => window.removeEventListener("locationChanged", h);
  }, []);

  const categories = useMemo(() => Array.from(new Set(stock.map((r) => r.sku.product.category).filter(Boolean) as string[])).sort(), [stock]);
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return stock.filter((r) => {
      const okQ = !q || [r.sku.sku, r.sku.barcode, r.sku.product.name, r.sku.size, r.sku.color, r.sku.material, r.sku.style, r.sku.binLocation].filter(Boolean).join(" ").toLowerCase().includes(q);
      const okCat = categoryFilter === "all" || r.sku.product.category === categoryFilter;
      const st = stockStatus(Number(r.qty), Number(r.minQty));
      const okStock = stockFilter === "all" || st === stockFilter || (stockFilter === "reabastecer" && st !== "disponible");
      const okPending = !pendingOnly || isPending(r.sku);
      return okQ && okCat && okStock && okPending;
    });
  }, [stock, query, categoryFilter, stockFilter, pendingOnly]);
  const pendingCount = useMemo(() => new Set(stock.filter((r) => isPending(r.sku)).map((r) => r.skuId)).size, [stock]);

  const stats = useMemo(() => {
    const skuCount = products.reduce((n, p) => n + (p.skus?.length || 0), 0);
    const low = stock.filter((r) => stockStatus(Number(r.qty), Number(r.minQty)) !== "disponible").length;
    const value = stock.reduce((n, r) => n + Number(r.qty || 0) * Number(r.sku.price || 0), 0);
    return { skuCount, low, cats: categories.length, value };
  }, [products, stock, categories]);

  const allSkus = useMemo(() => products.flatMap((p) => p.skus.map((s) => ({ ...s, product: p }))), [products]);

  function openCreate(barcode = "") {
    setForm({ ...emptyProduct, barcode });
    setImageUrl(null); setAiFilled(null); setMode("new"); setExistingId(""); setShowMore(false); setModal("product");
  }

  // Escanear desde el catálogo: si el código ya existe abre ese producto; si no,
  // abre el alta con el código puesto. Es el flujo natural en el celular.
  function handleLookup(code: string) {
    const c = code.trim();
    const hit = stock.find((r) => r.sku.barcode === c || r.sku.sku.toLowerCase() === c.toLowerCase());
    if (hit) { openEdit(hit); notify(`Ya existe: ${hit.sku.product.name}`, "ok"); }
    else { openCreate(c); notify(`Código ${c} nuevo: completa el producto`, "ok"); }
  }

  // Enlace desde la caja: /admin/catalogo?nuevo=<código> abre el alta con el código.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const sp = new URLSearchParams(window.location.search);
    const code = sp.get("nuevo");
    if (code === null) return;
    window.history.replaceState({}, "", window.location.pathname);
    openCreate(code.trim());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function createProductAndSku(e: FormEvent) {
    e.preventDefault();
    if (uploadingPhoto) { notify("Espera a que termine de subir la foto."); return; }
    const price = Number(form.price);
    if (!Number.isFinite(price) || price <= 0) { notify("Ponle un precio mayor a $0: sin precio no aparece en la caja."); return; }
    const attrKeys = giroConfig(giro).attrs.map((a) => a.key);
    const combos = variantCombos(attrKeys, form);
    if (combos.length > MAX_VARIANTS) { notify(`Son ${combos.length} variantes; el máximo por alta es ${MAX_VARIANTS}.`); return; }
    const many = combos.length > 1;
    if (many && form.barcode) { notify("El código de barras es de una sola variante. Quítalo o crea las variantes una por una."); return; }

    setSaving(true);
    let productId = existingId;
    try {
      if (mode === "new") {
        if (!form.name.trim()) throw new Error("Escribe el nombre del producto");
        const r = await api.post<RetailProduct>("/api/retail/v1/catalog/products", {
          name: form.name.trim(), category: form.category || undefined, brand: form.brand || undefined, imageUrl: imageUrl || undefined,
        });
        productId = r.data.id;
      }
      if (!productId) throw new Error("Selecciona o crea un producto");

      const taken = [...stock.map((r) => r.sku.sku), ...allSkus.map((s) => s.sku)];
      const productName = mode === "new" ? form.name : products.find((p) => p.id === productId)?.name || "";
      const base = form.sku.trim() || autoSku(form.category || productName, taken);
      const created: string[] = [];
      for (const combo of combos) {
        const suffix = many ? attrKeys.map((k) => combo[k]).filter(Boolean).map((v) => skuToken(String(v), 6)).join("-") : "";
        const r = await api.post<RetailSku>("/api/retail/v1/catalog/skus", {
          productId, sku: suffix ? `${base}-${suffix}` : base,
          barcode: !many && form.barcode ? form.barcode : undefined,
          size: combo.size || undefined,
          color: combo.color || undefined,
          material: combo.material || undefined,
          style: combo.style || undefined,
          price, cost: Number(form.cost || 0),
          unitOfMeasure: form.unitOfMeasure || undefined,
          // Number("") es 0 y el backend exige positivo ⇒ mandar undefined si viene vacío.
          unitsPerPackage: form.unitsPerPackage ? Number(form.unitsPerPackage) : undefined,
          binLocation: form.binLocation || undefined,
          supplierRef: form.supplierRef || undefined,
        });
        created.push(r.data.id);
      }
      // Existencia inicial. Va siempre (aunque sea 0): el inventario se arma con
      // las filas de stock por sucursal, y sin este conteo el SKU recién creado
      // no aparecía en la lista — parecía que no se había guardado.
      if (activeLocationId && created.length) {
        const qty = Math.max(Number(form.initialQty) || 0, 0);
        await api.post("/api/retail/v1/counts", {
          locationId: activeLocationId,
          clientCountId: `admin-alta-${Date.now()}`,
          items: created.map((skuId) => ({ skuId, countedQty: qty })),
          notes: "Existencia inicial al dar de alta",
        });
      }
      setModal(null); setForm({ ...emptyProduct }); setImageUrl(null); setMode("new"); setExistingId("");
      notify(many ? `Listo: ${created.length} variantes creadas` : "Producto creado", "ok");
      await load();
    } catch (err) {
      // Si el producto ya se creó pero falló un SKU, el reintento debe colgarse
      // de ese producto en vez de duplicarlo.
      if (mode === "new" && productId) { setMode("existing"); setExistingId(productId); }
      notify(errMsg(err));
    } finally { setSaving(false); }
  }
  function openEdit(r: StockRow) {
    const s = r.sku;
    setEditSku(s);
    setEditProduct(s.product);
    setEditProdForm({ name: s.product.name || "", category: s.product.category || "", brand: s.product.brand || "", imageUrl: s.product.imageUrl || null });
    setEditForm({
      price: String(s.price ?? ""),
      cost: String(s.cost ?? ""),
      barcode: s.barcode || "",
      unitOfMeasure: s.unitOfMeasure || "PZA",
      minQty: String(r.minQty ?? 0),
      isActive: s.isActive,
    });
    setModal("edit");
  }
  async function saveEdit(e: FormEvent) {
    e.preventDefault(); if (!editSku) return;
    if (uploadingPhoto) { notify("Espera a que termine de subir la foto."); return; }
    if (!editProdForm.name.trim()) { notify("El producto necesita un nombre."); return; }
    setSaving(true);
    try {
      if (editProduct) {
        const patch: Record<string, string | null> = {};
        if (editProdForm.name.trim() !== editProduct.name) patch.name = editProdForm.name.trim();
        if ((editProdForm.category || null) !== (editProduct.category || null)) patch.category = editProdForm.category || null;
        if ((editProdForm.brand || null) !== (editProduct.brand || null)) patch.brand = editProdForm.brand || null;
        if ((editProdForm.imageUrl || null) !== (editProduct.imageUrl || null)) patch.imageUrl = editProdForm.imageUrl || null;
        if (Object.keys(patch).length) await api.put(`/api/retail/v1/catalog/products/${editProduct.id}`, patch);
      }
      await api.put(`/api/retail/v1/catalog/skus/${editSku.id}`, {
        price: Number(editForm.price),
        cost: Number(editForm.cost || 0),
        barcode: editForm.barcode || null,
        unitOfMeasure: editForm.unitOfMeasure || "PZA",
        isActive: editForm.isActive,
      });
      if (activeLocationId) {
        const minVal = Number(editForm.minQty);
        if (Number.isFinite(minVal) && minVal >= 0) {
          await api.put("/api/retail/v1/stock/min-qty", {
            locationId: activeLocationId,
            skuId: editSku.id,
            minQty: minVal,
          });
        }
      }
      setModal(null); setEditSku(null); setEditProduct(null);
      notify("Cambios guardados", "ok");
      await load();
    }
    catch (err) { notify(errMsg(err)); } finally { setSaving(false); }
  }
  // ── Mayoreo ───────────────────────────────────────────────────────────────
  async function openTiers(s: RetailSku) {
    setTierSku(s); setTierForm({ minQty: "", price: "" }); setModal("tiers");
    setTiersLoading(true);
    try { const r = await api.get<PriceTier[]>(`/api/retail/v1/catalog/skus/${s.id}/price-tiers`); setTiers(Array.isArray(r.data) ? r.data : []); }
    catch { setTiers([]); } finally { setTiersLoading(false); }
  }
  async function addTier(e: FormEvent) {
    e.preventDefault(); if (!tierSku) return;
    const minQty = Number(tierForm.minQty); const price = Number(tierForm.price);
    // El backend exige minQty positivo y rechaza duplicados por (sku, minQty) con
    // 409; validar aquí solo evita el viaje, no sustituye esa verificación.
    if (!Number.isFinite(minQty) || minQty <= 0) { notify("La cantidad mínima debe ser mayor a 0."); return; }
    if (!Number.isFinite(price) || price < 0) { notify("El precio no puede ser negativo."); return; }
    if (price >= Number(tierSku.price)) {
      // No es un error del backend: un "mayoreo" más caro que el precio de lista
      // casi siempre es un dedazo, y el POS lo aplicaría en serio.
      if (!confirm(`El precio de mayoreo (${money(price)}) no es menor al de lista (${money(Number(tierSku.price))}). ¿Guardar de todos modos?`)) return;
    }
    setSaving(true);
    try {
      await api.post("/api/retail/v1/catalog/price-tiers", { skuId: tierSku.id, minQty, price });
      setTierForm({ minQty: "", price: "" });
      const r = await api.get<PriceTier[]>(`/api/retail/v1/catalog/skus/${tierSku.id}/price-tiers`);
      setTiers(Array.isArray(r.data) ? r.data : []);
    } catch (err) { notify(errMsg(err)); } finally { setSaving(false); }
  }
  async function delTier(id: string) {
    if (!tierSku) return;
    setSaving(true);
    try {
      await api.delete(`/api/retail/v1/catalog/price-tiers/${id}`);
      setTiers((t) => t.filter((x) => x.id !== id));
    } catch (err) { notify(errMsg(err)); } finally { setSaving(false); }
  }

  async function saveTransfer(e: FormEvent) {
    e.preventDefault(); setSaving(true);
    try { await api.post("/api/retail/v1/transfers", { fromLocationId: activeLocationId, items: [{ skuId: tForm.skuId, toLocationId: tForm.toLocationId, qty: Number(tForm.qty) }], notes: "Traspaso desde admin" }); setModal(null); setTForm({ skuId: "", toLocationId: "", qty: "1" }); await load(); }
    catch (err) { notify(errMsg(err)); } finally { setSaving(false); }
  }
  async function saveCount(e: FormEvent) {
    e.preventDefault(); setSaving(true);
    try { await api.post("/api/retail/v1/counts", { locationId: activeLocationId, clientCountId: `admin-count-${typeof window !== "undefined" ? Date.now() : 0}`, items: [{ skuId: cForm.skuId, countedQty: Number(cForm.qty) }], notes: "Conteo físico desde admin" }); setModal(null); setCForm({ skuId: "", qty: "" }); await load(); }
    catch (err) { notify(errMsg(err)); } finally { setSaving(false); }
  }

  const alerts = stock.filter((r) => stockStatus(Number(r.qty), Number(r.minQty)) !== "disponible").slice(0, 4);
  // Aquí vivía "Actualizaciones recientes": tres entradas fijas con productos de
  // ropa inventados ("Campera Puffer Beige · Hace 15 min") que se pintaban igual
  // en una ferretería y no cambiaban nunca. No hay feed de auditoría del catálogo
  // que alimentarlo, así que se quitó en vez de fingirlo.

  return (
    <div className="mx-auto w-full max-w-[1320px]">
      <AdminTopbar title="Catálogo & Stock" subtitle="Gestiona tu inventario de productos, categorías y niveles de stock." searchPlaceholder="Buscar productos, SKU, categoría…" />

      <div className="mb-4 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
        <label className="col-span-2 flex h-11 min-w-[200px] flex-1 items-center gap-2 rounded-xl border bg-[var(--surf-1)] px-3 sm:max-w-xs" style={{ borderColor: "var(--bd-1)" }}>
          <Search size={16} className="text-[var(--tx-dim)]" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar productos…" className="min-w-0 flex-1 bg-transparent text-[13px] outline-none text-[var(--tx-hi)] placeholder:text-[var(--tx-dim)]" />
        </label>
        <span className="hidden sm:inline-flex h-11 items-center gap-2 rounded-xl border bg-[var(--surf-1)] px-3 text-[13px] font-semibold text-[var(--tx-mut)]" style={{ borderColor: "var(--bd-1)" }}><Filter size={15} /> Filtros</span>
        <Select value={categoryFilter} onChange={setCategoryFilter} label="Categoría" options={[{ v: "all", t: "Todas" }, ...categories.map((c) => ({ v: c, t: c }))]} />
        <Select value={stockFilter} onChange={setStockFilter} label="Estado" options={[{ v: "all", t: "Todos" }, { v: "disponible", t: "Disponible" }, { v: "reabastecer", t: "Por reabastecer" }, { v: "stock_bajo", t: "Stock bajo" }, { v: "sin_stock", t: "Sin stock" }]} />
        <div className="col-span-2 grid w-full grid-cols-3 gap-2 sm:ml-auto sm:flex sm:w-auto">
          <button type="button" onClick={() => setScanTarget("lookup")} className="inline-flex h-11 items-center justify-center gap-2 whitespace-nowrap rounded-xl border px-2 sm:px-4 text-[13px] font-bold" style={{ borderColor: "var(--brand-primary)", color: "var(--brand-dark)", background: "var(--iris-soft)" }}><ScanBarcode size={16} /> Escanear</button>
          <button type="button" onClick={() => setModal("import")} aria-label="Importar CSV" className="inline-flex h-11 items-center justify-center gap-2 whitespace-nowrap rounded-xl border px-2 text-[13px] font-bold text-[var(--tx-hi)] sm:px-4" style={{ borderColor: "var(--bd-1)" }}><Upload size={16} /><span className="sm:hidden">CSV</span><span className="hidden sm:inline">Importar CSV</span></button>
          <button type="button" onClick={() => openCreate()} className="inline-flex h-11 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-2 sm:px-4 text-[13px] font-bold text-white" style={{ background: "var(--brand-primary)" }}><PackagePlus size={16} /> <span className="sm:hidden">Nuevo</span><span className="hidden sm:inline">Nuevo producto</span></button>
        </div>
      </div>

      {pendingCount > 0 && (
        <div className="mb-3 flex items-center gap-3 rounded-2xl border px-3.5 py-2.5" style={{ borderColor: "var(--warn)", background: "var(--warn-soft)" }}>
          <AlertTriangle size={18} className="shrink-0" style={{ color: "var(--warn)" }} />
          <p className="min-w-0 flex-1 text-[13px] leading-snug text-[var(--tx-hi)]">
            <b>{num(pendingCount)} sin precio</b> o sin habilitar: no {pendingCount === 1 ? "aparece" : "aparecen"} en la caja.
          </p>
          <button type="button" onClick={() => setPendingOnly((v) => !v)} className="h-10 shrink-0 rounded-xl px-3.5 text-[13px] font-bold text-white" style={{ background: "var(--brand-primary)" }}>
            {pendingOnly ? "Ver todos" : "Revisar"}
          </button>
        </div>
      )}

      {/* Celular: una fila compacta que se desliza, para que la lista de
          productos quede en la primera pantalla. "Por reabastecer" filtra. */}
      <div className="-mx-4 mb-1 flex gap-2 overflow-x-auto px-4 pb-2 md:hidden" style={{ scrollbarWidth: "none" }}>
        {[
          { label: "Activos", value: loading ? "—" : num(stats.skuCount) },
          { label: "Por reabastecer", value: loading ? "—" : num(stats.low), onClick: () => setStockFilter((f) => (f === "reabastecer" ? "all" : "reabastecer")), active: stockFilter === "reabastecer", warn: stats.low > 0 },
          { label: "Categorías", value: loading ? "—" : num(stats.cats) },
          { label: "Valor inventario", value: loading ? "—" : money(stats.value) },
        ].map((c) => (
          <button
            key={c.label}
            type="button"
            onClick={c.onClick}
            disabled={!c.onClick}
            aria-pressed={c.onClick ? Boolean(c.active) : undefined}
            className="shrink-0 rounded-xl border px-3 py-2 text-left disabled:cursor-default"
            style={{ borderColor: c.active ? "var(--brand-primary)" : "var(--bd-1)", background: c.active ? "var(--iris-soft)" : "var(--surf-1)" }}
          >
            <span className="tnum block text-[16px] font-bold leading-tight" style={{ color: c.warn ? "var(--warn)" : "var(--tx-hi)" }}>{c.value}</span>
            <span className="block whitespace-nowrap text-[11px] text-[var(--tx-mut)]">{c.label}</span>
          </button>
        ))}
      </div>
      <div className="hidden md:block">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {/* Los valores son reales (salen del catálogo y del stock); los "12.5% vs.
            mes anterior" y las curvitas eran constantes inventadas. Fuera hasta
            que exista comparativa histórica de verdad. */}
        <StatCard icon={giroIcon(giro)} tone="green" title="Productos activos" value={loading ? "—" : num(stats.skuCount)} />
        <StatCard icon={AlertTriangle} tone="orange" title="Por reabastecer" value={loading ? "—" : num(stats.low)} trend={`${stats.low} por revisar`} trendTone="warn" />
        <StatCard icon={Boxes} tone="purple" title="Categorías" value={loading ? "—" : num(stats.cats)} />
        <StatCard icon={DollarSign} tone="blue" title="Valor inventario" value={loading ? "—" : money(stats.value)} />
      </div>

      </div>

      <DataCard title="Inventario de productos" className="mt-4" action={<button type="button" onClick={load} disabled={loading} className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-2 text-[12px] font-semibold text-[var(--tx-mut)] disabled:opacity-50"><RefreshCw size={13} className={loading ? "animate-spin" : ""} /> Actualizar</button>}>
        {/* Vista móvil en tarjetas (< md): cero desbordamiento horizontal y controles >= 44px */}
        <div className="md:hidden space-y-2.5">
          {rows.map((r) => {
            const st = stockStatus(Number(r.qty), Number(r.minQty));
            const u = unitLabel(r.sku.unitOfMeasure);
            return (
              <div key={r.id} className="rounded-2xl border p-3.5 space-y-2.5" style={{ borderColor: "var(--bd-1)", background: "var(--surf-1)" }}>
                <div className="flex items-start justify-between gap-2">
                  <Thumb src={r.sku.product.imageUrl} giro={giro} size={44} />
                  <div className="min-w-0 flex-1">
                    <div className="text-[14px] font-bold text-[var(--tx-hi)]">{r.sku.product.name}</div>
                    <div className="font-mono text-[11px] text-[var(--tx-mut)]">{r.sku.sku} · {r.sku.product.category || "Sin categoría"}</div>
                  </div>
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    <StatusBadge status={st} label={statusLabel[st]} />
                    {!r.sku.isActive && <StatusBadge status="inactivo" label="Pendiente" />}
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2 rounded-xl p-2.5 text-center" style={{ background: "var(--surf-2)" }}>
                  <div>
                    <div className="text-[10px] uppercase text-[var(--tx-dim)]">Precio</div>
                    <div className="tnum text-[13px] font-bold text-[var(--tx-hi)]">{money(r.sku.price)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase text-[var(--tx-dim)]">Stock</div>
                    <div className="tnum text-[13px] font-bold text-[var(--tx-hi)]">{num(r.qty)} {u}</div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase text-[var(--tx-dim)]">Mínimo</div>
                    <div className="tnum text-[13px] font-semibold text-[var(--tx-mut)]">{num(r.minQty)} {u}</div>
                  </div>
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  <button type="button" onClick={() => openEdit(r)} className="flex h-11 items-center justify-center gap-1 rounded-xl border text-[12px] font-semibold text-[var(--tx-hi)]" style={{ borderColor: "var(--bd-1)" }}><Pencil size={14} /> Editar</button>
                  {giroConfig(giro).wholesale ? (
                    <button type="button" onClick={() => openTiers(r.sku)} className="flex h-11 items-center justify-center gap-1 rounded-xl border text-[12px] font-semibold text-[var(--tx-mut)]" style={{ borderColor: "var(--bd-1)" }}><Layers size={14} /> Mayoreo</button>
                  ) : <span />}
                  <button type="button" onClick={() => { setCForm({ skuId: r.skuId, qty: String(r.qty) }); setModal("count"); }} className="flex h-11 items-center justify-center gap-1 rounded-xl border text-[12px] font-semibold text-[var(--tx-mut)]" style={{ borderColor: "var(--bd-1)" }}><ClipboardCheck size={14} /> Conteo</button>
                  <button type="button" onClick={() => { setTForm({ skuId: r.skuId, toLocationId: locations.find((l) => l.id !== activeLocationId)?.id || "", qty: "1" }); setModal("transfer"); }} className="flex h-11 items-center justify-center gap-1 rounded-xl border text-[12px] font-semibold text-[var(--tx-mut)]" style={{ borderColor: "var(--bd-1)" }}><ArrowLeftRight size={14} /> Trasp.</button>
                </div>
              </div>
            );
          })}
          {!loading && rows.length === 0 && <div className="py-10 text-center text-[13px] text-[var(--tx-mut)]">Sin productos. Crea el primero con “Nuevo producto”.</div>}
        </div>

        {/* Vista escritorio en tabla (>= md) */}
        <div tabIndex={0} role="region" aria-label="Inventario de productos" className="hidden md:block overflow-x-auto">
          <table className="w-full min-w-[820px] text-left">
            <thead>
              <tr className="border-b text-[11px] font-semibold uppercase tracking-wide text-[var(--tx-dim)]" style={{ borderColor: "var(--bd-1)" }}>
                <th className="py-2.5 pr-3">Producto</th><th className="py-2.5 pr-3">SKU</th><th className="py-2.5 pr-3">Categoría</th><th className="py-2.5 pr-3">Precio</th><th className="py-2.5 pr-3">Stock / Mín.</th><th className="py-2.5 pr-3">Estado</th><th className="py-2.5">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const st = stockStatus(Number(r.qty), Number(r.minQty));
                const u = unitLabel(r.sku.unitOfMeasure);
                return (
                  <tr key={r.id} className="border-b text-[13px]" style={{ borderColor: "var(--bd-1)" }}>
                    <td className="py-3 pr-3">
                      <div className="flex items-center gap-2.5">
                        <Thumb src={r.sku.product.imageUrl} giro={giro} size={36} />
                        <span className="min-w-0">
                          <span className="block truncate font-semibold text-[var(--tx-hi)]">{r.sku.product.name}</span>
                          <span className="block truncate text-[11px] text-[var(--tx-mut)]">{variantLabelFor(giro, r.sku)}{!r.sku.isActive ? " · Pendiente de habilitar" : ""}</span>
                        </span>
                      </div>
                    </td>
                    <td className="py-3 pr-3 font-mono text-[12px] text-[var(--tx-mut)]">{r.sku.sku}</td>
                    <td className="py-3 pr-3 text-[var(--tx-mut)]">{r.sku.product.category || "—"}</td>
                    <td className="tnum py-3 pr-3 font-semibold text-[var(--tx-hi)]">{money(r.sku.price)}</td>
                    <td className="tnum py-3 pr-3 text-[var(--tx-hi)]">{num(r.qty)} {u}{Number(r.minQty) > 0 ? <span className="block text-[11px] text-[var(--tx-dim)]">mín. {num(r.minQty)}</span> : null}</td>
                    <td className="py-3 pr-3">
                      <div className="flex flex-wrap gap-1">
                        <StatusBadge status={st} label={statusLabel[st]} />
                        {!r.sku.isActive && <StatusBadge status="inactivo" label="Pendiente" />}
                      </div>
                    </td>
                    <td className="py-3">
                      <div className="flex items-center gap-1">
                        <button type="button" onClick={() => openEdit(r)} aria-label="Editar SKU" className="grid h-9 w-9 place-items-center rounded-lg border text-[var(--tx-mut)] hover:bg-[var(--surf-2)]" style={{ borderColor: "var(--bd-1)" }}><Pencil size={14} /></button>
                        {giroConfig(giro).wholesale && (
                          <button type="button" onClick={() => openTiers(r.sku)} aria-label="Precios de mayoreo" title="Precios de mayoreo" className="grid h-9 w-9 place-items-center rounded-lg border text-[var(--tx-mut)] hover:bg-[var(--surf-2)]" style={{ borderColor: "var(--bd-1)" }}><Layers size={14} /></button>
                        )}
                        <button type="button" onClick={() => { setTForm({ skuId: r.skuId, toLocationId: locations.find((l) => l.id !== activeLocationId)?.id || "", qty: "1" }); setModal("transfer"); }} aria-label="Traspasar" className="grid h-9 w-9 place-items-center rounded-lg border text-[var(--tx-mut)] hover:bg-[var(--surf-2)]" style={{ borderColor: "var(--bd-1)" }}><ArrowLeftRight size={14} /></button>
                        <button type="button" onClick={() => { setCForm({ skuId: r.skuId, qty: String(r.qty) }); setModal("count"); }} aria-label="Conteo" className="grid h-9 w-9 place-items-center rounded-lg border text-[var(--tx-mut)] hover:bg-[var(--surf-2)]" style={{ borderColor: "var(--bd-1)" }}><ClipboardCheck size={14} /></button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!loading && rows.length === 0 && <tr><td colSpan={7} className="py-10 text-center text-[13px] text-[var(--tx-mut)]">Sin productos. Crea el primero con “Nuevo producto”.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="pt-3 text-[12px] text-[var(--tx-mut)]">Mostrando {num(rows.length)} de {num(stock.length)} SKUs registrados ({num(stats.skuCount)} activos para venta)</div>
      </DataCard>

      <div className="mt-4">
        <DataCard title="Alertas de inventario">
          {alerts.length === 0 ? <p className="py-6 text-center text-[13px] text-[var(--tx-mut)]">Todo el stock está sobre su mínimo. 🎉</p> : (
            <ul className="space-y-2">
              {alerts.map((r) => {
                const st = stockStatus(Number(r.qty), Number(r.minQty));
                return (
                  <li key={r.id} className="flex items-center gap-3 rounded-xl px-2 py-2" style={{ background: "var(--surf-2)" }}>
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg" style={{ background: st === "sin_stock" ? "var(--err-soft)" : "var(--warn-soft)", color: st === "sin_stock" ? "var(--err)" : "var(--warn)" }}><AlertTriangle size={16} /></span>
                    <span className="min-w-0 flex-1"><span className="block truncate text-[13px] font-semibold text-[var(--tx-hi)]">{r.sku.product.name} ({r.sku.sku})</span><span className="block text-[11px] text-[var(--tx-mut)]">{st === "sin_stock" ? "Sin stock disponible" : "Stock por debajo del mínimo"}</span></span>
                    <span className="tnum shrink-0 text-[13px] font-bold" style={{ color: st === "sin_stock" ? "var(--err)" : "var(--warn)" }}>{num(r.qty)} uds.</span>
                  </li>
                );
              })}
            </ul>
          )}
        </DataCard>
      </div>

      {modal === "product" && (
        <Modal title="Nuevo producto" onClose={() => setModal(null)}>
          <form onSubmit={createProductAndSku} className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setMode("new")} className="min-h-11 rounded-xl border text-[13px] font-semibold" style={{ borderColor: mode === "new" ? "var(--brand-primary)" : "var(--bd-1)", color: mode === "new" ? "var(--brand-dark)" : "var(--tx-mut)", background: mode === "new" ? "var(--iris-soft)" : "transparent" }}>Producto nuevo</button>
              <button type="button" onClick={() => setMode("existing")} disabled={products.length === 0} className="min-h-11 rounded-xl border text-[13px] font-semibold disabled:opacity-40" style={{ borderColor: mode === "existing" ? "var(--brand-primary)" : "var(--bd-1)", color: mode === "existing" ? "var(--brand-dark)" : "var(--tx-mut)", background: mode === "existing" ? "var(--iris-soft)" : "transparent" }}>Otra variante</button>
            </div>
            {mode === "new" ? (
              <>
                <PhotoPicker
                  value={imageUrl}
                  onChange={setImageUrl}
                  onUploadingChange={setUploadingPhoto}
                  suggest={{
                    giro,
                    categories,
                    // Solo llena lo que sigue vacío: nunca pisa lo que el dueño ya escribió.
                    onSuggestion: (sug) => {
                      setForm((f) => {
                        const filled: { name?: string; category?: string; brand?: string } = {};
                        if (!f.name.trim() && sug.name) filled.name = sug.name;
                        if (!f.category.trim() && sug.category) filled.category = sug.category;
                        if (!f.brand.trim() && sug.brand) filled.brand = sug.brand;
                        setAiFilled(Object.keys(filled).length ? filled : null);
                        return { ...f, ...filled };
                      });
                    },
                  }}
                />
                {aiFilled && (
                  <p className="flex items-start gap-1.5 rounded-xl px-3 py-2 text-[12px] text-[var(--brand-dark)]" style={{ background: "var(--iris-soft)" }} role="status">
                    <Sparkles size={14} className="mt-px shrink-0" />
                    <span>
                      Sugerido por la foto{aiFilled.category ? <> · categoría <b>{aiFilled.category}</b></> : null}{aiFilled.brand ? <> · marca <b>{aiFilled.brand}</b></> : null}. Revísalo antes de guardar.
                    </span>
                  </p>
                )}
                <Field label="Nombre"><input className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required placeholder={giroConfig(giro).productPlaceholder} enterKeyHint="next" /></Field>
              </>
            ) : (
              <Field label="Producto"><select className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={existingId} onChange={(e) => setExistingId(e.target.value)} required><option value="">Selecciona producto</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
            )}
            <Field label="Código de barras">
              <div className="flex gap-2">
                <input className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={form.barcode} onChange={(e) => setForm({ ...form, barcode: e.target.value })} inputMode="numeric" placeholder="Opcional" />
                <button type="button" onClick={() => setScanTarget("create")} aria-label="Escanear código con cámara" className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border text-[var(--brand-dark)]" style={{ borderColor: "var(--bd-1)", background: "var(--iris-soft)" }}><Camera size={17} /></button>
              </div>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Precio de venta"><input type="number" min="0.01" step="0.01" inputMode="decimal" className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} required placeholder="0.00" /></Field>
              <Field label={`Existencia (${unitLabel(form.unitOfMeasure)})`}><input type="number" min="0" step={isBulkUnit(form.unitOfMeasure) ? "0.001" : "1"} inputMode="decimal" className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={form.initialQty} onChange={(e) => setForm({ ...form, initialQty: e.target.value })} placeholder="0" /></Field>
            </div>
            {giroConfig(giro).unitOfMeasure && (
              <Field label="Unidad">
                <select className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={form.unitOfMeasure} onChange={(e) => setForm({ ...form, unitOfMeasure: e.target.value })}>
                  {UNITS.map((u) => <option key={u} value={u}>{unitLabel(u)}</option>)}
                </select>
              </Field>
            )}

            <button type="button" onClick={() => setShowMore((v) => !v)} className="flex min-h-11 w-full items-center justify-between rounded-xl border px-3.5 text-[13px] font-semibold text-[var(--tx-mut)]" style={{ borderColor: "var(--bd-1)" }} aria-expanded={showMore}>
              <span>{giroConfig(giro).useVariantMatrix ? "Tallas, colores y más detalles" : "Más detalles (categoría, SKU, costo…)"}</span>
              {showMore ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
            </button>
            {showMore && (
              <div className="space-y-3">
                {mode === "new" && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Field label="Categoría"><input className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} list="sug-category" placeholder={categories[0] || "Sin categoría"} /><datalist id="sug-category">{categories.map((c) => <option key={c} value={c} />)}</datalist></Field>
                    <Field label="Marca"><input className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={form.brand} onChange={(e) => setForm({ ...form, brand: e.target.value })} /></Field>
                  </div>
                )}
                <p className="rounded-xl px-3 py-2 text-[12px] text-[var(--tx-mut)]" style={{ background: "var(--surf-2)" }}>
                  Toca varias opciones para crear todas las variantes de una vez. Si eliges en dos atributos se combinan (3 tallas × 2 colores = 6).
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {giroConfig(giro).attrs.map((a) => {
                const picked = splitValues(form[a.key]).map((v) => v.toLowerCase());
                return (
                  // Grupo de botones: no va en <label> (un toque en el texto activaría el primer chip).
                  <div key={a.key} role="group" aria-label={a.label} className={a.suggest?.length ? "sm:col-span-2" : ""}>
                    <span className="mb-1.5 block text-[12px] font-semibold text-[var(--tx-mut)]">{a.label}{picked.length > 1 ? <span className="font-normal"> · {picked.length} elegidas</span> : null}</span>
                    {a.suggest?.length ? (
                      <div className="mb-2 flex flex-wrap gap-1.5">
                        {a.suggest.map((v) => {
                          const on = picked.includes(v.toLowerCase());
                          return (
                            <button
                              key={v}
                              type="button"
                              aria-pressed={on}
                              onClick={() => setForm((f) => ({ ...f, [a.key]: toggleValue(f[a.key], v) }))}
                              className="inline-flex min-h-10 items-center gap-1.5 rounded-full border px-3 text-[13px] font-semibold"
                              style={{ borderColor: on ? "var(--brand-primary)" : "var(--bd-1)", background: on ? "var(--iris-soft)" : "var(--surf-1)", color: on ? "var(--brand-dark)" : "var(--tx-mid)" }}
                            >
                              {a.swatch && <span className="h-3.5 w-3.5 rounded-full border" style={{ background: toneFor(v), borderColor: "var(--bd-2)" }} />}
                              {v}
                            </button>
                          );
                        })}
                      </div>
                    ) : null}
                    <input
                      aria-label={`${a.label}: otro valor`}
                      className={inputCls} style={{ borderColor: "var(--bd-1)" }}
                      value={form[a.key]}
                      onChange={(e) => setForm({ ...form, [a.key]: e.target.value })}
                      placeholder={a.suggest?.length ? "Otro valor (varios con coma)" : "Varios con coma: valor 1, valor 2"}
                    />
                  </div>
                );
              })}
            </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Field label="SKU"><input className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value })} placeholder="Automático" autoCapitalize="characters" /></Field>
                  <Field label="Costo"><input type="number" min="0" step="0.01" inputMode="decimal" className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={form.cost} onChange={(e) => setForm({ ...form, cost: e.target.value })} placeholder="0.00" /></Field>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {!giroConfig(giro).unitOfMeasure && (
                    <Field label="Unidad">
                      <select className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={form.unitOfMeasure} onChange={(e) => setForm({ ...form, unitOfMeasure: e.target.value })}>
                        {UNITS.map((u) => <option key={u} value={u}>{unitLabel(u)}</option>)}
                      </select>
                    </Field>
                  )}
                  {giroConfig(giro).unitOfMeasure ? (
                    <Field label="Piezas por caja"><input type="number" min="0" step="0.001" inputMode="decimal" className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={form.unitsPerPackage} onChange={(e) => setForm({ ...form, unitsPerPackage: e.target.value })} placeholder="100" /></Field>
                  ) : null}
                  <Field label="Ubicación"><input className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={form.binLocation} onChange={(e) => setForm({ ...form, binLocation: e.target.value })} placeholder="P3-A2" /></Field>
                </div>
              </div>
            )}
            <ModalActions saving={saving || uploadingPhoto} onCancel={() => setModal(null)} label="Guardar producto" icon={Plus} />
          </form>
        </Modal>
      )}

      {modal === "edit" && editSku && (
        <Modal title="Editar producto" onClose={() => setModal(null)}>
          <form onSubmit={saveEdit} className="space-y-3">
            <PhotoPicker value={editProdForm.imageUrl} onChange={(url) => setEditProdForm((f) => ({ ...f, imageUrl: url }))} onUploadingChange={setUploadingPhoto} />
            <Field label="Nombre"><input className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={editProdForm.name} onChange={(e) => setEditProdForm({ ...editProdForm, name: e.target.value })} required /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Categoría"><input className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={editProdForm.category} onChange={(e) => setEditProdForm({ ...editProdForm, category: e.target.value })} list="sug-category-edit" /><datalist id="sug-category-edit">{categories.map((c) => <option key={c} value={c} />)}</datalist></Field>
              <Field label="Marca"><input className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={editProdForm.brand} onChange={(e) => setEditProdForm({ ...editProdForm, brand: e.target.value })} /></Field>
            </div>
            <div className="rounded-xl border px-3 py-2 text-[12px] text-[var(--tx-mut)]" style={{ borderColor: "var(--bd-1)", background: "var(--surf-2)" }}>SKU <b className="font-mono">{editSku.sku}</b> · {variantLabelFor(giro, editSku)}</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="Precio"><input type="number" min="0" step="0.01" inputMode="decimal" className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={editForm.price} onChange={(e) => {
                // Un producto de plantilla (inhabilitado, $0) se habilita solo al
                // ponerle precio: es lo que el dueño quiere en el 99% de los casos.
                const v = e.target.value;
                const wasPending = editSku ? Number(editSku.price) <= 0 && !editSku.isActive : false;
                setEditForm({ ...editForm, price: v, isActive: wasPending && Number(v) > 0 ? true : editForm.isActive });
              }} required /></Field>
              <Field label="Costo"><input type="number" min="0" step="0.01" inputMode="decimal" className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={editForm.cost} onChange={(e) => setEditForm({ ...editForm, cost: e.target.value })} /></Field>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="Unidad de medida">
                <select className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={editForm.unitOfMeasure} onChange={(e) => setEditForm({ ...editForm, unitOfMeasure: e.target.value })}>
                  {UNITS.map((u) => <option key={u} value={u}>{unitLabel(u)}</option>)}
                </select>
              </Field>
              <Field label={`Existencia mínima (${unitLabel(editForm.unitOfMeasure)})`}>
                <input type="number" min="0" step={isBulkUnit(editForm.unitOfMeasure) ? "0.001" : "1"} inputMode="decimal" className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={editForm.minQty} onChange={(e) => setEditForm({ ...editForm, minQty: e.target.value })} />
              </Field>
            </div>
            <Field label="Código de barras">
              <div className="flex gap-2">
                <input className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={editForm.barcode} onChange={(e) => setEditForm({ ...editForm, barcode: e.target.value })} />
                <button type="button" onClick={() => setScanTarget("edit")} aria-label="Escanear código con cámara" className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border text-[var(--brand-dark)]" style={{ borderColor: "var(--bd-1)", background: "var(--iris-soft)" }}><Camera size={17} /></button>
              </div>
            </Field>
            <label className="flex min-h-[48px] items-center justify-between gap-3 rounded-xl border px-3.5 py-3" style={{ borderColor: "var(--bd-1)" }}>
              <span className="text-[13px] font-semibold text-[var(--tx-hi)]">SKU activo (habilitado para venta)</span>
              <input type="checkbox" checked={editForm.isActive} onChange={(e) => setEditForm({ ...editForm, isActive: e.target.checked })} className="h-5 w-5 accent-[var(--brand-primary)]" />
            </label>
            <ModalActions saving={saving} onCancel={() => setModal(null)} label="Guardar cambios" />
          </form>
        </Modal>
      )}
      {scanTarget && (
        <BarcodeScannerModal
          title="Escanear código del producto"
          onScan={(code) => {
            const target = scanTarget;
            setScanTarget(null);
            if (target === "lookup") handleLookup(code);
            else if (target === "create") setForm((f) => ({ ...f, barcode: code }));
            else setEditForm((f) => ({ ...f, barcode: code }));
          }}
          onClose={() => setScanTarget(null)}
        />
      )}

      {modal === "tiers" && tierSku && (
        <Modal title={`Precios de mayoreo · ${tierSku.sku}`} onClose={() => setModal(null)}>
          <div className="space-y-3">
            <div className="rounded-xl border px-3 py-2 text-[12px] text-[var(--tx-mut)]" style={{ borderColor: "var(--bd-1)", background: "var(--surf-2)" }}>
              Precio de lista <b className="text-[var(--tx-hi)]">{money(Number(tierSku.price))}</b> por {tierSku.unitOfMeasure || "PZA"}.
              A partir de la cantidad que definas, el POS cobra el precio del escalón — lo resuelve el servidor, el mostrador no calcula nada.
            </div>

            {tiersLoading ? (
              <div className="py-6 text-center text-[12px] text-[var(--tx-mut)]">Cargando…</div>
            ) : tiers.length === 0 ? (
              <div className="rounded-xl border border-dashed px-3 py-6 text-center text-[12px] text-[var(--tx-mut)]" style={{ borderColor: "var(--bd-1)" }}>
                Sin escalones. Este SKU siempre se cobra a precio de lista.
              </div>
            ) : (
              <div className="rounded-xl border divide-y" style={{ borderColor: "var(--bd-1)" }}>
                {tiers.map((t) => (
                  <div key={t.id} className="flex items-center justify-between gap-3 px-3 py-2">
                    <span className="text-[13px] text-[var(--tx-hi)]">
                      Desde <b className="tnum">{num(Number(t.minQty))}</b> {tierSku.unitOfMeasure || "PZA"}
                    </span>
                    <span className="flex items-center gap-3">
                      <span className="tnum text-[13px] font-semibold text-[var(--tx-hi)]">{money(Number(t.price))}</span>
                      <button type="button" onClick={() => delTier(t.id)} disabled={saving} aria-label="Quitar escalón" className="grid h-7 w-7 place-items-center rounded-lg border text-[var(--tx-mut)] hover:text-red-500 disabled:opacity-50" style={{ borderColor: "var(--bd-1)" }}><Trash2 size={13} /></button>
                    </span>
                  </div>
                ))}
              </div>
            )}

            <form onSubmit={addTier} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2 border-t pt-3" style={{ borderColor: "var(--bd-1)" }}>
              <Field label={`Desde (${tierSku.unitOfMeasure || "PZA"})`}>
                <input type="number" min="0.001" step="0.001" className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={tierForm.minQty} onChange={(e) => setTierForm({ ...tierForm, minQty: e.target.value })} placeholder="100" required />
              </Field>
              <Field label="Precio unitario">
                <input type="number" min="0" step="0.01" className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={tierForm.price} onChange={(e) => setTierForm({ ...tierForm, price: e.target.value })} placeholder="8.50" required />
              </Field>
              <button type="submit" disabled={saving} className="mb-3 grid h-11 w-11 place-items-center rounded-xl text-white disabled:opacity-50" style={{ background: "var(--brand-primary)" }} aria-label="Agregar escalón"><Plus size={16} /></button>
            </form>
          </div>
        </Modal>
      )}

      {modal === "transfer" && (
        <Modal title="Traspaso entre sucursales" onClose={() => setModal(null)}>
          <form onSubmit={saveTransfer} className="space-y-3">
            <Field label="SKU origen"><select className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={tForm.skuId} onChange={(e) => setTForm({ ...tForm, skuId: e.target.value })} required><option value="">Selecciona SKU</option>{stock.map((r) => <option key={r.id} value={r.skuId}>{r.sku.sku} / {r.sku.product.name} / disp {num(r.qty)}</option>)}</select></Field>
            <Field label="Sucursal destino"><select className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={tForm.toLocationId} onChange={(e) => setTForm({ ...tForm, toLocationId: e.target.value })} required><option value="">Selecciona destino</option>{locations.filter((l) => l.id !== activeLocationId).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></Field>
            <QtyField label="Cantidad" sku={stock.find((r) => r.skuId === tForm.skuId)?.sku} value={tForm.qty} onChange={(v) => setTForm({ ...tForm, qty: v })} />
            <ModalActions saving={saving} onCancel={() => setModal(null)} label="Registrar traspaso" icon={ArrowLeftRight} />
          </form>
        </Modal>
      )}

      {modal === "count" && (
        <Modal title="Conteo físico" onClose={() => setModal(null)}>
          <form onSubmit={saveCount} className="space-y-3">
            <Field label="SKU"><select className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={cForm.skuId} onChange={(e) => setCForm({ ...cForm, skuId: e.target.value })} required><option value="">Selecciona SKU</option>{allSkus.map((s) => <option key={s.id} value={s.id}>{s.sku} / {s.product.name}</option>)}</select></Field>
            <QtyField label="Conteo real" sku={allSkus.find((s) => s.id === cForm.skuId)} value={cForm.qty} onChange={(v) => setCForm({ ...cForm, qty: v })} />
            <ModalActions saving={saving} onCancel={() => setModal(null)} label="Aplicar conteo" icon={ClipboardCheck} />
          </form>
        </Modal>
      )}
      {modal === "import" && (
        <Modal title="Importar catálogo" onClose={() => { if (!importing) setModal(null); }}>
          <CatalogImport
            giro={giro}
            locationId={activeLocationId}
            locationName={locations.find((l) => l.id === activeLocationId)?.name || ""}
            onBusyChange={setImporting}
            onImported={load}
            onClose={() => setModal(null)}
          />
        </Modal>
      )}
      {toast && (
        <div role="status" aria-live="polite" className="fixed inset-x-4 bottom-4 z-[80] mx-auto flex max-w-md items-start gap-2 rounded-2xl px-4 py-3 text-[13px] font-semibold text-white shadow-2xl" style={{ background: toast.tone === "ok" ? "#15803d" : "#b91c1c", marginBottom: "env(safe-area-inset-bottom)" }} onClick={() => setToast(null)}>
          {toast.tone === "ok" ? <CheckCircle2 size={17} className="mt-px shrink-0" /> : <AlertTriangle size={17} className="mt-px shrink-0" />}
          <span>{toast.msg}</span>
        </div>
      )}
    </div>
  );
}

function Thumb({ src, giro, size }: { src?: string | null; giro: Giro; size: number }) {
  return (
    <span className="grid shrink-0 place-items-center overflow-hidden rounded-lg" style={{ width: size, height: size, background: "var(--surf-2)", color: "var(--tx-dim)" }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {src ? <img src={src} alt="" loading="lazy" className="h-full w-full object-cover" /> : createElement(giroIcon(giro), { size: Math.round(size * 0.42) })}
    </span>
  );
}

function Select({ value, onChange, label, options }: { value: string; onChange: (v: string) => void; label: string; options: Array<{ v: string; t: string }> }) {
  return (
    <label className="flex h-11 min-w-0 items-center gap-2 rounded-xl border bg-[var(--surf-1)] px-3 text-[13px] text-[var(--tx-mut)] sm:inline-flex" style={{ borderColor: "var(--bd-1)" }}>
      <span className="shrink-0 text-[var(--tx-dim)]">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} className="min-w-0 flex-1 appearance-none truncate bg-transparent pr-1 font-semibold text-[var(--tx-hi)] outline-none">{options.map((o) => <option key={o.v} value={o.v}>{o.t}</option>)}</select>
      <ChevronDown size={14} className="pointer-events-none text-[var(--tx-dim)]" />
    </label>
  );
}
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block"><span className="mb-1.5 block text-[12px] font-semibold text-[var(--tx-mut)]">{label}</span>{children}</label>;
}

/**
 * Captura de cantidad para conteo/traspaso.
 *
 * `value` SIEMPRE está en unidad base: el toggle "por caja" solo cambia cómo se
 * teclea (N cajas → N × unitsPerPackage unidades base). Así el body que viaja al
 * backend no depende del modo de captura y no hay doble conversión.
 *
 * También arregla que el conteo usaba step="1": un SKU en KG o MTS no se puede
 * contar en enteros.
 */
function QtyField({ label, sku, value, onChange }: {
  label: string;
  sku?: RetailSku | null;
  value: string;
  onChange: (v: string) => void;
}) {
  const [byPackage, setByPackage] = useState(false);
  const upp = Number(sku?.unitsPerPackage) || 0;
  const unit = sku?.unitOfMeasure || "PZA";
  const canPkg = canEnterByPackage(unit, upp);
  // Si cambian el SKU a uno sin caja, el modo "por caja" dejaría el input
  // mostrando cajas de un artículo que no las tiene.
  useEffect(() => { if (!canPkg) setByPackage(false); }, [canPkg]);
  const shown = byPackage && upp ? String(baseToPackages(Number(value) || 0, upp)) : value;
  return (
    <Field label={`${label} (${byPackage ? "cajas" : unit})`}>
      <div className="flex items-center gap-2">
        <input
          type="number" min="0" step={byPackage ? "1" : isBulkUnit(unit) ? "0.001" : "1"}
          className={inputCls} style={{ borderColor: "var(--bd-1)" }}
          value={shown}
          onChange={(e) => {
            const raw = e.target.value;
            if (raw === "") return onChange("");
            const n = Number(raw);
            if (!Number.isFinite(n)) return;
            onChange(String(byPackage && upp ? packagesToBase(n, upp) : n));
          }}
          onWheel={(e) => e.currentTarget.blur()}
          required
        />
        {canPkg && (
          <button
            type="button" onClick={() => setByPackage((b) => !b)}
            title={`1 caja = ${upp} ${unit}`}
            className={"shrink-0 rounded-lg border px-2 py-1.5 text-[11px] " + (byPackage ? "font-semibold" : "text-[var(--tx-mut)]")}
            style={{ borderColor: "var(--bd-1)", color: byPackage ? "var(--brand-primary)" : undefined }}
          >
            {byPackage ? `= ${round3(Number(value) || 0)} ${unit}` : "por caja"}
          </button>
        )}
      </div>
    </Field>
  );
}
// En celular es una hoja a pantalla completa: título fijo arriba y la barra de
// acciones (ModalActions) fija abajo, así "Guardar" siempre está a un toque. En
// escritorio sigue siendo una tarjeta centrada.
function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  // Sin esto, en iPhone el scroll se "escapa" a la página de atrás.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, []);
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto overscroll-contain bg-black/40 sm:p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="min-h-full w-full bg-[var(--surf-1)] sm:my-6 sm:min-h-0 sm:max-w-xl sm:rounded-[20px] sm:border sm:shadow-2xl" style={{ borderColor: "var(--bd-1)" }}>
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b bg-[var(--surf-1)] px-5 pb-3 sm:rounded-t-[20px]" style={{ borderColor: "var(--bd-1)", paddingTop: "max(0.75rem, env(safe-area-inset-top))" }}>
          <h2 className="truncate text-[17px] font-bold text-[var(--tx-hi)]">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Cerrar" className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-[var(--tx-mut)] hover:bg-[var(--surf-2)]"><X size={20} /></button>
        </div>
        <div className="px-5 pt-4 pb-5">{children}</div>
      </div>
    </div>
  );
}
function ModalActions({ saving, onCancel, label, icon: Icon }: { saving: boolean; onCancel: () => void; label: string; icon?: typeof Plus }) {
  return (
    <div className="sticky bottom-0 z-10 -mx-5 -mb-5 mt-4 flex gap-2 border-t bg-[var(--surf-1)] px-5 pt-3 sm:rounded-b-[20px]" style={{ borderColor: "var(--bd-1)", paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}>
      <button type="button" onClick={onCancel} className="h-12 flex-1 rounded-xl border text-[14px] font-semibold text-[var(--tx-mut)]" style={{ borderColor: "var(--bd-1)" }}>Cancelar</button>
      <button type="submit" disabled={saving} className="inline-flex h-12 flex-[2] items-center justify-center gap-2 rounded-xl text-[14px] font-bold text-white disabled:opacity-50" style={{ background: "var(--brand-primary)" }}>{Icon && <Icon size={16} />}{saving ? "Guardando…" : label}</button>
    </div>
  );
}
