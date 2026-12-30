'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { CardCheckout } from '../lib/marketplaceV1Checkout';

type Controller = { unmount: () => void | Promise<void> };
type Builder = { create: (type: string, target: string, settings: Record<string, unknown>) => Promise<Controller> };
type MPConstructor = new (key: string, options: { locale: string }) => { bricks: () => Builder };
type Submitted = { token?: unknown; payment_method_id?: unknown; issuer_id?: unknown; installments?: unknown;
  payer?: { email?: unknown; identification?: { type?: unknown; number?: unknown } } };
let sdkPromise: Promise<MPConstructor> | null = null;
const getSdk = () => (window as Window & { MercadoPago?: MPConstructor }).MercadoPago;

function loadSdk(): Promise<MPConstructor> {
  const existing = getSdk();
  if (existing) return Promise.resolve(existing);
  if (!sdkPromise) sdkPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://sdk.mercadopago.com/js/v2';
    script.async = true;
    script.onload = () => { const sdk = getSdk(); if (sdk) resolve(sdk); else reject(new Error('SDK')); };
    script.onerror = () => reject(new Error('SDK'));
    document.head.appendChild(script);
  }).catch(error => { sdkPromise = null; throw error; }) as Promise<MPConstructor>;
  return sdkPromise;
}

// El SDK de Mercado Pago aloja los campos sensibles. El sitio solo recibe un
// token efímero y los campos permitidos, nunca número completo ni CVV.
export default function MarketplaceCardBrick({ orderId, trackingToken, apiUrl, config }:
  { orderId: string; trackingToken: string; apiUrl: string; config: CardCheckout }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const container = 'marketplace-card-' + uid;
  const statusContainer = container + '-status';
  const [notice, setNotice] = useState('Cargando formulario seguro…');
  const [attempted, setAttempted] = useState(false);
  const [retry, setRetry] = useState(false);
  const payload = useRef<unknown>(null);
  const submitRef = useRef<(() => Promise<void>) | null>(null);
  const inFlight = useRef(false);

  useEffect(() => {
    let disposed = false;
    let controller: Controller | undefined;
    let screen: Controller | undefined;
    async function start() {
      try {
        const SDK = await loadSdk();
        if (disposed) return;
        const bricks = new SDK(config.publicKey, { locale: 'es-MX' }).bricks();
        const submit = async () => {
          if (disposed || inFlight.current || !payload.current) return;
          inFlight.current = true;
          setAttempted(true); setRetry(false); setNotice('Confirmando tu pago…');
          try {
            const res = await fetch(apiUrl + '/api/marketplace/v1/orders/' + encodeURIComponent(orderId)
              + '/card-payment/' + encodeURIComponent(config.merchantId), {
              method: 'POST', cache: 'no-store',
              headers: { 'Content-Type': 'application/json', 'X-Marketplace-Order-Token': trackingToken },
              body: JSON.stringify(payload.current), signal: AbortSignal.timeout(25000),
            });
            if (!res.ok) {
              if (res.status >= 500) throw new Error('uncertain');
              payload.current = null;
              if (!disposed) setNotice('No se pudo procesar este intento. Consulta el estado del pedido antes de volver a pagar.');
              return;
            }
            const result = await res.json();
            payload.current = null;
            if (disposed) return;
            if (result.status === 'rejected' || result.status === 'cancelled') {
              setNotice(result.rejectionReason === 'INVALID_INSTALLMENTS'
                ? 'Tu tarjeta no acepta el plan de cuotas elegido. El pago no fue aprobado. Verifica el pedido antes de volver a pagar con otro plan de cuotas u otra tarjeta.'
                : 'El pago fue rechazado o cancelado. Verifica el pedido antes de realizar otro pago.');
              return;
            }
            setNotice('Esperando la confirmación de Mercado Pago. No vuelvas a pagar.');
            if (result.challenge && typeof result.paymentId === 'string') {
              screen = await bricks.create('statusScreen', statusContainer, {
                initialization: { paymentId: result.paymentId, additionalInfo: {
                  externalResourceURL: result.challenge.externalResourceURL, creq: result.challenge.creq } },
                callbacks: { onReady: () => {}, onError: () => setNotice('No pudimos abrir la verificación bancaria. Consulta el estado del pedido.') },
              });
              if (disposed) await screen.unmount();
            }
          } catch {
            if (!disposed) { setNotice('No pudimos confirmar la respuesta. Reintenta la misma solicitud, sin ingresar otra tarjeta.'); setRetry(Boolean(payload.current)); }
          } finally { inFlight.current = false; }
        };
        submitRef.current = submit;
        controller = await bricks.create('cardPayment', container, {
          initialization: { amount: Number(config.amount) },
          // Mercado Pago ofrece únicamente los planes de pago disponibles para la tarjeta.
          customization: { paymentMethods: { minInstallments: 1, maxInstallments: 24 } },
          callbacks: {
            onReady: () => { if (!disposed) setNotice(''); },
            onError: () => { if (!disposed && !payload.current) setNotice('No se pudo cargar el formulario seguro.'); },
            onSubmit: async (data: Submitted) => {
              if (disposed || inFlight.current || payload.current) return;
              // Explicit allowlist: never forward SDK extras (including amount).
              payload.current = { token: data.token, payment_method_id: data.payment_method_id, installments: data.installments,
                ...(data.issuer_id == null ? {} : { issuer_id: data.issuer_id }),
                payer: { email: data.payer?.email, ...(data.payer?.identification ? {
                  identification: { type: data.payer.identification.type, number: data.payer.identification.number } } : {}) } };
              await submit();
            },
          },
        });
        if (disposed) await controller.unmount();
      } catch { if (!disposed) setNotice('No se pudo cargar el formulario seguro. No se realizó ningún cargo.'); }
    }
    void start();
    return () => {
      disposed = true;
      payload.current = null;
      submitRef.current = null;
      if (controller) void controller.unmount();
      if (screen) void screen.unmount();
    };
  }, [apiUrl, config.amount, config.merchantId, config.publicKey, container, statusContainer, orderId, trackingToken]);

  return <section className="mb-4 rounded-2xl border border-gray-200 p-4">
    <h3 className="mb-2 text-base font-bold text-gray-900">Pagar con tarjeta</h3>
    <p className="mb-3 text-sm text-gray-600">Total: &#36;{config.amount} MXN · Procesado por Mercado Pago</p>
    <div id={container} hidden={attempted} />
    <div id={statusContainer} />
    {notice && <p role="status" className="mt-2 text-sm text-gray-700">{notice}</p>}
    {retry && <button type="button" onClick={() => void submitRef.current?.()} className="mt-3 w-full rounded-xl bg-gray-900 py-3 text-sm font-bold text-white">Reintentar la misma solicitud</button>}
  </section>;
}
