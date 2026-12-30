"use client";
import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "./icons";

export const mx = (n) => new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" }).format(Number(n) || 0);
export const num = (v) => Number(v || 0);
export const when = (d) => new Date(d).toLocaleString("es-MX", { dateStyle: "short", timeStyle: "short" });
/** Para listas: "Hoy 4:26 p.m." dice más que la fecha completa. */
export const whenShort = (d) => {
  const x = new Date(d);
  const t = x.toLocaleTimeString("es-MX", { hour: "numeric", minute: "2-digit" });
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 864e5);
  return days === 0 ? `Hoy ${t}` : days === 1 ? `Ayer ${t}` : `${x.toLocaleDateString("es-MX", { day: "numeric", month: "short", ...(days > 300 ? { year: "numeric" } : {}) })}, ${t}`;
};
export const newId = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
/** Solo dígitos y un punto. */
export const decimal = (v) => String(v).replace(",", ".").replace(/[^\d.]/g, "").replace(/(\..*)\./g, "$1");
/** Con teclado en pantalla, enfocar un campo tapa media tablet: solo con mouse. */
export const hasMouse = () => typeof window !== "undefined" && window.matchMedia("(pointer: fine)").matches;
export const dialogOpen = () => Boolean(document.querySelector('[role="dialog"]'));

export const swatch = { Beige:"#d8c4ab", Blanco:"#f1f1ee", "Verde Olivo":"#5a6b3e", Negro:"#23262a", Gris:"#9aa0a3", "Azul Claro":"#9db7d4", Camel:"#b08456", Perla:"#e8e3d8", Canela:"#9a5b33" };

const FOCUS = "focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-1 focus-visible:ring-offset-card";
export const inputCls = "w-full h-12 rounded-xl border border-line bg-field px-3 text-[15px] text-ink-900 placeholder:text-ink-400 outline-none transition-shadow focus:border-brand-500 focus:ring-2 focus:ring-brand-200";

/** Los selectores de foto y logo usan los colores del panel: aquí toman los de la caja. */
export const PICKER_VARS = { "--bd-1": "var(--line)", "--surf-2": "var(--field)", "--tx-dim": "var(--ink-400)", "--tx-mut": "var(--ink-500)", "--brand-dark": "rgb(var(--b700))", "--iris-soft": "rgb(var(--b100))", "--err": "light-dark(#b91c1c, #fca5a5)" };

export function Card({ className = "", children }) {
  return <div className={"bg-card border border-line rounded-2xl shadow-card " + className}>{children}</div>;
}

const TONES = {
  primary: "bg-brand-600 hover:bg-brand-800 text-white font-semibold shadow-card disabled:bg-line disabled:text-ink-500 disabled:shadow-none",
  ghost: "border border-line bg-card hover:bg-surf text-ink-700 font-medium disabled:opacity-50",
  soft: "bg-brand-100 hover:bg-brand-200 text-brand-700 font-semibold disabled:opacity-50",
  danger: "bg-red-700 hover:bg-red-800 text-white font-semibold disabled:opacity-50",
};
/** Botón de la caja: nunca mide menos de 48 px. `busy` lo bloquea y lo dice. */
export function Btn({ tone = "ghost", icon, busy = false, disabled = false, className = "", testid, children, ...rest }) {
  return (
    <button type="button" data-testid={testid} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}
      className={`inline-flex items-center justify-center gap-2 min-h-[48px] px-4 rounded-xl text-[14px] transition duration-100 active:scale-[.97] disabled:cursor-not-allowed disabled:active:scale-100 ${FOCUS} ${TONES[tone]} ${className}`}>
      {busy ? <Spinner /> : icon ? <Icon n={icon} s={18} /> : null}{children}
    </button>
  );
}
export function IconBtn({ icon, label, className = "", s = 19, ...rest }) {
  return (
    <button type="button" aria-label={label} title={label} {...rest}
      className={`w-12 h-12 shrink-0 grid place-items-center rounded-xl text-ink-500 transition duration-100 hover:bg-surf hover:text-ink-900 active:scale-90 active:bg-surf disabled:opacity-35 disabled:active:scale-100 ${FOCUS} ${className}`}>
      <Icon n={icon} s={s} />
    </button>
  );
}
export const Spinner = () => <span className="w-4 h-4 rounded-full border-2 border-current border-t-transparent animate-spin" aria-hidden="true" />;
export const Loading = ({ text = "Cargando…" }) => (
  <div role="status" className="a-fade"><span className="sr-only">{text}</span>
    {[72, 54, 63, 48, 58].map((w) => (
      <div key={w} aria-hidden="true" className="flex items-center gap-3 px-4 h-[60px] border-b border-line">
        <div className="skel w-10 h-10 !rounded-xl shrink-0" /><div className="flex-1 space-y-2"><div className="skel h-3" style={{ width: `${w}%` }} /><div className="skel h-2.5 w-1/3" /></div><div className="skel h-3.5 w-16" />
      </div>))}
  </div>
);
export const Avatar = ({ name, className = "" }) => (
  <span aria-hidden="true" className={`w-10 h-10 shrink-0 grid place-items-center rounded-xl font-display text-[14px] font-bold fam-${familyHash(name)} ${className}`}>
    {String(name || "?").trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase()}</span>
);
const DOT = { out: "bg-red-600", low: "bg-amber-500", ok: "bg-emerald-600" };
/** Existencia con semáforo: el punto se ve de reojo, el texto dice cuánto. */
export function Stock({ qty, unit, low, className = "" }) {
  const s = qty <= 0 ? "out" : low ? "low" : "ok";
  return (
    <span className={`inline-flex items-center gap-1.5 text-[12px] font-medium ${s === "out" ? "text-red-700" : s === "low" ? "text-amber-800" : "text-ink-500"} ${className}`}>
      <span className={"w-2 h-2 rounded-full shrink-0 " + DOT[s]} /><span className="tnum">{s === "out" ? "Agotado" : `${qty} ${unit}${low ? " · por agotarse" : ""}`}</span></span>
  );
}
/** Visor: el total en grande sobre oscuro, como la pantalla de una caja. */
export const Visor = ({ className = "", children }) => <div className={"rounded-xl bg-rail text-white border border-rail-line px-4 py-3 " + className}>{children}</div>;

