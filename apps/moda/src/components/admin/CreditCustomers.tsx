"use client";

import { useCallback, useEffect, useState } from "react";
import { UserPlus } from "lucide-react";
import { DataCard, EmptyState } from "@/components/admin/atoms";
import { money } from "@/lib/admin-format";
import api from "@/lib/admin-api";
import type { Customer } from "@/lib/retail";

const field = "h-11 rounded-xl border bg-[var(--surf-1)] px-3 text-[13px] text-[var(--tx-hi)] outline-none focus:border-[var(--brand-primary)]";
const bd = { borderColor: "var(--bd-1)" };

/** Clientes registrados: cuánto deben y hasta cuánto se les fía. Los abonos se
 *  reciben en la caja, para que el efectivo entre al corte. */
export default function CreditCustomers() {
  const [list, setList] = useState<Customer[] | null>(null);
  const [q, setQ] = useState("");
  const [debt, setDebt] = useState(false);
  const [edit, setEdit] = useState<{ id: string; limit: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    const qs = new URLSearchParams({ limit: "200" });
    if (q.trim()) qs.set("q", q.trim());
    if (debt) qs.set("debt", "1");
    try { const r = await api.get<Customer[]>(`/api/retail/v1/customers?${qs}`); setList(Array.isArray(r.data) ? r.data : []); setErr(""); }
    catch (e) { setList([]); setErr((e as { message?: string })?.message || "No se pudieron cargar los clientes."); }
  }, [q, debt]);
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [load]);

  const save = async () => {
    if (!edit) return;
    setBusy(true); setErr("");
    try { await api.put(`/api/retail/v1/customers/${edit.id}`, { creditLimit: Number(edit.limit) || 0 }); setEdit(null); await load(); }
    catch (e) { setErr((e as { message?: string })?.message || "No se pudo guardar el límite."); }
    finally { setBusy(false); }
  };
  const owed = (list || []).reduce((n, c) => n + Number(c.balance || 0), 0);

  return (
    <DataCard title="Clientes con crédito" className="mt-4" action={
      <div className="flex flex-wrap items-center gap-2">
        <input aria-label="Buscar cliente registrado" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nombre, teléfono o RFC" className={field} style={bd} />
        <label className="flex h-11 items-center gap-2 text-[13px] text-[var(--tx-mut)]"><input type="checkbox" checked={debt} onChange={(e) => setDebt(e.target.checked)} className="h-5 w-5" />Solo los que deben</label>
      </div>}>
      {err && <p role="alert" className="mb-3 rounded-xl px-3 py-2 text-[13px] font-semibold" style={{ background: "var(--err-soft)", color: "var(--err)" }}>{err}</p>}
      {list === null ? <p className="py-6 text-center text-[13px] text-[var(--tx-mut)]">Cargando…</p>
        : !list.length ? <EmptyState icon={UserPlus} title={q || debt ? "Nadie coincide" : "Aún no registras clientes"} hint={q || debt ? "Cambia la búsqueda." : "Se dan de alta en la caja, en Clientes. Ahí también se reciben sus abonos."} />
        : <>
          <p className="mb-2 text-[13px] text-[var(--tx-mut)]">Te deben <b className="tnum text-[var(--tx-hi)]">{money(owed)}</b></p>
          <div className="overflow-x-auto"><table className="w-full min-w-[560px] text-left text-[13px]">
            <thead><tr className="border-b text-[11px] font-semibold uppercase tracking-wide text-[var(--tx-mut)]" style={bd}><th className="py-2.5 pr-3">Cliente</th><th className="py-2.5 pr-3">Teléfono</th><th className="py-2.5 pr-3 text-right">Debe</th><th className="py-2.5 text-right">Límite</th></tr></thead>
            <tbody>{list.map((c) => (
              <tr key={c.id} className="border-b" style={bd}>
                <td className="py-2.5 pr-3 font-semibold text-[var(--tx-hi)]">{c.name}</td>
                <td className="tnum py-2.5 pr-3 text-[var(--tx-mut)]">{c.phone || "—"}</td>
                <td className="tnum py-2.5 pr-3 text-right font-bold" style={{ color: Number(c.balance) > 0 ? "var(--err)" : "var(--tx-mut)" }}>{money(Number(c.balance || 0))}</td>
                <td className="py-1.5 text-right">{edit?.id === c.id ? (
                  <form className="inline-flex gap-2" onSubmit={(e) => { e.preventDefault(); save(); }}>
                    <input autoFocus aria-label={`Límite de ${c.name}`} inputMode="decimal" value={edit.limit} onChange={(e) => setEdit({ ...edit, limit: e.target.value.replace(/[^\d.]/g, "") })} className={field + " w-28 text-right"} style={bd} />
                    <button type="submit" disabled={busy} className="h-11 rounded-xl px-3 font-bold text-white disabled:opacity-50" style={{ background: "var(--brand-primary)" }}>Guardar</button>
                    <button type="button" onClick={() => setEdit(null)} className="h-11 rounded-xl px-2 text-[var(--tx-mut)]">Cancelar</button>
                  </form>
                ) : <button type="button" onClick={() => setEdit({ id: c.id, limit: String(Number(c.creditLimit || 0)) })} className="tnum h-11 rounded-xl px-2 font-semibold text-[var(--brand-dark)] underline">{money(Number(c.creditLimit || 0))}</button>}</td>
              </tr>))}</tbody>
          </table></div></>}
    </DataCard>
  );
}
