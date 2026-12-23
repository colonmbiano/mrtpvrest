"use client";
import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "./icons";

export const mx = (n) => new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" }).format(Number(n) || 0);
export const num = (v) => Number(v || 0);
export const when = (d) => new Date(d).toLocaleString("es-MX", { dateStyle: "short", timeStyle: "short" });
export const newId = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
/** Solo dígitos y un punto. */
export const decimal = (v) => String(v).replace(",", ".").replace(/[^\d.]/g, "").replace(/(\..*)\./g, "$1");
/** Con teclado en pantalla, enfocar un campo tapa media tablet: solo con mouse. */
export const hasMouse = () => typeof window !== "undefined" && window.matchMedia("(pointer: fine)").matches;
export const dialogOpen = () => Boolean(document.querySelector('[role="dialog"]'));

export const swatch = { Beige:"#d8c4ab", Blanco:"#f1f1ee", "Verde Olivo":"#5a6b3e", Negro:"#23262a", Gris:"#9aa0a3", "Azul Claro":"#9db7d4", Camel:"#b08456", Perla:"#e8e3d8", Canela:"#9a5b33" };

const FOCUS = "focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-1";
export const inputCls = "w-full h-12 rounded-xl border border-line bg-surf px-3 text-[15px] text-ink-900 placeholder:text-ink-400 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100";

export function Card({ className = "", children }) {
  return <div className={"bg-card border border-line rounded-2xl " + className}>{children}</div>;
}

const TONES = {
  primary: "bg-brand-600 hover:bg-brand-800 text-white font-semibold",
  ghost: "border border-line bg-card hover:bg-surf text-ink-700 font-medium",
  soft: "bg-brand-100 hover:bg-brand-200 text-brand-700 font-semibold",
  danger: "bg-red-700 hover:bg-red-800 text-white font-semibold",
};
/** Botón de la caja: nunca mide menos de 48 px. `busy` lo bloquea y lo dice. */
export function Btn({ tone = "ghost", icon, busy = false, disabled = false, className = "", testid, children, ...rest }) {
  return (
    <button type="button" data-testid={testid} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}
      className={`inline-flex items-center justify-center gap-2 min-h-[48px] px-4 rounded-xl text-[14px] transition-colors active:scale-[.99] disabled:opacity-50 disabled:cursor-not-allowed ${FOCUS} ${TONES[tone]} ${className}`}>
      {busy ? <Spinner /> : icon ? <Icon n={icon} s={18} /> : null}{children}
    </button>
  );
}
export function IconBtn({ icon, label, className = "", s = 19, ...rest }) {
  return (
    <button type="button" aria-label={label} title={label} {...rest}
      className={`w-12 h-12 shrink-0 grid place-items-center rounded-xl text-ink-500 hover:bg-surf hover:text-ink-900 disabled:opacity-40 ${FOCUS} ${className}`}>
      <Icon n={icon} s={s} />
    </button>
  );
}
export const Spinner = () => <span className="w-4 h-4 rounded-full border-2 border-current border-t-transparent animate-spin" aria-hidden="true" />;
export const Loading = ({ text = "Cargando…" }) => (
  <div role="status" className="py-12 flex items-center justify-center gap-3 text-[14px] text-ink-500"><Spinner />{text}</div>
);

export function Empty({ icon = "info", title, text, children }) {
  return (
    <div className="flex flex-col items-center justify-center text-center px-6 py-10">
      <div className="w-14 h-14 rounded-2xl bg-surf grid place-items-center text-ink-400 mb-3"><Icon n={icon} s={26} /></div>
      <div className="text-[15px] font-semibold text-ink-900">{title}</div>
      {text && <p className="text-[13px] text-ink-500 mt-1 max-w-sm">{text}</p>}
      {children && <div className="mt-4 flex flex-wrap gap-2 justify-center">{children}</div>}
    </div>
  );
}

