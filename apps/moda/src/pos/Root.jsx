"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import * as Retail from "@/lib/retail";
import * as Outbox from "@/lib/outbox";
import * as Products from "@/lib/product-queue";
import { loadPhotos } from "@/lib/photo-store";
import { syncAll } from "@/lib/sync";
import { setNetListener } from "@/lib/api";
import { setApiUrl } from "@/lib/config";
import { getDevice } from "@/lib/device";
import { DEFAULT_GIRO } from "@/lib/giro";
import { getGiro, setTenant } from "@/lib/tenant";
import { getToken, initVault } from "@/lib/token-vault";
import { DataCtx, isAdmin } from "./context";
import { App } from "./App";
import { BootSplash, LockOverlay, LoginScreen, SetupScreen } from "./access";
import { Toast } from "./ui";

const EMPTY = { products: [], pending: [], priceLists: [], storeInfo: null, settings: Retail.DEFAULT_SETTINGS, alias: {}, offlineProducts: false, savedAt: null };
const SEEN = "moda-last-activity";
const lastSeen = () => { try { return Number(window.localStorage.getItem(SEEN)) || 0; } catch { return 0; } };
const markSeen = () => { try { window.localStorage.setItem(SEEN, String(Date.now())); } catch { /* cuota llena */ } };
const inTauri = () => Boolean(window.__TAURI__ || window.__TAURI_INTERNALS__);

