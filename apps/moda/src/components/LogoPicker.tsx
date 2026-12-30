"use client";

import { useRef, useState } from "react";
import { ImagePlus, Loader2, Trash2 } from "lucide-react";
import { prepareLogo, uploadImageBlob, type UploadAuth } from "@/lib/image-upload";
import { logoSrc } from "@/pos/brand";

/**
 * Logo de la tienda, desde la caja o desde el panel. No recorta: quita el margen
 * vacío y conserva la proporción. `onChange` recibe la URL pública, o null.
 */
export default function LogoPicker({ value, onChange, auth = "admin", disabled = false }: {
  value: string | null;
  onChange: (url: string | null) => void | Promise<void>;
  auth?: UploadAuth;
  disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const run = async (work: () => Promise<void>) => {
    setError("");
    setBusy(true);
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : "No se pudo guardar el logo."); } finally { setBusy(false); }
  };
  const pick = (file?: File | null) => {
    if (input.current) input.current.value = "";
    if (file) run(async () => { await onChange(await uploadImageBlob(await prepareLogo(file), auth, "hero")); });
  };
  const btn = "inline-flex h-12 items-center justify-center gap-2 rounded-xl border px-4 text-[14px] font-semibold disabled:opacity-50";

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        <div className="grid h-20 w-32 shrink-0 place-items-center overflow-hidden rounded-xl border p-2" style={{ borderColor: "var(--bd-1)", background: "var(--surf-2)" }}>
          {busy ? <Loader2 size={22} className="animate-spin text-[var(--tx-dim)]" />
            // eslint-disable-next-line @next/next/no-img-element
            : value ? <img src={logoSrc(value)} alt="Logo de la tienda" className="max-h-full max-w-full rounded-md object-contain" />
            : <ImagePlus size={24} className="text-[var(--tx-dim)]" />}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy || disabled} onClick={() => input.current?.click()} className={btn} style={{ borderColor: "var(--bd-1)", color: "var(--brand-dark)", background: "var(--iris-soft)" }}>
            <ImagePlus size={17} /> {value ? "Cambiar logo" : "Subir logo"}
          </button>
          {value && (
            <button type="button" disabled={busy || disabled} onClick={() => run(async () => { await onChange(null); })} className={btn} style={{ borderColor: "var(--bd-1)", color: "var(--tx-mut)" }}>
              <Trash2 size={16} /> Quitar
            </button>
          )}
        </div>
      </div>
      {error && <p className="mt-1.5 text-[13px] font-semibold text-[var(--err)]" role="alert">{error}</p>}
      <input ref={input} type="file" accept="image/*" aria-label="Elegir imagen del logo" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
    </div>
  );
}
