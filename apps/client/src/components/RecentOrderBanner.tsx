'use client';

// Afianza el folio + código de entrega del último pedido tras recargar/reabrir
// la tienda. Antes el código solo vivía en el estado de React del checkout, así
// que al reentrar desaparecía — y un invitado (sin cuenta) no tenía cómo
// recuperarlo, porque el backend no re-expone el deliveryPin en endpoints
// públicos. Esta píldora flotante lee los pedidos persistidos (lib/recentOrders)
// y vuelve a mostrar el código, con el estado refrescado por número.
//
// Theme-agnóstico: se monta una sola vez en app/[slug]/page.tsx junto a
// PaymentReturn, así funciona igual en Mochi/Mundialista/Antojitos/Boutique.

import { useEffect, useState } from 'react';
import { getApiUrl } from '../lib/config';
import {
  dismissRecentOrder,
  getRecentOrders,
  updateRecentOrderStatus,
  type RecentOrder,
} from '../lib/recentOrders';

const API = getApiUrl();

const STATUS_LABEL: Record<string, { t: string; c: string }> = {
  PENDING: { t: 'Recibido', c: '#f59e0b' },
  CONFIRMED: { t: 'Confirmado', c: '#3b82f6' },
  PREPARING: { t: 'En preparación', c: '#8b5cf6' },
  READY: { t: 'Listo', c: '#10b981' },
  ON_THE_WAY: { t: 'En camino', c: '#06b6d4' },
  DELIVERED: { t: 'Entregado', c: '#10b981' },
  CANCELLED: { t: 'Cancelado', c: '#ef4444' },
};

type Props = { slug: string; primary: string };

export default function RecentOrderBanner({ slug, primary }: Props) {
  const [orders, setOrders] = useState<RecentOrder[]>([]);
  const [openOrder, setOpenOrder] = useState<RecentOrder | null>(null);
  const [liveStatus, setLiveStatus] = useState<string | null>(null);

  // Carga inicial desde localStorage (solo en el cliente).
  useEffect(() => {
    setOrders(getRecentOrders(slug));
  }, [slug]);

  // Al abrir el detalle, refrescamos el estado por número y lo persistimos.
  useEffect(() => {
    if (!openOrder) return;
    let stop = false;
    setLiveStatus(openOrder.status ?? null);
    const poll = async () => {
      try {
        const res = await fetch(
          `${API}/api/store/orders/by-number/${encodeURIComponent(openOrder.orderNumber)}?r=${encodeURIComponent(slug)}`,
          { cache: 'no-store' },
        );
        if (res.ok) {
          const d = await res.json();
          if (!stop && d?.status) {
            setLiveStatus(d.status);
            updateRecentOrderStatus(slug, openOrder.orderNumber, d.status);
          }
        }
      } catch {
        /* sin red: mostramos el último estado conocido */
      }
    };
    poll();
    const id = setInterval(poll, 6000);
    return () => { stop = true; clearInterval(id); };
  }, [openOrder, slug]);

  const latest = orders[0];
  if (!latest) return null;

  const status = (liveStatus ?? latest.status) || 'PENDING';
  const st = STATUS_LABEL[status] || STATUS_LABEL.PENDING;
  const pin =
    typeof latest.deliveryPin === 'string' && /^\d{6}$/.test(latest.deliveryPin) ? latest.deliveryPin : null;

  const handleDismiss = (orderNumber: string) => {
    dismissRecentOrder(slug, orderNumber);
    const next = getRecentOrders(slug);
    setOrders(next);
    setOpenOrder(null);
  };

  return (
    <>
      {/* Píldora flotante: discreta, abajo a la izquierda (InstallPWABanner usa
          la derecha). Siempre visible mientras haya un pedido reciente. */}
      {!openOrder && (
        <button
          onClick={() => setOpenOrder(latest)}
          className="fixed left-4 bottom-4 z-[115] flex items-center gap-2 rounded-full bg-white pl-3 pr-4 py-2.5 shadow-xl active:scale-95 transition-all"
          style={{ border: `2px solid ${primary}` }}
          aria-label={`Ver tu pedido reciente #${latest.orderNumber}`}
        >
          <span className="w-2.5 h-2.5 rounded-full animate-pulse shrink-0" style={{ background: st.c }} />
          <span className="text-left leading-tight">
            <span className="block text-[10px] font-black uppercase tracking-widest text-gray-400">Tu pedido</span>
            <span className="block text-sm font-black text-gray-900">
              #{latest.orderNumber} · <span style={{ color: st.c }}>{st.t}</span>
            </span>
          </span>
        </button>
      )}

      {/* Detalle: folio + código de entrega + estado en vivo. */}
      {openOrder && (
        <div
          className="fixed inset-0 z-[135] flex items-end sm:items-center justify-center p-4 sm:p-6"
          onClick={() => setOpenOrder(null)}
        >
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" />
          <div
            className="relative bg-white p-7 rounded-[32px] shadow-2xl max-w-sm w-full text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => setOpenOrder(null)}
              className="absolute right-4 top-4 w-9 h-9 rounded-full flex items-center justify-center text-gray-500"
              style={{ background: '#f3f4f6' }}
              aria-label="Cerrar"
            >
              ✕
            </button>

            <div className="text-5xl mb-2">🧾</div>
            <h2 className="text-xl font-black mb-1">Tu pedido</h2>
            <p className="text-gray-500 mb-4 font-bold">Orden #{openOrder.orderNumber}</p>

            <div className="rounded-2xl p-4 mb-4" style={{ background: `${st.c}14` }}>
              <p className="text-[10px] font-black uppercase tracking-widest text-gray-400 mb-1">Estado</p>
              <p className="text-lg font-black flex items-center justify-center gap-2" style={{ color: st.c }}>
                <span className="w-2 h-2 rounded-full animate-pulse" style={{ background: st.c }} />
                {st.t}
              </p>
            </div>

            {pin && (
              <div className="rounded-2xl p-4 mb-4" style={{ background: `${primary}14`, border: `2px solid ${primary}` }}>
                <p className="text-[10px] font-black uppercase tracking-widest text-gray-500 mb-1">Código de entrega</p>
                <p
                  className="text-3xl font-black tabular-nums"
                  style={{ color: primary, letterSpacing: '0.2em' }}
                  aria-label={`Código de entrega ${pin.split('').join(' ')}`}
                >
                  {pin}
                </p>
                <p className="text-xs text-gray-600 font-bold mt-1">Díctaselo al repartidor al recibir tu pedido.</p>
              </div>
            )}

            <p className="text-xs text-gray-400 mb-5">El estado se actualiza automáticamente.</p>

            <div className="flex flex-col gap-2">
              <button
                onClick={() => setOpenOrder(null)}
                className="w-full py-3.5 rounded-2xl font-black uppercase tracking-widest text-white"
                style={{ background: primary }}
              >
                Cerrar
              </button>
              <button
                onClick={() => handleDismiss(openOrder.orderNumber)}
                className="w-full py-2.5 rounded-2xl font-bold text-sm text-gray-500"
              >
                Ya recibí este pedido
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
