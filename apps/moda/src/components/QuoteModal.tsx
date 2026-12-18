"use client";

import { useEffect, useMemo, useState } from "react";
import { FileText, MessageCircle, Printer, Save, Trash2, ArrowRight, X, Truck } from "lucide-react";
import { unitLabel } from "@/lib/giro";
import { buildReceipt, getPrinterConfig, printEscpos } from "@/lib/printer";
import { getTenant } from "@/lib/tenant";
import type { StoreInfo } from "@/lib/retail";

export interface QuoteCartItem {
  key: string;
  id: string;
  skuId?: string | null;
  sku: string;
  name: string;
  price: number;
  unitPrice: number;
  qty: number;
  unit?: string;
  color?: string;
  size?: string;
  priceTiers?: { minQty: number; price: number }[];
  listPrices?: Record<string, number>;
  unitsPerPackage?: number | null;
  tone?: string;
  imageUrl?: string | null;
  cat?: string;
}

export interface SavedQuote {
  id: string;
  folio: string;
  createdAt: string;
  validUntil: string;
  customerName: string;
  customerPhone: string;
  priceListId: string | null;
  priceListName: string;
  isDelivery: boolean;
  deliveryFee: number;
  deliveryAddress: string;
  notes: string;
  items: QuoteCartItem[];
  subtotal: number;
  total: number;
}

function quotesKey(): string {
  const { restaurantId, locationId } = getTenant();
  return `moda-quotes:${restaurantId || "default"}:${locationId || "default"}`;
}

export function loadSavedQuotes(): SavedQuote[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(quotesKey());
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function persistSavedQuotes(list: SavedQuote[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(quotesKey(), JSON.stringify(list.slice(0, 50)));
  } catch { /* ignore */ }
}

const mx = (n: number) =>
  new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" }).format(Number(n) || 0);

function makeQuoteFolio(): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  const rnd = String(Math.floor(1000 + Math.random() * 9000));
  return `COT-${ymd}-${rnd}`;
}

function plusDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString("es-MX", { day: "2-digit", month: "2-digit", year: "numeric" });
}

interface QuoteModalProps {
  items: QuoteCartItem[];
  priceListId: string | null;
  priceListName: string;
  storeInfo: StoreInfo | null;
  cashierName: string;
  onLoadQuoteToCart: (q: SavedQuote) => void;
  onClose: () => void;
}

