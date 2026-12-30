import { parseTipSuggestions } from "@/lib/tip-suggestions";

export type PaymentMethodId = "CASH" | "CARD" | "TRANSFER" | "COURTESY";

export interface PaymentSettings {
  /** Métodos que ofrece la caja. "Empleado" no va aquí: depende de la nómina. */
  methods: PaymentMethodId[];
  tipSuggestions: number[];
  /** El cobro abre con "Con ticket" ya elegido. */
  printReceipt: boolean;
}

const ALL: PaymentMethodId[] = ["CASH", "CARD", "TRANSFER", "COURTESY"];

/** Lee los ajustes de cobro de la configuración remota de la sucursal. Una
 *  sucursal que nunca los guardó (o con datos dañados) ofrece todo: la caja no
 *  puede quedarse sin forma de cobrar. */
export function paymentSettings(extra: Record<string, unknown> | undefined): PaymentSettings {
  const raw = extra?.paymentMethods;
  const chosen = Array.isArray(raw) ? ALL.filter((m) => raw.includes(m)) : ALL;
  return {
    methods: chosen.some((m) => m !== "COURTESY") ? chosen : ALL,
    tipSuggestions: parseTipSuggestions(extra?.tipSuggestions),
    printReceipt: extra?.printReceipt === true,
  };
}