export function Empty({ icon = "info", title, text, children }) {
  return (
    <div className="a-fade h-full flex flex-col items-center justify-center text-center px-6 py-8">
      <div className="w-16 h-16 rounded-2xl bg-brand-100 grid place-items-center text-brand-700 mb-3"><Icon n={icon} s={30} sw={1.7} /></div>
      <div className="font-display text-[18px] font-bold text-ink-900">{title}</div>
      {text && <p className="text-[14px] text-ink-500 mt-1 max-w-sm leading-snug">{text}</p>}
      {children && <div className="mt-4 flex flex-wrap gap-2 justify-center">{children}</div>}
    </div>
  );
}

const NOTE_ICON = { ok: "check", warn: "alert", error: "alert" };
const NOTE = {
  info: "bg-field border-line text-ink-700",
  ok: "bg-emerald-50 border-emerald-600/30 text-emerald-700",
  warn: "bg-amber-50 border-amber-500/40 text-amber-800",
  error: "bg-red-50 border-red-500/40 text-red-700",
};
export function Note({ type = "info", className = "", children }) {
  return <div role={type === "error" ? "alert" : undefined} className={`rounded-xl border px-3 py-2.5 text-[13px] leading-snug flex gap-2 ${NOTE[type]} ${className}`}>{NOTE_ICON[type] && <Icon n={NOTE_ICON[type]} s={16} cls="shrink-0 mt-px" />}<div className="min-w-0 flex-1">{children}</div></div>;
}

// Sin foto, el producto se reconoce por su familia: dibujo y color fijos.
const FAMILIES = [
  [/electric|ilumin|foco|cable/, "bolt", 1], [/plomer|agua|tuber|bañ|ban|riego/, "drop", 2], [/pintur|barniz|imperme/, "roller", 5], [/constru|cement|acero|material/, "bricks", 7],
  [/tornill|fijac|clav|taqu|herraje/, "nut", 0], [/cerraj|candad|llave|chapa/, "key", 1], [/segurid|protecc/, "shield", 6], [/jardin|agric|vivero/, "leaf", 6],
  [/ropa|camis|pantal|vestid|playera|blusa|calzad|zapat/, "shirt", 4], [/auto|refacc|motor|freno|llanta|aceite/, "car", 2], [/abarr|bebid|lact|botana|limpie|dulce/, "basket", 6],
];
const fold = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
export const familyHash = (t) => [...fold(t)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 8;
export function family(cat) {
  const c = fold(cat);
  if (/herramienta/.test(c)) return /electric|poder|inalam/.test(c) ? { icon: "plug", tone: 4 } : { icon: "hammer", tone: 3 };
  const f = FAMILIES.find(([re]) => re.test(c));
  return f ? { icon: f[1], tone: f[2] } : { icon: "box", tone: c && c !== "general" ? familyHash(c) : 0 };
}
export function Thumb({ p, size = 44 }) {
  const f = family(p.cat);
  return (
    <div style={{ width: size, height: size }}
      className={"rounded-xl overflow-hidden grid place-items-center shrink-0 " + (p.imageUrl ? "bg-white border border-line p-0.5" : "fam-" + f.tone)}>
      {p.imageUrl
        ? <img src={p.imageUrl} alt="" className="w-full h-full object-contain" loading="lazy" />
        : <Icon n={f.icon} s={Math.round(size * 0.5)} sw={1.8} />}
    </div>
  );
}

export function ScreenHead({ title, right }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 mb-3 shrink-0">
      <h1 className="font-display text-[22px] leading-7 font-bold text-ink-900">{title}</h1>
      {right && <div className="flex items-center gap-2 flex-wrap w-full sm:w-auto">{right}</div>}
    </div>
  );
}