export function Root() {
  const [ready, setReady] = useState(false);
  const [linked, setLinked] = useState(false);
  const [session, setSession] = useState(null);
  // null = abierta · "idle" = bloqueada · "expired" = el servidor ya no acepta el token
  const [locked, setLocked] = useState(null);
  const [online, setOnline] = useState(true);
  const [catalog, setCatalog] = useState(EMPTY);
  const [giro, setGiro] = useState(DEFAULT_GIRO);
  const [shift, setShift] = useState(undefined);
  const [outbox, setOutbox] = useState({ pending: 0, rejected: 0, products: 0, review: 0 });
  const [device, setDeviceState] = useState(getDevice);
  const [ota, setOta] = useState({ status: "idle" });
  const [toast, setToast] = useState(null);
  const notify = useCallback((msg, type = "ok") => setToast(msg ? { msg, type } : null), []);

  const apply = useCallback((c) => { setCatalog({ savedAt: null, ...c }); setGiro(getGiro()); }, []);
  const refreshCatalog = useCallback(async () => {
    try { const c = await Retail.fetchCatalog(); apply({ ...c, savedAt: Date.now() }); return c.products; }
    catch { return null; } // se queda el que ya había
  }, [apply]);
  // Lo recién capturado o vendido aquí, sin preguntarle al servidor.
  const rebuildCatalog = useCallback(() => {
    const c = Retail.localCatalog();
    if (c) apply(c);
    return c?.products || null;
  }, [apply]);
  const reloadShift = useCallback(async () => {
    const { shift: s } = await Retail.getActiveShift();
    setShift(s || null);
    return s?.id || null;
  }, []);
  const refreshOutbox = useCallback(() => {
    const ops = Products.loadOps();
    const review = ops.filter((o) => o.rejected).length;
    const next = { pending: Outbox.pendingCount(), rejected: Outbox.rejectedCount(), products: ops.length - review, review };
    // Objeto nuevo solo si cambió el conteo: si no, cada llamada re-renderiza la caja.
    setOutbox((p) => (Object.keys(next).every((k) => p[k] === next[k]) ? p : next));
  }, []);
  const canEdit = isAdmin(session);
  // Un solo envío a la vez; quien llega después espera al que ya va en camino.
  const flushing = useRef(null);
  const flushOutbox = useCallback(() => {
    flushing.current ??= (async () => {
      if (!Outbox.pendingCount() && !Products.loadOps().some((o) => !o.rejected)) { refreshOutbox(); return; }
      const bad = () => ({ sales: Outbox.rejectedCount(), products: Products.loadOps().filter((o) => o.rejected).length });
      const before = bad();
      const { sales, products, photosLost } = await syncAll({ canEdit });
      const after = bad();
      refreshOutbox();
      const sent = [products && (products === 1 ? "1 producto" : `${products} productos`), sales && (sales === 1 ? "1 venta" : `${sales} ventas`)].filter(Boolean).join(" y ");
      if (after.products > before.products) notify("Un producto capturado sin internet necesita que lo revises. Ábrelo arriba en “por revisar”.", "error");
      else if (after.sales > before.sales) notify("El servidor no aceptó una venta guardada. Ábrela arriba en “por revisar”.", "error");
      else if (photosLost.length) notify(`No se pudo subir la foto de ${photosLost.join(", ")}. Ponla de nuevo desde el panel.`, "warn");
      else if (sent) notify(`Se sincronizó: ${sent}`);
      rebuildCatalog();
      if (sales || products) await refreshCatalog(); // la existencia cambió en el servidor
    })().finally(() => { flushing.current = null; });
    return flushing.current;
  }, [canEdit, notify, rebuildCatalog, refreshCatalog, refreshOutbox]);

  /* ---------- Arranque ---------- */
  useEffect(() => { (async () => {
    // Traspaso desde el TPV (?api&restaurantId&locationId): hereda la sucursal.
    const sp = new URLSearchParams(window.location.search);
    const [api, restaurantId, locationId] = ["api", "restaurantId", "locationId"].map((k) => sp.get(k));
    if (api) setApiUrl(api);
    if (restaurantId || locationId) setTenant({ restaurantId: restaurantId || undefined, locationId: locationId || undefined });
    if (api || restaurantId || locationId) window.history.replaceState({}, "", window.location.pathname);
    await initVault();
    setLinked(Retail.isLinked());
    setGiro(getGiro());
    const s = Retail.getSession();
    if (s && getToken()) {
      // Primero lo guardado: la caja abre al instante, con o sin internet.
      await loadPhotos(Products.loadOps().map((o) => o.photoId).filter(Boolean)).catch(() => {});
      const c = await Retail.cachedCatalog().catch(() => null);
      if (c) apply(c);
      const minutes = (c?.settings || Retail.DEFAULT_SETTINGS).autoLockMinutes;
      if (minutes > 0 && Date.now() - lastSeen() > minutes * 60000) setLocked("idle");
      setSession(s);
    }
    setReady(true);
  })().catch(() => setReady(true)); }, [apply]);

  // Al salir hacia /admin se quita: el panel es siempre claro.
  useEffect(() => { const el = document.documentElement; el.setAttribute("data-theme", device.theme); return () => el.removeAttribute("data-theme"); }, [device.theme]);

  /* ---------- Conexión ---------- */
  useEffect(() => {
    setNetListener((s) => { if (s === "unauthorized") setLocked("expired"); else setOnline(s === "up"); });
    const down = () => setOnline(false);
    const maybe = () => { Retail.ping().catch(() => {}); };
    window.addEventListener("offline", down);
    window.addEventListener("online", maybe);
    return () => { setNetListener(null); window.removeEventListener("offline", down); window.removeEventListener("online", maybe); };
  }, []);
  useEffect(() => {
    if (online) return undefined;
    const t = setInterval(() => { Retail.ping().catch(() => {}); }, 15000);
    return () => clearInterval(t);
  }, [online]);
  // Al entrar, al desbloquear con sesión nueva y al volver la red.
  const usable = Boolean(session) && locked !== "expired";
  useEffect(() => {
    queueMicrotask(refreshOutbox);
    if (!usable || !online) return undefined;
    queueMicrotask(() => { refreshCatalog(); reloadShift().catch(() => {}); flushOutbox(); });
    const t = setInterval(flushOutbox, 30000);
    // Precios y existencia al día aunque nadie recargue la caja.
    const c = setInterval(() => { refreshCatalog(); reloadShift().catch(() => {}); }, 5 * 60000);
    return () => { clearInterval(t); clearInterval(c); };
  }, [usable, online, session?.id, refreshCatalog, refreshOutbox, reloadShift, flushOutbox]);

  /* ---------- Bloqueo por inactividad ---------- */
  const minutes = catalog.settings.autoLockMinutes;
  useEffect(() => {
    if (!session || locked) return undefined;
    markSeen();
    let last = Date.now();
    const touch = () => { if (Date.now() - last > 5000) { last = Date.now(); markSeen(); } };
    const check = () => { if (minutes > 0 && Date.now() - lastSeen() > minutes * 60000) setLocked("idle"); };
    const events = ["pointerdown", "keydown"];
    // Revisar ANTES de contar el toque: tras dormir la tablet, el primer toque no la abre.
    const onEvent = () => { check(); touch(); };
    events.forEach((e) => window.addEventListener(e, onEvent, true));
    document.addEventListener("visibilitychange", check);
    const t = setInterval(check, 10000);
    return () => { events.forEach((e) => window.removeEventListener(e, onEvent, true)); document.removeEventListener("visibilitychange", check); clearInterval(t); };
  }, [session, locked, minutes]);

  /* ---------- Actualizaciones ---------- */
  // Capgo: sin este aviso el plugin cree que el paquete está roto y regresa al anterior.
  useEffect(() => { (async () => {
    const { Capacitor } = await import("@capacitor/core");
    if (Capacitor.isNativePlatform()) await (await import("@capgo/capacitor-updater")).CapacitorUpdater.notifyAppReady();
  })().catch(() => {}); }, []);
  // Escritorio (Tauri): instalador firmado desde GitHub Releases.
  const checkOta = useCallback(async () => {
    if (!inTauri()) { setOta({ status: "unsupported" }); return; }
    setOta({ status: "checking" });
    try {
      const update = await (await import("@tauri-apps/plugin-updater")).check();
      if (!update) { setOta({ status: "uptodate" }); return; }
      setOta({ status: "downloading" });
      await update.downloadAndInstall();
      await (await import("@tauri-apps/plugin-process")).relaunch();
    } catch { setOta({ status: "error" }); }
  }, []);
  useEffect(() => { queueMicrotask(checkOta); }, [checkOta]);

  const enter = (emp) => { markSeen(); Outbox.retryForbidden(); Products.retryForbiddenOps(); setSession(emp); setLocked(null); setOnline(true); };
  const unlinkDevice = () => { Retail.unlink(); setSession(null); setLocked(null); setLinked(false); setCatalog(EMPTY); setShift(undefined); };

  let body;
  if (!ready) body = <BootSplash />;
  else if (!linked) body = <SetupScreen ota={ota} onLinked={() => setLinked(true)} />;
  else if (!session) body = <LoginScreen ota={ota} onLogin={enter} onRelink={unlinkDevice} />;
  else body = (
    <DataCtx.Provider value={{
      ...catalog, online, session, giro, shift, setShift, reloadShift, refreshCatalog, rebuildCatalog, notify,
      outbox: { ...outbox, pendingNow: Outbox.pendingCount }, refreshOutbox, flushOutbox,
      device, setDeviceState, ota, checkOta, lock: () => setLocked("idle"), unlinkDevice,
    }}>
      <div className="h-full" inert={Boolean(locked)}><App /></div>
      {locked && <LockOverlay session={session} expired={locked === "expired"} online={online} onUnlock={(emp) => (emp ? enter(emp) : (markSeen(), setLocked(null)))} />}
    </DataCtx.Provider>
  );
  return <div className="h-[100dvh]">{body}<Toast toast={toast} onClose={() => setToast(null)} /></div>;
}
