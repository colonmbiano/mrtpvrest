"use client";

import { ChangeEvent, useState } from "react";
import { AlertTriangle, CheckCircle2, Download, FileText, Upload } from "lucide-react";
import api from "@/lib/admin-api";
import { num } from "@/lib/admin-format";
import { PUBLIC_WEB_URL } from "@/lib/config";
import { giroConfig, type Giro } from "@/lib/giro";
import { decodeCsv, normalizeKey, parseCatalogCsv, IMPORT_BATCH_SIZE, TEMPLATE_FILE, type ParseResult } from "@/lib/csv-import";

type BatchResult = {
  productsCreated: number; skusCreated: number; skusUpdated: number;
  stockSet: number; stockSkipped: number;
  listPrices: number; tiers: number;
  errors: { row: number; sku?: string; message: string }[];
};
type Summary = Omit<BatchResult, "errors"> & { errors: string[]; aborted: string | null };

type PriceList = { id: string; name: string };

const MAX_SHOWN = 50;
const border = { borderColor: "var(--bd-1)" };

function ErrorList({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div className="rounded-xl border p-3 text-[12px]" style={{ borderColor: "var(--warn)", background: "var(--warn-soft)", color: "var(--tx-hi)" }}>
      <p className="flex items-center gap-1.5 font-semibold"><AlertTriangle size={14} className="shrink-0" style={{ color: "var(--warn)" }} />{title}</p>
      <ul className="mt-1.5 max-h-40 list-disc space-y-0.5 overflow-y-auto pl-5">
        {items.slice(0, MAX_SHOWN).map((t, i) => <li key={i}>{t}</li>)}
        {items.length > MAX_SHOWN && <li>…y {num(items.length - MAX_SHOWN)} más</li>}
      </ul>
    </div>
  );
}

