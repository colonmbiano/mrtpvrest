"use client";
import { useEffect, useRef, useState } from "react";
import * as Retail from "@/lib/retail";
import * as Outbox from "@/lib/outbox";
import { getApiUrl, isAllowedApiHost, setApiUrl } from "@/lib/config";
import { DEFAULT_GIRO, giroConfig } from "@/lib/giro";
import { checkPin, rememberPin } from "@/lib/pin-cache";
import { getTenant } from "@/lib/tenant";
import { APP_VERSION } from "@/lib/version";
import { Icon } from "./icons";
import { Btn, Confirm, Fld, Note, Spinner, inputCls, useAction } from "./ui";

const STORE_HINT = { ROPA: "Boutique Aurora", FERRETERIA: "Ferretería El Tornillo", REFACCIONARIA: "Refaccionaria Del Valle", ABARROTES: "Abarrotes La Esquina" };

const Brand = () => (
  <div className="text-center mb-4"><div className="text-3xl font-bold tracking-tight text-ink-900">MRT<span className="text-brand-600">PV</span> Retail</div></div>
);
const Shell = ({ children, wide }) => (
  <div className="h-full overflow-y-auto bg-surf"><div className="min-h-full grid place-items-center p-4"><div className={"w-full " + (wide ? "max-w-[440px]" : "max-w-[380px]")}>{children}</div></div></div>
);
export const BootSplash = () => <div className="h-full grid place-items-center bg-surf"><div className="text-center text-ink-500"><Brand /><Spinner /><span className="sr-only" role="status">Abriendo la caja…</span></div></div>;

// `unsupported` (web y APK) e `idle` no pintan nada: ahí no hay actualizador de escritorio.
export const OTA_UI = {
  checking: ["Buscando actualización…", "bg-amber-500 animate-pulse"],
  downloading: ["Instalando actualización…", "bg-brand-500 animate-pulse"],
  uptodate: ["Estás en la última versión", "bg-emerald-600"],
  error: ["No se pudo buscar la actualización", "bg-ink-400"],
};
export function OtaStatus({ ota }) {
  const s = OTA_UI[ota?.status];
  return s ? <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-500"><span className={"w-2 h-2 rounded-full " + s[1]} />{s[0]}</span> : null;
}
const VersionBadge = ({ ota }) => <div className="mt-3 flex flex-col items-center gap-1 text-[12px] text-ink-500"><span className="tnum">Versión {APP_VERSION}</span><OtaStatus ota={ota} /></div>;

/** Teclado de PIN. También responde al teclado físico. */
function PinPad({ busy, error, setError, onSubmit }) {
  const [pin, setPin] = useState("");
  const send = async () => {
    if (busy) return;
    if (pin.length < 4) { setError("Ingresa tu PIN de 4 dígitos."); return; }
    setPin("");
    onSubmit(pin);
  };
  const press = (d) => { setError(""); setPin((p) => (d === "del" ? p.slice(0, -1) : (p + d).slice(0, 4))); };
  useEffect(() => {
    const h = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || ["INPUT", "SELECT", "TEXTAREA"].includes(e.target?.tagName)) return;
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === "Backspace") press("del");
      // Con un botón enfocado, Enter ya lo oprime: no enviar dos veces.
      else if (e.key === "Enter" && e.target?.tagName !== "BUTTON") send();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  });
  const k = "h-14 rounded-xl border border-line bg-surf hover:bg-card active:bg-brand-50 tnum text-xl text-ink-900 grid place-items-center focus-visible:ring-2 focus-visible:ring-brand-500 outline-none";
  return (
    <>
      <div className="flex justify-center gap-3 my-3" role="status" aria-label={`${pin.length} de 4 dígitos`}>
        {[0, 1, 2, 3].map((i) => <div key={i} className={"w-4 h-4 rounded-full border-2 " + (pin.length > i ? "bg-brand-600 border-brand-600" : "border-ink-400")} />)}
      </div>
      {error && <Note type="error" className="mb-3 text-center">{error}</Note>}
      <div className="grid grid-cols-3 gap-2">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => <button key={d} type="button" onClick={() => press(d)} className={k}>{d}</button>)}
        <button type="button" onClick={() => press("del")} aria-label="Borrar" className={k}><Icon n="arrow" s={20} /></button>
        <button type="button" onClick={() => press("0")} className={k}>0</button>
        <button type="button" onClick={send} disabled={busy} aria-label="Entrar" className="h-14 rounded-xl bg-brand-600 hover:bg-brand-800 text-white grid place-items-center disabled:opacity-60">{busy ? <Spinner /> : <Icon n="check" s={22} />}</button>
      </div>
    </>
  );
}

