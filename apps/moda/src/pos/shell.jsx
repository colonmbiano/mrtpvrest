"use client";
import { useData } from "./context";
import { Icon } from "./icons";
import { Avatar, IconBtn } from "./ui";

const NAV = [["venta", "Vender", "cart"], ["catalogo", "Catálogo", "tag"], ["ventas", "Ventas", "receipt"], ["clientes", "Clientes", "users"], ["caja", "Caja", "wallet"], ["config", "Ajustes", "gear"]];

/** Bolsa del ícono de la app: el mismo dibujo que el cajero toca para abrirla. */
export const Mark = ({ size = 40 }) => (
  <svg width={size} height={size} viewBox="0 0 192 192" aria-hidden="true" className="shrink-0">
    <rect width="192" height="192" rx="46" fill="#ea580c" />
    <g fill="none" stroke="#fff" strokeWidth="9" strokeLinecap="round" strokeLinejoin="round"><path d="M70 54h52l12 15v58a11 11 0 01-11 11H69a11 11 0 01-11-11V69z" /><path d="M58 69h76" /><path d="M80 88a16 16 0 0032 0" /></g>
  </svg>
);

/** Menú: riel oscuro a la izquierda en tablet y escritorio, barra abajo en teléfono. */
export function Nav({ screen, go }) {
  const { shift } = useData();
  const at = ["checkout", "success"].includes(screen) ? "venta" : screen;
  return (
    <nav aria-label="Secciones" className="order-last pos:order-first shrink-0 bg-rail text-rail-ink px-1 pt-1 pos:p-2 grid grid-cols-6 pos:flex pos:flex-col pos:w-[88px] xl:w-[212px] pos:gap-1 pos:overflow-y-auto" style={{ paddingBottom: "max(.25rem, env(safe-area-inset-bottom, 0px))", paddingTop: "max(.25rem, env(safe-area-inset-top, 0px))" }}>
      <div className="hidden pos:flex items-center justify-center xl:justify-start gap-3 h-[52px] xl:h-14 xl:px-2 mb-1 shrink-0">
        <Mark />
        <span className="hidden xl:block font-display text-[19px] leading-5 font-extrabold text-white">MRTPV<span className="block text-[13px] font-semibold text-[#fdba74]">Retail</span></span>
      </div>
      {NAV.map(([id, label, icon]) => (
        <button key={id} type="button" onClick={() => go(id)} aria-current={at === id ? "page" : undefined}
          className={"relative min-h-[56px] pos:min-h-[62px] xl:min-h-[50px] flex flex-col xl:flex-row items-center justify-center xl:justify-start gap-1 xl:gap-3 xl:px-3.5 rounded-xl text-[12px] xl:text-[15px] outline-none transition duration-100 active:scale-95 focus-visible:ring-2 focus-visible:ring-brand-500 " + (at === id ? "bg-brand-600 text-white font-semibold" : "font-medium hover:bg-white/10 hover:text-white")}>
          <Icon n={icon} s={23} />{label}
          {id === "caja" && shift === null && <span className="absolute top-1.5 right-3 xl:static xl:ml-auto w-3 h-3 rounded-full bg-amber-500 ring-2 ring-rail"><span className="sr-only">Sin abrir</span></span>}
        </button>
      ))}
    </nav>
  );
}

export function Header({ search, onCamera, onOutbox }) {
  const { online, outbox, session, lock, savedAt } = useData();
  const n = outbox.pending + outbox.rejected;
  return (
    <header className="relative z-30 shrink-0 px-3 pt-3" style={{ paddingTop: "max(.75rem, env(safe-area-inset-top, 0px))" }}>
      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0 relative">{search}</div>
        <IconBtn icon="camera" s={21} label="Escanear con la cámara" onClick={onCamera} className="border border-line bg-card shadow-card" />
        {n > 0 && (
          <button type="button" onClick={onOutbox} aria-label={`${n} ventas por enviar${outbox.rejected ? `, ${outbox.rejected} por revisar` : ""}`}
            className={"min-h-[48px] px-3 rounded-xl text-[13px] font-semibold flex items-center gap-1.5 shrink-0 " + (outbox.rejected ? "bg-red-50 text-red-700 ring-1 ring-red-500/40" : "bg-amber-50 text-amber-800 ring-1 ring-amber-500/40")}>
            <Icon n={outbox.rejected ? "alert" : "clock"} s={18} /><span className="tnum">{n}</span><span className="hidden sm:inline">{outbox.rejected ? "por revisar" : "por enviar"}</span></button>
        )}
        <button type="button" onClick={lock} aria-label={`Bloquear o cambiar de cajero. Sesión de ${session?.name}`} title="Bloquear o cambiar de cajero"
          className="h-12 pl-1 pr-1 pos:pr-3 rounded-xl border border-line bg-card shadow-card text-ink-700 hover:bg-surf text-[13px] font-medium flex items-center gap-2 shrink-0 transition duration-100 active:scale-[.97]">
          <Avatar name={session?.name} className="!rounded-[9px]" /><span className="hidden pos:inline max-w-[120px] truncate">{session?.name}</span><Icon n="lock" s={16} cls="hidden pos:block text-ink-400" /></button>
      </div>
      {!online && <div role="status" className="mt-2 rounded-xl bg-amber-50 ring-1 ring-amber-500/40 text-amber-800 px-3 py-2 text-[13px] flex items-center gap-2"><Icon n="offline" s={16} />Sin conexión: puedes seguir cobrando.{savedAt && <span className="hidden sm:inline">Precios guardados el {new Date(savedAt).toLocaleString("es-MX", { dateStyle: "short", timeStyle: "short" })}.</span>}</div>}
    </header>
  );
}
