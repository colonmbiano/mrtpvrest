"use client";
import { useId, type ReactNode } from "react";
import { X } from "lucide-react";
import BodyPortal from "./BodyPortal";
import { useModal } from "@/hooks/useModal";

const SIZE = { sm: "max-w-[400px]", md: "max-w-[520px]", lg: "max-w-[720px]", xl: "max-w-[960px]" };

/** Ventana base del TPV: título, contenido con scroll y acciones siempre a la
 *  vista. Se cierra con la X, tocando fuera, con Escape o con el botón Atrás. */
export default function BaseModal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = "md",
  busy = false,
  top = false,
  zIndex = 200,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  size?: keyof typeof SIZE;
  /** Mientras guarda, la ventana no se cierra. */
  busy?: boolean;
  /** Pegada arriba, para que el teclado de la tablet no tape el campo. */
  top?: boolean;
  zIndex?: number;
}) {
  const titleId = useId();
  const close = () => { if (!busy) onClose(); };
  useModal(open, close);
  if (!open) return null;

  return (
    <BodyPortal>
      <div
        style={{ zIndex }}
        className={`fixed inset-0 flex justify-center bg-black/60 p-3 ${top ? "items-start" : "items-center"}`}
        onClick={close}
      >
        <section
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          onClick={(e) => e.stopPropagation()}
          className={`flex max-h-full w-full ${SIZE[size]} flex-col overflow-hidden rounded-lg border border-bd-strong bg-surf-1 text-tx-pri shadow-lg`}
        >
          <header className="flex items-start gap-3 py-2 pl-5 pr-2">
            <div className="min-w-0 flex-1 pt-2.5">
              <h2 id={titleId} className="font-display text-[20px] font-bold leading-tight">{title}</h2>
              {description && <p className="whitespace-pre-line mt-1 text-[14px] leading-snug text-tx-sec">{description}</p>}
            </div>
            <button
              type="button"
              onClick={close}
              disabled={busy}
              aria-label="Cerrar"
              className="flex h-[48px] w-[48px] shrink-0 items-center justify-center rounded-md text-tx-sec active:bg-surf-hover disabled:text-tx-dis"
            >
              <X size={22} aria-hidden />
            </button>
          </header>
          {children && <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4 pt-1">{children}</div>}
          {footer && <footer className="flex shrink-0 gap-2 border-t border-bd p-3">{footer}</footer>}
        </section>
      </div>
    </BodyPortal>
  );
}
