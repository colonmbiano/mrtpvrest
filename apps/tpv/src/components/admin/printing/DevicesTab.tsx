"use client";

/**
 * DevicesTab — alta/edición de impresoras físicas Y pantallas KDS en un
 * único formulario. Reemplaza el formulario inline de /admin/impresoras +
 * el KDSConfigModal: un toggle "Es pantalla KDS" ramifica los pocos campos
 * que difieren (estaciones vigiladas vs rol/conexión).
 */

import React, { useEffect, useState } from "react";
import { toast } from "sonner";
import api from "@/lib/api";
import { Monitor, Printer as PrinterIcon, Network, Usb, Bluetooth, Trash2, Edit3, Plus, Power } from "lucide-react";
import { printTestTicket, isValidIPv4, type PrinterStation } from "@/lib/printer-tcp";
import { formatDisplayName } from "@/lib/formatDisplayName";
import WebUsbPrinterCard from "./WebUsbPrinterCard";
import { isWebUsbAvailable, hasUsablePairedPrinter, pairUsbPrinter } from "@/lib/printer-usb";
import {
  isAndroidBluetoothAvailable, listPairedBluetoothPrinters, openBluetoothSettings,
  discoverPrinters, pairPrinter, normalizeBluetoothAddress, rememberBluetoothPrinter, type PairedBluetoothPrinter,
} from "@/lib/printer-bluetooth";

interface Printer {
  id: string;
  name: string;
  connectionType: "USB" | "NETWORK" | "BLUETOOTH";
  ip?: string | null;
  port?: number | null;
  type: string;
  isVirtual?: boolean;
  stations?: string[];
  supportsCashDrawer?: boolean;
  bluetoothAddress?: string | null;
  isActive?: boolean;
}

interface FormState {
  id?: string;
  name: string;
  isKDS: boolean;
  connectionType: "USB" | "NETWORK" | "BLUETOOTH";
  ip: string;
  port: number;
  type: string;
  stations: string[];
  supportsCashDrawer: boolean;
  bluetoothAddress: string;
  isActive: boolean;
}

const STATIONS: Array<{ code: string; label: string }> = [
  { code: "KITCHEN", label: "Cocina" },
  { code: "BAR", label: "Barra" },
  { code: "GRILL", label: "Plancha" },
  { code: "FRYER", label: "Freidora" },
];

const EMPTY_FORM: FormState = {
  name: "",
  isKDS: false,
  connectionType: "NETWORK",
  ip: "",
  port: 9100,
  type: "CASHIER",
  stations: STATIONS.map((s) => s.code),
  supportsCashDrawer: false,
  bluetoothAddress: "",
  isActive: true,
};

const isKdsPrinter = (p: Printer) => Boolean(p.isVirtual) || p.ip === "0.0.0.0" || (p.stations?.length ?? 0) > 0;

// Limpia la IP mientras se teclea: comas → puntos (typo común) y fuera todo
// lo que no sea dígito o punto. Un espacio o letra colados hacen que Android
// trate la IP como hostname y el connect truene con "No address associated
// with hostname".
const sanitizeIpInput = (value: string) => value.replace(/,/g, ".").replace(/[^\d.]/g, "");

