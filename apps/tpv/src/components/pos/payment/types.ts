export interface PaymentItem {
  name: string;
  quantity: number;
  subtotal: number;
  /** Comensal al que se le asignó; null = compartido entre todos. */
  seatNumber?: number | null;
}

export interface PaymentTip {
  /** Porcentaje aplicado (10/15/20...). */
  percent: number;
  amount: number;
}

/** Un renglón de cobro: cuánto entra por cada método. */
export interface PaymentTender {
  method: string;
  amount: number;
}

/** Cuenta dividida: una entrada por persona, en el mismo orden en cada lista. */
export interface PaymentSplit {
  kind: "EQUAL" | "BY_SEAT";
  amounts: number[];
  methods: string[];
  /** Número de asiento de cada persona (solo BY_SEAT). */
  seats?: number[];
}

/** Todo lo que el cajero decidió en la pantalla de cobro. */
export interface PaymentCharge {
  /** CASH, CARD, TRANSFER, COURTESY, EMPLOYEE_ACCOUNT o MIXED (ver `payments`). */
  method: string;
  tip?: PaymentTip;
  /** Repartidor elegido aquí; null si no aplica o ya estaba asignado. */
  driverId: string | null;
  printReceipt: boolean;
  /** Cobro a cuenta de empleado. discountPct null = el configurado en el servidor. */
  account?: { employeeId: string; discountPct: number | null };
  /** Desglose por método. Presente solo cuando method === "MIXED". */
  payments?: PaymentTender[];
  split?: PaymentSplit;
  /** Solo en cobros autorizados con PIN de supervisor. null = PIN validado sin
   *  servidor (no hay token). undefined = no hizo falta autorización. */
  overrideToken?: string | null;
}

/** Lo que el servidor confirmó. Si cambia el total (promociones), el cambio se
 *  calcula con este y no con el de la pantalla. */
export interface PaymentResult {
  total?: number;
}

/** Cuenta del negocio para recibir transferencias (la misma del ticket). */
export interface TransferAccount {
  bank?: string | null;
  holder?: string | null;
  number: string;
}

/** Lee la cuenta del formato de ticket; null si el negocio no la configuró. */
export function transferAccountFrom(cfg: {
  showTransferData?: boolean | null;
  transferBank?: string | null;
  transferAccountName?: string | null;
  transferAccountNumber?: string | null;
} | null | undefined): TransferAccount | null {
  const number = cfg?.transferAccountNumber?.trim();
  if (!cfg?.showTransferData || !number) return null;
  return { bank: cfg.transferBank, holder: cfg.transferAccountName, number };
}
