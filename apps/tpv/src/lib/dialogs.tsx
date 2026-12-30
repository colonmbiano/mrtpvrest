"use client";
import { useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import BaseModal from "@/components/ui/BaseModal";
import { TouchButton } from "@/components/ui/TouchButton";

// Reemplazo de window.confirm / alert / prompt. En la app de Android los nativos
// bloquean el hilo o no llegan a mostrarse, y la caja parecía trabada.

const ON_TOP = 250; // encima de cualquier otra ventana del TPV

function openDialog<T>(render: (finish: (value: T) => void) => ReactNode): Promise<T> {
  return new Promise((resolve) => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    root.render(render((value) => {
      resolve(value);
      queueMicrotask(() => { root.unmount(); host.remove(); });
    }));
  });
}

/** Pregunta de sí o no. Resuelve false si se cierra sin responder. */
export function confirmDialog({ title, message, confirmLabel = "Continuar", cancelLabel = "Volver", danger = false }: {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}): Promise<boolean> {
  if (typeof document === "undefined") return Promise.resolve(false);
  return openDialog<boolean>((finish) => (
    <BaseModal
      open size="sm" zIndex={ON_TOP} title={title} description={message} onClose={() => finish(false)}
      footer={<>
        <TouchButton onClick={() => finish(false)} className="flex-1">{cancelLabel}</TouchButton>
        <TouchButton tone={danger ? "danger" : "primary"} onClick={() => finish(true)} className="flex-1">{confirmLabel}</TouchButton>
      </>}
    />
  ));
}

interface TextDialogOptions {
  title: string;
  description?: string;
  initial?: string;
  placeholder?: string;
  minLength?: number;
  maxLength?: number;
  submitLabel?: string;
  inputMode?: "decimal";
}

function TextDialog({ title, description, initial = "", placeholder, minLength = 0, maxLength = 500, submitLabel = "Guardar", inputMode, finish }:
  TextDialogOptions & { finish: (value: string | null) => void }) {
  const [value, setValue] = useState(initial);
  const ready = value.trim().length >= minLength;
  const submit = () => { if (ready) finish(value.trim()); };
  return (
    // Pegada arriba: con el teclado de Android abierto quedan unos 270 px a la vista.
    <BaseModal
      open top size="sm" zIndex={ON_TOP} title={title} description={description} onClose={() => finish(null)}
      footer={<>
        <TouchButton onClick={() => finish(null)} className="flex-1">Cancelar</TouchButton>
        <TouchButton tone="primary" disabled={!ready} onClick={submit} className="flex-1">{submitLabel}</TouchButton>
      </>}
    >
      <input
        autoFocus value={value} maxLength={maxLength} placeholder={placeholder} inputMode={inputMode} aria-label={title}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") submit(); }}
        className="h-[48px] w-full rounded-md border border-bd-strong bg-surf-2 px-3 text-[16px] text-tx-pri outline-none placeholder:text-tx-sec focus:border-[var(--brand)]"
      />
    </BaseModal>
  );
}

/** Pide un texto. Resuelve null si se cancela. */
export function textDialog(options: TextDialogOptions): Promise<string | null> {
  if (typeof document === "undefined") return Promise.resolve(null);
  return openDialog<string | null>((finish) => <TextDialog {...options} finish={finish} />);
}

/** Motivo obligatorio de una operación con dinero; queda en la auditoría. */
export function requestControlText(label: string): Promise<string | null> {
  return textDialog({
    title: label.replace(/\s*\(mínimo 5 caracteres\)/, "").replace(/:\s*$/, ""),
    description: "Mínimo 5 letras. Queda registrado con tu usuario.",
    minLength: 5,
    submitLabel: "Continuar",
  });
}