const pinError = (e) => (e?.status === 401 || e?.status === 400 ? "PIN incorrecto." : e?.status === 0 ? "Sin conexión no se puede entrar por primera vez. Revisa el internet."
  : e?.status === 429 ? "Demasiados intentos. Espera unos minutos." : e?.message || "No se pudo entrar.");

async function serverLogin(pin) {
  const emp = await Retail.loginPin(pin, getTenant().locationId || "");
  await rememberPin(emp.id, pin).catch(() => {}); // sin esto solo se pierde el desbloqueo sin red
  return emp;
}

export function LoginScreen({ ota, onLogin, onRelink }) {
  const { busy, error, setError, run } = useAction();
  const [relink, setRelink] = useState(false);
  const loc = Retail.getLinkedName();
  const hint = Retail.takeDefaultPinHint();
  const pending = Outbox.loadOutbox().length;
  return (
    <Shell>
      <Brand />
      <div className="bg-card border border-line rounded-2xl p-5">
        <h1 className="text-[16px] font-semibold text-ink-900 text-center">Ingresa tu PIN</h1>
        <div className="text-[13px] text-ink-500 text-center">{[loc.restaurant, loc.location].filter(Boolean).join(" · ") || "Acceso de empleado"}</div>
        {hint && <Note type="ok" className="mt-3 text-center">Tienda creada. Tu PIN inicial es <b className="tnum">{hint}</b>. Cámbialo en el panel del negocio.</Note>}
        <PinPad busy={busy} error={error} setError={setError} onSubmit={(pin) => run(async () => { try { onLogin(await serverLogin(pin)); } catch (e) { throw new Error(pinError(e)); } })} />
        <button type="button" onClick={() => setRelink(true)} className="w-full mt-2 min-h-[44px] text-[13px] text-ink-500 hover:text-ink-900">Cambiar de sucursal</button>
      </div>
      <VersionBadge ota={ota} />
      {relink && (pending
        ? <Confirm title="Hay ventas sin enviar" action="Entendido" tone="primary" onOk={() => setRelink(false)} onClose={() => setRelink(false)}>Esta caja guarda {pending} venta(s) que todavía no llegan al servidor. Entra con tu PIN, revísalas y después cambia de sucursal.</Confirm>
        : <Confirm title="¿Desligar esta caja?" action="Desligar" onOk={onRelink} onClose={() => setRelink(false)}>Para volver a usarla hará falta el correo y la contraseña del dueño.</Confirm>)}
    </Shell>
  );
}

/** Caja bloqueada. Tapa la pantalla sin desmontarla: las ventas en curso siguen
 *  ahí. El dueño de la sesión puede volver sin internet; otra persona, en línea. */
export function LockOverlay({ session, expired, online, onUnlock }) {
  const { busy, error, setError, run } = useAction();
  const box = useRef(null);
  useEffect(() => { box.current?.focus(); }, []);
  const submit = (pin) => run(async () => {
    // Con la sesión vencida el PIN local no basta: hace falta un token nuevo.
    const local = expired ? "unavailable" : await checkPin(session.id, pin);
    if (local === "ok") { onUnlock(null); return; }
    if (local === "wait") throw new Error("Demasiados intentos. Espera un momento.");
    if (local === "bad" && !online) throw new Error("PIN incorrecto. Sin internet solo puede entrar " + session.name + ".");
    try { onUnlock(await serverLogin(pin)); } catch (e) { throw new Error(e?.status === 0 && expired ? "La sesión venció y no hay internet para renovarla." : pinError(e)); }
  });
  return (
    <div ref={box} role="dialog" aria-modal="true" aria-label="Caja bloqueada" tabIndex={-1} className="fixed inset-0 z-[90] outline-none">
      <Shell>
        <div className="bg-card border border-line rounded-2xl p-5">
          <Icon n="lock" s={24} cls="mx-auto text-brand-600" />
          <h1 className="text-[16px] font-semibold text-ink-900 text-center mt-1">{expired ? "Tu sesión venció" : "Caja bloqueada"}</h1>
          <div className="text-[13px] text-ink-500 text-center">{session.name} · tus ventas en curso siguen aquí</div>
          <PinPad busy={busy} error={error} setError={setError} onSubmit={submit} />
        </div>
      </Shell>
    </div>
  );
}

