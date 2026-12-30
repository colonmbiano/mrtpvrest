"use client";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import * as Retail from "@/lib/retail";
import * as Outbox from "@/lib/outbox";
import { isWaiting } from "@/lib/product-queue";
import { addLine, itemCount, linePrice, lineTotal, normalizeCart, qtyOf, round2 } from "@/lib/cart";
import { getDevice } from "@/lib/device";
import { giroConfig } from "@/lib/giro";
import { getTenant } from "@/lib/tenant";
import BarcodeScannerModal from "@/components/BarcodeScannerModal";
import QuoteModal from "@/components/QuoteModal";
import { PermProvider, isAdmin, useData, usePerm } from "./context";
import { CashScreen } from "./cash";
import { CatalogScreen } from "./catalog";
import { CheckoutScreen, SuccessScreen } from "./checkout";
import { CustomerPicker, CustomersScreen } from "./customers";
import { OutboxPanel } from "./outbox-panel";
import { kickDrawer, printSale } from "./print";
import { ProductSheet } from "./product-sheet";
import { ProductPanel, SaleScreen, SearchResults, TicketTabs } from "./sale";
import { SalesHistoryScreen } from "./sales-history";
import { SettingsScreen } from "./settings";
import { Header, Nav } from "./shell";
import { Confirm, Modal, SearchField, dialogOpen, hasMouse, newId } from "./ui";

// Ventas en curso, guardadas por sucursal: cambiar de tienda nunca mezcla carritos.
const storeKey = () => { const t = getTenant(); return `moda-pos-tickets:${t.restaurantId || "none"}:${t.locationId || "none"}`; };
const freshTicket = () => ({ id: newId(), cart: [], createdAt: Date.now() });
function loadTickets() {
  try {
    const o = JSON.parse(window.localStorage.getItem(storeKey()) || "null");
    const tickets = (o?.tickets || []).map((t) => ({ ...t, id: t.id || newId(), cart: normalizeCart(Array.isArray(t.cart) ? t.cart : []) }));
    if (tickets.length) return { tickets, activeId: tickets.some((t) => t.id === o.activeId) ? o.activeId : tickets[0].id };
  } catch { /* guardado dañado: se empieza limpio */ }
  const t = freshTicket();
  return { tickets: [t], activeId: t.id };
}