/** Ventana accesible: foco adentro, Escape cierra, el contenido se desplaza y
 *  las acciones (`footer`) quedan siempre a la vista aunque la tablet sea baja.
 *  `bar` es para capturar con teclado en pantalla: en tablet la ventana se pega
 *  arriba, las acciones suben al encabezado y tocar afuera no borra lo escrito. */
export function Modal({ title, status, onClose, children, footer, wide = false, bar = false }) {
  const id = useId();
  const box = useRef(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useEffect(() => {
    const el = box.current;
    const before = document.activeElement;
    if (!el.contains(before)) (el.querySelector("[autofocus],[data-autofocus]") || el).focus();
    const onKey = (e) => {
      // Con dos ventanas abiertas solo responde la de arriba.
      const all = document.querySelectorAll('[role="dialog"]');
      if (all[all.length - 1] !== el) return;
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close.current?.(); return; }
      if (e.key !== "Tab") return;
      const items = [...el.querySelectorAll("button,input,select,textarea,a[href]")].filter((x) => !x.disabled && x.offsetParent);
      if (!items.length) return;
      const edge = e.shiftKey ? items[0] : items[items.length - 1];
      if (document.activeElement === edge || !el.contains(document.activeElement)) {
        e.preventDefault();
        (e.shiftKey ? items[items.length - 1] : items[0]).focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => { window.removeEventListener("keydown", onKey, true); before?.focus?.(); };
  }, []);
  return (
    <div className={`fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#0b1220]/60 a-fade sm:p-3 ${bar ? "pos:items-start pos:py-2" : ""}`} onMouseDown={(e) => { if (!bar && e.target === e.currentTarget) onClose?.(); }}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1}
        className={`relative w-full ${wide ? "sm:max-w-3xl" : "sm:max-w-lg"} max-h-[96dvh] flex flex-col text-left bg-card rounded-t-3xl sm:rounded-2xl border border-line shadow-pop outline-none a-sheet`}>
        <div className="flex items-center justify-between gap-2 pl-5 pr-2 py-1.5 border-b border-line shrink-0">
          <h2 id={id} className="font-display text-[18px] font-bold text-ink-900 truncate">{title}</h2>
          {status}
          <span className="flex-1" />
          {bar && <div className="hidden pos:flex gap-2 shrink-0">{footer}</div>}
          {onClose && <IconBtn icon="x" label="Cerrar" onClick={onClose} />}
        </div>
        <div className={"overflow-y-auto min-h-0 " + (bar ? "px-5 py-4 pos:py-3" : "p-5")}>{children}</div>
        {footer && <div className={(bar ? "pos:hidden " : "") + "flex gap-2 px-5 py-3 border-t border-line shrink-0"} style={{ paddingBottom: "max(.75rem, env(safe-area-inset-bottom, 0px))" }}>{footer}</div>}
      </div>
    </div>
  );
}

export function Confirm({ title, children, action, tone = "danger", busy, onOk, onClose }) {
  return (
    <Modal title={title} onClose={onClose} footer={<>
      <Btn className="flex-1" onClick={onClose}>Cancelar</Btn>
      <Btn tone={tone} className="flex-1" busy={busy} onClick={onOk}>{action}</Btn>
    </>}>
      <div className="text-[14px] text-ink-700 leading-relaxed">{children}</div>
    </Modal>
  );
}

/** Aviso flotante. Un error no lleva palomita, dura más y se puede cerrar. */
export function Toast({ toast, onClose }) {
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => close.current(), toast.type === "ok" ? 3500 : 9000);
    return () => clearTimeout(t);
  }, [toast]);
  const bad = toast && toast.type !== "ok";
  return (
    <div className="fixed inset-x-3 top-[72px] z-[80] flex justify-center pointer-events-none">
      <div role={bad ? "alert" : "status"} aria-live={bad ? "assertive" : "polite"}>
        {toast && (
          <div className="pointer-events-auto flex items-center gap-2.5 a-rise pl-4 pr-1 min-h-[48px] max-w-xl rounded-xl bg-rail border border-rail-line text-white shadow-pop text-[14px]">
            <Icon n={bad ? "alert" : "check"} s={18} c={toast.type === "error" ? "#fca5a5" : bad ? "#fcd34d" : "#86efac"} cls="shrink-0" />
            <span className="py-2">{toast.msg}</span>
            <button type="button" onClick={onClose} aria-label="Cerrar aviso" className="w-11 h-11 grid place-items-center shrink-0 rounded-lg hover:bg-white/10"><Icon n="x" s={16} /></button>
          </div>
        )}
      </div>
    </div>
  );
}

