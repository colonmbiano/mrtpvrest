"use client";

import { Monitor, Smartphone, Download, type LucideIcon } from "lucide-react";
import { DOWNLOADS, type DownloadTarget } from "@/lib/downloads";
import AdminTopbar from "@/components/admin/AdminTopbar";
import { DataCard } from "@/components/admin/atoms";

const ICON: Record<DownloadTarget["platform"], LucideIcon> = { windows: Monitor, android: Smartphone };

const STEPS = [
  ["1", "Descarga la app", "Elige Windows o Android."],
  ["2", "Instala la aplicación", "Doble clic o abre el .apk."],
  ["3", "Configura tu sucursal", "Inicia sesión y elige la tienda."],
  ["4", "Conéctate y listo", "Tus cajeros entran con su PIN."],
];

export default function DescargasPage() {
  return (
    <div className="mx-auto w-full max-w-[1100px]">
      <AdminTopbar title="Descargar caja" subtitle="Instala MRTPV Retail en tu computadora, tablet o celular" />

      <div className="grid gap-4 md:grid-cols-2">
        {DOWNLOADS.map((d) => {
          const Icon = ICON[d.platform];
          const qr = d.platform === "android"
            ? `https://api.qrserver.com/v1/create-qr-code/?size=180x180&color=0f172a&qzone=1&data=${encodeURIComponent(d.url)}`
            : null;
          return (
            <section key={d.platform} className="flex flex-col rounded-[18px] border bg-[var(--surf-1)] p-5" style={{ borderColor: "var(--bd-1)", boxShadow: "var(--shadow-soft)" }}>
              <div className="flex items-start gap-3">
                <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl" style={{ background: "var(--iris-soft)", color: "var(--brand-dark)" }}><Icon size={24} strokeWidth={2} /></span>
                <div className="min-w-0">
                  <h2 className="text-[17px] font-bold text-[var(--tx-hi)]">{d.label}</h2>
                  <div className="text-[13px] text-[var(--tx-mut)]">{/^\d/.test(d.version) ? `Versión ${d.version}` : `Versión más reciente`}{d.size ? ` · ${d.size}` : ""}</div>
                </div>
              </div>
              <p className="mb-4 mt-3 text-[14px] text-[var(--tx-mut)]">{d.hint}</p>
              {qr && (
                <div className="mb-4 flex items-center gap-3 rounded-2xl p-3" style={{ background: "var(--surf-2)" }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={qr} alt="Código QR para descargar el APK" width={84} height={84} className="rounded-xl bg-white p-1" />
                  <div className="text-[12px] text-[var(--tx-mut)]">Escanea con la cámara para descargar el APK directo.</div>
                </div>
              )}
              <a href={d.url} target="_blank" rel="noopener noreferrer" aria-label={`Descargar ${d.platform === "windows" ? "instalador de Windows" : "APK de Android"}`}
                className="mt-auto inline-flex min-h-12 items-center justify-center gap-2 rounded-xl text-[14px] font-bold text-white transition duration-100 hover:brightness-90 active:scale-[.98]" style={{ background: "var(--brand-primary)" }}>
                <Download size={18} /> Descargar {d.platform === "windows" ? ".exe" : ".apk"}
              </a>
              
            </section>
          );
        })}
      </div>

      <DataCard title="Primera instalación" className="mt-4">
        <ol className="grid gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
          {STEPS.map(([n, t, d]) => (
            <li key={n} className="flex gap-3">
              <span className="fig grid h-9 w-9 shrink-0 place-items-center rounded-xl text-[16px]" style={{ background: "var(--iris-soft)", color: "var(--brand-dark)" }}>{n}</span>
              <span><span className="block text-[14px] font-semibold text-[var(--tx-hi)]">{t}</span><span className="block text-[13px] text-[var(--tx-mut)]">{d}</span></span>
            </li>
          ))}
        </ol>
      </DataCard>
    </div>
  );
}