const NOTE = {
  info: "bg-surf border-line text-ink-700",
  ok: "bg-emerald-50 border-emerald-600/30 text-emerald-700",
  warn: "bg-amber-50 border-amber-500/40 text-amber-800",
  error: "bg-red-50 border-red-500/40 text-red-700",
};
export function Note({ type = "info", className = "", children }) {
  return <div role={type === "error" ? "alert" : undefined} className={`rounded-xl border px-3 py-2.5 text-[13px] leading-snug ${NOTE[type]} ${className}`}>{children}</div>;
}

export function Thumb({ p, size = 44 }) {
  return (
    <div style={{ background: p.imageUrl ? "#fff" : p.tone || "#e9eaec", width: size, height: size }}
      className="rounded-xl overflow-hidden grid place-items-center shrink-0 border border-black/10 p-0.5">
      {p.imageUrl
        ? <img src={p.imageUrl} alt="" className="w-full h-full object-contain" loading="lazy" />
        : <Icon n="tag" s={size * 0.42} cls="text-black/40" />}
    </div>
  );
}

export function ScreenHead({ icon, title, right }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 mb-3 shrink-0">
      <h1 className="flex items-center gap-2.5 text-lg font-semibold text-ink-900"><Icon n={icon} s={21} cls="text-brand-600" />{title}</h1>
      {right && <div className="flex items-center gap-2 flex-wrap">{right}</div>}
    </div>
  );
}

/** Ventana accesible: foco adentro, Escape cierra, el contenido se desplaza y
 *  las acciones (`footer`) quedan siempre a la vista aunque la tablet sea baja. */
export function Modal({ title, onClose, children, footer, wide = false }) {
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
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 sm:p-3" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1}
        className={`w-full ${wide ? "sm:max-w-3xl" : "sm:max-w-lg"} max-h-[96dvh] flex flex-col text-left bg-card rounded-t-2xl sm:rounded-2xl border border-line shadow-2xl outline-none`}>
        <div className="flex items-center justify-between gap-2 pl-5 pr-2 py-1.5 border-b border-line shrink-0">
          <h2 id={id} className="text-[16px] font-semibold text-ink-900">{title}</h2>
          {onClose && <IconBtn icon="x" label="Cerrar" onClick={onClose} />}
        </div>
        <div className="p-5 overflow-y-auto min-h-0">{children}</div>
        {footer && <div className="flex gap-2 px-5 py-3 border-t border-line shrink-0" style={{ paddingBottom: "max(.75rem, env(safe-area-inset-bottom, 0px))" }}>{footer}</div>}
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
          <div className="pointer-events-auto flex items-center gap-2.5 pl-4 pr-1 min-h-[48px] max-w-xl rounded-xl bg-[#1b2520] text-white shadow-xl text-[14px]">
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
    <div className={"flex items-center justify-between gap-3 " + (strong ? "text-[15px] font-semibold" : "text-[13px]")}>
      <span className={strong ? "text-ink-900" : "text-ink-500"}>{k}</span><span className="tnum text-ink-900">{v}</span>
    </div>
  );
}
export function Segmented({ value, set, options, label }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex gap-1.5">
      {options.map(([v, text]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} onClick={() => set(v)}
          className={`min-h-[48px] px-4 rounded-xl border text-[14px] font-medium ${FOCUS} ${value === v ? "border-brand-600 bg-brand-100 text-brand-700" : "border-line text-ink-700 hover:bg-surf"}`}>{text}</button>
      ))}
    </div>
  );
}
export function SearchField({ value, onChange, placeholder, className = "", children }) {
  return (
    <div className={`flex items-center gap-2 h-12 pl-3 rounded-xl bg-surf border border-line focus-within:border-brand-500 focus-within:ring-2 focus-within:ring-brand-100 ${className}`}>
      <Icon n="search" s={18} cls="text-ink-400 shrink-0" />
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder}
        className="min-w-0 flex-1 h-full bg-transparent outline-none text-[15px] text-ink-900 placeholder:text-ink-400 [&::-webkit-search-cancel-button]:hidden" />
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
