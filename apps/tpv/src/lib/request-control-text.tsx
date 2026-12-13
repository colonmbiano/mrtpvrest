"use client";
import { useState } from "react";
import { createRoot } from "react-dom/client";

let activeFinish: ((value: string | null) => void) | null = null;

/** Native DOM top layer (not a JS prompt), with fallback for old WebViews. */
export function requestControlText(label: string): Promise<string | null> {
  if (typeof document === "undefined") return Promise.resolve(null);
  // Never leave two prompts or an unresolved previous promise behind.
  activeFinish?.(null);
  return new Promise((resolve) => {
    const host = document.createElement("dialog");
    host.setAttribute("aria-label", label);
    host.className = "tpv-control-dialog";
    document.body.appendChild(host);
    const root = createRoot(host);
    let finished = false;
    const onCancel = (event: Event) => { event.preventDefault(); finish(null); };
    const onPageHide = () => finish(null);
    function finish(value: string | null) {
      if (finished) return;
      finished = true;
      if (activeFinish === finish) activeFinish = null;
      host.removeEventListener("cancel", onCancel);
      window.removeEventListener("pagehide", onPageHide);
      if (host.open && typeof host.close === "function") host.close();
      host.removeAttribute("open");
      resolve(value);
      queueMicrotask(() => { root.unmount(); host.remove(); });
    }
    activeFinish = finish;
    host.addEventListener("cancel", onCancel);
    window.addEventListener("pagehide", onPageHide);
    function ControlDialog() {
      const [value, setValue] = useState("");
      return <div className="flex w-full min-h-full items-start justify-center overflow-y-auto p-4">
        <form onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); finish(null); } }}
          onSubmit={(event) => { event.preventDefault(); if (value.trim().length >= 5) finish(value.trim()); }}
          className="w-full max-w-md space-y-4 rounded-2xl bg-[var(--surface-1)] border border-[var(--border-strong)] p-5 text-[var(--text)] mt-[4vh] mb-4">
          <label htmlFor="control-text" className="block font-bold">{label}</label>
          <textarea id="control-text" value={value} maxLength={500} rows={3}
            onChange={(event) => setValue(event.target.value)} className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg)] p-3" />
          <p className="text-xs opacity-70">Mínimo 5 caracteres. Quedará registrado con tu usuario.</p>
          <div className="flex gap-3">
            <button type="button" onClick={() => finish(null)} className="flex-1 rounded-xl border p-3">Cancelar</button>
            <button type="submit" disabled={value.trim().length < 5} className="flex-1 rounded-xl bg-[var(--brand)] p-3 text-[var(--brand-fg)] disabled:opacity-40">Continuar</button>
          </div>
        </form>
      </div>;
    }
    try {
      if (typeof host.showModal === "function") host.showModal();
      else host.setAttribute("open", "");
    } catch {
      host.setAttribute("open", "");
    }
    root.render(<ControlDialog />);
  });
}
