"use client";

/**
 * /admin/mesas — CRUD de mesas y zonas para la sucursal activa.
 *
 * Este apartado configura el salón del restaurante:
 *   - Crear/editar/borrar ZONAS (Terraza, Barra, Patio…) con icono propio.
 *   - Crear mesas una a una o EN LOTE (prefijo + cantidad) para el alta inicial.
 *   - Definir capacidad (comensales) por mesa.
 *   - Mover una mesa de zona en un tap (chip inline, sin abrir el modal).
 *   - Ver estado en vivo (Disponible / Ocupada / Por limpiar) y liberar a mano
 *     mesas que se quedaron OCUPADAS por órdenes viejas no cerradas.
 *
 * Flow rápido:
 *   - Barra de zonas arriba: filtra el grid y da acceso a crear/editar zonas.
 *   - "+ Nueva mesa" abre un modal; con "Crear varias" das de alta N mesas
 *     numeradas de un golpe (Mesa 1…Mesa 12).
 *   - Las acciones (liberar, asignar zona, borrar) son OPTIMISTAS: el grid
 *     responde al instante y solo refetch tras crear en lote.
 */

import { confirmDialog } from "@/lib/dialogs";
import React, { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import api from "@/lib/api";
import { Check, ChevronDown, Edit3, MapPin, Trash2 } from "lucide-react";
import { AdminScreen, AdminHeader } from "@/components/admin/AdminScreen";
import BaseModal from "@/components/ui/BaseModal";
import { TouchButton } from "@/components/ui/TouchButton";
import { readTablesCache, writeTablesCache } from "@/lib/tables-cache";

type TableStatus = "AVAILABLE" | "OCCUPIED" | "DIRTY";

interface Zone {
  id: string;
  name: string;
  icon?: string | null;
  order?: number;
}

interface TableRow {
  id: string;
  name: string;
  capacity: number;
  status: TableStatus;
  isActive: boolean;
  zone?: { id: string; name: string; icon?: string | null } | null;
  zoneId?: string | null;
}

interface FormState {
  id?: string;
  name: string;
  capacity: number;
  zoneId: string | null;
  // alta en lote (solo al crear)
  bulk: boolean;
  quantity: number;
  startAt: number;
}

interface ZoneForm {
  id?: string;
  name: string;
  icon: string;
}

const SUBMIT = "h-[60px] flex-1 rounded-md bg-[var(--brand)] px-4 text-[16px] font-bold text-[var(--brand-fg)] active:bg-[var(--brand-active)] disabled:bg-surf-3 disabled:text-tx-sec";

const EMPTY_FORM: FormState = { name: "", capacity: 4, zoneId: null, bulk: false, quantity: 4, startAt: 1 };
const EMPTY_ZONE: ZoneForm = { name: "", icon: "" };

// Filtro especial de "sin zona" (las mesas con zoneId null se agrupan aquí).
const NO_ZONE = "__none__";
const ALL_ZONES = "__all__";

// Presets de icono para las zonas — emoji simple, lo que guarda el schema.
const ZONE_ICONS = ["🪑", "🌴", "🛋️", "🍺", "🌿", "☀️", "🏠", "🚪", "🎉", "⭐", "🍽️", "💺", "🪟", "🔥", "🌙", "🏖️"];

const STATUS_LABEL: Record<TableStatus, string> = { AVAILABLE: "Libre", OCCUPIED: "Ocupada", DIRTY: "Por limpiar" };

export default function MesasAdminPage() {
  const [tables, setTables]   = useState<TableRow[]>([]);
  const [zones, setZones]     = useState<Zone[]>([]);
  const [loading, setLoading] = useState(true);

  // Modal de mesa
  const [form, setForm]       = useState<FormState>(EMPTY_FORM);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingId, setEditingId]   = useState<string | null>(null);
  const [saving, setSaving]   = useState(false);

  // Modal de zona
  const [zoneForm, setZoneForm] = useState<ZoneForm>(EMPTY_ZONE);
  const [isZoneFormOpen, setIsZoneFormOpen] = useState(false);
  const [savingZone, setSavingZone] = useState(false);

  // Filtro y acciones inline
  const [activeZone, setActiveZone] = useState<string>(ALL_ZONES);
  const [zonePickerId, setZonePickerId] = useState<string | null>(null);
  const [busyId, setBusyId]   = useState<string | null>(null);

  useEffect(() => { 
    let mounted = true;
    readTablesCache().then(cached => {
      if (!mounted) return;
      if (cached) {
        setTables(cached.tables as any);
        setZones(cached.zones as any);
        if (cached.tables.length > 0) setLoading(false);
      }
      fetchAll(!!cached);
    });
    return () => { mounted = false; };
  }, []);

  async function fetchAll(hasCache = false) {
    if (!hasCache) setLoading(true);
    try {
      const [t, z] = await Promise.all([
        api.get<TableRow[]>("/api/tables"),
        api.get<Zone[]>("/api/zones").catch(() => ({ data: [] as Zone[] })),
      ]);
      const fetchedTables = Array.isArray(t.data) ? t.data : [];
      const fetchedZones = Array.isArray(z.data) ? z.data : [];
      setTables(fetchedTables);
      setZones(fetchedZones);
      await writeTablesCache(fetchedTables as any, fetchedZones as any);
    } catch (err) {
      console.error(err);
      const cached = await readTablesCache();
      if (cached && cached.tables.length > 0) {
        setTables(cached.tables as any);
        setZones(cached.zones as any);
      } else if (!hasCache) {
        toast.error("No pudimos cargar las mesas");
      }
    } finally {
      setLoading(false);
    }
  }

  // ── Derivados ──────────────────────────────────────────────────────────────

  // Conteo de mesas por zona, en vivo (refleja updates optimistas al instante).
  const countByZone = useMemo(() => {
    const map: Record<string, number> = { [NO_ZONE]: 0 };
    for (const t of tables) {
      const k = t.zoneId ?? t.zone?.id ?? NO_ZONE;
      map[k] = (map[k] ?? 0) + 1;
    }
    return map;
  }, [tables]);

  const sortedZones = useMemo(
    () => [...zones].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name)),
    [zones],
  );

  const visibleTables = useMemo(() => {
    if (activeZone === ALL_ZONES) return tables;
    if (activeZone === NO_ZONE) return tables.filter(t => !(t.zoneId ?? t.zone?.id));
    return tables.filter(t => (t.zoneId ?? t.zone?.id) === activeZone);
  }, [tables, activeZone]);

  // Cuando vemos "Todas", agrupamos por zona (incluye "Sin zona" al final).
  const groups = useMemo(() => {
    if (activeZone !== ALL_ZONES) return null;
    const out: { key: string; label: string; icon: string | null; list: TableRow[] }[] = [];
    for (const z of sortedZones) {
      const list = tables.filter(t => (t.zoneId ?? t.zone?.id) === z.id);
      if (list.length) out.push({ key: z.id, label: z.name, icon: z.icon ?? null, list });
    }
    const none = tables.filter(t => !(t.zoneId ?? t.zone?.id));
    if (none.length) out.push({ key: NO_ZONE, label: "Sin zona", icon: null, list: none });
    return out;
  }, [tables, sortedZones, activeZone]);

  const stats = {
    total:     tables.length,
    available: tables.filter(t => t.status === "AVAILABLE").length,
    occupied:  tables.filter(t => t.status === "OCCUPIED").length,
    dirty:     tables.filter(t => t.status === "DIRTY").length,
  };

  // ── Mesa: abrir modal ──────────────────────────────────────────────────────

  function openNew() {
    setEditingId(null);
    setForm({
      ...EMPTY_FORM,
      // Si el usuario está filtrando una zona real, la pre-selecciona.
      zoneId: activeZone !== ALL_ZONES && activeZone !== NO_ZONE ? activeZone : null,
    });
    setIsFormOpen(true);
  }

  function openEdit(t: TableRow) {
    setEditingId(t.id);
    setForm({
      ...EMPTY_FORM,
      id: t.id,
      name: t.name,
      capacity: t.capacity ?? 4,
      zoneId: t.zoneId ?? t.zone?.id ?? null,
    });
    setIsFormOpen(true);
  }

  // ── Mesa: guardar (una o varias) ───────────────────────────────────────────

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    if (!form.name.trim()) { toast.error("Nombre requerido"); return; }
    setSaving(true);

    // Alta en lote: prefijo + cantidad + desde. Secuencial para respetar el
    // UNIQUE(name) por sucursal y poder saltar duplicados sin abortar todo.
    if (!editingId && form.bulk) {
      const qty = Math.max(1, Math.min(50, form.quantity || 1));
      const prefix = form.name.trim();
      const tid = toast.loading(`Creando ${qty} mesas…`);
      let ok = 0, skipped = 0;
      try {
        for (let i = 0; i < qty; i++) {
          const nm = `${prefix} ${form.startAt + i}`.trim();
          try {
            await api.post("/api/tables", { name: nm, capacity: form.capacity, zoneId: form.zoneId || null }, { timeout: 20000 });
            ok++;
          } catch (err: unknown) {
            const e = err as { response?: { status?: number } };
            if (e.response?.status === 409) { skipped++; continue; } // ya existía
            throw err;
          }
        }
        toast.success(
          skipped ? `${ok} mesas creadas · ${skipped} ya existían` : `${ok} mesas creadas`,
          { id: tid },
        );
        closeForm();
        fetchAll();
      } catch (err: unknown) {
        const e = err as { response?: { data?: { error?: string } }; message?: string };
        toast.error("Error tras crear " + ok + ": " + (e.response?.data?.error || e.message || "fallo"), { id: tid });
        fetchAll();
      } finally {
        setSaving(false);
      }
      return;
    }

    // Alta/edición individual.
    const tid = toast.loading(editingId ? "Actualizando mesa…" : "Creando mesa…");
    try {
      const payload = { name: form.name.trim(), capacity: form.capacity, zoneId: form.zoneId || null };
      if (editingId) {
        const { data } = await api.patch<TableRow>(`/api/tables/${editingId}`, payload, { timeout: 20000 });
        setTables(prev => prev.map(t => (t.id === editingId
          ? { ...t, name: data.name, capacity: data.capacity, zoneId: data.zoneId, zone: data.zone }
          : t)));
        toast.success("Mesa actualizada", { id: tid });
      } else {
        const { data } = await api.post<TableRow>("/api/tables", payload, { timeout: 20000 });
        setTables(prev => [...prev, data]);
        toast.success("Mesa creada", { id: tid });
      }
      closeForm();
    } catch (err: unknown) {
      const e = err as { response?: { data?: { error?: string } }; message?: string };
      toast.error("Error: " + (e.response?.data?.error || e.message || "fallo"), { id: tid });
    } finally {
      setSaving(false);
    }
  }

  function closeForm() {
    setIsFormOpen(false);
    setEditingId(null);
    setForm(EMPTY_FORM);
  }

  // ── Mesa: borrar / liberar / asignar zona (optimista) ──────────────────────

  async function handleDelete(t: TableRow) {
    if (!(await confirmDialog({ title: `¿Eliminar ${t.name}?`, message: "Las cuentas pasadas se conservan; la mesa solo deja de verse en el TPV.", confirmLabel: "Eliminar", danger: true }))) return;
    setBusyId(t.id);
    const snapshot = tables;
    setTables(prev => prev.filter(x => x.id !== t.id)); // optimista
    try {
      await api.delete(`/api/tables/${t.id}`, { timeout: 15000 });
      toast.success(`"${t.name}" eliminada`);
    } catch (err: unknown) {
      setTables(snapshot); // rollback
      const e = err as { response?: { data?: { error?: string } } };
      toast.error("No se pudo eliminar: " + (e.response?.data?.error || ""));
    } finally {
      setBusyId(null);
    }
  }

  async function handleRelease(t: TableRow) {
    if (t.status === "AVAILABLE") return;
    setBusyId(t.id);
    const snapshot = tables;
    setTables(prev => prev.map(x => (x.id === t.id ? { ...x, status: "AVAILABLE" } : x))); // optimista
    try {
      await api.patch(`/api/tables/${t.id}`, { status: "AVAILABLE" }, { timeout: 15000 });
      toast.success(`"${t.name}" disponible`);
    } catch (err: unknown) {
      setTables(snapshot);
      const e = err as { response?: { data?: { error?: string } } };
      toast.error("No se pudo liberar: " + (e.response?.data?.error || ""));
    } finally {
      setBusyId(null);
    }
  }

  async function quickAssignZone(t: TableRow, zoneId: string | null) {
    setZonePickerId(null);
    if ((t.zoneId ?? t.zone?.id ?? null) === zoneId) return;
    const snapshot = tables;
    const z = zoneId ? zones.find(zz => zz.id === zoneId) ?? null : null;
    setTables(prev => prev.map(x => (x.id === t.id
      ? { ...x, zoneId, zone: z ? { id: z.id, name: z.name, icon: z.icon } : null }
      : x))); // optimista
    try {
      const { data } = await api.patch<TableRow>(`/api/tables/${t.id}`, { zoneId }, { timeout: 15000 });
      setTables(prev => prev.map(x => (x.id === t.id ? { ...x, zoneId: data.zoneId, zone: data.zone } : x)));
    } catch (err: unknown) {
      setTables(snapshot);
      const e = err as { response?: { data?: { error?: string } } };
      toast.error("No se pudo mover de zona: " + (e.response?.data?.error || ""));
    }
  }

  // ── Zona: CRUD ─────────────────────────────────────────────────────────────

  function openNewZone() {
    setZoneForm(EMPTY_ZONE);
    setIsZoneFormOpen(true);
  }

  function openEditZone(z: Zone) {
    setZoneForm({ id: z.id, name: z.name, icon: z.icon ?? "" });
    setIsZoneFormOpen(true);
  }

  async function handleSaveZone(e: React.FormEvent) {
    e.preventDefault();
    if (savingZone) return;
    if (!zoneForm.name.trim()) { toast.error("Nombre de zona requerido"); return; }
    setSavingZone(true);
    const tid = toast.loading(zoneForm.id ? "Actualizando zona…" : "Creando zona…");
    try {
      const payload = { name: zoneForm.name.trim(), icon: zoneForm.icon || null };
      if (zoneForm.id) {
        const { data } = await api.patch<Zone>(`/api/zones/${zoneForm.id}`, payload, { timeout: 15000 });
        setZones(prev => prev.map(z => (z.id === zoneForm.id ? { ...z, name: data.name, icon: data.icon } : z)));
        // Propaga el rename a las mesas ya cargadas.
        setTables(prev => prev.map(t => (t.zone?.id === zoneForm.id
          ? { ...t, zone: { id: t.zone!.id, name: data.name, icon: data.icon } }
          : t)));
        toast.success("Zona actualizada", { id: tid });
      } else {
        const { data } = await api.post<Zone>("/api/zones", { ...payload, order: zones.length }, { timeout: 15000 });
        setZones(prev => [...prev, data]);
        toast.success("Zona creada", { id: tid });
      }
      setIsZoneFormOpen(false);
      setZoneForm(EMPTY_ZONE);
    } catch (err: unknown) {
      const e = err as { response?: { data?: { error?: string } }; message?: string };
      toast.error("Error: " + (e.response?.data?.error || e.message || "fallo"), { id: tid });
    } finally {
      setSavingZone(false);
    }
  }

  async function handleDeleteZone(z: Zone) {
    const n = countByZone[z.id] ?? 0;
    if (!(await confirmDialog({ title: `¿Eliminar la zona ${z.name}?`, message: n ? `${n === 1 ? "Su mesa queda" : `Sus ${n} mesas quedan`} sin zona; no se borran.` : undefined, confirmLabel: "Eliminar", danger: true }))) return;
    const snapZones = zones, snapTables = tables;
    // optimista: quita la zona y deja sus mesas sin zona.
    setZones(prev => prev.filter(x => x.id !== z.id));
    setTables(prev => prev.map(t => (t.zone?.id === z.id || t.zoneId === z.id ? { ...t, zoneId: null, zone: null } : t)));
    if (activeZone === z.id) setActiveZone(ALL_ZONES);
    try {
      await api.delete(`/api/zones/${z.id}`, { timeout: 15000 });
      toast.success(`Zona "${z.name}" eliminada`);
    } catch (err: unknown) {
      setZones(snapZones); setTables(snapTables);
      const e = err as { response?: { data?: { error?: string } } };
      toast.error("No se pudo eliminar la zona: " + (e.response?.data?.error || ""));
    }
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <AdminScreen onClick={() => setZonePickerId(null)}>
      <AdminHeader
        title="Mesas y zonas"
        subtitle={`${stats.total} mesas · ${stats.available} libres · ${stats.occupied} ocupadas${stats.dirty ? ` · ${stats.dirty} por limpiar` : ""}`}
        action={
          <div className="flex items-center gap-2">
            <TouchButton size="lg" onClick={openNewZone} className="px-5">Nueva zona</TouchButton>
            <TouchButton size="lg" tone="primary" onClick={openNew} className="px-5">Nueva mesa</TouchButton>
          </div>
        }
      />

      {/* Filtro por zona */}
      <div role="group" aria-label="Zona" className="mb-4 flex items-center gap-2 overflow-x-auto pb-1">
        <TouchButton selected={activeZone === ALL_ZONES} onClick={() => setActiveZone(ALL_ZONES)} className="shrink-0 px-4">Todas</TouchButton>
        {sortedZones.map((z) => (
          <TouchButton key={z.id} selected={activeZone === z.id} onClick={() => setActiveZone(z.id)} className="shrink-0 px-4">
            {z.icon ? `${z.icon} ` : ""}{z.name} ({countByZone[z.id] ?? 0})
          </TouchButton>
        ))}
        {(countByZone[NO_ZONE] ?? 0) > 0 && sortedZones.length > 0 && (
          <TouchButton selected={activeZone === NO_ZONE} onClick={() => setActiveZone(NO_ZONE)} className="shrink-0 px-4">Sin zona ({countByZone[NO_ZONE]})</TouchButton>
        )}
        {zones.some((z) => z.id === activeZone) && (
          <TouchButton onClick={() => { const z = zones.find((x) => x.id === activeZone); if (z) openEditZone(z); }} className="flex shrink-0 items-center gap-2 px-4">
            <Edit3 size={16} aria-hidden /> Editar zona
          </TouchButton>
        )}
      </div>

      {loading ? (
        <p role="status" className="py-10 text-center text-[15px] text-tx-sec">Cargando mesas…</p>
      ) : tables.length === 0 ? (
        <EmptyState onCreate={openNew} />
      ) : visibleTables.length === 0 ? (
        <div className="rounded-lg border border-bd bg-surf-1 p-6 text-[15px]">
          <p className="mb-3">Esta zona todavía no tiene mesas.</p>
          <TouchButton onClick={openNew} className="px-5">Agregar mesa aquí</TouchButton>
        </div>
      ) : groups ? (
        // Vista "Todas": secciones por zona.
        <div className="space-y-6">
          {groups.map((g) => (
            <section key={g.key}>
              <h2 className="mb-2 text-[16px] font-semibold">{g.icon ? `${g.icon} ` : ""}{g.label}</h2>
              <TableGrid
                list={g.list} zones={sortedZones} busyId={busyId}
                zonePickerId={zonePickerId} setZonePickerId={setZonePickerId}
                onEdit={openEdit} onRelease={handleRelease} onDelete={handleDelete} onAssign={quickAssignZone}
              />
            </section>
          ))}
        </div>
      ) : (
        // Vista filtrada por una zona concreta.
        <TableGrid
          list={visibleTables} zones={sortedZones} busyId={busyId}
          zonePickerId={zonePickerId} setZonePickerId={setZonePickerId}
          onEdit={openEdit} onRelease={handleRelease} onDelete={handleDelete} onAssign={quickAssignZone}
        />
      )}

      {/* ── Modal mesa ── */}
      {isFormOpen && (
        <BaseModal
          open
          top
          busy={saving}
          onClose={closeForm}
          title={editingId ? "Editar mesa" : form.bulk ? "Crear varias mesas" : "Nueva mesa"}
          footer={
            <button type="submit" form="table-form" disabled={saving} className={SUBMIT}>
              {saving ? "Guardando…" : editingId ? "Guardar cambios" : form.bulk ? `Crear ${Math.max(1, Math.min(50, form.quantity || 1))} mesas` : "Crear mesa"}
            </button>
          }
        >
          <form id="table-form" onSubmit={handleSave} className="flex flex-col gap-4">
            {/* Toggle alta en lote (solo al crear) */}
            {!editingId && (
              <div role="group" aria-label="Cuántas" className="grid grid-cols-2 gap-2">
                <TouchButton selected={!form.bulk} onClick={() => setForm({ ...form, bulk: false })}>Una mesa</TouchButton>
                <TouchButton selected={form.bulk} onClick={() => setForm({ ...form, bulk: true })}>Varias</TouchButton>
              </div>
            )}

            <div className="space-y-4">
              <div className="space-y-1.5">
                <label className="block text-[14px] text-tx-sec">
                  {form.bulk ? "Prefijo" : "Nombre"}
                </label>
                <input
                  required
                  autoFocus
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder={form.bulk ? "Ej. Mesa, Barra, Terraza" : "Ej. Mesa 1, Barra A, Terraza 3"}
                  className="w-full h-[52px] rounded-md border border-bd-strong bg-surf-2 px-5 text-[16px] text-tx-pri focus:outline-none focus:border-[var(--brand)]"
                />
              </div>

              {/* Cantidad + desde (solo lote) */}
              {form.bulk && (
                <div className="grid grid-cols-2 gap-4">
                  <NumberStepper
                    label="Cantidad" value={form.quantity} min={1} max={50}
                    onChange={(v) => setForm({ ...form, quantity: v })}
                  />
                  <NumberStepper
                    label="Empezar desde" value={form.startAt} min={0} max={999}
                    onChange={(v) => setForm({ ...form, startAt: v })}
                  />
                </div>
              )}

              {form.bulk && form.name.trim() && (
                <div className="text-xs text-tx-sec font-bold bg-iris-soft border border-iris-glow rounded-xl px-4 py-3">
                  Creará:{" "}
                  <span className="text-iris-500">
                    {form.name.trim()} {form.startAt}
                    {form.quantity > 1 && <>, {form.name.trim()} {form.startAt + 1}</>}
                    {form.quantity > 2 && <span className="text-tx-sec"> … </span>}
                    {form.quantity > 2 && <>{form.name.trim()} {form.startAt + form.quantity - 1}</>}
                  </span>
                  <span className="text-tx-sec"> · {Math.max(1, Math.min(50, form.quantity || 1))} mesas</span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-4">
                <NumberStepper
                  label="Comensales" value={form.capacity} min={1} max={50}
                  onChange={(v) => setForm({ ...form, capacity: v })}
                />
                <div className="space-y-1.5">
                  <label className="block text-[14px] text-tx-sec">Zona</label>
                  <div className="relative">
                    <select
                      value={form.zoneId ?? ""}
                      onChange={(e) => setForm({ ...form, zoneId: e.target.value || null })}
                      className="w-full h-[52px] rounded-md border border-bd-strong bg-surf-2 pl-5 pr-10 text-[16px] text-tx-pri focus:outline-none focus:border-[var(--brand)] appearance-none"
                    >
                      <option value="">Sin zona</option>
                      {sortedZones.map((z) => (
                        <option key={z.id} value={z.id}>{z.icon ? `${z.icon} ` : ""}{z.name}</option>
                      ))}
                    </select>
                    <ChevronDown size={16} className="absolute right-4 top-1/2 -translate-y-1/2 text-tx-sec pointer-events-none" />
                  </div>
                </div>
              </div>
            </div>

          </form>
        </BaseModal>
      )}

      {/* ── Modal zona ── */}
      {isZoneFormOpen && (
        <BaseModal
          open
          top
          busy={savingZone}
          onClose={() => setIsZoneFormOpen(false)}
          title={zoneForm.id ? "Editar zona" : "Nueva zona"}
          footer={
            <>
              {zoneForm.id && (
                <TouchButton size="lg" tone="danger" onClick={() => { const z = zones.find(zz => zz.id === zoneForm.id); if (z) { setIsZoneFormOpen(false); handleDeleteZone(z); } }} className="px-5">Eliminar</TouchButton>
              )}
              <button type="submit" form="zone-form" disabled={savingZone} className={SUBMIT}>
                {savingZone ? "Guardando…" : zoneForm.id ? "Guardar zona" : "Crear zona"}
              </button>
            </>
          }
        >
          <form id="zone-form" onSubmit={handleSaveZone} className="flex flex-col gap-4">
            <div className="space-y-1.5">
              <label className="block text-[14px] text-tx-sec">Nombre de la zona</label>
              <input
                required
                autoFocus
                value={zoneForm.name}
                onChange={(e) => setZoneForm({ ...zoneForm, name: e.target.value })}
                placeholder="Ej. Terraza, Barra, Patio, Salón VIP"
                className="w-full h-[52px] rounded-md border border-bd-strong bg-surf-2 px-5 text-[16px] text-tx-pri focus:outline-none focus:border-[var(--brand)]"
              />
            </div>

            <div className="space-y-2">
              <label className="block text-[14px] text-tx-sec">Icono (opcional)</label>
              <div className="grid grid-cols-6 gap-2 sm:grid-cols-9">
                <button
                  type="button"
                  onClick={() => setZoneForm({ ...zoneForm, icon: "" })}
                  className={`h-11 rounded-xl flex items-center justify-center text-xs font-bold transition-all ${!zoneForm.icon ? "bg-iris-500 text-iris-fg" : "bg-[var(--surface-1)] border border-white/5 text-tx-sec hover:border-white/20"}`}
                  title="Sin icono"
                >
                  <MapPin size={16} />
                </button>
                {ZONE_ICONS.map((emo) => (
                  <button
                    type="button"
                    key={emo}
                    onClick={() => setZoneForm({ ...zoneForm, icon: emo })}
                    className={`h-11 rounded-xl flex items-center justify-center text-lg transition-all ${zoneForm.icon === emo ? "bg-iris-soft border border-iris-500 scale-105" : "bg-[var(--surface-1)] border border-white/5 hover:border-white/20"}`}
                  >
                    {emo}
                  </button>
                ))}
              </div>
            </div>

          </form>
        </BaseModal>
      )}
    </AdminScreen>
  );
}

// ── Grid de mesas ─────────────────────────────────────────────────────────────

function TableGrid({
  list, zones, busyId, zonePickerId, setZonePickerId,
  onEdit, onRelease, onDelete, onAssign,
}: {
  list: TableRow[];
  zones: Zone[];
  busyId: string | null;
  zonePickerId: string | null;
  setZonePickerId: (id: string | null) => void;
  onEdit: (t: TableRow) => void;
  onRelease: (t: TableRow) => void;
  onDelete: (t: TableRow) => void;
  onAssign: (t: TableRow, zoneId: string | null) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {list.map((t) => {
        const pickerOpen = zonePickerId === t.id;
        return (
          <article key={t.id} className="relative rounded-lg border border-bd bg-surf-1 p-3">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="min-w-0 truncate text-[17px] font-semibold">{t.name}</h3>
              <span className={`shrink-0 rounded-md px-2 py-0.5 text-[13px] font-semibold ${t.status === "AVAILABLE" ? "text-tx-sec" : "border border-[var(--warning)] bg-warning-soft"}`}>
                {STATUS_LABEL[t.status] ?? STATUS_LABEL.AVAILABLE}
              </span>
            </div>
            <p className="mb-3 text-[14px] text-tx-sec">{t.capacity ?? 4} personas</p>

            <div className="flex gap-2">
              <TouchButton disabled={busyId === t.id} onClick={() => onEdit(t)} className="flex-1">Editar</TouchButton>
              {t.status !== "AVAILABLE" && (
                <TouchButton disabled={busyId === t.id} onClick={() => onRelease(t)} className="flex-1">Liberar</TouchButton>
              )}
              {zones.length > 0 && (
                <div className="relative flex-1">
                  <TouchButton
                    aria-expanded={pickerOpen}
                    onClick={(e) => { e.stopPropagation(); setZonePickerId(pickerOpen ? null : t.id); }}
                    className="flex w-full items-center justify-center gap-1"
                  >
                    <span className="truncate">{t.zone?.name ?? "Sin zona"}</span> <ChevronDown size={16} aria-hidden />
                  </TouchButton>
                  {pickerOpen && (
                    <div onClick={(e) => e.stopPropagation()} className="absolute right-0 top-full z-30 mt-1 max-h-60 w-48 overflow-y-auto rounded-md border border-bd-strong bg-surf-1 p-1.5 shadow-lg">
                      <ZonePickerItem label="Sin zona" active={!(t.zoneId ?? t.zone?.id)} onClick={() => onAssign(t, null)} />
                      {zones.map((z) => (
                        <ZonePickerItem key={z.id} label={z.name} emoji={z.icon || undefined} active={(t.zoneId ?? t.zone?.id) === z.id} onClick={() => onAssign(t, z.id)} />
                      ))}
                    </div>
                  )}
                </div>
              )}
              <TouchButton disabled={busyId === t.id} onClick={() => onDelete(t)} aria-label={`Eliminar ${t.name}`} className="flex w-[48px] shrink-0 items-center justify-center">
                <Trash2 size={18} aria-hidden />
              </TouchButton>
            </div>
          </article>
        );
      })}
    </div>
  );
}

function ZonePickerItem({ label, emoji, active, onClick }: {
  label: string; emoji?: string; active: boolean; onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className="flex h-[44px] w-full items-center gap-2 rounded-md px-3 text-left text-[15px] font-semibold active:bg-surf-hover"
    >
      {emoji && <span aria-hidden>{emoji}</span>}
      <span className="flex-1 truncate">{label}</span>
      {active && <Check size={18} className="shrink-0" aria-label="Actual" />}
    </button>
  );
}

// ── Stepper numérico reutilizable ─────────────────────────────────────────────

function NumberStepper({ label, value, min, max, onChange }: {
  label: string; value: number; min: number; max: number; onChange: (v: number) => void;
}) {
  const clamp = (v: number) => Math.max(min, Math.min(max, v));
  return (
    <div className="space-y-1.5">
      <label className="block text-[14px] text-tx-sec">{label}</label>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => onChange(clamp(value - 1))}
          className="h-[52px] w-[48px] shrink-0 rounded-md border border-bd-strong bg-surf-2 text-[20px] font-semibold text-tx-pri active:bg-surf-hover"
          aria-label={`Menos: ${label}`}
        >−</button>
        <input
          type="number"
          min={min}
          max={max}
          value={value}
          onChange={(e) => onChange(clamp(parseInt(e.target.value, 10) || min))}
          className="flex-1 w-full h-[52px] rounded-md border border-bd-strong bg-surf-2 px-3 text-center text-[17px] font-semibold text-tx-pri focus:outline-none focus:border-[var(--brand)]"
        />
        <button
          type="button"
          onClick={() => onChange(clamp(value + 1))}
          className="h-[52px] w-[48px] shrink-0 rounded-md border border-bd-strong bg-surf-2 text-[20px] font-semibold text-tx-pri active:bg-surf-hover"
          aria-label={`Más: ${label}`}
        >+</button>
      </div>
    </div>
  );
}

function EmptyState({ onCreate }: { onCreate: () => void }) {
  return (
    <div className="rounded-lg border border-bd bg-surf-1 p-6">
      <h2 className="text-[17px] font-semibold">Todavía no hay mesas</h2>
      <p className="mb-4 mt-1 text-[15px] text-tx-sec">Con “Varias” creas todas las del salón de una vez: Mesa 1, Mesa 2, Mesa 3…</p>
      <TouchButton onClick={onCreate} className="px-5">Crear mesas</TouchButton>
    </div>
  );
}
