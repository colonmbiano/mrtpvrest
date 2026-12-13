"use client";

import { FormEvent, ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import {
  Search, Filter, ChevronDown, PackagePlus, Pencil, ArrowLeftRight, ClipboardCheck,
  AlertTriangle, Shirt, Wrench, Car, Boxes, DollarSign, RefreshCw, X, Plus, Layers, Trash2,
} from "lucide-react";
import api from "@/lib/admin-api";
import { readUniversal, storeUniversal, findUniversal, searchUniversal, type UniversalProduct, type UniversalSnapshot } from "@/lib/universal-catalog";
import { money, num } from "@/lib/admin-format";
import { StatCard, DataCard, StatusBadge } from "@/components/admin/atoms";
import AdminTopbar from "@/components/admin/AdminTopbar";
import {
  DEFAULT_GIRO, giroConfig, isGiro, UNITS,
  canEnterByPackage, packagesToBase, baseToPackages, isBulkUnit, round3,
  type Giro, type SkuAttrKey,
} from "@/lib/giro";
import { setGiro as cacheGiro } from "@/lib/tenant";

type Location = { id: string; name: string; isCentralWarehouse?: boolean };
type RetailSku = {
  id: string; sku: string; barcode?: string | null;
  size?: string | null; color?: string | null; material?: string | null; style?: string | null;
  price: number; cost: number; isActive: boolean;
  unitOfMeasure?: string | null; unitsPerPackage?: number | string | null;
  binLocation?: string | null; supplierRef?: string | null;
};
type RetailProduct = { id: string; name: string; brand?: string | null; category?: string | null; skus: RetailSku[] };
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
  price: "", cost: "",
  unitOfMeasure: "PZA", unitsPerPackage: "", binLocation: "", supplierRef: "",
};