/** Ligar la caja: el dueño entra una vez y elige sucursal. Después, solo PIN. */
export function SetupScreen({ ota, onLinked }) {
  const [step, setStep] = useState("login");
  const [v, setV] = useState({ email: "", password: "", store: "", owner: "", pin: "", giro: DEFAULT_GIRO });
  const [url, setUrl] = useState("");
  const [cfg, setCfg] = useState(false);
  const [places, setPlaces] = useState([]);
  const { busy, error, setError, run } = useAction();
  useEffect(() => { queueMicrotask(() => setUrl(getApiUrl())); }, []);
  const on = (k) => (e) => setV((x) => ({ ...x, [k]: e.target.value }));
  const go = (s) => { setError(""); setStep(s); };
  const applyUrl = () => {
    if (!url.trim()) return;
    let ok = false;
    try { ok = isAllowedApiHost(new URL(url.trim()).hostname); } catch { /* no es una dirección */ }
    if (!ok) throw new Error("Ese servidor no está permitido. Usa el de MRTPV o uno de tu red local.");
    setApiUrl(url.trim());
  };
  const login = () => run(async () => {
    if (!v.email.trim() || !v.password) throw new Error("Ingresa correo y contraseña.");
    applyUrl();
    let list;
    try { await Retail.adminLogin(v.email.trim(), v.password); list = await Retail.fetchWorkspaces(); }
    catch (e) { throw new Error(e?.status === 401 || e?.status === 400 ? "Correo o contraseña incorrectos." : e?.message); }
    if (!list.length) throw new Error("Tu usuario no tiene sucursales.");
    setPlaces(list); setStep("location");
  });
  const register = () => run(async () => {
    if (!v.store.trim() || !v.owner.trim() || !v.email.trim()) throw new Error("Completa todos los datos.");
    if (v.password.length < 8) throw new Error("La contraseña debe tener mínimo 8 caracteres.");
    // El PIN abre la caja con permisos de dueño: nada obvio.
    if (!/^\d{4}$/.test(v.pin) || /^(\d)\1{3}$/.test(v.pin) || ["1234", "4321", "1212", "0123"].includes(v.pin)) throw new Error("Elige un PIN de 4 dígitos que no sea obvio (nada de 1234 ni 0000).");
    applyUrl();
    try { await Retail.registerTenant({ restaurantName: v.store.trim(), ownerName: v.owner.trim(), email: v.email.trim(), password: v.password, pin: v.pin, giro: v.giro }); }
    catch (e) { throw new Error(e?.status === 409 ? "Ese correo o nombre de tienda ya existe." : e?.message); }
    onLinked();
  });
  const link = "text-brand-700 font-semibold min-h-[44px] px-2";
  return (
    <Shell wide>
      <Brand />
      <div className="bg-card border border-line rounded-2xl p-5">
        {step === "login" && <form onSubmit={(e) => { e.preventDefault(); login(); }} className="space-y-3">
          <div className="text-center"><h1 className="text-[16px] font-semibold text-ink-900">Configurar esta caja</h1><p className="text-[13px] text-ink-500">Entra con la cuenta del dueño o administrador</p></div>
          <Fld label="Correo"><input value={v.email} onChange={on("email")} type="email" autoCapitalize="none" autoComplete="username" className={inputCls} /></Fld>
          <Fld label="Contraseña"><input value={v.password} onChange={on("password")} type="password" autoComplete="current-password" className={inputCls} /></Fld>
          {cfg && <Fld label="Dirección del servidor"><input value={url} onChange={(e) => setUrl(e.target.value)} inputMode="url" autoCapitalize="none" className={inputCls} /></Fld>}
          {error && <Note type="error">{error}</Note>}
          <Btn tone="primary" type="submit" busy={busy} className="w-full">Continuar</Btn>
          <div className="text-center text-[14px] text-ink-500">¿Tienda nueva?<button type="button" onClick={() => go("register")} className={link}>Crear cuenta</button></div>
          {!cfg && <button type="button" onClick={() => setCfg(true)} className="w-full min-h-[44px] text-[13px] text-ink-500">Configurar conexión</button>}
        </form>}
        {step === "register" && <form onSubmit={(e) => { e.preventDefault(); register(); }} className="space-y-3">
          <div className="text-center"><h1 className="text-[16px] font-semibold text-ink-900">Crear tu tienda</h1><p className="text-[13px] text-ink-500">Hasta 6 meses gratis, sin tarjeta</p></div>
          {/* El giro nombra los atributos del catálogo: se elige antes de capturar. */}
          <div role="radiogroup" aria-label="¿Qué vendes?"><div className="text-[13px] font-medium text-ink-700 mb-1">¿Qué vendes?</div>
            <div className="grid grid-cols-2 gap-2">{Object.keys(STORE_HINT).map((g) => (
              <button key={g} type="button" role="radio" aria-checked={v.giro === g} onClick={() => setV({ ...v, giro: g })} className={"min-h-[48px] rounded-xl border text-[14px] font-medium " + (v.giro === g ? "border-brand-600 bg-brand-100 text-brand-700" : "border-line text-ink-700")}>{giroConfig(g).label}</button>))}</div></div>
          <Fld label="Nombre de la tienda"><input value={v.store} onChange={on("store")} placeholder={STORE_HINT[v.giro]} className={inputCls} /></Fld>
          <Fld label="Tu nombre"><input value={v.owner} onChange={on("owner")} autoComplete="name" className={inputCls} /></Fld>
          <Fld label="Correo"><input value={v.email} onChange={on("email")} type="email" autoCapitalize="none" className={inputCls} /></Fld>
          <Fld label="Contraseña" hint="Mínimo 8 caracteres"><input value={v.password} onChange={on("password")} type="password" autoComplete="new-password" className={inputCls} /></Fld>
          <Fld label="PIN de la caja" hint="4 dígitos: con él entras a cobrar"><input value={v.pin} onChange={(e) => setV({ ...v, pin: e.target.value.replace(/\D/g, "").slice(0, 4) })} type="password" inputMode="numeric" autoComplete="off" className={inputCls} /></Fld>
          {error && <Note type="error">{error}</Note>}
          <Btn tone="primary" type="submit" busy={busy} className="w-full">Crear cuenta</Btn>
          <button type="button" onClick={() => go("login")} className="w-full min-h-[44px] text-[13px] text-ink-500">Ya tengo cuenta</button>
        </form>}
        {step === "location" && <>
          <h1 className="text-[16px] font-semibold text-ink-900 text-center">Elige la sucursal</h1><p className="text-[13px] text-ink-500 text-center mb-3">Esta caja quedará ligada a ella</p>
          <div className="space-y-2 max-h-[50dvh] overflow-y-auto">{places.map((w) => (
            <button key={w.id} type="button" onClick={() => { Retail.linkLocation(w); onLinked(); }} className="w-full min-h-[60px] px-3 rounded-xl border border-line hover:border-brand-600 text-left">
              <span className="block text-[14px] font-semibold text-ink-900 truncate">{w.name}</span><span className="block text-[13px] text-ink-500 truncate">{w.restaurantName}{w.businessType !== "RETAIL" && " · no es tienda"}</span></button>))}</div>
          <button type="button" onClick={() => go("login")} className="w-full mt-2 min-h-[44px] text-[13px] text-ink-500">Volver</button>
        </>}
      </div>
      <VersionBadge ota={ota} />
    </Shell>
  );
}