/** Etiqueta + campo. Envolver el control hace que tocar el texto lo enfoque. */
export function Fld({ label, hint, children, className = "" }) {
  return (
    <label className={"block " + className}>
      <span className="block text-[13px] font-medium text-ink-700 mb-1">{label}</span>
      {children}
      {hint && <span className="block text-[12px] text-ink-500 mt-1">{hint}</span>}
    </label>
  );
}
export function Toggle({ on, set, label, disabled }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => set(!on)}
      className={`w-14 h-12 shrink-0 grid place-items-center rounded-xl disabled:opacity-50 ${FOCUS}`}>
      <span className={"w-12 h-7 rounded-full relative transition-colors " + (on ? "bg-brand-600" : "bg-ink-400")}>
        <span className={"absolute top-1 w-5 h-5 rounded-full bg-white shadow transition-all " + (on ? "left-6" : "left-1")} />
      </span>
    </button>
  );
}
export function SetRow({ label, sub, children }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2 border-t border-line first:border-0">
      <div className="min-w-0"><div className="text-[14px] font-medium text-ink-900">{label}</div>{sub && <div className="text-[12px] text-ink-500">{sub}</div>}</div>
      {children}
    </div>
  );
}
export function TotRow({ k, v, strong }) {
  return (
    <div className={"flex items-center justify-between gap-3 " + (strong ? "text-[16px] font-semibold" : "text-[13px]")}>
      <span className={strong ? "text-ink-900" : "text-ink-500"}>{k}</span><span className={"text-ink-900 " + (strong ? "fig" : "tnum")}>{v}</span>
    </div>
  );
}
export function Segmented({ value, set, options, label }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex p-[3px] rounded-xl bg-surf border border-line">
      {options.map(([v, text]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} onClick={() => set(v)}
          className={`flex-1 min-h-[44px] px-4 rounded-[9px] text-[14px] whitespace-nowrap transition duration-100 ${FOCUS} ${value === v ? "bg-card text-brand-700 font-semibold shadow-card ring-1 ring-line" : "text-ink-500 font-medium hover:text-ink-900"}`}>{text}</button>
      ))}
    </div>
  );
}
export function SearchField({ value, onChange, placeholder, icon = "search", className = "", children }) {
  return (
    <div className={`flex items-center gap-2 h-12 pl-3 rounded-xl bg-field border border-line transition-shadow focus-within:border-brand-500 focus-within:ring-2 focus-within:ring-brand-200 ${className}`}>
      <Icon n={icon} s={20} cls="text-ink-400 shrink-0" />
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder}
        className="min-w-0 flex-1 h-full bg-transparent outline-none text-[15px] text-ink-900 placeholder:text-ink-400 text-ellipsis [&::-webkit-search-cancel-button]:hidden" />
      {value && <IconBtn icon="x" label="Borrar búsqueda" s={16} onClick={() => onChange("")} className="h-11" />}
      {children}
    </div>
  );
}

/** Corre una acción a la vez y guarda su error para mostrarlo en su lugar. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // En ref: dos toques en el mismo instante leen el mismo `busy` del estado.
  const running = useRef(false);
  const run = async (fn) => {
    if (running.current) return undefined;
    running.current = true; setBusy(true); setError("");
    try { return await fn(); }
    catch (e) { setError(e?.message || "Algo salió mal. Inténtalo de nuevo."); return undefined; }
    finally { running.current = false; setBusy(false); }
  };
  return { busy, error, setError, run };
}
