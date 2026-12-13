"use client";

import { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";

function readCode(canvas: HTMLCanvasElement, source: CanvasImageSource, width: number, height: number): string | null {
  if (!width || !height) return null;
  const scale = Math.min(1, 1280 / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const code = jsQR(image.data, image.width, image.height, { inversionAttempts: "attemptBoth" })?.data.trim().toUpperCase();
  return code && /^MB-[A-F0-9]{28}$/.test(code) ? code : null;
}

export default function RewardQrScanner({ onRead, onClose }: { onRead: (code: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const callbacks = useRef({ onRead, onClose });
  useEffect(() => { callbacks.current = { onRead, onClose }; }, [onRead, onClose]);
  const [message, setMessage] = useState("Solicitando acceso a la cámara…");
  const finished = useRef(false);
  const stopCamera = useRef<() => void>(() => {});

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const canvas = document.createElement("canvas");
    const stop = () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      stream?.getTracks().forEach(track => track.stop());
      if (video.current) video.current.srcObject = null;
    };
    stopCamera.current = stop;
    const scan = () => {
      if (stopped || finished.current) return;
      try {
        const el = video.current;
        if (el && el.readyState >= 2) {
          const code = readCode(canvas, el, el.videoWidth, el.videoHeight);
          if (code) {
            finished.current = true;
            stop();
            callbacks.current.onRead(code);
            return;
          }
        }
      } catch { /* Retry on the next video frame. */ }
      timer = setTimeout(scan, 220);
    };
    void (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("Cámara no disponible");
        const input = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" } } });
        if (stopped || finished.current) { input.getTracks().forEach(track => track.stop()); return; }
        stream = input;
        if (!video.current) { stop(); return; }
        video.current.srcObject = stream;
        await video.current.play();
        if (!stopped) { setMessage("Coloca el QR del cupón frente a la cámara."); scan(); }
      } catch {
        stop();
        setMessage("No se pudo abrir la cámara. Puedes elegir una foto del cupón o introducir su folio.");
      }
    })();
    return stop;
  }, []);

  async function readPhoto(file: File) {
    if (finished.current) return;
    if (!file.type.startsWith("image/") || file.size > 15 * 1024 * 1024) {
      setMessage("Selecciona una imagen de hasta 15 MB.");
      return;
    }
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const code = readCode(document.createElement("canvas"), img, img.naturalWidth, img.naturalHeight);
      if (!code) { setMessage("No se reconoció un QR de Master. Intenta otra foto o escribe el folio."); return; }
      if (!finished.current) { finished.current = true; stopCamera.current(); onRead(code); }
    } catch { setMessage("No se pudo leer la imagen. Introduce el folio manualmente."); }
    finally { URL.revokeObjectURL(url); }
  }

  return <div role="dialog" aria-modal="true" aria-label="Escanear cupón" className="fixed inset-0 z-[130] flex items-center justify-center bg-black/90 p-4">
    <div className="w-full max-w-md rounded-2xl border border-amber-500/50 bg-neutral-900 p-4 text-white">
      <div className="mb-3 flex items-center justify-between gap-2"><h2 className="font-black text-amber-300">Escanea el QR del premio</h2><button type="button" className="rounded-lg border border-white/30 px-3 py-2" onClick={()=>{finished.current=true;stopCamera.current();onClose();}}>Cerrar</button></div>
      <video ref={video} autoPlay muted playsInline className="aspect-square w-full rounded-xl bg-black object-contain"/>
      <p role="status" className="my-3 text-sm text-white/80">{message}</p>
      <label className="block cursor-pointer rounded-xl border border-white/30 px-4 py-3 text-center font-bold">Leer QR desde una foto<input type="file" className="sr-only" accept="image/*" onChange={e=>{const file=e.target.files?.[0];if(file)void readPhoto(file);e.target.value="";}}/></label>
      <p className="mt-2 text-xs text-white/60">La imagen se procesa en este equipo y no se envía al servidor.</p>
    </div>
  </div>;
}
