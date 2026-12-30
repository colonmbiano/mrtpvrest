"use client";
import React, { useState } from "react";
import api from "@/lib/api";
import { TouchButton } from "@/components/ui/TouchButton";
import { money } from "@/lib/format";
import type { TransferAccount } from "./types";

const errorText = (e: unknown, fallback: string) =>
  (e as { response?: { data?: { error?: string } } })?.response?.data?.error || fallback;

/** Tarjeta y transferencia. Con una cuenta ya guardada ofrece además el link de
 *  Mercado Pago. */
export function DigitalPanel({ method, orderId, amount, orderTotal, transferAccount, onPaidOnline }: {
  method: "CARD" | "TRANSFER";
  orderId?: string | null;
  /** Total con propina. */
  amount: number;
  /** Total de la cuenta en el servidor: es lo que cobra el link. */
  orderTotal: number;
  transferAccount: TransferAccount | null;
  onPaidOnline: () => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState<"link" | "sync" | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const createLink = async () => {
    setBusy("link");
    setMessage(null);
    try {
      const { data } = await api.post(`/api/orders/${orderId}/mercadopago-link`);
      if (data?.checkoutUrl) setUrl(data.checkoutUrl);
    } catch (e) {
      setMessage(errorText(e, "No se pudo crear el link de Mercado Pago."));
    } finally {
      setBusy(null);
    }
  };

  const checkPayment = async () => {
    setBusy("sync");
    setMessage(null);
    try {
      const { data } = await api.post(`/api/orders/${orderId}/mercadopago-sync`);
      if (data?.paid) return onPaidOnline();
      setMessage("Mercado Pago todavía no reporta este pago.");
    } catch (e) {
      setMessage(errorText(e, "No se pudo consultar Mercado Pago."));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto">
      {method === "CARD" ? (
        <p className="max-w-[46ch] text-[17px] leading-relaxed">
          Cobra <b className="tabular-nums">{money(amount)}</b> en tu terminal. Registra el cobro aquí cuando salga aprobado.
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {transferAccount && (
            <div>
              <div className="text-[15px] text-tx-sec">
                {[transferAccount.bank, transferAccount.holder].filter(Boolean).join(" · ") || "Cuenta del negocio"}
              </div>
              <div className="select-text break-all text-[24px] font-bold tabular-nums">{transferAccount.number}</div>
            </div>
          )}
          <p className="max-w-[46ch] text-[17px] leading-relaxed">
            Registra el cobro cuando los <b className="tabular-nums">{money(amount)}</b> ya aparezcan en la cuenta del negocio.
          </p>
        </div>
      )}

      {orderId && (
        <div className="flex flex-col gap-3 border-t border-bd pt-4">
          <div className="text-[15px] font-semibold">También puede pagar con Mercado Pago</div>
          <div className="flex flex-wrap gap-2">
            <TouchButton onClick={() => void createLink()} disabled={busy !== null} className="px-4">
              {busy === "link" ? "Creando link…" : url ? "Crear otro link" : "Crear link de pago"}
            </TouchButton>
            <TouchButton onClick={() => void checkPayment()} disabled={busy !== null} className="px-4">
              {busy === "sync" ? "Consultando…" : "Ver si ya pagó"}
            </TouchButton>
          </div>
          {amount > orderTotal && (
            <p className="text-[14px] text-tx-sec">El link cobra {money(orderTotal)}, sin la propina.</p>
          )}
          {message && <p role="status" className="text-[15px] font-semibold">{message}</p>}
          {url && (
            <div className="flex items-center gap-4">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(url)}`}
                alt="Código QR del link de Mercado Pago"
                width={144}
                height={144}
                className="shrink-0 rounded-md bg-white p-2"
              />
              <TouchButton
                className="px-4"
                onClick={() => {
                  void navigator.clipboard?.writeText(url);
                  setMessage("Link copiado.");
                }}
              >
                Copiar link
              </TouchButton>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
