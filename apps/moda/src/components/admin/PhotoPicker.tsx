"use client";

import { useRef, useState } from "react";
import { Camera, ImagePlus, Loader2, Sparkles, Trash2 } from "lucide-react";
import { compressImage, suggestProductFromBlob, uploadImageBlob, type ProductSuggestion, type UploadAuth } from "@/lib/image-upload";

/**
 * Foto del producto pensada para el celular: "Tomar foto" abre directo la cámara
 * trasera (capture="environment") y "Galería" deja elegir una existente. La foto
 * se reduce una sola vez y con ese mismo archivo se sube y, si se pide, se
 * consulta a la IA en paralelo para sugerir nombre y categoría.
 */
export default function PhotoPicker({
  value,
  onChange,
  onUploadingChange,
  suggest,
  auth = "admin",
  keepLocal,
  offline = false,
}: {
  value: string | null;
  onChange: (url: string | null) => void;
  onUploadingChange?: (uploading: boolean) => void;
  suggest?: { giro: string; categories: string[]; onSuggestion: (s: ProductSuggestion) => void };
  /** "caja" usa la sesión del empleado (PIN) en lugar de la del dueño. */
  auth?: UploadAuth;
  /** Guarda la foto en el equipo cuando no se puede subir; devuelve una URL local. */
  keepLocal?: (blob: Blob) => Promise<string>;
  /** Sin internet: ni se intenta subir. */
  offline?: boolean;
}) {
  const cameraRef = useRef<HTMLInputElement | null>(null);
  const galleryRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [error, setError] = useState("");

  const handle = async (file: File | undefined | null) => {
    if (!file) return;
    setError("");
    setUploading(true);
    onUploadingChange?.(true);
    try {
      const blob = await compressImage(file);
      if (keepLocal && offline) { onChange(await keepLocal(blob)); return; }
      if (suggest) {
        setThinking(true);
        // No se espera: la sugerencia llega cuando llega y nunca bloquea guardar.
        suggestProductFromBlob(blob, { giro: suggest.giro, categories: suggest.categories, auth }).then((s) => { if (s) suggest.onSuggestion(s); }).finally(() => setThinking(false));
      }
      try {
        onChange(await uploadImageBlob(blob, auth));
      } catch (e) {
        const status = (e as { status?: number }).status ?? 0;
        if (!keepLocal || (status > 0 && status < 500 && status !== 401)) throw e;
        onChange(await keepLocal(blob));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo subir la foto.");
    } finally {
      setUploading(false);
      onUploadingChange?.(false);
      if (cameraRef.current) cameraRef.current.value = "";
      if (galleryRef.current) galleryRef.current.value = "";
    }
  };

  const btn = "flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border text-[13px] font-semibold disabled:opacity-50";

  return (
    <div>
      <span className="mb-1.5 block text-[12px] font-semibold text-[var(--tx-mut)]">Foto</span>
      <div className="flex items-center gap-3">
        <div
          className="grid h-20 w-20 shrink-0 place-items-center overflow-hidden rounded-xl border"
          style={{ borderColor: "var(--bd-1)", background: "var(--surf-2)" }}
        >
          {uploading ? (
            <Loader2 size={20} className="animate-spin text-[var(--tx-dim)]" />
          ) : value ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={value} alt="Foto del producto" className="h-full w-full object-cover" />
          ) : (
            <ImagePlus size={22} className="text-[var(--tx-dim)]" />
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex gap-2">
            <button type="button" disabled={uploading} onClick={() => cameraRef.current?.click()} className={btn} style={{ borderColor: "var(--bd-1)", color: "var(--brand-dark)", background: "var(--iris-soft)" }}>
              <Camera size={16} /> {value ? "Otra foto" : "Tomar foto"}
            </button>
            <button type="button" disabled={uploading} onClick={() => galleryRef.current?.click()} className={btn} style={{ borderColor: "var(--bd-1)", color: "var(--tx-mut)" }}>
              <ImagePlus size={16} /> Galería
            </button>
          </div>
          {thinking ? (
            <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--brand-dark)]" role="status">
              <Sparkles size={13} className="animate-pulse" /> Reconociendo el producto…
            </span>
          ) : value && !uploading ? (
            <button type="button" onClick={() => onChange(null)} className="inline-flex items-center gap-1 self-start text-[12px] font-semibold text-[var(--tx-mut)]">
              <Trash2 size={13} /> Quitar foto
            </button>
          ) : null}
        </div>
      </div>
      {error && <p className="mt-1.5 text-[12px] font-semibold text-[var(--err)]" role="alert">{error}</p>}
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => handle(e.target.files?.[0])} />
      <input ref={galleryRef} type="file" accept="image/*" className="hidden" onChange={(e) => handle(e.target.files?.[0])} />
    </div>
  );
}