/** Huella corta y estable del contenido de un cobro. */
function hash(text) {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

export function App() {
  return <PermProvider><Pos /></PermProvider>;
}

function Pos() {
  const data = useData();
  const { products, pending, priceLists, session, online, giro, notify, refreshCatalog, rebuildCatalog, refreshOutbox, flushOutbox, reloadShift, setShift, alias, offlineProducts } = data;
  const { authorize } = usePerm();
  const [screen, setScreen] = useState("venta");
  const [query, setQuery] = useState("");
  const [{ tickets, activeId }, setState] = useState(loadTickets);
  const [selId, setSelId] = useState(null);
  const [sale, setSale] = useState(null);
  const [open, setOpen] = useState("");
  const [closing, setClosing] = useState(null);
  const [detail, setDetail] = useState(null);
  const [editor, setEditor] = useState(null);
  const [active, setActive] = useState(-1);
  // Autorización de descuento por ticket. Solo en memoria: vence en 15 minutos.
  const tokens = useRef({});
  const mainRef = useRef(null);

  useEffect(() => { try { window.localStorage.setItem(storeKey(), JSON.stringify({ tickets, activeId })); } catch { /* cuota llena */ } }, [tickets, activeId]);

  const defaultList = priceLists.find((l) => l.isDefault)?.id || null;
  // Precios del catálogo VIGENTE, no los de cuando se agregó: con un precio viejo
  // el servidor rechaza la venta.
  const view = useMemo(() => {
    const byId = new Map(products.map((p) => [p.id, p]));
    return tickets.map((t) => ({
      ...t,
      priceListId: t.priceListId === undefined || (t.priceListId && !priceLists.some((l) => l.id === t.priceListId)) ? defaultList : t.priceListId,
      // Un producto capturado aquí pudo unirse a otro al sincronizar, o descartarse.
      cart: t.cart.filter((l) => alias[l.skuId] !== null).map((raw) => {
        const l = alias[raw.skuId] ? { ...raw, skuId: alias[raw.skuId], id: byId.has(alias[raw.skuId]) ? alias[raw.skuId] : raw.id } : raw;
        const p = byId.get(l.id);
        const now = p && Retail.lineOf(p, l.color, l.size);
        return now && now.skuId === l.skuId ? { ...l, name: now.name, sku: now.sku, imageUrl: now.imageUrl, price: now.price, priceTiers: now.priceTiers, listPrices: now.listPrices } : l;
      }),
    }));
  }, [tickets, products, priceLists, defaultList, alias]);
  const ticket = view.find((t) => t.id === activeId) || view[0];

  const setTicket = (change) => setState((s) => ({ ...s, tickets: s.tickets.map((t) => (t.id === s.activeId ? { ...t, ...change(t) } : t)) }));
  const setCart = (fn) => setTicket((t) => ({ cart: fn(t.cart) }));
  const patch = (c, token) => { if ("discount" in c) tokens.current[activeId] = token; setTicket(() => c); };
  const go = useCallback((to) => { setScreen(to); setQuery(""); setSale(null); mainRef.current?.scrollTo?.(0, 0); }, []);

  const addTicket = () => {
    setState((s) => { const empty = s.tickets.find((t) => !t.cart.length); const t = empty || freshTicket(); return { tickets: empty ? s.tickets : [...s.tickets, t], activeId: t.id }; });
    go("venta");
  };
  const dropTicket = (id) => {
    delete tokens.current[id];
    setState((s) => { const rest = s.tickets.filter((t) => t.id !== id); const list = rest.length ? rest : [freshTicket()]; return { tickets: list, activeId: id === s.activeId ? list[0].id : s.activeId }; });
    setClosing(null);
  };

  const add = (line, p) => {
    if (!line?.skuId) { notify("Ese producto no se puede vender todavía: le falta precio o está inactivo.", "error"); return; }
    setCart((c) => addLine(c, line));
    setSelId(p?.id || line.id);
    if (screen === "catalogo") notify(`Agregado: ${line.name}`); // en la venta ya se ve en el carrito
  };
  const addAndSell = (line) => { add(line); setQuery(""); if (screen !== "venta") go("venta"); };
  // Ropa: primero talla y color. Lo demás: un toque agrega.
  const pick = (p) => { if (giroConfig(giro).useVariantMatrix && Object.keys(p.skuByVariant || {}).length > 1) { setQuery(""); setDetail(p); } else addAndSell(Retail.lineOf(p)); };

  /* ---------- Buscador y escáner ---------- */
  const deferred = useDeferredValue(query);
  const found = useMemo(() => (deferred.trim() ? Retail.searchProducts(products, deferred) : []), [products, deferred]);
  const results = found.slice(0, 8);
  // Alta de productos: solo encargados (el servidor lo exige), con o sin internet.
  const canEdit = isAdmin(session);
  const edit = (target) => {
    if (!online && !offlineProducts) { notify("Para dar de alta productos necesitas internet.", "warn"); return; }
    setQuery("");
    notify(null); // un aviso anterior taparía los campos
    setEditor({ sell: screen !== "catalogo", ...target });
  };
  const waiting = useMemo(() => (canEdit && deferred.trim() ? Retail.searchPending(pending, deferred).slice(0, 4) : []), [canEdit, pending, deferred]);
  const onSaved = async (row, action, queued) => {
    let list = rebuildCatalog();
    if (queued) { refreshOutbox(); if (online) flushOutbox(); }
    else if (list) refreshCatalog();
    else list = await refreshCatalog();
    if (action === "next") return;
    setEditor(null);
    const line = action === "sell" && Retail.lineOfSku(list || [], row.skuId);
    if (line) addAndSell(line);
    if (line && queued && !(row.qty > 0)) notify("Sin existencia capturada, esta venta quedará por revisar al volver el internet.", "warn");
    else if (!line) notify(`${queued ? "Guardado en esta caja" : "Guardado"}: ${row.name}`);
  };
  const showResults = query.trim() !== "" && screen !== "catalogo";
  const scan = (raw, camera = false) => {
    const code = String(raw || "").trim();
    if (!code) return;
    const line = Retail.findByCode(products, code);
    if (line) { addAndSell(line); return; }
    const list = Retail.searchProducts(products, code);
    if (list.length === 1) { pick(list[0]); return; }
    if (list.length > 1) return; // hay varios: que elija
    const half = canEdit ? Retail.searchPending(pending, code) : [];
    if (half.length === 1) { edit({ item: half[0] }); return; }
    if (half.length > 1) return; // están en la lista: que elija
    if (!camera && !/^\d{6,}$/.test(code)) { notify(`No hay productos con "${code}".`, "warn"); return; }
    if (canEdit) { edit({ barcode: code }); return; }
    setQuery("");
    notify(`El código ${code} no está registrado. Pide a un encargado que lo dé de alta.`, "warn");
  };
  const onSearchKey = (e) => {
    if (e.key === "Enter") { e.preventDefault(); if (active >= 0 && showResults && results[active]) pick(results[active]); else scan(e.target.value); setActive(-1); }
    else if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.min(results.length - 1, i + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(-1, i - 1)); }
    else if (e.key === "Escape") { e.stopPropagation(); setQuery(""); }
  };
  const focusSearch = () => document.querySelector("#pos-search input")?.focus();
  useEffect(() => { if (screen === "venta" && hasMouse() && !dialogOpen()) focusSearch(); }, [screen, activeId]);

  /* ---------- Cobro ---------- */
  // Llave de idempotencia: el mismo cobro reintentado manda la MISMA llave y el
  // servidor devuelve la venta que ya creó; cambiar algo del ticket la renueva.
  const approve = async ({ totals, payments, change, delivery }) => {
    const c = ticket.customer;
    if (!ticket.cart.length || !ticket.cart.every((l) => l.skuId && qtyOf(l) > 0)) { notify("Hay productos sin registrar o sin cantidad. Quítalos e inténtalo de nuevo.", "error"); return; }
    const lines = ticket.cart.map((l) => ({ skuId: l.skuId, quantity: qtyOf(l), unitPrice: linePrice(l, ticket.priceListId) }));
    const cash = payments.filter((p) => p.method === "CASH");
    const payload = {
      lines,
      payments: payments.length ? payments.map(({ method, reference, amount }) => ({ method, reference, amount })) : [{ method: "CASH", amount: 0 }],
      discount: totals.discount, tax: 0, priceListId: ticket.priceListId,
      isDelivery: delivery.on, deliveryFee: totals.deliveryFee || undefined, deliveryAddress: (delivery.on && delivery.address.trim()) || undefined,
      customerId: c?.id, customerName: c?.name || undefined, customerPhone: c?.phone || undefined,
      cashReceived: cash.length ? round2(cash.reduce((s, p) => s + p.amount + p.change, 0)) : undefined,
    };
    const clientSaleId = `moda-${ticket.id}-${hash(JSON.stringify([lines, totals, ticket.priceListId, delivery, c?.id, c?.name]))}`;
    const credit = round2(payments.filter((p) => p.method === "CREDIT").reduce((s, p) => s + p.amount, 0));

    const finish = (row) => {
      const balance = credit > 0 ? round2(Number(c.balance) + credit) : undefined;
      dropTicket(ticket.id);
      setScreen("success"); setSale({ row, change, balance });
      const d = getDevice();
      if (cash.length && d.drawer) kickDrawer().then((e) => e && notify(e, "error"));
      if (d.autoPrint) printSale(row, { ivaRate: data.settings.ivaRate, balance }).then((r) => !r.ok && notify(`No se imprimió: ${r.msg}`, "error"));
    };
    const keep = () => {
      const now = Date.now();
      const saved = Outbox.enqueue({
        clientSaleId, payload, total: totals.total, createdAt: now, cashier: session?.name,
        items: ticket.cart.map((l) => ({ name: l.name, qty: qtyOf(l), unit: l.unit, amount: round2(lineTotal(l, ticket.priceListId)) })),
      });
      refreshOutbox();
      rebuildCatalog(); // la existencia baja aquí aunque el servidor no lo sepa
      if (!saved) { notify("Este equipo no pudo guardar la venta: no tiene espacio. No entregues la mercancía hasta que vuelva el internet y cobres de nuevo.", "error"); return; }
      finish({
        folio: null, status: "COMPLETED", createdAt: new Date(now).toISOString(), createdByName: session?.name, ...totals, tax: 0,
        customerName: c?.name, customerPhone: c?.phone, payments: payload.payments, cashReceived: payload.cashReceived, cashChange: change,
        lines: ticket.cart.map((l) => ({ id: l.key, productName: l.name, quantity: qtyOf(l), unit: l.unit, unitPrice: linePrice(l, ticket.priceListId), subtotal: round2(lineTotal(l, ticket.priceListId)) })),
      });
    };
    const send = async (token) => {
      try {
        const r = await Retail.createSale({ ...payload, clientSaleId }, token);
        finish(r.sale);
        refreshCatalog();
      } catch (e) {
        const code = e?.data?.code;
        if (Outbox.isTransient(e)) {
          // El crédito no se guarda para después: sin servidor no hay límite que
          // valga. Reintentar es seguro: la llave es la misma.
          if (credit > 0) notify("No se pudo confirmar la venta a crédito. Revisa la conexión e inténtalo de nuevo.", "error");
          // Sesión vencida: el dinero ya se recibió; la venta espera al nuevo PIN.
          else keep();
        } else if (code === "PERMISSION_REQUIRED" && totals.discount > 0) authorize("apply_discount", (t) => { tokens.current[ticket.id] = t; send(t); });
        else {
          if (code === "SHIFT_REQUIRED") setShift(null);
          if (e?.status === 409 || e?.status === 400) refreshCatalog(); // precio o existencia cambiaron
          notify(`No se cobró: ${e?.message || "error del servidor"}`, "error");
        }
      }
    };
    // El servidor no puede cobrar un producto que todavía no conoce: primero se
    // manda ese; si no se pudo, la venta espera su turno en la fila.
    const ids = lines.map((l) => l.skuId);
    if (online && isWaiting(ids)) await flushOutbox();
    const waits = isWaiting(ids);
    if (online && !waits) await send(tokens.current[ticket.id]);
    else if (waits && credit > 0) notify("Este producto todavía no está registrado en el servidor. Para venderlo a crédito, primero sincronízalo.", "error");
    else keep(); // sin red ni se intenta: serían 15 segundos de espera con el cliente enfrente
  };

  /* ---------- Teclado ---------- */
  useEffect(() => {
    const h = (e) => {
      if (dialogOpen()) return;
      const f = { F1: addTicket, F2: focusSearch, F5: () => ticket.cart.length && go("checkout"), F7: () => go("ventas"), F8: () => go("caja") }[e.key];
      if (f) { e.preventDefault(); f(); return; }
      if (e.key === "Escape" && ["checkout", "success"].includes(screen)) { go("venta"); return; }
      // Un escáner escribe como teclado: si nada está enfocado, su código cae en el buscador.
      const tag = document.activeElement?.tagName;
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.key !== " " && !["INPUT", "SELECT", "TEXTAREA"].includes(tag)) focusSearch();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  });

  const sel = products.find((p) => p.id === selId) || null;
  const closingCart = view.find((t) => t.id === closing)?.cart || [];
  const placeholder = "Escanea o escribe código o nombre";
  return (
    <div className="h-full flex flex-col pos:flex-row bg-surf">
      <Nav screen={screen} go={go} />
      <div className="flex-1 min-w-0 min-h-0 flex flex-col">
      <Header onCamera={() => setOpen("camera")} onOutbox={() => { notify(null); setOpen("outbox"); }} search={
        <div id="pos-search" onKeyDown={onSearchKey}>
          <SearchField value={query} onChange={(v) => { setQuery(v); setActive(-1); }} placeholder={placeholder} icon="scan" className="!bg-card shadow-card" />
          {showResults && <SearchResults results={results} total={found.length} active={active} pending={waiting} query={query} onPending={(item) => edit({ item })} onCreate={canEdit ? () => edit(/^\d{6,}$/.test(query.trim()) ? { barcode: query.trim() } : { name: query.trim() }) : undefined} onPick={pick} onAll={() => setScreen("catalogo")} />}
        </div>} />
        <main ref={mainRef} className="flex-1 min-w-0 min-h-0 p-3 overflow-y-auto pos:overflow-hidden">
          {screen === "venta" && <SaleScreen ticket={ticket} patch={patch} setCart={setCart} sel={sel} go={go} onOpenQuote={() => setOpen("quote")} onPickCustomer={() => setOpen("customer")} onCreate={canEdit ? () => edit({ sell: false }) : undefined}
            tabs={<TicketTabs tickets={view} activeId={ticket.id} onAdd={addTicket} onSwitch={(id) => setState((s) => ({ ...s, activeId: id }))}
              onClose={(id) => (view.find((t) => t.id === id)?.cart.length ? setClosing(id) : dropTicket(id))} />} />}
          {screen === "checkout" && <CheckoutScreen key={ticket.id} ticket={ticket} patch={patch} go={go} onApprove={approve} onPickCustomer={() => setOpen("customer")} />}
          {screen === "success" && sale && <SuccessScreen sale={sale.row} change={sale.change} balance={sale.balance} newSale={() => go("venta")} />}
          {screen === "catalogo" && <CatalogScreen query={query} onAdd={(line) => add(line)} onCreate={canEdit ? (name) => edit(/^\d{6,}$/.test(name) ? { barcode: name } : { name }) : undefined} onPending={canEdit ? (item) => edit({ item }) : undefined} />}
          {screen === "ventas" && <SalesHistoryScreen />}
          {screen === "clientes" && <CustomersScreen />}
          {screen === "caja" && <CashScreen onOpenOutbox={() => setOpen("outbox")} />}
          {screen === "config" && <SettingsScreen />}
        </main>
      </div>

      {open === "camera" && <BarcodeScannerModal onScan={(c) => { setOpen(""); scan(c, true); }} onClose={() => setOpen("")} />}
      {open === "outbox" && <OutboxPanel onEdit={(item) => { setOpen(""); setEditor({ item }); }} onClose={() => { setOpen(""); reloadShift().catch(() => {}); }} />}
      {open === "customer" && <CustomerPicker current={ticket.customer} onClose={() => setOpen("")} onPick={(c) => { patch({ customer: c, ...(c.priceListId ? { priceListId: c.priceListId } : {}) }); setOpen(""); }} />}
      {open === "quote" && (
        <QuoteModal items={ticket.cart.map((l) => ({ ...l, qty: qtyOf(l) || 1, unitPrice: linePrice(l, ticket.priceListId) }))}
          discount={ticket.discount} customer={ticket.customer} priceListId={ticket.priceListId} priceListName={priceLists.find((l) => l.id === ticket.priceListId)?.name || "Catálogo"}
          storeInfo={data.storeInfo || null} cashierName={session?.name || "Cajero"} onClose={() => setOpen("")}
          onLoadQuoteToCart={(q) => {
            const t = {
              ...freshTicket(), priceListId: q.priceListId, cart: normalizeCart(q.items.map((l) => ({ ...l, key: newId() }))),
              ...(q.customerName ? { customer: { name: q.customerName, phone: q.customerPhone } } : {}),
              ...(q.isDelivery ? { delivery: { on: true, fee: String(q.deliveryFee), address: q.deliveryAddress } } : {}),
            };
            // Ventana aparte: cargar una cotización no borra la venta en curso.
            const load = (token) => { tokens.current[t.id] = token; setState((s) => ({ tickets: [...s.tickets.filter((x) => x.cart.length), { ...t, discount: q.discount || null }], activeId: t.id })); go("venta"); notify(`Cotización ${q.folio} cargada con los precios de hoy`); };
            if (q.discount) authorize("apply_discount", load); else load();
          }} />
      )}
      {detail && <Modal title="Elige la variante" onClose={() => setDetail(null)}><ProductPanel p={detail} onAdd={(line) => { setDetail(null); addAndSell(line); }} /></Modal>}
      {closing && <Confirm title="¿Descartar esta venta?" action="Descartar" onOk={() => dropTicket(closing)} onClose={() => setClosing(null)}>Tiene {itemCount(closingCart)} artículo(s) sin cobrar. No se puede recuperar.</Confirm>}
      {editor && <ProductSheet target={editor} categories={[...new Set(products.map((p) => p.cat).filter((c) => c && c !== "General"))]} onClose={() => setEditor(null)} onSaved={onSaved} />}
    </div>
  );
}