export default function DevicesTab() {
  const [printers, setPrinters] = useState<Printer[]>([]);
  const [loading, setLoading] = useState(true);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [bluetoothAvailable, setBluetoothAvailable] = useState(false);
  const [paired, setPaired] = useState<PairedBluetoothPrinter[]>([]);
  const [listingPaired, setListingPaired] = useState(false);
  const [pairedMessage, setPairedMessage] = useState("");

  const fetchPrinters = async () => {
    setLoading(true);
    try {
      const { data } = await api.get("/api/printers");
      setPrinters(Array.isArray(data) ? data : []);
    } catch {
      setPrinters([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) { fetchPrinters(); setBluetoothAvailable(isAndroidBluetoothAvailable()); }
    });
    return () => { cancelled = true; };
  }, []);

  const openNew = (kds: boolean) => {
    setEditingId(null);
    setForm({ ...EMPTY_FORM, isKDS: kds, type: kds ? "KITCHEN" : "CASHIER" });
    setIsFormOpen(true);
  };

  const openEdit = (p: Printer) => {
    const kds = isKdsPrinter(p);
    setEditingId(p.id);
    setForm({
      id: p.id,
      name: p.name,
      isKDS: kds,
      connectionType: p.connectionType || "NETWORK",
      ip: p.ip && p.ip !== "0.0.0.0" ? p.ip : "",
      port: p.port || 9100,
      type: p.type || (kds ? "KITCHEN" : "CASHIER"),
      stations: p.stations && p.stations.length > 0 ? p.stations : STATIONS.map((s) => s.code),
      supportsCashDrawer: Boolean(p.supportsCashDrawer),
      bluetoothAddress: p.bluetoothAddress || "",
      isActive: p.isActive !== false,
    });
    setIsFormOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    // Validación de IP antes de mandar nada: KDS puede ir sin IP (socket),
    // pero si trae algo —o si es impresora NETWORK— debe ser IPv4 válida.
    const ip = sanitizeIpInput(form.ip);
    const ipRequired = !form.isKDS && form.connectionType === "NETWORK";
    if ((ipRequired || (form.isKDS && ip.length > 0)) && !isValidIPv4(ip)) {
      toast.error("IP inválida: usa solo números y puntos, ej. 192.168.1.84 (sin espacios ni letras)");
      return;
    }
    if (!form.isKDS && form.connectionType === "BLUETOOTH") {
      if (!bluetoothAvailable) { toast.error("Actualiza la app Android del TPV para configurar Bluetooth."); return; }
      try { normalizeBluetoothAddress(form.bluetoothAddress); }
      catch (error) { toast.error((error as Error).message); return; }
    }
    setSaving(true);
    const tid = toast.loading(editingId ? "Actualizando dispositivo…" : "Guardando dispositivo…");
    try {
      const payload: Record<string, unknown> = form.isKDS
        ? {
            name: form.name,
            connectionType: "NETWORK",
            ip: ip || "0.0.0.0",
            port: form.port || 9100,
            type: form.stations[0] || "KITCHEN",
            stations: form.stations,
            isActive: form.isActive,
          }
        : {
            name: form.name,
            connectionType: form.connectionType,
            ip: form.connectionType === "NETWORK" ? ip : null,
            port: form.port || 9100,
            type: form.type,
            stations: [],
            supportsCashDrawer: form.type === "CASHIER" ? form.supportsCashDrawer : false,
            bluetoothAddress: form.connectionType === "BLUETOOTH" ? normalizeBluetoothAddress(form.bluetoothAddress) : null,
            isActive: form.isActive,
          };

      if (editingId) {
        await api.put(`/api/printers/${editingId}`, payload, { timeout: 20000 });
        toast.success("Dispositivo actualizado", { id: tid });
      } else {
        await api.post("/api/printers", payload, { timeout: 20000 });
        toast.success("Dispositivo creado", { id: tid });
      }
      // Esta tablet es la dueña de la impresora BT: la sigue usando (y mostrando
      // sus errores) aunque Android tarde en reportarla como vinculada.
      if (!form.isKDS && form.connectionType === "BLUETOOTH") rememberBluetoothPrinter(form.bluetoothAddress);
      setIsFormOpen(false);
      setEditingId(null);
      setForm(EMPTY_FORM);
      fetchPrinters();
      if (typeof window !== "undefined") window.dispatchEvent(new Event("printers-changed"));
    } catch (err: unknown) {
      const e = err as { code?: string; response?: { data?: { error?: string } }; message?: string };
      const msg =
        e?.code === "ECONNABORTED"
          ? "Servidor no respondió a tiempo. Reintenta."
          : e?.response?.data?.error || e?.message || "fallo";
      toast.error("Error: " + msg, { id: tid });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm("¿Eliminar este dispositivo?")) return;
    try {
      await api.delete(`/api/printers/${id}`);
      toast.success("Dispositivo eliminado");
      fetchPrinters();
      if (typeof window !== "undefined") window.dispatchEvent(new Event("printers-changed"));
    } catch {
      toast.error("Error eliminando dispositivo");
    }
  };

  const handleToggleActive = async (p: Printer) => {
    if (togglingId) return;
    const nextActive = p.isActive === false;
    setTogglingId(p.id);
    const tid = toast.loading(nextActive ? "Activando dispositivo…" : "Desactivando dispositivo…");
    try {
      const kds = isKdsPrinter(p);
      const payload: Record<string, unknown> = kds
        ? {
            name: p.name,
            connectionType: "NETWORK",
            ip: p.ip || "0.0.0.0",
            port: p.port || 9100,
            type: p.type || "KITCHEN",
            stations: p.stations || [],
            isActive: nextActive,
          }
        : {
            name: p.name,
            connectionType: p.connectionType || "NETWORK",
            ip: p.connectionType === "NETWORK" ? (p.ip || null) : null,
            port: p.port || 9100,
            type: p.type || "CASHIER",
            stations: [],
            supportsCashDrawer: p.type === "CASHIER" ? Boolean(p.supportsCashDrawer) : false,
            bluetoothAddress: p.connectionType === "BLUETOOTH" ? p.bluetoothAddress || null : null,
            isActive: nextActive,
          };
      await api.put(`/api/printers/${p.id}`, payload, { timeout: 20000 });
      toast.success(nextActive ? "Dispositivo activado" : "Dispositivo desactivado", { id: tid });
      fetchPrinters();
      if (typeof window !== "undefined") window.dispatchEvent(new Event("printers-changed"));
    } catch (err: unknown) {
      const e = err as { response?: { data?: { error?: string } }; message?: string };
      toast.error("Error: " + (e?.response?.data?.error || e?.message || "no se pudo cambiar el estado"), { id: tid });
    } finally {
      setTogglingId(null);
    }
  };

  const handleTest = async (p: Printer) => {
    if (isKdsPrinter(p) && (!p.ip || p.ip === "0.0.0.0")) {
      toast.success("KDS virtual: recibe por socket, no requiere prueba TCP.");
      return;
    }
    // USB en navegador (Chrome/Edge): imprime por WebUSB contra la térmica local.
    // Si aún no hay una vinculada, este click (gesto del usuario) abre el diálogo
    // para elegirla y luego imprime la prueba.
    if (p.connectionType === "USB") {
      if (!isWebUsbAvailable()) {
        toast.error("La impresión USB desde navegador necesita Chrome o Edge de escritorio (WebUSB).");
        return;
      }
      setTestingId(p.id);
      try {
        if (!(await hasUsablePairedPrinter())) {
          await pairUsbPrinter();
        }
        await printTestTicket({ ip: "0.0.0.0", port: 9100 }, (p.type as PrinterStation) || "CASHIER");
        toast.success("Prueba enviada a la impresora USB");
      } catch (err) {
        const e = err as { name?: string; message?: string };
        if (e?.name === "NotFoundError") toast.message("No se seleccionó ninguna impresora.");
        else toast.error("Error en prueba: " + (e?.message || "fallo USB"));
      } finally {
        setTestingId(null);
      }
      return;
    }
    if (p.connectionType === "NETWORK" && !p.ip) {
      toast.error("Dispositivo NETWORK sin IP configurada");
      return;
    }
    setTestingId(p.id);
    toast.success("Enviando impresión de prueba...");
    try {
      await printTestTicket({ ip: p.ip || "", port: p.port, connectionType: p.connectionType, bluetoothAddress: p.bluetoothAddress }, (p.type as PrinterStation) || "KITCHEN");
      toast.success("Prueba enviada correctamente");
    } catch (err) {
      const e = err as { message?: string };
      toast.error("Error en prueba: " + (e?.message || "fallo TCP"));
    } finally {
      setTestingId(null);
    }
  };

  const [nearby, setNearby] = useState<PairedBluetoothPrinter[]>([]);
  const [busyBT, setBusyBT] = useState(false);
  const showPaired = async () => {
    setListingPaired(true);
    try {
      const devices = await listPairedBluetoothPrinters();
      setPaired(devices);
      setNearby(old => old.filter(d => !devices.some(p => p.address === d.address)));
      setPairedMessage(devices.length ? "Elige un dispositivo vinculado." : "Sin equipos vinculados. Activa el modo de vinculación y pulsa Buscar cercanas.");
    } catch (error) { setPaired([]); setPairedMessage((error as Error).message); }
    finally { setListingPaired(false); }
  };

  useEffect(() => {
    if (!isFormOpen || form.isKDS || form.connectionType !== "BLUETOOTH" || !bluetoothAvailable) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setNearby([]);
      void showPaired();
    });
    const refresh = () => { if (!document.hidden) void showPaired(); };
    document.addEventListener("visibilitychange", refresh);
    return () => { cancelled = true; document.removeEventListener("visibilitychange", refresh); };
  }, [isFormOpen, form.isKDS, form.connectionType, bluetoothAvailable]);

  const bluetoothAction = async (device?: PairedBluetoothPrinter) => {
    setBusyBT(true);
    setPairedMessage(device ? "Confirma la vinculación en Android." : "Buscando hasta 18 segundos…");
    try {
      if (device) {
        await pairPrinter(device.address);
        await showPaired();
        setForm(f => ({ ...f, bluetoothAddress: device.address, name: f.name || device.name }));
      } else {
        setNearby([]);
        const results = await discoverPrinters();
        setNearby(results);
        setPairedMessage(results.length ? "Elige tu impresora por nombre y dirección." : "Sin equipos nuevos. Revisa las vinculadas o activa el modo de vinculación de la impresora.");
      }
    } catch (e) {
      setPairedMessage((e as {code?:string}).code === "UNIMPLEMENTED" ? "Actualiza el APK para buscar o usa los ajustes Bluetooth." : (e as Error).message);
    } finally { setBusyBT(false); }
  };

  const toggleStation = (code: string) => {
    setForm((f) => {
      const has = f.stations.includes(code);
      const next = has ? f.stations.filter((c) => c !== code) : [...f.stations, code];
      return { ...f, stations: next.length === 0 ? f.stations : next };
    });
  };

  return (
    <div>
      {/* Impresora local por WebUSB — solo se renderiza en navegador de escritorio
          (Chrome/Edge). En el APK nativo la impresión sigue por TCP de red. */}
      <WebUsbPrinterCard />

      <div className="flex justify-end gap-3 mb-6">
        <button
          onClick={() => openNew(true)}
          className="flex items-center gap-2 bg-[var(--surface-1)] border border-white/5 text-zinc-300 px-5 py-3 rounded-2xl font-bold transition-all hover:bg-[var(--surface-2)] active:scale-95"
        >
          <Monitor size={18} className="text-iris-500" /> + Nuevo KDS
        </button>
        <button
          onClick={() => openNew(false)}
          className="flex items-center gap-2 bg-iris-500 text-iris-fg px-6 py-3 rounded-2xl font-black uppercase tracking-widest text-xs transition-all hover:scale-105 active:scale-95 shadow-lg"
        >
          <Plus size={18} /> Nueva Impresora
        </button>
      </div>

      {loading ? (
        <div className="flex flex-col items-center justify-center py-20 gap-4">
          <div
            className="w-12 h-12 border-4 rounded-full animate-spin"
            style={{ borderColor: "var(--brand-soft)", borderTopColor: "var(--brand)" }}
          />
          <span className="text-zinc-500 font-bold uppercase tracking-widest text-[10px]">Sincronizando…</span>
        </div>
      ) : printers.length === 0 ? (
        <div className="bg-[var(--surface-1)] rounded-[2.5rem] p-20 border border-white/5 text-center">
          <div className="w-20 h-20 bg-zinc-900 rounded-3xl flex items-center justify-center mx-auto mb-6 text-zinc-700">
            <PrinterIcon size={40} />
          </div>
          <h3 className="text-xl font-black text-white mb-2">Sin hardware configurado</h3>
          <p className="text-zinc-500 max-w-xs mx-auto text-sm font-medium">Agrega una impresora de tickets o una pantalla KDS para cocina.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {printers.map((p) => {
            const kds = isKdsPrinter(p);
            const active = p.isActive !== false;
            return (
              <div
                key={p.id}
                className={`group relative bg-[var(--surface-1)] p-6 rounded-[2rem] border transition-all ${
                  active ? "border-white/5 hover:border-iris-glow" : "border-amber-500/30 opacity-75"
                }`}
              >
                <div className="flex justify-between items-start gap-2 mb-6">
                  <div className={`w-14 h-14 rounded-2xl flex items-center justify-center shrink-0 ${kds ? "bg-emerald-500/10 text-emerald-500" : "bg-iris-soft text-iris-500"}`}>
                    {kds ? <Monitor size={24} /> : <PrinterIcon size={24} />}
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    <span className={`text-[10px] font-semibold uppercase tracking-widest px-3 py-1.5 rounded-xl ${kds ? "bg-emerald-500/10 text-emerald-500" : "bg-iris-soft text-iris-500"}`}>
                      {kds && p.stations && p.stations.length > 0 ? p.stations.join(" · ") : p.type}
                    </span>
                    <button
                      type="button"
                      disabled={togglingId === p.id}
                      onClick={() => handleToggleActive(p)}
                      aria-label={active ? `Desactivar ${p.name}` : `Activar ${p.name}`}
                      className={`inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-widest px-3 py-1.5 rounded-xl border transition-all active:scale-95 disabled:opacity-50 ${
                        active
                          ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-400 hover:bg-emerald-500/20"
                          : "bg-amber-500/15 border-amber-500/40 text-amber-300 hover:bg-amber-500/25"
                      }`}
                    >
                      <Power size={12} />
                      {togglingId === p.id ? "…" : active ? "Activa" : "Inactiva"}
                    </button>
                  </div>
                </div>
                <div className="mb-8">
                  <h3 className="text-lg font-black text-white tracking-tight mb-1">{formatDisplayName(p.name)}</h3>
                  <div className="flex items-center gap-2 text-zinc-500 text-xs font-bold">
                    {p.connectionType === "NETWORK" ? (
                      <><Network size={14} className="text-zinc-600" /><span>{kds && (!p.ip || p.ip === "0.0.0.0") ? "Virtual / Cloud" : p.ip}</span></>
                    ) : p.connectionType === "USB" ? (
                      <><Usb size={14} className="text-zinc-600" /><span>USB Local</span></>
                    ) : (
                      <><Bluetooth size={14} className="text-zinc-600" /><span>Bluetooth · {p.bluetoothAddress || "Sin vincular"}</span></>
                    )}
                  </div>
                  {!active && (
                    <p className="mt-2 text-[11px] font-semibold text-amber-300/90">
                      Desactivada · no recibe tickets ni comandas
                    </p>
                  )}
                </div>
                <div className="flex flex-col gap-3">
                  <button
                    onClick={() => handleTest(p)}
                    disabled={testingId === p.id}
                    className="w-full h-12 bg-white/5 hover:bg-white/10 text-zinc-300 rounded-xl text-xs font-semibold uppercase tracking-widest transition-all disabled:opacity-50"
                  >
                    {testingId === p.id ? "Conectando..." : kds && (!p.ip || p.ip === "0.0.0.0") ? "KDS por socket" : "Test de Impresión"}
                  </button>
                  <div className="flex gap-2">
                    <button aria-label={`Editar ${p.name}`} onClick={() => openEdit(p)} className="flex-1 h-12 bg-zinc-900 hover:bg-zinc-800 text-zinc-400 rounded-xl flex items-center justify-center transition-all">
                      <Edit3 size={18} />
                    </button>
                    <button aria-label={`Eliminar ${p.name}`} onClick={() => handleDelete(p.id)} className="flex-1 h-12 bg-red-500/5 hover:bg-red-500/10 text-red-500/50 hover:text-red-500 rounded-xl flex items-center justify-center transition-all">
                      <Trash2 size={18} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {isFormOpen && (
        <div className="fixed inset-0 z-[150] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <form onSubmit={handleSave} className="w-full max-w-lg bg-[var(--bg)] p-8 rounded-[2rem] border border-white/10 shadow-2xl space-y-6 max-h-[92vh] overflow-y-auto scrollbar-hide">
            <div>
              <h2 className="text-2xl font-black text-white tracking-tight mb-1">
                {editingId ? "Editar dispositivo" : form.isKDS ? "Nueva pantalla KDS" : "Nueva impresora"}
              </h2>
              <p className="text-xs text-zinc-500 font-bold uppercase tracking-widest">{form.isKDS ? "Pantalla de cocina · TCP/Socket" : "Hardware físico"}</p>
            </div>

            {/* Toggle KDS / Impresora */}
            <div className="grid grid-cols-2 gap-3">
              <button type="button" onClick={() => setForm({ ...form, isKDS: false, type: "CASHIER" })}
                className="flex flex-col items-start gap-1 p-4 rounded-2xl border transition-all active:scale-95 text-left"
                style={{ background: !form.isKDS ? "var(--brand-soft)" : "var(--surface-1)", borderColor: !form.isKDS ? "var(--brand)" : "rgba(255,255,255,0.05)" }}>
                <span className="text-sm font-semibold text-white">Impresora física</span>
                <span className="text-[10px] font-bold text-zinc-500">Térmica ESC/POS</span>
              </button>
              <button type="button" onClick={() => setForm({ ...form, isKDS: true, type: "KITCHEN" })}
                className="flex flex-col items-start gap-1 p-4 rounded-2xl border transition-all active:scale-95 text-left"
                style={{ background: form.isKDS ? "var(--brand-soft)" : "var(--surface-1)", borderColor: form.isKDS ? "var(--brand)" : "rgba(255,255,255,0.05)" }}>
                <span className="text-sm font-semibold text-white">Pantalla KDS</span>
                <span className="text-[10px] font-bold text-zinc-500">Tablet de cocina</span>
              </button>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold text-zinc-500 uppercase tracking-wider ml-1">Nombre</label>
              <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="w-full h-14 bg-[var(--surface-1)] border border-white/5 rounded-2xl px-5 text-white font-bold focus:outline-none focus:border-[var(--brand)]"
                placeholder={form.isKDS ? "Ej. KDS Parrilla" : "Ej. Comandas Cocina"} />
            </div>

            {!form.isKDS && (
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label htmlFor="printer-role" className="text-[11px] font-semibold text-zinc-500 uppercase tracking-wider ml-1">Rol</label>
                  <select id="printer-role" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}
                    className="w-full h-14 bg-[var(--surface-1)] border border-white/5 rounded-2xl px-5 text-white font-bold focus:outline-none focus:border-[var(--brand)] appearance-none">
                    <option value="CASHIER">Caja / Recibos</option>
                    <option value="KITCHEN">Cocina</option>
                    <option value="BAR">Barra / Drinks</option>
                    <option value="GRILL">Plancha</option>
                    <option value="FRYER">Freidora</option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="printer-connection" className="text-[11px] font-semibold text-zinc-500 uppercase tracking-wider ml-1">Conexión</label>
                  <select id="printer-connection" value={form.connectionType} onChange={(e) => setForm({ ...form, connectionType: e.target.value as FormState["connectionType"] })}
                    className="w-full h-14 bg-[var(--surface-1)] border border-white/5 rounded-2xl px-5 text-white font-bold focus:outline-none focus:border-[var(--brand)] appearance-none">
                    <option value="NETWORK">Ethernet / WiFi</option>
                    <option value="USB">USB Local</option>
                    <option value="BLUETOOTH">Bluetooth · app Android</option>
                  </select>
                </div>
              </div>
            )}

            {!form.isKDS && form.connectionType === "BLUETOOTH" && (
              <div className="space-y-3">
                <p className="text-sm">Enciende tu impresora. Admite impresoras ESC/POS con Bluetooth clásico (SPP).</p>
                {!bluetoothAvailable && <p role="status">Abre el TPV en la app Android actualizada. El navegador no admite esta conexión.</p>}
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="rounded-xl bg-orange-500 p-3 text-black" disabled={!bluetoothAvailable || busyBT || listingPaired} onClick={() => bluetoothAction()}>Buscar cercanas</button>
                  <button type="button" disabled={!bluetoothAvailable || busyBT} className="rounded-xl border border-white/10 p-3 disabled:opacity-50" onClick={() => openBluetoothSettings().catch(error => toast.error(error.message))}>Abrir ajustes Bluetooth</button>
                  <button type="button" disabled={!bluetoothAvailable || listingPaired || busyBT} className="rounded-xl border border-white/10 p-3 disabled:opacity-50" onClick={showPaired}>{listingPaired ? "Consultando…" : "Mostrar vinculadas"}</button>
                </div>
                {nearby.map(d => <button key={d.address} type="button" disabled={busyBT || d.bleOnly} className="block rounded-xl border p-3" onClick={() => bluetoothAction(d)}>{d.bleOnly ? "Solo BLE · incompatible" : "Vincular"} · {d.name} · {d.address}</button>)}
                <label htmlFor="bluetooth-printer" className="block text-sm">Impresora vinculada</label>
                <select id="bluetooth-printer" value={form.bluetoothAddress} disabled={!bluetoothAvailable} onChange={e => setForm({ ...form, bluetoothAddress: e.target.value })} className="w-full h-14 bg-[var(--surface-1)] border border-white/10 rounded-2xl px-4 text-white" required>
                  <option value="">Selecciona tu impresora</option>
                  {form.bluetoothAddress && !paired.some(p => p.address === form.bluetoothAddress) && <option value={form.bluetoothAddress}>{form.bluetoothAddress} (guardada)</option>}
                  {paired.map(p => <option key={p.address} disabled={p.bleOnly} value={p.address}>{p.bleOnly ? "Solo BLE · incompatible · " : ""}{p.name} · {p.address}</option>)}
                </select>
                {pairedMessage && <p role="status" className="text-sm">{pairedMessage}</p>}
                <p className="text-sm">Guarda la configuración y envía un ticket de prueba. La impresora debe estar libre en otros equipos.</p>
              </div>
            )}

            {form.isKDS && (
              <div className="space-y-2.5">
                <label className="text-[11px] font-semibold text-zinc-500 uppercase tracking-wider ml-1">Estaciones que vigila</label>
                <div className="grid grid-cols-2 gap-2">
                  {STATIONS.map((s) => {
                    const active = form.stations.includes(s.code);
                    return (
                      <button key={s.code} type="button" onClick={() => toggleStation(s.code)}
                        className="flex items-center gap-3 p-3 rounded-xl border transition-all active:scale-95"
                        style={{ background: active ? "var(--brand-soft)" : "var(--surface-1)", borderColor: active ? "var(--brand)" : "rgba(255,255,255,0.05)" }}>
                        <span className="w-3 h-3 rounded-full" style={{ background: active ? "var(--brand)" : "rgba(255,255,255,0.10)" }} />
                        <span className="text-sm font-semibold text-white">{s.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {(form.isKDS || form.connectionType === "NETWORK") && (
              <div className="grid grid-cols-3 gap-4">
                <div className="col-span-2 space-y-1.5">
                  <label className="text-[11px] font-semibold text-zinc-500 uppercase tracking-wider ml-1">
                    {form.isKDS ? "IP local de la tablet" : "Dirección IP"}
                  </label>
                  <input value={form.ip} onChange={(e) => setForm({ ...form, ip: sanitizeIpInput(e.target.value) })}
                    inputMode="decimal" autoComplete="off"
                    className="w-full h-14 bg-[var(--surface-1)] border border-white/5 rounded-2xl px-5 text-white font-bold focus:outline-none focus:border-[var(--brand)]"
                    placeholder={form.isKDS ? "192.168.1.x (vacío = solo socket)" : "192.168.1..."} required={!form.isKDS} />
                </div>
                <div className="space-y-1.5">
                  <label className="text-[11px] font-semibold text-zinc-500 uppercase tracking-wider ml-1">Puerto</label>
                  <input type="number" value={form.port} onChange={(e) => setForm({ ...form, port: parseInt(e.target.value, 10) || 9100 })}
                    className="w-full h-14 bg-[var(--surface-1)] border border-white/5 rounded-2xl px-5 text-white font-bold focus:outline-none focus:border-[var(--brand)]" />
                </div>
              </div>
            )}

            {!form.isKDS && form.type === "CASHIER" && (
              <button type="button" onClick={() => setForm({ ...form, supportsCashDrawer: !form.supportsCashDrawer })}
                className="w-full flex items-center justify-between p-4 rounded-2xl bg-[var(--surface-1)] border border-white/5">
                <span className="text-sm font-bold text-zinc-300">Cajón de dinero conectado</span>
                <div className={`w-11 h-6 rounded-full relative transition-colors ${form.supportsCashDrawer ? "bg-iris-500" : "bg-zinc-700"}`}>
                  <div className={`absolute top-1 w-4 h-4 rounded-full bg-white transition-all ${form.supportsCashDrawer ? "right-1" : "left-1"}`} />
                </div>
              </button>
            )}

            <button
              type="button"
              role="switch"
              aria-checked={form.isActive}
              onClick={() => setForm({ ...form, isActive: !form.isActive })}
              className="w-full flex items-center justify-between p-4 rounded-2xl bg-[var(--surface-1)] border border-white/5"
            >
              <div className="text-left">
                <span className="block text-sm font-bold text-zinc-200">Dispositivo activo</span>
                <span className="block text-[11px] text-zinc-500">
                  {form.isActive ? "Recibe tickets y comandas normalmente" : "Pausado · no recibe tickets ni comandas"}
                </span>
              </div>
              <div className={`w-11 h-6 rounded-full relative transition-colors shrink-0 ${form.isActive ? "bg-emerald-500" : "bg-zinc-700"}`}>
                <div className={`absolute top-1 w-4 h-4 rounded-full bg-white transition-all ${form.isActive ? "right-1" : "left-1"}`} />
              </div>
            </button>

            {editingId && (
              <button type="button" onClick={() => { const p = printers.find((x) => x.id === editingId); if (p) handleTest(p); }}
                disabled={testingId === editingId}
                className="w-full h-12 rounded-2xl bg-white/5 hover:bg-white/10 text-iris-500 border border-iris-glow font-semibold uppercase tracking-widest text-xs active:scale-95 transition-transform disabled:opacity-50">
                {testingId === editingId ? "Enviando…" : "🖨️ Test de Impresión"}
              </button>
            )}

            <div className="flex gap-3 pt-2">
              <button type="button" onClick={() => setIsFormOpen(false)} disabled={saving || busyBT} className="flex-1 h-14 rounded-2xl bg-zinc-900 text-zinc-400 font-bold hover:text-white disabled:opacity-40">
                Cancelar
              </button>
              <button type="submit" disabled={saving || busyBT || (!form.isKDS && form.connectionType === "BLUETOOTH" && (!bluetoothAvailable || listingPaired || !paired.some(d => !d.bleOnly && d.address === form.bluetoothAddress)))} className="flex-[2] h-14 rounded-2xl bg-iris-500 text-iris-fg font-black uppercase tracking-widest text-xs active:scale-95 transition-transform disabled:opacity-60 flex items-center justify-center gap-2">
                {saving ? "Guardando…" : editingId ? "Guardar cambios" : "Guardar"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
