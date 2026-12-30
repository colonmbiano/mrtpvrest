"use client";
import { useEffect, useRef } from "react";

// Ventanas abiertas, de la más antigua a la que está encima.
const stack: object[] = [];

/**
 * Comportamiento común de toda ventana: la tecla Escape y el botón Atrás de
 * Android cierran solo la de encima. Mientras haya una abierta, useHardwareBack
 * le cede el botón Atrás en lugar de sacar al cajero de la pantalla.
 */
export function useModal(open: boolean, onClose: () => void): void {
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });

  useEffect(() => {
    if (!open) return;
    const me = {};
    stack.push(me);
    document.body.dataset.modalOpen = "true";
    const handle = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== "Escape") return;
      if (stack[stack.length - 1] !== me) return;
      event.stopImmediatePropagation();
      close.current();
    };
    // Captura: gana a los atajos de la pantalla de atrás (en inicio, Escape
    // bloquea la terminal).
    window.addEventListener("keydown", handle, true);
    window.addEventListener("hardware-back", handle);
    return () => {
      window.removeEventListener("keydown", handle, true);
      window.removeEventListener("hardware-back", handle);
      stack.splice(stack.indexOf(me), 1);
      if (stack.length === 0) delete document.body.dataset.modalOpen;
    };
  }, [open]);
}
