"use client";
import { useData } from "./context";
import { Icon } from "./icons";
import { IconBtn } from "./ui";

const NAV = [["venta", "Vender", "cart"], ["catalogo", "Catálogo", "tag"], ["ventas", "Ventas", "receipt"], ["clientes", "Clientes", "users"], ["caja", "Caja", "wallet"], ["config", "Ajustes", "gear"]];

/** Menú: riel a la izquierda en tablet y escritorio, barra abajo en teléfono. */
export function Nav({ screen, go }) {
  const { shift, session } = useData();
  const at = ["checkout", "success"].includes(screen) ? "venta" : screen;
  return (
    <nav aria-label="Secciones" className="order-last pos:order-first shrink-0 bg-card border-t pos:border-t-0 pos:border-r border-line grid grid-cols-6 pos:flex pos:flex-col pos:w-[84px] xl:w-52 pos:p-2 pos:gap-1 pos:overflow-y-auto" style={{ paddingBottom: "max(.25rem, env(safe-area-inset-bottom, 0px))" }}>
      {NAV.map(([id, label, icon]) => (
        <button key={id} type="button" onClick={() => go(id)} aria-current={at === id ? "page" : undefined}
          className={"relative min-h-[56px] pos:min-h-[58px] xl:min-h-[48px] flex flex-col xl:flex-row items-center justify-center xl:justify-start gap-1 xl:gap-3 xl:px-3 rounded-xl text-[12px] xl:text-[14px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-brand-500 " + (at === id ? "bg-brand-100 text-brand-700" : "text-ink-500 hover:bg-surf hover:text-ink-900")}>
          <Icon n={icon} s={21} />{label}
          {id === "caja" && shift === null && <span className="absolute top-1.5 right-3 xl:static xl:ml-auto w-2.5 h-2.5 rounded-full bg-amber-500"><span className="sr-only">Sin abrir</span></span>}
        </button>
      ))}
      <div className="hidden xl:block mt-auto px-3 py-2 text-[13px] text-ink-500 truncate">{session?.name}</div>
    </nav>
  );
}

export function Header({ search, onCamera, onOutbox }) {
  const { online, outbox, session, lock, savedAt } = useData();
  const n = outbox.pending + outbox.rejected;
  return (
    <header className="shrink-0 bg-card border-b border-line px-2 pos:px-3 py-2" style={{ paddingTop: "max(.5rem, env(safe-area-inset-top, 0px))" }}>
      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0 relative">{search}</div>
        <IconBtn icon="camera" label="Escanear con la cámara" onClick={onCamera} className="border border-line" />
        {n > 0 && (
          <button type="button" onClick={onOutbox} aria-label={`${n} ventas por enviar${outbox.rejected ? `, ${outbox.rejected} por revisar` : ""}`}
            className={"min-h-[48px] px-3 rounded-xl text-[13px] font-semibold flex items-center gap-1.5 shrink-0 " + (outbox.rejected ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-800")}>
            <Icon n={outbox.rejected ? "alert" : "clock"} s={18} /><span className="tnum">{n}</span><span className="hidden sm:inline">{outbox.rejected ? "por revisar" : "por enviar"}</span></button>
        )}
        <button type="button" onClick={lock} aria-label={`Bloquear o cambiar de cajero. Sesión de ${session?.name}`} title="Bloquear o cambiar de cajero"
          className="min-h-[48px] min-w-[48px] px-3 rounded-xl border border-line text-ink-700 hover:bg-surf text-[13px] font-medium flex items-center justify-center gap-2 shrink-0"><Icon n="lock" s={18} /><span className="hidden pos:inline max-w-[110px] truncate">{session?.name}</span></button>
      </div>
      {!online && <div role="status" className="mt-2 rounded-lg bg-amber-50 text-amber-800 px-3 py-1.5 text-[13px] flex items-center gap-2"><Icon n="offline" s={16} />Sin conexión: puedes seguir cobrando.{savedAt && <span className="hidden sm:inline">Precios guardados el {new Date(savedAt).toLocaleString("es-MX", { dateStyle: "short", timeStyle: "short" })}.</span>}</div>}
    </header>
  );
}
