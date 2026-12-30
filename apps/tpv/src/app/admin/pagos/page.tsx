"use client";

import { useEffect, useState } from "react";
import { Banknote, CreditCard, Gift, Landmark, Printer } from "lucide-react";
import { toast } from "sonner";
import api from "@/lib/api";
import { fetchRemoteConfig } from "@/lib/config";
import { paymentSettings, type PaymentMethodId, type PaymentSettings } from "@/lib/payment-settings";
import { AdminScreen, AdminHeader } from "@/components/admin/AdminScreen";
import { TouchButton } from "@/components/ui/TouchButton";

const METHODS: { id: PaymentMethodId; label: string; sub: string; icon: React.ElementType }[] = [
  { id: "CASH", label: "Efectivo", sub: "Calcula el cambio y abre el cajón", icon: Banknote },
  { id: "CARD", label: "Tarjeta", sub: "Terminal o pago con QR", icon: CreditCard },
  { id: "TRANSFER", label: "Transferencia", sub: "SPEI a la cuenta del negocio", icon: Landmark },
  { id: "COURTESY", label: "Cortesía", sub: "Cierra la cuenta sin cobrar; pide permiso o PIN", icon: Gift },
];

export default function PagosAdmin() {
  const [form, setForm] = useState<PaymentSettings | null>(null);
  const [tips, setTips] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  // Siempre del servidor, no de la copia guardada: guardar sobre datos viejos
  // desharía lo que alguien cambió desde otra caja.
  const load = async () => {
    setFailed(false);
    const config = await fetchRemoteConfig(api);
    if (!config) { setFailed(true); return; }
    const current = paymentSettings(config.extra);
    setForm(current);
    setTips([0, 1, 2].map((i) => String(current.tipSuggestions[i] ?? "")));
  };
  useEffect(() => { queueMicrotask(load); }, []);

  const save = async () => {
    if (!form) return;
    setSaving(true);
    try {
      await api.put("/api/tpv/config/payments", {
        ...form,
        tipSuggestions: tips.filter((t) => t.trim() !== "").map(Number),
      });
      await fetchRemoteConfig(api);
      toast.success("Guardado. Las demás cajas lo toman en unos minutos.");
    } catch (e: unknown) {
      const err = e as { response?: { data?: { error?: string } } };
      toast.error(err.response?.data?.error || "No se pudo guardar. Revisa tu conexión.");
    } finally {
      setSaving(false);
    }
  };

  const toggle = (id: PaymentMethodId) => setForm((f) => f && ({
    ...f,
    methods: f.methods.includes(id) ? f.methods.filter((m) => m !== id) : [...f.methods, id],
  }));

  return (
    <AdminScreen maxWidth="max-w-3xl">
      <AdminHeader
        title="Pagos"
        subtitle="Lo que apagues aquí deja de aparecer al cobrar en esta sucursal."
        action={<TouchButton tone="primary" size="lg" onClick={save} disabled={!form || saving} className="px-6">{saving ? "Guardando…" : "Guardar"}</TouchButton>}
      />

      {!form ? (
        <div role="status" className="flex items-center gap-3 text-[15px] text-tx-sec">
          {failed ? "No se pudo cargar. Revisa tu conexión." : "Cargando…"}
          {failed && <TouchButton onClick={load} className="px-4">Reintentar</TouchButton>}
        </div>
      ) : (
        <div className="flex flex-col gap-6">
          <section aria-labelledby="pay-methods">
            <h2 id="pay-methods" className="mb-2 text-[16px] font-semibold text-tx-pri">Formas de pago</h2>
            <div className="divide-y divide-bd rounded-lg border border-bd bg-surf-1">
              {METHODS.map(({ id, label, sub, icon }) => (
                <Row key={id} icon={icon} label={label} sub={sub} checked={form.methods.includes(id)} onChange={() => toggle(id)} />
              ))}
            </div>
          </section>

          <section aria-labelledby="pay-tips">
            <h2 id="pay-tips" className="mb-2 text-[16px] font-semibold text-tx-pri">Propinas que se ofrecen al cobrar</h2>
            <div className="flex flex-wrap gap-3">
              {tips.map((tip, i) => (
                <label key={i} className="flex h-[48px] w-[112px] items-center gap-1 rounded-md border border-bd-strong bg-surf-2 px-3 text-tx-pri focus-within:border-[var(--brand)]">
                  <input
                    aria-label={`Propina ${i + 1} en porcentaje`}
                    inputMode="decimal"
                    value={tip}
                    onChange={(e) => setTips((all) => all.map((t, n) => (n === i ? e.target.value.replace(/[^\d.]/g, "") : t)))}
                    className="h-full w-full min-w-0 bg-transparent text-[17px] font-semibold tabular-nums outline-none"
                  />
                  %
                </label>
              ))}
            </div>
          </section>

          <section aria-labelledby="pay-print">
            <h2 id="pay-print" className="mb-2 text-[16px] font-semibold text-tx-pri">Ticket</h2>
            <div className="rounded-lg border border-bd bg-surf-1">
              <Row
                icon={Printer}
                label="Imprimir al cobrar"
                sub="Apagado, el ticket sale solo si el cajero lo pide"
                checked={form.printReceipt}
                onChange={() => setForm({ ...form, printReceipt: !form.printReceipt })}
              />
            </div>
          </section>
        </div>
      )}
    </AdminScreen>
  );
}

function Row({ icon: Icon, label, sub, checked, onChange }: {
  icon: React.ElementType;
  label: string;
  sub: string;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <button type="button" role="switch" aria-checked={checked} onClick={onChange} className="flex h-[68px] w-full items-center gap-3 px-4 text-left active:bg-surf-hover">
      <Icon size={22} className="shrink-0 text-tx-sec" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block text-[16px] font-semibold text-tx-pri">{label}</span>
        <span className="block truncate text-[14px] text-tx-sec">{sub}</span>
      </span>
      <span aria-hidden className={`flex h-[28px] w-[48px] shrink-0 items-center rounded-full p-1 ${checked ? "justify-end bg-tx-pri" : "justify-start bg-surf-3 ring-1 ring-inset ring-tx-sec"}`}>
        <span className={`h-[20px] w-[20px] rounded-full ${checked ? "bg-surf-0" : "bg-tx-sec"}`} />
      </span>
    </button>
  );
}
