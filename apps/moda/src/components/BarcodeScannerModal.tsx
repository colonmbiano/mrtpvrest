"use client";

import { useEffect, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { Camera, ImageUp, X, AlertCircle, CheckCircle2 } from "lucide-react";

interface BarcodeScannerModalProps {
  title?: string;
  onScan: (code: string) => void;
  onClose: () => void;
}

/** Dónde se reactiva la cámara depende de dónde corre la app. */
function cameraDeniedMessage(): string {
  const where = Capacitor.isNativePlatform()
    ? "Actívala en Ajustes → Aplicaciones → esta app → Permisos → Cámara"
    : /iPhone|iPad/i.test(navigator.userAgent)
      ? "Ve a Ajustes → Safari → Cámara y permite el acceso"
      : "Permite la cámara para este sitio en tu navegador";
  return `Permiso de cámara denegado. ${where}, o toma una foto abajo.`;
}

/**
 * Escáner de códigos de barras por cámara compatible con iPhone (Safari iOS),
 * Android Chrome y escritorio.
 *
 * Estrategia:
 *  1. Solicita cámara trasera (`facingMode: { ideal: "environment" }`) con
 *     `<video playsInline muted autoPlay>` (obligatorio en Safari iOS).
 *  2. Usa `BarcodeDetector` nativo si existe (Android Chrome / Desktop), y
 *     cae automáticamente a `@zxing/browser` (pure JS, funciona en Safari iOS).
 *  3. Ofrece fallback de captura por foto (`<input type="file" capture="environment">`)
 *     en caso de permiso denegado o WebView restringido.
 */
export default function BarcodeScannerModal({
  title = "Escanear código de barras",
  onScan,
  onClose,
}: BarcodeScannerModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const handledRef = useRef(false);
  const [status, setStatus] = useState<"starting" | "scanning" | "found" | "error">("starting");
  const [errorMsg, setErrorMsg] = useState("");
  const [lastCode, setLastCode] = useState("");
  const [manual, setManual] = useState("");

  useEffect(() => {
    let active = true;
    let stream: MediaStream | null = null;
    let rafId = 0;
    let zxingStop: (() => void) | null = null;

    const emitCode = (raw: string) => {
      const code = (raw || "").trim();
      if (!code || handledRef.current || !active) return;
      handledRef.current = true;
      setLastCode(code);
      setStatus("found");
      try {
        if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate(60);
      } catch { /* ignore */ }
      setTimeout(() => {
        if (active) onScan(code);
      }, 180);
    };

    const startCamera = async () => {
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        setStatus("error");
        setErrorMsg("Tu navegador no permite acceso directo a la cámara en este contexto. Usa el botón de foto o escribe el código.");
        return;
      }

      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });

        if (!active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        video.setAttribute("playsinline", "true");
        video.muted = true;
        await video.play();
        if (!active) return;
        setStatus("scanning");

        // Ruta 1: BarcodeDetector nativo (Chrome/Edge/Android)
        const NativeDetector = (window as unknown as {
          BarcodeDetector?: new (opts?: { formats?: string[] }) => {
            detect: (src: HTMLVideoElement) => Promise<Array<{ rawValue?: string }>>;
          };
        }).BarcodeDetector;

        if (NativeDetector) {
          try {
            const detector = new NativeDetector({
              formats: ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "itf", "qr_code"],
            });
            const loop = async () => {
              if (!active || handledRef.current) return;
              try {
                if (video.readyState >= 2) {
                  const found = await detector.detect(video);
                  if (found?.[0]?.rawValue) {
                    emitCode(found[0].rawValue);
                    return;
                  }
                }
              } catch { /* sigue intentando */ }
              rafId = window.setTimeout(loop, 180);
            };
            loop();
            return;
          } catch {
            // Cae a ZXing si el constructor rechaza formatos
          }
        }

        // Ruta 2: @zxing/browser (funciona en iPhone Safari iOS y Firefox)
        const { BrowserMultiFormatReader } = await import("@zxing/browser");
        if (!active || handledRef.current) return;
        const reader = new BrowserMultiFormatReader();
        const controls = await reader.decodeFromStream(stream, video, (result) => {
          if (result?.getText()) {
            emitCode(result.getText());
          }
        });
        zxingStop = () => {
          try { controls.stop(); } catch { /* ignore */ }
        };
      } catch (err) {
        if (!active) return;
        const msg = err instanceof Error ? err.message : String(err);
        setStatus("error");
        if (/Permission|NotAllowed|denied/i.test(msg)) {
          setErrorMsg(cameraDeniedMessage());
        } else {
          setErrorMsg("No se pudo iniciar la cámara en vivo. Puedes tomar una foto del código o escribirlo manualmente.");
        }
      }
    };

    startCamera();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);

    return () => {
      active = false;
      window.removeEventListener("keydown", onKey);
      if (rafId) window.clearTimeout(rafId);
      if (zxingStop) zxingStop();
      if (stream) stream.getTracks().forEach((t) => t.stop());
    };
  }, [onScan, onClose]);

  const decodePhotoFile = async (file: File | null | undefined) => {
    if (!file) return;
    setErrorMsg("");
    try {
      const url = URL.createObjectURL(file);
      try {
        const { BrowserMultiFormatReader } = await import("@zxing/browser");
        const reader = new BrowserMultiFormatReader();
        const res = await reader.decodeFromImageUrl(url);
        const text = res?.getText()?.trim();
        if (text) {
          handledRef.current = true;
          setLastCode(text);
          setStatus("found");
          onScan(text);
          return;
        }
        setErrorMsg("No se detectó ningún código en la imagen. Intenta acercarte más o con mejor luz.");
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch {
      setErrorMsg("No se pudo leer el código de la foto. Intenta de nuevo con buen enfoque o escríbelo.");
    }
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-black/70 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      <div
        className="w-full max-h-full sm:max-w-md rounded-t-3xl sm:rounded-2xl bg-[var(--card,#ffffff)] border border-[var(--line,#e2e8f0)] shadow-2xl overflow-y-auto"
        style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom, 0px))" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3.5 border-b border-[var(--line,#e2e8f0)] sticky top-0 z-10 bg-[var(--card,#ffffff)]">
          <div className="flex items-center gap-2 font-bold text-[15px] text-[var(--ink-900,#0f172a)]">
            <Camera size={18} className="text-[var(--brand-primary,#16a34a)]" />
            <span>{title}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar escáner"
            className="grid h-11 w-11 place-items-center rounded-xl text-[var(--ink-500,#64748b)] hover:bg-black/5"
          >
            <X size={20} />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <div className="relative aspect-[4/3] w-full overflow-hidden rounded-2xl bg-black">
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              className="h-full w-full object-cover"
            />
            {status === "scanning" && (
              <div className="pointer-events-none absolute inset-0 grid place-items-center">
                <div className="h-32 w-[78%] rounded-2xl border-2 border-emerald-400/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]">
                  <div className="mt-[62px] h-0.5 w-full bg-emerald-400/80 animate-pulse" />
                </div>
              </div>
            )}
            {status === "starting" && (
              <div className="absolute inset-0 grid place-items-center bg-black/60 text-white text-sm font-medium">
                Iniciando cámara…
              </div>
            )}
            {status === "found" && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-emerald-600/90 text-white">
                <CheckCircle2 size={40} />
                <div className="font-mono text-base font-bold">{lastCode}</div>
              </div>
            )}
          </div>

          {errorMsg && (
            <div className="flex items-start gap-2 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2.5 text-[12px] text-amber-800">
              <AlertCircle size={16} className="mt-0.5 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          <p className="text-center text-[12px] text-[var(--ink-500,#64748b)]">
            Apunta la cámara trasera al código de barras (EAN, UPC, CODE128 o QR).
          </p>

          <div className="flex gap-2">
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => decodePhotoFile(e.target.files?.[0])}
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="flex h-11 flex-1 items-center justify-center gap-2 rounded-xl border border-[var(--line,#e2e8f0)] px-3 text-[13px] font-semibold text-[var(--ink-700,#334155)] hover:bg-black/5"
            >
              <ImageUp size={16} /> Leer desde foto
            </button>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (manual.trim()) onScan(manual.trim());
            }}
            className="flex gap-2 pt-1"
          >
            <input
              value={manual}
              onChange={(e) => setManual(e.target.value)}
              placeholder="O escribe código / SKU…"
              className="h-11 min-w-0 flex-1 rounded-xl border border-[var(--line,#e2e8f0)] bg-[var(--app,#f8fafc)] px-3 text-[14px] text-[var(--ink-900,#0f172a)] outline-none"
            />
            <button
              type="submit"
              className="h-11 shrink-0 rounded-xl bg-emerald-600 px-4 text-[13px] font-bold text-white hover:bg-emerald-700"
            >
              Usar
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