export default function QuoteModal({
  items,
  priceListId,
  priceListName,
  storeInfo,
  cashierName,
  onLoadQuoteToCart,
  onClose,
}: QuoteModalProps) {
  const [tab, setTab] = useState<"new" | "saved">(items.length > 0 ? "new" : "saved");
  const [saved, setSaved] = useState<SavedQuote[]>([]);
  const [folio] = useState(makeQuoteFolio);
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [validDays, setValidDays] = useState(7);
  const [isDelivery, setIsDelivery] = useState(false);
  const [deliveryFee, setDeliveryFee] = useState(String(storeInfo?.deliveryFee || 0));
  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [notes, setNotes] = useState("");
  const [msg, setMsg] = useState("");

  useEffect(() => {
    setSaved(loadSavedQuotes());
  }, []);

  const subtotal = useMemo(
    () => Math.round(items.reduce((s, it) => s + it.unitPrice * it.qty, 0) * 100) / 100,
    [items],
  );
  const feeNum = isDelivery ? Math.max(0, Number(deliveryFee) || 0) : 0;
  const total = Math.round((subtotal + feeNum) * 100) / 100;
  const validUntil = plusDaysIso(validDays);

  const buildCurrentQuote = (): SavedQuote => ({
    id: `${folio}-${Date.now()}`,
    folio,
    createdAt: new Date().toISOString(),
    validUntil,
    customerName: customerName.trim(),
    customerPhone: customerPhone.trim(),
    priceListId,
    priceListName,
    isDelivery,
    deliveryFee: feeNum,
    deliveryAddress: deliveryAddress.trim(),
    notes: notes.trim(),
    items,
    subtotal,
    total,
  });

  const handleSave = () => {
    if (!items.length) return;
    const q = buildCurrentQuote();
    const next = [q, ...saved.filter((x) => x.folio !== q.folio)];
    persistSavedQuotes(next);
    setSaved(next);
    setMsg(`Cotización ${q.folio} guardada (no afecta inventario ni caja).`);
  };

  const handleDelete = (id: string) => {
    const next = saved.filter((x) => x.id !== id);
    persistSavedQuotes(next);
    setSaved(next);
  };

  const whatsappText = (q: SavedQuote) => {
    const biz = storeInfo?.businessName || getPrinterConfig().storeName || "MRTPV Retail";
    const branch = storeInfo?.branchName ? ` · ${storeInfo.branchName}` : "";
    const lines = [
      `*COTIZACIÓN ${q.folio}*`,
      `*${biz}${branch}*`,
      storeInfo?.address ? `Dirección: ${storeInfo.address}` : "",
      q.customerName ? `Cliente: ${q.customerName}` : "",
      `Lista: ${q.priceListName || "Catálogo"} · Vigencia: ${q.validUntil}`,
      "────────────────",
      ...q.items.map(
        (it) => `• ${it.qty} ${unitLabel(it.unit)} × ${it.name} (${mx(it.unitPrice)}) = ${mx(it.unitPrice * it.qty)}`,
      ),
      "────────────────",
      `Subtotal: ${mx(q.subtotal)}`,
      q.isDelivery && q.deliveryFee > 0 ? `Envío a domicilio: ${mx(q.deliveryFee)}` : "",
      q.isDelivery && q.deliveryAddress ? `Entrega en: ${q.deliveryAddress}` : "",
      `*TOTAL: ${mx(q.total)}* (IVA incluido)`,
      q.notes ? `Notas: ${q.notes}` : "",
      "_Cotización informativa. Precios sujetos a vigencia y existencias._",
    ].filter(Boolean);
    return lines.join("\n");
  };

  const handleWhatsApp = (q: SavedQuote) => {
    const cleanPhone = (q.customerPhone || "").replace(/\D/g, "");
    const target = cleanPhone.length === 10 ? `52${cleanPhone}` : cleanPhone;
    const url = target
      ? `https://wa.me/${target}?text=${encodeURIComponent(whatsappText(q))}`
      : `https://wa.me/?text=${encodeURIComponent(whatsappText(q))}`;
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const handlePrint = async (q: SavedQuote) => {
    const escpos = buildReceipt({
      folio: q.folio,
      items: q.items.map((it) => ({
        name: it.name,
        qty: it.qty,
        price: it.unitPrice,
        unit: it.unit,
        color: it.color,
        size: it.size,
      })),
      subtotal: q.subtotal,
      deliveryFee: q.isDelivery ? q.deliveryFee : 0,
      deliveryAddress: q.isDelivery ? q.deliveryAddress : "",
      customerName: q.customerName,
      customerPhone: q.customerPhone,
      total: q.total,
      cashier: cashierName,
      isQuote: true,
      quoteValidUntil: q.validUntil,
    });
    const res = await printEscpos(escpos);
    if (res.ok) {
      setMsg("Cotización enviada a la impresora térmica ✓");
    } else if (res.channel === "web") {
      window.print();
    } else {
      setMsg("Error de impresora: " + (res.error || "revisa la IP"));
    }
  };

  return (
    <div
      className="fixed inset-0 z-[75] flex items-end sm:items-center justify-center bg-black/55 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Cotizaciones"
      onClick={onClose}
    >
      <div
        className="flex max-h-[92dvh] w-full sm:max-w-xl flex-col rounded-t-3xl sm:rounded-2xl bg-[var(--card,#ffffff)] border border-[var(--line,#e2e8f0)] shadow-2xl overflow-hidden"
        style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom, 0px))" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3.5 border-b border-[var(--line,#e2e8f0)] shrink-0">
          <div className="flex items-center gap-2 font-bold text-[15px] text-[var(--ink-900,#0f172a)]">
            <FileText size={18} className="text-emerald-600" />
            <span>Cotizaciones</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar cotizaciones"
            className="grid h-11 w-11 place-items-center rounded-xl text-[var(--ink-500,#64748b)] hover:bg-black/5"
          >
            <X size={20} />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2 px-4 pt-3 shrink-0">
          <button
            type="button"
            onClick={() => setTab("new")}
            className={`h-11 rounded-xl text-[13px] font-semibold border transition-colors ${
              tab === "new"
                ? "border-emerald-500 bg-emerald-50 text-emerald-700"
                : "border-[var(--line,#e2e8f0)] text-[var(--ink-500,#64748b)]"
            }`}
          >
            Nueva cotización ({items.length})
          </button>
          <button
            type="button"
            onClick={() => setTab("saved")}
            className={`h-11 rounded-xl text-[13px] font-semibold border transition-colors ${
              tab === "saved"
                ? "border-emerald-500 bg-emerald-50 text-emerald-700"
                : "border-[var(--line,#e2e8f0)] text-[var(--ink-500,#64748b)]"
            }`}
          >
            Guardadas ({saved.length})
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {msg && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2 text-[12px] font-medium text-emerald-800">
              {msg}
            </div>
          )}

          {tab === "new" ? (
            items.length === 0 ? (
              <div className="py-10 text-center text-[13px] text-[var(--ink-500,#64748b)]">
                Agrega productos al carrito primero para generar una cotización sin afectar inventario.
              </div>
            ) : (
              <>
                <div className="rounded-xl bg-[var(--app,#f8fafc)] border border-[var(--line,#e2e8f0)] p-3 text-[12px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono font-bold text-[var(--ink-900,#0f172a)]">{folio}</span>
                    <span className="text-[var(--ink-500,#64748b)]">
                      Lista: <b className="text-[var(--ink-900,#0f172a)]">{priceListName || "Catálogo"}</b>
                    </span>
                  </div>
                  <div className="mt-1 text-[var(--ink-500,#64748b)]">
                    No descuenta inventario ni afecta caja. Vigencia hasta <b>{validUntil}</b>.
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-semibold text-[var(--ink-500,#64748b)]">Cliente (opcional)</span>
                    <input
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder="Nombre o constructora"
                      className="h-11 w-full rounded-xl border border-[var(--line,#e2e8f0)] bg-[var(--app,#f8fafc)] px-3 text-[13px] text-[var(--ink-900,#0f172a)] outline-none"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-semibold text-[var(--ink-500,#64748b)]">WhatsApp cliente</span>
                    <input
                      type="tel"
                      inputMode="tel"
                      value={customerPhone}
                      onChange={(e) => setCustomerPhone(e.target.value)}
                      placeholder="10 dígitos (ej. 5660606497)"
                      className="h-11 w-full rounded-xl border border-[var(--line,#e2e8f0)] bg-[var(--app,#f8fafc)] px-3 text-[13px] text-[var(--ink-900,#0f172a)] outline-none"
                    />
                  </label>
                </div>

                <div className="rounded-xl border border-[var(--line,#e2e8f0)] p-3 space-y-2.5">
                  <label className="flex items-center justify-between gap-3 cursor-pointer min-h-[36px]">
                    <span className="flex items-center gap-2 text-[13px] font-semibold text-[var(--ink-900,#0f172a)]">
                      <Truck size={16} className="text-emerald-600" />
                      Incluir entrega a domicilio
                    </span>
                    <input
                      type="checkbox"
                      checked={isDelivery}
                      onChange={(e) => setIsDelivery(e.target.checked)}
                      className="h-5 w-5 accent-emerald-600"
                    />
                  </label>
                  {isDelivery && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                      <label className="block">
                        <span className="mb-1 block text-[11px] font-semibold text-[var(--ink-500,#64748b)]">Costo de envío (MXN)</span>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          inputMode="decimal"
                          value={deliveryFee}
                          onChange={(e) => setDeliveryFee(e.target.value)}
                          className="h-11 w-full rounded-xl border border-[var(--line,#e2e8f0)] bg-[var(--app,#f8fafc)] px-3 text-[13px] text-[var(--ink-900,#0f172a)] outline-none"
                        />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-[11px] font-semibold text-[var(--ink-500,#64748b)]">Dirección de entrega</span>
                        <input
                          value={deliveryAddress}
                          onChange={(e) => setDeliveryAddress(e.target.value)}
                          placeholder="Calle, obra o referencia"
                          className="h-11 w-full rounded-xl border border-[var(--line,#e2e8f0)] bg-[var(--app,#f8fafc)] px-3 text-[13px] text-[var(--ink-900,#0f172a)] outline-none"
                        />
                      </label>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-[120px_1fr] gap-2.5">
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-semibold text-[var(--ink-500,#64748b)]">Vigencia (días)</span>
                    <input
                      type="number"
                      min="1"
                      max="90"
                      value={validDays}
                      onChange={(e) => setValidDays(Math.max(1, Number(e.target.value) || 7))}
                      className="h-11 w-full rounded-xl border border-[var(--line,#e2e8f0)] bg-[var(--app,#f8fafc)] px-3 text-[13px] text-[var(--ink-900,#0f172a)] outline-none"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-semibold text-[var(--ink-500,#64748b)]">Notas</span>
                    <input
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Condiciones de entrega, anticipo, etc."
                      className="h-11 w-full rounded-xl border border-[var(--line,#e2e8f0)] bg-[var(--app,#f8fafc)] px-3 text-[13px] text-[var(--ink-900,#0f172a)] outline-none"
                    />
                  </label>
                </div>

                <div className="rounded-xl border border-[var(--line,#e2e8f0)] divide-y divide-[var(--line,#e2e8f0)]">
                  {items.map((it) => (
                    <div key={it.key} className="flex items-center justify-between gap-2 px-3 py-2 text-[12px]">
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-[var(--ink-900,#0f172a)]">{it.name}</div>
                        <div className="font-mono text-[11px] text-[var(--ink-500,#64748b)]">
                          {it.qty} {unitLabel(it.unit)} × {mx(it.unitPrice)}
                        </div>
                      </div>
                      <div className="font-mono font-semibold text-[var(--ink-900,#0f172a)] shrink-0">
                        {mx(it.unitPrice * it.qty)}
                      </div>
                    </div>
                  ))}
                  <div className="flex items-center justify-between px-3 py-2.5 bg-[var(--app,#f8fafc)] text-[14px] font-bold text-[var(--ink-900,#0f172a)]">
                    <span>Total cotizado</span>
                    <span className="font-mono">{mx(total)}</span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                  <button
                    type="button"
                    onClick={handleSave}
                    className="flex h-11 items-center justify-center gap-2 rounded-xl border border-[var(--line,#e2e8f0)] px-3 text-[13px] font-semibold text-[var(--ink-900,#0f172a)] hover:bg-black/5"
                  >
                    <Save size={15} /> Guardar
                  </button>
                  <button
                    type="button"
                    onClick={() => handlePrint(buildCurrentQuote())}
                    className="flex h-11 items-center justify-center gap-2 rounded-xl border border-[var(--line,#e2e8f0)] px-3 text-[13px] font-semibold text-[var(--ink-900,#0f172a)] hover:bg-black/5"
                  >
                    <Printer size={15} /> Imprimir
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const q = buildCurrentQuote();
                      handleSave();
                      handleWhatsApp(q);
                    }}
                    className="flex h-11 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-3 text-[13px] font-bold text-white hover:bg-emerald-700"
                  >
                    <MessageCircle size={15} /> WhatsApp
                  </button>
                </div>
              </>
            )
          ) : saved.length === 0 ? (
            <div className="py-10 text-center text-[13px] text-[var(--ink-500,#64748b)]">
              Aún no hay cotizaciones guardadas en este dispositivo.
            </div>
          ) : (
            <div className="space-y-2.5">
              {saved.map((q) => (
                <div
                  key={q.id}
                  className="rounded-xl border border-[var(--line,#e2e8f0)] p-3 space-y-2 bg-[var(--card,#ffffff)]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-mono text-[13px] font-bold text-[var(--ink-900,#0f172a)]">{q.folio}</div>
                      <div className="text-[12px] text-[var(--ink-500,#64748b)]">
                        {q.customerName || "Cliente general"} · {q.items.length} partida(s) · Vence {q.validUntil}
                      </div>
                    </div>
                    <div className="font-mono text-[15px] font-bold text-emerald-700 shrink-0">{mx(q.total)}</div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        onLoadQuoteToCart(q);
                        onClose();
                      }}
                      className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-[12px] font-bold text-white hover:bg-emerald-700"
                    >
                      Pasar a venta <ArrowRight size={14} />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleWhatsApp(q)}
                      aria-label="Enviar por WhatsApp"
                      className="grid h-10 w-10 place-items-center rounded-xl border border-[var(--line,#e2e8f0)] text-emerald-600 hover:bg-emerald-50"
                    >
                      <MessageCircle size={16} />
                    </button>
                    <button
                      type="button"
                      onClick={() => handlePrint(q)}
                      aria-label="Imprimir cotización"
                      className="grid h-10 w-10 place-items-center rounded-xl border border-[var(--line,#e2e8f0)] text-[var(--ink-700,#334155)] hover:bg-black/5"
                    >
                      <Printer size={16} />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(q.id)}
                      aria-label="Eliminar cotización"
                      className="grid h-10 w-10 place-items-center rounded-xl border border-[var(--line,#e2e8f0)] text-red-500 hover:bg-red-50"
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