export default function CatalogoPage() {
  const [activeLocationId, setActiveLocationId] = useState(() => (typeof window !== "undefined" ? localStorage.getItem("moda-admin-locationId") || "" : ""));
  const [giro, setGiroState] = useState<Giro>(DEFAULT_GIRO);
  useEffect(() => {
    const tenantId = localStorage.getItem("moda-admin-restaurantId");
    const cached = tenantId ? localStorage.getItem("moda-admin-giro:" + tenantId) : null;
    if (isGiro(cached)) setGiroState(cached);
  }, []);
  const [locations, setLocations] = useState<Location[]>([]);
  const [products, setProducts] = useState<RetailProduct[]>([]);
  const [stock, setStock] = useState<StockRow[]>([]);
  const [query, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [stockFilter, setStockFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [modal, setModal] = useState<null | "product" | "edit" | "transfer" | "count" | "tiers">(null);
  const [form, setForm] = useState({ ...emptyProduct });
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [universalBusy, setUniversalBusy] = useState(false);
  const [universal, setUniversal] = useState<{ barcode: string; content: string; stale: boolean } | null>(null);
  const [universalMessage, setUniversalMessage] = useState("");
  const [universalQuery, setUniversalQuery] = useState("");
  const [universalHits, setUniversalHits] = useState<UniversalProduct[]>([]);
  const [hitsOffline, setHitsOffline] = useState(false);
  const [hitsStale, setHitsStale] = useState(false);
  const [localInfo, setLocalInfo] = useState<{ count: number; loadedAt: string } | null>(null);
  useEffect(() => { readUniversal().then(snapshot => {
    if (snapshot) setLocalInfo({ count: snapshot.count, loadedAt: snapshot.loadedAt });
  }).catch(() => {}); }, []);
  const [existingId, setExistingId] = useState("");
  const [editSku, setEditSku] = useState<RetailSku | null>(null);
  const [editForm, setEditForm] = useState({ price: "", cost: "", barcode: "", isActive: true });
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
      if (isGiro(cat.data.giro)) { setGiroState(cat.data.giro); cacheGiro(cat.data.giro); const tenantId = localStorage.getItem("moda-admin-restaurantId"); if (tenantId) localStorage.setItem("moda-admin-giro:" + tenantId, cat.data.giro); }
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
      const okStock = stockFilter === "all" || st === stockFilter;
      return okQ && okCat && okStock;
    });
  }, [stock, query, categoryFilter, stockFilter]);

  const stats = useMemo(() => {
    const skuCount = products.reduce((n, p) => n + (p.skus?.length || 0), 0);
    const low = stock.filter((r) => stockStatus(Number(r.qty), Number(r.minQty)) !== "disponible").length;
    const value = stock.reduce((n, r) => n + Number(r.qty || 0) * Number(r.sku.price || 0), 0);
    return { skuCount, low, cats: categories.length, value };
  }, [products, stock, categories]);

  const allSkus = useMemo(() => products.flatMap((p) => p.skus.map((s) => ({ ...s, product: p }))), [products]);

  function applyUniversal(p: UniversalProduct, stale: boolean, offline = false) {
    const alias = p.barcode.length === 13 && p.barcode.startsWith("0") ? p.barcode.slice(1) : p.barcode;
    if (allSkus.some(s => s.barcode === p.barcode || s.barcode === alias || s.sku === p.barcode)) {
      setUniversalMessage("Este producto ya existe en tu negocio."); return;
    }
    setForm({ ...emptyProduct, barcode: p.barcode, sku: p.barcode, name: p.name, category: p.category, brand: p.brand, size: giro === "ABARROTES" ? p.content : "" });
    setUniversal({ barcode: p.barcode, content: p.content, stale });
    setUniversalHits([]);
    setUniversalMessage(offline ? "Encontrado en copia local. Para guardar el alta se requiere conexión al servidor." : "Producto encontrado. Verifica los datos y captura costo y precio.");
  }
  function canUseOffline(err: unknown) {
    const status = (err as { response?: { status?: number } })?.response?.status;
    return status === 0 || status === 503 || status === 502 || status === 504;
  }
  async function downloadUniversal() {
    if (universalBusy) return;
    setUniversalBusy(true); setUniversalMessage("");
    try {
      const { data } = await api.get<UniversalSnapshot>("/api/retail/v1/catalog/universal/snapshot");
      if (data.stale) throw new Error("El servidor sólo dispone de una copia anterior. Intenta actualizar más tarde.");
      await storeUniversal(data);
      setLocalInfo({ count: data.count, loadedAt: data.loadedAt });
      setUniversalMessage(`${data.count.toLocaleString("es-MX")} productos guardados en esta terminal.`);
    } catch (err) { setUniversalMessage(errMsg(err)); }
    finally { setUniversalBusy(false); }
  }
  async function lookupUniversal() {
    const scanned = form.barcode.trim();
    if (!scanned || universalBusy) return;
    setUniversalBusy(true); setUniversal(null); setUniversalMessage(""); setUniversalHits([]);
    try {
      if (typeof navigator !== "undefined" && !navigator.onLine) throw { response: { status: 0 } };
      const r = await api.get<{ status: string; stale?: boolean; product?: UniversalProduct }>(
        `/api/retail/v1/catalog/universal/${encodeURIComponent(scanned)}`);
      if (!r.data.product) { setUniversalMessage("No encontrado. Puedes capturarlo manualmente."); return; }
      applyUniversal(r.data.product, !!r.data.stale);
    } catch (err) {
      if (!canUseOffline(err)) { setUniversalMessage(errMsg(err)); return; }
      try {
        const snapshot = await readUniversal();
        const p = snapshot && findUniversal(snapshot, scanned);
        if (p) applyUniversal(p, true, true);
        else setUniversalMessage(snapshot ? "No encontrado en copia local; verifica cuando vuelva la conexión." : "Sin conexión y sin catálogo local.");
      } catch { setUniversalMessage("No se pudo leer la copia local."); }
    } finally { setUniversalBusy(false); }
  }
  async function lookupUniversalName() {
    const q = universalQuery.trim();
    if (q.length < 2 || universalBusy) return;
    setUniversalBusy(true); setUniversalHits([]); setUniversalMessage("");
    try {
      if (typeof navigator !== "undefined" && !navigator.onLine) throw { response: { status: 0 } };
      const { data } = await api.get<{ products: UniversalProduct[]; stale?: boolean }>("/api/retail/v1/catalog/universal/search?q=" + encodeURIComponent(q));
      setHitsOffline(false); setHitsStale(!!data.stale); setUniversalHits(data.products);
      setUniversalMessage(data.products.length ? "Selecciona un producto." : "Sin resultados.");
    } catch (err) {
      if (!canUseOffline(err)) { setUniversalMessage(errMsg(err)); return; }
      try {
        const snapshot = await readUniversal();
        const hits = snapshot ? searchUniversal(snapshot, q) : [];
        setHitsOffline(true); setHitsStale(true); setUniversalHits(hits);
        setUniversalMessage(snapshot ? "Resultados de copia local; el alta requiere conexión." : "Sin conexión y sin catálogo local.");
      } catch { setUniversalMessage("No se pudo leer la copia local."); }
    } finally { setUniversalBusy(false); }
  }

  async function createProductAndSku(e: FormEvent) {
    e.preventDefault();
    if (universalBusy) return;
    setSaving(true);
    try {
      if (mode === "new" && universal && form.barcode === universal.barcode) {
        if (!form.price.trim() || !form.cost.trim()) throw new Error("Captura el costo y el precio de venta");
        await api.post("/api/retail/v1/catalog/universal/import", {
          barcode: form.barcode, name: form.name, category: form.category, brand: form.brand,
          description: form.size || universal.content, size: form.size, color: form.color, style: form.style, material: form.material,
          unitsPerPackage: form.unitsPerPackage ? Number(form.unitsPerPackage) : undefined, binLocation: form.binLocation, supplierRef: form.supplierRef,
          price: Number(form.price), cost: Number(form.cost), locationId: activeLocationId || undefined,
        });
        setModal(null); setForm({ ...emptyProduct }); setUniversal(null); setUniversalMessage(""); await load(); return;
      }
      let productId = existingId;
      if (mode === "new") {
        const r = await api.post<RetailProduct>("/api/retail/v1/catalog/products", { name: form.name, category: form.category || undefined, brand: form.brand || undefined });
        productId = r.data.id;
      }
      if (!productId) throw new Error("Selecciona o crea un producto");
      await api.post("/api/retail/v1/catalog/skus", {
        productId, sku: form.sku,
        barcode: form.barcode || undefined,
        size: form.size || undefined,
        color: form.color || undefined,
        material: form.material || undefined,
        style: form.style || undefined,
        price: Number(form.price), cost: Number(form.cost || 0),
        unitOfMeasure: form.unitOfMeasure || undefined,
        // Number("") es 0 y el backend exige positivo ⇒ mandar undefined si viene vacío.
        unitsPerPackage: form.unitsPerPackage ? Number(form.unitsPerPackage) : undefined,
        binLocation: form.binLocation || undefined,
        supplierRef: form.supplierRef || undefined,
      });
      setModal(null); setForm({ ...emptyProduct }); setMode("new"); setExistingId(""); await load();
    } catch (err) { alert(errMsg(err)); } finally { setSaving(false); }
  }
  function openEdit(s: RetailSku) { setEditSku(s); setEditForm({ price: String(s.price ?? ""), cost: String(s.cost ?? ""), barcode: s.barcode || "", isActive: s.isActive }); setModal("edit"); }
  async function saveEdit(e: FormEvent) {
    e.preventDefault(); if (!editSku) return; setSaving(true);
    try { await api.put(`/api/retail/v1/catalog/skus/${editSku.id}`, { price: Number(editForm.price), cost: Number(editForm.cost || 0), barcode: editForm.barcode || null, isActive: editForm.isActive }); setModal(null); setEditSku(null); await load(); }
    catch (err) { alert(errMsg(err)); } finally { setSaving(false); }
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
    if (!Number.isFinite(minQty) || minQty <= 0) { alert("La cantidad mínima debe ser mayor a 0."); return; }
    if (!Number.isFinite(price) || price < 0) { alert("El precio no puede ser negativo."); return; }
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
    } catch (err) { alert(errMsg(err)); } finally { setSaving(false); }
  }
  async function delTier(id: string) {
    if (!tierSku) return;
    setSaving(true);
    try {
      await api.delete(`/api/retail/v1/catalog/price-tiers/${id}`);
      setTiers((t) => t.filter((x) => x.id !== id));
    } catch (err) { alert(errMsg(err)); } finally { setSaving(false); }
  }

  async function saveTransfer(e: FormEvent) {
    e.preventDefault(); setSaving(true);
    try { await api.post("/api/retail/v1/transfers", { fromLocationId: activeLocationId, items: [{ skuId: tForm.skuId, toLocationId: tForm.toLocationId, qty: Number(tForm.qty) }], notes: "Traspaso desde admin" }); setModal(null); setTForm({ skuId: "", toLocationId: "", qty: "1" }); await load(); }
    catch (err) { alert(errMsg(err)); } finally { setSaving(false); }
  }
  async function saveCount(e: FormEvent) {
    e.preventDefault(); setSaving(true);
    try { await api.post("/api/retail/v1/counts", { locationId: activeLocationId, clientCountId: `admin-count-${typeof window !== "undefined" ? Date.now() : 0}`, items: [{ skuId: cForm.skuId, countedQty: Number(cForm.qty) }], notes: "Conteo físico desde admin" }); setModal(null); setCForm({ skuId: "", qty: "" }); await load(); }
    catch (err) { alert(errMsg(err)); } finally { setSaving(false); }
  }

  const alerts = stock.filter((r) => stockStatus(Number(r.qty), Number(r.minQty)) !== "disponible").slice(0, 4);
  // Aquí vivía "Actualizaciones recientes": tres entradas fijas con productos de
  // ropa inventados ("Campera Puffer Beige · Hace 15 min") que se pintaban igual
  // en una ferretería y no cambiaban nunca. No hay feed de auditoría del catálogo
  // que alimentarlo, así que se quitó en vez de fingirlo.

  return (
    <div className="mx-auto w-full max-w-[1320px]">
      <AdminTopbar title="Catálogo & Stock" subtitle="Gestiona tu inventario de productos, categorías y niveles de stock." searchPlaceholder="Buscar productos, SKU, categoría…" />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <label className="flex h-10 min-w-[200px] flex-1 items-center gap-2 rounded-xl border bg-[var(--surf-1)] px-3 sm:max-w-xs" style={{ borderColor: "var(--bd-1)" }}>
          <Search size={16} className="text-[var(--tx-dim)]" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar productos…" className="min-w-0 flex-1 bg-transparent text-[13px] outline-none text-[var(--tx-hi)] placeholder:text-[var(--tx-dim)]" />
        </label>
        <span className="inline-flex h-10 items-center gap-2 rounded-xl border bg-[var(--surf-1)] px-3 text-[13px] font-semibold text-[var(--tx-mut)]" style={{ borderColor: "var(--bd-1)" }}><Filter size={15} /> Filtros</span>
        <Select value={categoryFilter} onChange={setCategoryFilter} label="Categoría" options={[{ v: "all", t: "Todas" }, ...categories.map((c) => ({ v: c, t: c }))]} />
        <Select value={stockFilter} onChange={setStockFilter} label="Estado de stock" options={[{ v: "all", t: "Todos" }, { v: "disponible", t: "Disponible" }, { v: "stock_bajo", t: "Stock bajo" }, { v: "sin_stock", t: "Sin stock" }]} />
        <button type="button" onClick={() => { setForm({ ...emptyProduct }); setUniversal(null); setUniversalMessage(""); setUniversalHits([]); setUniversalQuery(""); setMode("new"); setExistingId(""); setModal("product"); }} className="ml-auto inline-flex h-10 items-center gap-2 rounded-xl px-4 text-[13px] font-bold text-white" style={{ background: "var(--brand-primary)" }}><PackagePlus size={16} /> Nuevo producto</button>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {/* Los valores son reales (salen del catálogo y del stock); los "12.5% vs.
            mes anterior" y las curvitas eran constantes inventadas. Fuera hasta
            que exista comparativa histórica de verdad. */}
        <StatCard icon={giroIcon(giro)} tone="green" title="Productos activos" value={loading ? "—" : num(stats.skuCount)} />
        <StatCard icon={AlertTriangle} tone="orange" title="Stock bajo" value={loading ? "—" : num(stats.low)} trend={`${stats.low} por revisar`} trendTone="warn" />
        <StatCard icon={Boxes} tone="purple" title="Categorías" value={loading ? "—" : num(stats.cats)} />
        <StatCard icon={DollarSign} tone="blue" title="Valor inventario" value={loading ? "—" : money(stats.value)} />
      </div>

      <DataCard title="Inventario de productos" className="mt-4" action={<button type="button" onClick={load} disabled={loading} className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--tx-mut)] disabled:opacity-50"><RefreshCw size={13} className={loading ? "animate-spin" : ""} /> Actualizar</button>}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-left">
            <thead>
              <tr className="border-b text-[11px] font-semibold uppercase tracking-wide text-[var(--tx-dim)]" style={{ borderColor: "var(--bd-1)" }}>
                <th className="py-2.5 pr-3">Producto</th><th className="py-2.5 pr-3">SKU</th><th className="py-2.5 pr-3">Categoría</th><th className="py-2.5 pr-3">Precio</th><th className="py-2.5 pr-3">Stock</th><th className="py-2.5 pr-3">Estado</th><th className="py-2.5">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const st = stockStatus(Number(r.qty), Number(r.minQty));
                return (
                  <tr key={r.id} className="border-b text-[13px]" style={{ borderColor: "var(--bd-1)" }}>
                    <td className="py-3 pr-3">
                      <div className="flex items-center gap-2.5">
                        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg" style={{ background: "var(--surf-2)", color: "var(--tx-dim)" }}>{(() => { const I = giroIcon(giro); return <I size={16} />; })()}</span>
                        <span className="min-w-0"><span className="block truncate font-semibold text-[var(--tx-hi)]">{r.sku.product.name}</span><span className="block truncate text-[11px] text-[var(--tx-mut)]">{variantLabelFor(giro, r.sku)}</span></span>
                      </div>
                    </td>
                    <td className="py-3 pr-3 font-mono text-[12px] text-[var(--tx-mut)]">{r.sku.sku}</td>
                    <td className="py-3 pr-3 text-[var(--tx-mut)]">{r.sku.product.category || "—"}</td>
                    <td className="tnum py-3 pr-3 font-semibold text-[var(--tx-hi)]">{money(r.sku.price)}</td>
                    <td className="tnum py-3 pr-3 text-[var(--tx-hi)]">{num(r.qty)} uds.</td>
                    <td className="py-3 pr-3"><StatusBadge status={st} label={statusLabel[st]} /></td>
                    <td className="py-3">
                      <div className="flex items-center gap-1">
                        <button type="button" onClick={() => openEdit(r.sku)} aria-label="Editar SKU" className="grid h-8 w-8 place-items-center rounded-lg border text-[var(--tx-mut)] hover:bg-[var(--surf-2)]" style={{ borderColor: "var(--bd-1)" }}><Pencil size={14} /></button>
                        {/* Solo en giros con mayoreo: en ropa el botón sería ruido. */}
                        {giroConfig(giro).wholesale && (
                          <button type="button" onClick={() => openTiers(r.sku)} aria-label="Precios de mayoreo" title="Precios de mayoreo" className="grid h-8 w-8 place-items-center rounded-lg border text-[var(--tx-mut)] hover:bg-[var(--surf-2)]" style={{ borderColor: "var(--bd-1)" }}><Layers size={14} /></button>
                        )}
                        <button type="button" onClick={() => { setTForm({ skuId: r.skuId, toLocationId: locations.find((l) => l.id !== activeLocationId)?.id || "", qty: "1" }); setModal("transfer"); }} aria-label="Traspasar" className="grid h-8 w-8 place-items-center rounded-lg border text-[var(--tx-mut)] hover:bg-[var(--surf-2)]" style={{ borderColor: "var(--bd-1)" }}><ArrowLeftRight size={14} /></button>
                        <button type="button" onClick={() => { setCForm({ skuId: r.skuId, qty: String(r.qty) }); setModal("count"); }} aria-label="Conteo" className="grid h-8 w-8 place-items-center rounded-lg border text-[var(--tx-mut)] hover:bg-[var(--surf-2)]" style={{ borderColor: "var(--bd-1)" }}><ClipboardCheck size={14} /></button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!loading && rows.length === 0 && <tr><td colSpan={7} className="py-10 text-center text-[13px] text-[var(--tx-mut)]">Sin productos. Crea el primero con “Nuevo producto”.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="pt-2 text-[12px] text-[var(--tx-mut)]">Mostrando {num(rows.length)} de {num(stats.skuCount)} SKUs</div>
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
        <Modal title="Agregar producto / SKU" onClose={() => { if (!universalBusy) setModal(null); }}>
          <form onSubmit={createProductAndSku} className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setMode("new")} className="min-h-10 rounded-xl border text-[13px] font-semibold" style={{ borderColor: mode === "new" ? "var(--brand-primary)" : "var(--bd-1)", color: mode === "new" ? "var(--brand-dark)" : "var(--tx-mut)", background: mode === "new" ? "var(--iris-soft)" : "var(--surf-1)" }}>Producto nuevo</button>
              <button type="button" onClick={() => { setUniversal(null); setUniversalMessage(""); setMode("existing"); }} disabled={products.length === 0 || universalBusy} className="min-h-10 rounded-xl border text-[13px] font-semibold disabled:opacity-40" style={{ borderColor: mode === "existing" ? "var(--brand-primary)" : "var(--bd-1)", color: mode === "existing" ? "var(--brand-dark)" : "var(--tx-mut)", background: mode === "existing" ? "var(--iris-soft)" : "var(--surf-1)" }}>Producto existente</button>
            </div>
            {mode === "new" ? (
              <>
                <Field label="Producto"><input className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required placeholder={giroConfig(giro).productPlaceholder} /></Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Categoría"><input className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} placeholder="Camisas" /></Field>
                  <Field label="Marca"><input className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={form.brand} onChange={(e) => setForm({ ...form, brand: e.target.value })} /></Field>
                </div>
              </>
            ) : (
              <Field label="Producto existente"><select className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={existingId} onChange={(e) => setExistingId(e.target.value)} required><option value="">Selecciona producto</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}{p.category ? ` / ${p.category}` : ""} ({p.skus.length} SKU)</option>)}</select></Field>
            )}
            <div className="grid grid-cols-2 gap-3">
              <Field label="SKU"><input className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={form.sku} readOnly={!!universal} onChange={(e) => setForm({ ...form, sku: e.target.value })} required placeholder={giroConfig(giro).skuPlaceholder} /></Field>
              <Field label="Código de barras"><input className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={form.barcode} disabled={universalBusy} onChange={(e) => { setUniversal(null); setUniversalMessage(""); setForm({ ...form, barcode: e.target.value }); }} onKeyDown={e => { if (mode === "new" && giro === "ABARROTES" && e.key === "Enter") { e.preventDefault(); void lookupUniversal(); } }} /></Field>
            </div>
            {mode === "new" && giro === "ABARROTES" && <div className="rounded-xl border p-3 space-y-2" style={{ borderColor: "var(--bd-1)" }}>
              <button type="button" disabled={universalBusy || !form.barcode.trim() || saving} onClick={lookupUniversal} className="text-sm font-semibold disabled:opacity-50" style={{ color: "var(--brand-primary)" }}>
                {universalBusy ? "Consultando catálogo…" : "Buscar en catálogo universal de México"}
              </button>
              <div className="flex gap-2">
                <input aria-label="Buscar por nombre o marca" className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={universalQuery} maxLength={100} disabled={universalBusy} onChange={e => setUniversalQuery(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void lookupUniversalName(); } }} placeholder="Nombre, marca o presentación" />
                <button type="button" disabled={universalBusy || universalQuery.trim().length < 2} onClick={lookupUniversalName} className="text-sm font-semibold disabled:opacity-50">Buscar</button>
              </div>
              {universalHits.length > 0 && <div className="max-h-48 overflow-y-auto space-y-1">{universalHits.map(p => <button key={p.barcode} type="button" disabled={universalBusy} onClick={() => applyUniversal(p, hitsStale, hitsOffline)} className="block w-full rounded border p-2 text-left text-xs" style={{ borderColor: "var(--bd-1)" }}>{p.name} · {p.brand} · {p.content} · {p.barcode}</button>)}</div>}
              <button type="button" disabled={universalBusy || saving} onClick={downloadUniversal} className="text-xs font-semibold underline disabled:opacity-50">{localInfo ? "Actualizar copia offline" : "Descargar catálogo para consultas offline"}</button>
              {localInfo && <p className="text-xs">{localInfo.count.toLocaleString("es-MX")} referencias guardadas · {new Date(localInfo.loadedAt).toLocaleDateString("es-MX")}</p>}
              {universalMessage && <p role="status" className="text-xs">{universalMessage}</p>}
              {universal && <p className="text-xs">Presentación: {universal.content || "No disponible"}. {universal.stale ? "Copia anterior del catálogo. " : ""}Unidad de venta: pieza. El SKU se asigna al código de barras.</p>}
              <p className="text-xs text-[var(--tx-mut)]">Contiene información de <a href="https://world.openfoodfacts.org/" target="_blank" rel="noreferrer" className="underline">Open Food Facts</a>, bajo <a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noreferrer" className="underline">ODbL</a>. <a href="https://github.com/Minepacman/codigos-barras-mx" target="_blank" rel="noreferrer" className="underline">Catálogo original</a>.</p>
            </div>}
            {/* Atributos del giro: mismas 4 columnas de RetailSku, reetiquetadas.
                Ropa → Talla/Color/Material; ferretería → Medida/Rosca/Material/
                Presentación; refaccionaria → Posición/Lado/Línea/Marca. */}
            <div className="grid grid-cols-3 gap-3">
              {giroConfig(giro).attrs.map((a) => (
                <Field key={a.key} label={a.label}>
                  <input
                    className={inputCls} style={{ borderColor: "var(--bd-1)" }}
                    list={`sug-${a.key}`}
                    value={form[a.key]}
                    onChange={(e) => setForm({ ...form, [a.key]: e.target.value })}
                    placeholder={a.suggest?.[0] || ""}
                  />
                  {/* Sugerencias, no restricción: la columna es texto libre y un
                      inventario real siempre tiene medidas fuera del catálogo. */}
                  {a.suggest?.length ? (
                    <datalist id={`sug-${a.key}`}>{a.suggest.map((s) => <option key={s} value={s} />)}</datalist>
                  ) : null}
                </Field>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Precio"><input type="number" min="0" step="0.01" className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} required /></Field>
              <Field label="Costo"><input type="number" min="0" step="0.01" className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={form.cost} onChange={(e) => setForm({ ...form, cost: e.target.value })} /></Field>
            </div>
            {/* Inventario genérico (Fase 1). La unidad se muestra en todos los
                giros; el resto solo donde el giro lo declara. */}
            <div className="grid grid-cols-3 gap-3">
              <Field label="Unidad">
                <select className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={form.unitOfMeasure} disabled={!!universal} onChange={(e) => setForm({ ...form, unitOfMeasure: e.target.value })}>
                  {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                </select>
              </Field>
              {giroConfig(giro).unitOfMeasure ? (
                <Field label="Piezas por caja"><input type="number" min="0" step="0.001" className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={form.unitsPerPackage} onChange={(e) => setForm({ ...form, unitsPerPackage: e.target.value })} placeholder="100" /></Field>
              ) : null}
              <Field label="Ubicación"><input className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={form.binLocation} onChange={(e) => setForm({ ...form, binLocation: e.target.value })} placeholder="P3-A2" /></Field>
            </div>
            <ModalActions saving={saving} onCancel={() => setModal(null)} label="Crear SKU" icon={Plus} />
          </form>
        </Modal>
      )}

      {modal === "edit" && editSku && (
        <Modal title={`Editar ${editSku.sku}`} onClose={() => setModal(null)}>
          <form onSubmit={saveEdit} className="space-y-3">
            <div className="rounded-xl border px-3 py-2 text-[12px] text-[var(--tx-mut)]" style={{ borderColor: "var(--bd-1)", background: "var(--surf-2)" }}>{variantLabelFor(giro, editSku)}</div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Precio"><input type="number" min="0" step="0.01" className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={editForm.price} onChange={(e) => setEditForm({ ...editForm, price: e.target.value })} required /></Field>
              <Field label="Costo"><input type="number" min="0" step="0.01" className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={editForm.cost} onChange={(e) => setEditForm({ ...editForm, cost: e.target.value })} /></Field>
            </div>
            <Field label="Código de barras"><input className={inputCls} style={{ borderColor: "var(--bd-1)" }} value={editForm.barcode} onChange={(e) => setEditForm({ ...editForm, barcode: e.target.value })} /></Field>
            <label className="flex items-center justify-between gap-3 rounded-xl border px-3.5 py-3" style={{ borderColor: "var(--bd-1)" }}>
              <span className="text-[13px] font-semibold text-[var(--tx-hi)]">SKU activo</span>
              <input type="checkbox" checked={editForm.isActive} onChange={(e) => setEditForm({ ...editForm, isActive: e.target.checked })} className="h-5 w-5 accent-[var(--brand-primary)]" />
            </label>
            <ModalActions saving={saving} onCancel={() => setModal(null)} label="Guardar cambios" />
          </form>
        </Modal>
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
    </div>
  );
}

function Select({ value, onChange, label, options }: { value: string; onChange: (v: string) => void; label: string; options: Array<{ v: string; t: string }> }) {
  return (
    <label className="inline-flex h-10 items-center gap-2 rounded-xl border bg-[var(--surf-1)] px-3 text-[13px] text-[var(--tx-mut)]" style={{ borderColor: "var(--bd-1)" }}>
      <span className="text-[var(--tx-dim)]">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} className="bg-transparent font-semibold text-[var(--tx-hi)] outline-none">{options.map((o) => <option key={o.v} value={o.v}>{o.t}</option>)}</select>
      <ChevronDown size={13} className="text-[var(--tx-dim)]" />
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
function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-black/40 p-4">
      <div className="my-6 w-full max-w-xl rounded-[20px] border bg-[var(--surf-1)] p-5 shadow-2xl" style={{ borderColor: "var(--bd-1)" }}>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-[17px] font-bold text-[var(--tx-hi)]">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Cerrar" className="grid h-9 w-9 place-items-center rounded-lg text-[var(--tx-mut)] hover:bg-[var(--surf-2)]"><X size={18} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}
function ModalActions({ saving, onCancel, label, icon: Icon }: { saving: boolean; onCancel: () => void; label: string; icon?: typeof Plus }) {
  return (
    <div className="flex gap-2 pt-2">
      <button type="button" onClick={onCancel} className="flex-1 rounded-xl border py-2.5 text-[13px] font-semibold text-[var(--tx-mut)]" style={{ borderColor: "var(--bd-1)" }}>Cancelar</button>
      <button type="submit" disabled={saving} className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl py-2.5 text-[13px] font-bold text-white disabled:opacity-50" style={{ background: "var(--brand-primary)" }}>{Icon && <Icon size={15} />}{saving ? "Guardando…" : label}</button>
    </div>
  );
}