export default function CatalogImport({ giro, locationId, locationName, onBusyChange, onImported, onClose }: {
  giro: Giro;
  locationId: string;
  locationName: string;
  onBusyChange: (busy: boolean) => void;
  onImported: () => Promise<void>;
  onClose: () => void;
}) {
  const [file, setFile] = useState<{ name: string; parsed: ParseResult } | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [priceLists, setPriceLists] = useState<PriceList[]>([]);
  // Listas nuevas que el dueño decidió NO crear (por `key` de columna).
  const [skipLists, setSkipLists] = useState<string[]>([]);
  const busy = progress !== null;
  const findList = (all: PriceList[], key: string) => all.find((l) => normalizeKey(l.name) === key);

  async function pickFile(e: ChangeEvent<HTMLInputElement>) {
    const picked = e.target.files?.[0];
    e.target.value = ""; // permite volver a elegir el mismo archivo ya corregido
    if (!picked) return;
    const fail = (message: string): ParseResult => ({ rows: [], listPrices: [], lists: [], lines: [], ignoredColumns: [], errors: [{ line: 0, message }] });
    let parsed: ParseResult;
    try {
      parsed = parseCatalogCsv(decodeCsv(await picked.arrayBuffer()));
    } catch {
      parsed = fail("No se pudo leer el archivo.");
    }
    if (parsed.lists.length) {
      // Hay que saber qué listas existen para decir en la vista previa cuáles se crearían.
      try {
        setPriceLists((await api.get<PriceList[]>("/api/retail/v1/catalog/price-lists")).data);
      } catch {
        parsed = fail("No se pudieron consultar tus listas de precio. Revisa la conexión y elige el archivo otra vez.");
      }
    }
    setSkipLists([]);
    setFile({ name: picked.name, parsed });
  }

  async function runImport() {
    if (!file || busy) return;
    const { rows, lines, lists, listPrices } = file.parsed;
    const acc: Summary = { productsCreated: 0, skusCreated: 0, skusUpdated: 0, stockSet: 0, stockSkipped: 0, listPrices: 0, tiers: 0, errors: [], aborted: null };
    onBusyChange(true);
    setProgress(0);
    let done = 0;
    try {
      const listId: Record<string, string> = {};
      const known = [...priceLists];
      for (const l of lists) {
        let match = findList(known, l.key);
        if (!match) {
          if (skipLists.includes(l.key)) continue;
          match = (await api.post<PriceList>("/api/retail/v1/catalog/price-lists", { name: l.name })).data;
          known.push(match);
        }
        listId[l.key] = match.id;
      }
      const payload = rows.map(({ mayoreo_desde, mayoreo_precio, ...row }, i) => ({
        ...row,
        ...(mayoreo_desde !== undefined && mayoreo_precio !== undefined ? { mayoreo: { desde: mayoreo_desde, precio: mayoreo_precio } } : {}),
        precios: Object.entries(listPrices[i]).filter(([key]) => listId[key]).map(([key, precio]) => ({ priceListId: listId[key], precio })),
      }));
      for (; done < rows.length; done += IMPORT_BATCH_SIZE) {
        setProgress(done);
        const { data } = await api.post<BatchResult>("/api/retail/v1/catalog/import", {
          locationId, rows: payload.slice(done, done + IMPORT_BATCH_SIZE),
        });
        acc.productsCreated += data.productsCreated;
        acc.skusCreated += data.skusCreated;
        acc.skusUpdated += data.skusUpdated;
        acc.stockSet += data.stockSet;
        acc.stockSkipped += data.stockSkipped;
        acc.listPrices += data.listPrices;
        acc.tiers += data.tiers;
        for (const er of data.errors) acc.errors.push(`Línea ${lines[done + er.row - 1]}${er.sku ? ` (${er.sku})` : ""}: ${er.message}`);
      }
    } catch (err) {
      const message = (err as { response?: { data?: { error?: string } } })?.response?.data?.error || "Se perdió la conexión con el servidor";
      acc.aborted = `${message}. Se detuvo en la fila ${num(done + 1)} de ${num(rows.length)}. Puedes importar el mismo archivo otra vez: no se duplica nada.`;
    }
    setSummary(acc);
    setFile(null);
    setProgress(null);
    onBusyChange(false);
    await onImported();
  }

  function downloadTemplate() {
    // El WebView del APK no guarda archivos: se abre la plantilla del sitio web y
    // la descarga el navegador del sistema.
    const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
    if (cap?.isNativePlatform?.()) { window.location.href = `${PUBLIC_WEB_URL}/${TEMPLATE_FILE}`; return; }
    const a = document.createElement("a");
    a.href = `/${TEMPLATE_FILE}`;
    a.download = TEMPLATE_FILE;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  if (summary) {
    const ok = !summary.aborted && summary.errors.length === 0;
    return (
      <div className="space-y-3" role="status">
        <p className="flex items-center gap-2 text-[15px] font-bold text-[var(--tx-hi)]">
          {ok ? <CheckCircle2 size={18} style={{ color: "var(--ok, #15803d)" }} /> : <AlertTriangle size={18} style={{ color: "var(--warn)" }} />}
          {summary.aborted ? "La importación se interrumpió" : ok ? "Importación lista" : "Importación lista, con filas pendientes"}
        </p>
        {summary.aborted && <p className="text-[13px] text-[var(--tx-hi)]">{summary.aborted}</p>}
        <ul className="space-y-1 text-[13px] text-[var(--tx-mut)]">
          <li>Productos nuevos: <b>{num(summary.productsCreated)}</b></li>
          <li>SKUs creados: <b>{num(summary.skusCreated)}</b></li>
          <li>SKUs actualizados: <b>{num(summary.skusUpdated)}</b></li>
          <li>Existencias iniciales cargadas: <b>{num(summary.stockSet)}</b></li>
          {summary.listPrices > 0 && <li>Precios por lista: <b>{num(summary.listPrices)}</b></li>}
          {summary.tiers > 0 && <li>Precios de mayoreo: <b>{num(summary.tiers)}</b></li>}
          {summary.stockSkipped > 0 && <li>Existencias sin cambiar: <b>{num(summary.stockSkipped)}</b> (ya tenían movimientos; usa Conteo físico)</li>}
        </ul>
        <ErrorList title={`${num(summary.errors.length)} fila(s) no se guardaron`} items={summary.errors} />
        <button type="button" onClick={onClose} className="h-12 w-full rounded-xl text-[14px] font-bold text-white" style={{ background: "var(--brand-primary)" }}>Listo</button>
      </div>
    );
  }

  if (file) {
    const { rows, lists, listPrices, errors, ignoredColumns } = file.parsed;
    const tierCount = rows.filter((r) => r.mayoreo_desde !== undefined).length;
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-3 text-[13px]">
          <span className="truncate font-semibold text-[var(--tx-hi)]">{file.name}</span>
          <button type="button" disabled={busy} onClick={() => setFile(null)} className="h-11 shrink-0 text-[var(--tx-mut)] underline disabled:opacity-50">Cambiar archivo</button>
        </div>
        <div className="rounded-xl border p-3 text-[13px] text-[var(--tx-hi)]" style={border}>
          <p><b>{num(rows.length)}</b> fila(s) lista(s) para importar en <b>{locationName || "la sucursal activa"}</b>.</p>
          {tierCount > 0 && <p className="mt-1">Con precio de mayoreo: <b>{num(tierCount)}</b>.</p>}
          {lists.map((l) => {
            const match = findList(priceLists, l.key);
            const count = num(listPrices.filter((p) => l.key in p).length);
            if (match) return <p key={l.key} className="mt-1">Lista <b>{match.name}</b>: {count} precio(s).</p>;
            return (
              <label key={l.key} className="mt-1 flex min-h-11 cursor-pointer items-center gap-2.5">
                <input
                  type="checkbox" disabled={busy} className="h-5 w-5 shrink-0 accent-[var(--brand-primary)]"
                  checked={!skipLists.includes(l.key)}
                  onChange={(e) => setSkipLists((cur) => (e.target.checked ? cur.filter((k) => k !== l.key) : [...cur, l.key]))}
                />
                <span>Crear la lista de precios <b>{l.name}</b> con {count} precio(s)</span>
              </label>
            );
          })}
          {ignoredColumns.length > 0 && <p className="mt-1 text-[12px] text-[var(--tx-mut)]">Columnas que no se importan: {ignoredColumns.join(", ")}.</p>}
        </div>
        {rows.length > 0 && (
          <ul className="divide-y rounded-xl border text-[12px]" style={border}>
            {rows.slice(0, 3).map((r) => (
              <li key={r.sku} className="flex items-center justify-between gap-3 px-3 py-2" style={border}>
                <span className="min-w-0"><span className="block truncate font-semibold text-[var(--tx-hi)]">{r.producto}</span><span className="font-mono text-[11px] text-[var(--tx-mut)]">{r.sku}</span></span>
                <span className="tnum shrink-0 text-right text-[var(--tx-hi)]">${r.precio.toFixed(2)}{r.existencia !== undefined && <span className="block text-[11px] text-[var(--tx-mut)]">{r.existencia} {r.unidad || "PZA"}</span>}</span>
              </li>
            ))}
          </ul>
        )}
        <ErrorList title={rows.length ? `${num(errors.length)} fila(s) no se importarán` : "No se puede importar este archivo"} items={errors.map((e) => e.message)} />
        <div className="flex gap-2 pt-1">
          <button type="button" disabled={busy} onClick={onClose} className="h-12 flex-1 rounded-xl border text-[14px] font-semibold text-[var(--tx-mut)] disabled:opacity-50" style={border}>Cancelar</button>
          <button type="button" disabled={busy || !rows.length || !locationId} onClick={runImport} className="inline-flex h-12 flex-[2] items-center justify-center gap-2 rounded-xl text-[14px] font-bold text-white disabled:opacity-50" style={{ background: "var(--brand-primary)" }}>
            <Upload size={16} />{busy ? `Importando ${num(progress ?? 0)} de ${num(rows.length)}…` : `Importar ${num(rows.length)}`}
          </button>
        </div>
      </div>
    );
  }

  const attrs = giroConfig(giro).attrs.map((a) => a.label.toLowerCase()).join(", ");
  return (
    <div className="space-y-3">
      <p className="text-[13px] leading-relaxed text-[var(--tx-mut)]">
        Obligatorias: <b>producto</b>, <b>sku</b> y <b>precio</b>. Opcionales: categoría, marca, código de barras, costo,
        {" "}{attrs}, unidad, piezas por caja, ubicación, proveedor, existencia, mínimo,
        {" "}<b>mayoreo_desde</b> y <b>mayoreo_precio</b>. Para una lista de precios usa <b>precio_</b> y su nombre, como <b>precio_contratista</b>.
      </p>
      <p className="text-[13px] leading-relaxed text-[var(--tx-mut)]">
        Si un SKU ya existe se actualiza, y las celdas vacías no cambian nada. La existencia solo se carga en productos sin movimientos.
      </p>
      <button type="button" onClick={downloadTemplate} className="inline-flex h-11 items-center gap-2 rounded-xl border px-3.5 text-[13px] font-semibold text-[var(--tx-hi)]" style={border}><Download size={15} /> Descargar plantilla</button>
      <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border border-dashed py-8 text-[13px] font-semibold text-[var(--tx-mut)] focus-within:border-[var(--brand-primary)]" style={border}>
        <FileText size={22} /><span>Elegir archivo .csv</span>
        <input type="file" accept=".csv,text/csv,text/plain" className="sr-only" onChange={pickFile} />
      </label>
    </div>
  );
}
