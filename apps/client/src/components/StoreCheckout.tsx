'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useCart } from '../lib/cartStore';
import { authHeader } from '../lib/customerAuth';
import { cartShareUrl } from '../lib/cartLink';
import { getApiUrl, getMarketplaceApiUrl, isMarketplaceCatalogEnabled } from '../lib/config';
import {
  buildOrderBody, buildQuoteBody, checkAddress, checkCustomer, checkMarketplaceEligibility, moneyCents, newIdempotencyKey,
  placeOrder, requestQuote, saveAddress, type CardCheckout,
} from '../lib/marketplaceV1Checkout';
import MarketplaceTrackingModal from './MarketplaceTrackingModal';
import MarketplaceSavedAddresses from './MarketplaceSavedAddresses';
import { useMarketplaceMerchant } from './MarketplaceMerchantProvider';
import { computeDeliveryPreview, type DeliveryConfig } from '../lib/delivery';
import { MapLocationPicker } from './MapLocationPicker';
import { useMoney } from './StoreLocaleContext';
import { generateWhatsAppOrderMessage } from '../lib/waOrderMessage';
import { saveRecentOrder } from '../lib/recentOrders';

const API = getApiUrl();
// fmt viene de useMoney() (moneda/locale del tenant).

type OrderType = 'DELIVERY' | 'TAKEOUT' | 'DINE_IN';

type StoreCheckoutProps = {
  open: boolean;
  onClose: () => void;
  slug: string;
  primary: string;
  locations?: any[];
  delivery?: DeliveryConfig | null;
  minOrderAmount?: number;
  onlinePayment?: boolean;
  initialOrderType?: OrderType;
  whatsappOrder?: { enabled: boolean; number: string | null };
  lockedTable?: string | null;
  lockedTableToken?: string | null;
  lockedLocationId?: string | null;
  collectorId?: string;
};

const STATUS_LABEL: Record<string, { t: string; c: string }> = {
  PENDING:    { t: 'Recibido', c: '#f59e0b' },
  CONFIRMED:  { t: 'Confirmado', c: '#3b82f6' },
  PREPARING:  { t: 'En preparación', c: '#8b5cf6' },
  READY:      { t: 'Listo', c: '#10b981' },
  ON_THE_WAY: { t: 'En camino', c: '#06b6d4' },
  DELIVERED:  { t: 'Entregado', c: '#10b981' },
  CANCELLED:  { t: 'Cancelado', c: '#ef4444' },
};

export default function StoreCheckout({
  open, onClose, slug, primary, locations = [], delivery, minOrderAmount = 0, onlinePayment = false,
  initialOrderType = 'DELIVERY', whatsappOrder,
  lockedTable = null, lockedTableToken = null, lockedLocationId = null, collectorId,
}: StoreCheckoutProps) {
  // Llegó por QR de mesa. Con token firmado la mesa puede no tener número en el
  // nombre ("Barra"), así que el candado NO puede depender de la etiqueta.
  const fromTableQr = !!(lockedTable || lockedTableToken);
  const fmt = useMoney();
  const lines = useCart(s => s.lines);
  const total = useCart(s => s.total());
  const add = useCart(s => s.add);
  const remove = useCart(s => s.remove);
  const clear = useCart(s => s.clear);

  // Datos del cliente
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [orderNotes, setOrderNotes] = useState('');
  // Pedido v1 aceptado: abre el seguimiento en lugar de la pantalla legacy.
  const [v1Tracking, setV1Tracking] = useState<{ orderId: string; orderNumber?: string; trackingToken: string; fulfillment?: 'PICKUP' | 'DELIVERY'; pickupPin?: string; deliveryPin?: string; checkoutUrl?: string; cardCheckout?: CardCheckout } | null>(null);
  // Clave de idempotencia del intento actual. Un reintento con los mismos datos reusa la clave.
  const v1Attempt = useRef<{ key: string; signature: string } | null>(null);
  // Envío cotizado por el servidor para esta dirección y este carrito (pesos). Sustituye la
  // estimación local, que no conoce las zonas de la tienda.
  const [v1Fee, setV1Fee] = useState<{ key: string; fee: number } | null>(null);
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [geoStatus, setGeoStatus] = useState<'' | 'loading' | 'ok' | 'error'>('');

  // Tipo de pedido + sucursal
  const [orderType, setOrderType] = useState<OrderType>(fromTableQr ? 'DINE_IN' : initialOrderType);
  const [tableNumber, setTableNumber] = useState(lockedTable || '');
  const [locationId, setLocationId] = useState<string>(lockedLocationId || locations[0]?.id || '');
  const selectedLocation = locations.find(l => l.id === locationId) || locations[0] || null;

  // Pago
  const [cardMode, setCardMode] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'CARD' | 'TRANSFER' | 'ONLINE'>('CASH');

  // Cupón
  const [couponCode, setCouponCode] = useState('');
  const [coupon, setCoupon] = useState<{ code: string; discount: number; description?: string } | null>(null);
  const [couponMsg, setCouponMsg] = useState('');

  // Propina
  const [tip, setTip] = useState(0);
  const [tipPct, setTipPct] = useState<number | null>(0);

  // Lealtad
  const [loyaltyCode, setLoyaltyCode] = useState('');
  const [loyalty, setLoyalty] = useState<{ name: string; points: number; qrCode: string } | null>(null);
  const [loyaltyMsg, setLoyaltyMsg] = useState('');

  // Recompensas canjeables por puntos (lealtad Fase 3). Se cargan al
  // identificarse el cliente; el canje real lo valida y consume el backend.
  type StoreReward = {
    id: string; name: string; description?: string | null; pointsCost: number;
    discountAmount: number | null; menuItem: { id: string; name: string } | null;
  };
  const [rewards, setRewards] = useState<StoreReward[]>([]);
  const [rewardId, setRewardId] = useState<string | null>(null);
  useEffect(() => {
    if (!loyalty) { setRewards([]); setRewardId(null); return; }
    let cancelled = false;
    fetch(`${API}/api/store/rewards?r=${encodeURIComponent(slug)}`)
      .then(r => (r.ok ? r.json() : []))
      .then(data => { if (!cancelled && Array.isArray(data)) setRewards(data); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [loyalty, slug]);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState<any>(null);
  const [liveStatus, setLiveStatus] = useState<string>('PENDING');
  // Pedido de mesa por QR a una mesa libre: el personal confirma que hay gente
  // sentada antes de mandarlo a cocina (ver store.routes POST /orders).
  const [liveAwaitingTable, setLiveAwaitingTable] = useState(false);

  // Registro rápido: recordamos los datos del cliente en el dispositivo para
  // que no tenga que volver a escribirlos. Sin cuenta ni contraseña.
  const PROFILE_KEY = `mrtpv:customer:${slug}`;
  const [saveInfo, setSaveInfo] = useState(true);
  const [savedName, setSavedName] = useState('');
  // Checkout exprés: cliente que regresa con datos completos ve un resumen
  // "revisar → pagar"; "Editar mis datos" (editData) despliega el formulario.
  const [editData, setEditData] = useState(false);
  const [shared, setShared] = useState(false);

  // Al abrir el checkout, rellenamos con el perfil guardado (si existe).
  useEffect(() => {
    if (!open) return;
    setEditData(false); // cada apertura arranca en modo exprés si hay perfil
    try {
      const raw = localStorage.getItem(PROFILE_KEY);
      if (!raw) return;
      const p = JSON.parse(raw);
      setSavedName(p.name || '');
      setCustomerName(prev => prev || p.name || '');
      setCustomerPhone(prev => prev || p.phone || '');
      setDeliveryAddress(prev => prev || p.address || '');
      if (p.coords?.lat && p.coords?.lng) setCoords(prev => prev || p.coords);
    } catch {}
  }, [open, PROFILE_KEY]);

  const persistProfile = () => {
    try {
      if (saveInfo) {
        localStorage.setItem(PROFILE_KEY, JSON.stringify({
          name: customerName.trim(), phone: customerPhone.trim(),
          address: deliveryAddress.trim(), coords,
        }));
      } else {
        localStorage.removeItem(PROFILE_KEY);
      }
    } catch {}
  };

  const forgetProfile = () => {
    try { localStorage.removeItem(PROFILE_KEY); } catch {}
    setSavedName(''); setSaveInfo(false);
    setCustomerName(''); setCustomerPhone(''); setDeliveryAddress('');
  };

  // Compartir el carrito por link (deep-link que rehidrata la tienda al abrirlo).
  // navigator.share en móvil; fallback a copiar al portapapeles.
  const shareCart = async () => {
    const url = cartShareUrl(slug, lines);
    try {
      if (typeof navigator !== 'undefined' && (navigator as any).share) {
        await (navigator as any).share({ title: 'Mi pedido', url });
        return;
      }
    } catch { return; /* el usuario canceló el diálogo de compartir */ }
    try {
      await navigator.clipboard.writeText(url);
      setShared(true);
      setTimeout(() => setShared(false), 2500);
    } catch {}
  };

  // Tipos de pedido permitidos por la sucursal
  const allowed: OrderType[] = useMemo(() => {
    const l = selectedLocation;
    const a: OrderType[] = [];
    if (!l || l.hasDelivery !== false) a.push('DELIVERY');
    if (!l || l.hasTakeaway !== false) a.push('TAKEOUT');
    if (!l || l.hasTableMap !== false) a.push('DINE_IN');
    return a.length ? a : ['DELIVERY'];
  }, [selectedLocation]);

  // Con mesa fija (QR) el tipo no se corrige: el pedido es DINE_IN sí o sí.
  useEffect(() => { if (!fromTableQr && !allowed.includes(orderType)) setOrderType(allowed[0]); }, [allowed]); // eslint-disable-line

  const isDelivery = orderType === 'DELIVERY';
  // Pedido en mesa: el comensal está sentado en el local. Todo lo que asume
  // "el pedido va hacia el cliente" (pagar al recibir, mandar por WhatsApp,
  // teléfono para localizarlo) sobra o confunde, así que el checkout se adapta.
  const isDineIn = orderType === 'DINE_IN';
  // Si el cliente eligió "pagar en línea" y luego cambia a mesa, el botón deja
  // de mostrarse pero el método seguiría seleccionado y lo mandaría a la
  // pasarela sin que lo vea. Cae a efectivo.
  useEffect(() => {
    if (isDineIn && paymentMethod === 'ONLINE') setPaymentMethod('CASH');
  }, [isDineIn, paymentMethod]);
  // Marketplace: la bandera activa Y la tienda es del marketplace. Nunca cae al legacy en silencio.
  // Mesa (QR) y tiendas sin ficha de marketplace siguen en el flujo legacy.
  const marketplaceMerchant = useMarketplaceMerchant();
  const useMarketplaceV1 = isMarketplaceCatalogEnabled() && !!marketplaceMerchant && !fromTableQr;
  useEffect(() => { if (!useMarketplaceV1 || !marketplaceMerchant?.cardBrick) setCardMode(false); }, [useMarketplaceV1, marketplaceMerchant?.cardBrick]);
  // El marketplace no ofrece "al recibir" con tarjeta ni transferencia: si quedó elegido, vuelve a efectivo.
  useEffect(() => {
    if (useMarketplaceV1 && (paymentMethod === 'CARD' || paymentMethod === 'TRANSFER')) setPaymentMethod('CASH');
  }, [useMarketplaceV1, paymentMethod]);
  // El marketplace siempre necesita el punto del mapa: con él cotiza el envío y llega el repartidor.
  const needsMapPoint = delivery?.mode === 'DISTANCE' || useMarketplaceV1;
  // Cliente que regresa (perfil guardado) con datos completos → checkout exprés.
  // DINE_IN no aplica (necesita mesa y suele venir de un QR).
  // Para DELIVERY con envío por distancia exigimos coords guardadas: sin ellas el
  // cliente necesita el mapa → no exprés (se muestra el formulario completo).
  const deliveryReady = !isDelivery || (!!deliveryAddress.trim() && (!needsMapPoint || !!coords));
  const hasCompleteProfile = !!customerName.trim() && deliveryReady;
  const expressMode = !!savedName && hasCompleteProfile && orderType !== 'DINE_IN' && !editData;
  const preview = useMemo(() => computeDeliveryPreview(delivery, total, coords), [delivery, total, coords]);
  // Solo cuando el costo depende de la ubicación (por distancia). El marketplace exige el punto
  // del mapa al confirmar (checkAddress), aunque la tarifa sea fija.
  const needsLocationForFee = isDelivery && delivery?.mode === 'DISTANCE' && !!delivery?.origin && !coords;
  const v1FeeKey = JSON.stringify([deliveryAddress.replace(/\s+/g, ' ').trim(), coords?.lat ?? null, coords?.lng ?? null, total]);
  const v1Quoted = useMarketplaceV1 && isDelivery && v1Fee?.key === v1FeeKey ? v1Fee.fee : null;
  // La estimación local no conoce las zonas: en el marketplace ese envío lo dice la cotización.
  // (/api/store manda deliveryMode tal cual, ZONES incluido, aunque el tipo diga FLAT | DISTANCE.)
  const zonesMode = (delivery?.mode as string | undefined) === 'ZONES';
  const v1FeePending = useMarketplaceV1 && isDelivery && zonesMode && v1Quoted === null;
  const deliveryFee = isDelivery ? (v1Quoted ?? (v1FeePending || preview.outOfRange ? 0 : preview.fee)) : 0;
  // La orden del marketplace (v1) aún no cobra cupón, propina ni puntos: no se suman al total mostrado.
  const discount = useMarketplaceV1 ? 0 : coupon?.discount || 0;
  const chargedTip = useMarketplaceV1 ? 0 : tip;
  const grandTotal = Math.max(0, total - discount + deliveryFee + chargedTip);
  // El mínimo no aplica en mesa: existe para que valga la pena preparar y mandar
  // un pedido fuera del local (espeja la regla del backend en store.routes).
  const belowMin = !isDineIn && minOrderAmount > 0 && total < minOrderAmount;

  // Recalcular propina por porcentaje cuando cambia el subtotal
  useEffect(() => {
    if (tipPct != null) setTip(Math.round(total * (tipPct / 100)));
  }, [total, tipPct]);

  const useMyLocation = () => {
    if (!navigator.geolocation) { setGeoStatus('error'); return; }
    setGeoStatus('loading');
    navigator.geolocation.getCurrentPosition(
      (pos) => { setCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude }); setGeoStatus('ok'); },
      () => setGeoStatus('error'),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const applyCoupon = async () => {
    const code = couponCode.trim().toUpperCase();
    if (!code) return;
    setCouponMsg('');
    try {
      const res = await fetch(`${API}/api/store/coupon/validate?r=${encodeURIComponent(slug)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, orderAmount: total }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.valid) {
        setCoupon({ code, discount: data.discount, description: data.coupon?.description });
        setCouponMsg('');
      } else { setCoupon(null); setCouponMsg(data?.error || 'Cupón no válido'); }
    } catch { setCouponMsg('No se pudo validar el cupón'); }
  };

  const lookupLoyalty = async () => {
    const qr = loyaltyCode.trim();
    if (!qr) return;
    setLoyaltyMsg('');
    try {
      const res = await fetch(`${API}/api/store/loyalty/lookup?r=${encodeURIComponent(slug)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qrCode: qr }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.userId) {
        setLoyalty({ name: data.userName, points: data.points, qrCode: qr });
        if (!customerName) setCustomerName(data.userName || '');
        if (!customerPhone && data.userPhone) setCustomerPhone(data.userPhone);
      } else { setLoyalty(null); setLoyaltyMsg(data?.error || 'Cliente no encontrado'); }
    } catch { setLoyaltyMsg('No se pudo identificar'); }
  };

  const submitMarketplaceV1 = async () => {
    if (!marketplaceMerchant) return;
    const apiUrl = getMarketplaceApiUrl();
    const eligibility = checkMarketplaceEligibility({ orderType, paymentMethod, lines });
    if (!eligibility.ok) { setError(eligibility.message); return; }
    const customer = { name: customerName.trim(), phone: customerPhone.trim(), email: customerEmail.trim() || undefined };
    const customerError = checkCustomer(customer);
    if (customerError) { setError(customerError); return; }
    const toDoor = eligibility.fulfillment === 'DELIVERY';
    if (toDoor) {
      const addressError = checkAddress({ address: deliveryAddress, coords });
      if (addressError) { setError(addressError); return; }
    }
    const notes = orderNotes.trim() || undefined;
    const signature = JSON.stringify({ merchant: marketplaceMerchant, lines: lines.map(l => [l.menuItemId, l.quantity]),
      customer, notes, method: eligibility.paymentMethod, cardMode: eligibility.paymentMethod === 'ONLINE' && cardMode, fulfillment: eligibility.fulfillment,
      delivery: toDoor ? v1FeeKey : null });
    if (!v1Attempt.current || v1Attempt.current.signature !== signature) {
      v1Attempt.current = { key: newIdempotencyKey(), signature };
    }
    const base = v1Attempt.current.key;
    setIsSubmitting(true);
    try {
      let deliveryAddressId: string | undefined;
      if (toDoor && coords) {
        // La cotización y la orden leen la dirección de la libreta; la misma dirección no se duplica.
        const saved = await saveAddress(apiUrl, { address: deliveryAddress, lat: coords.lat, lng: coords.lng });
        if ('ok' in saved) { setError(saved.message); return; }
        deliveryAddressId = saved.id;
      }
      const quote = await requestQuote(apiUrl, buildQuoteBody({ merchant: marketplaceMerchant, lines,
        fulfillment: eligibility.fulfillment, deliveryAddressId }), `${base}-q`);
      if ('ok' in quote) {
        // Rechazada no queda guardada: el siguiente intento cotiza con clave nueva.
        if (quote.reason === 'rejected') v1Attempt.current = null;
        setError(quote.message);
        return;
      }
      if (toDoor) {
        const quoted = moneyCents(quote.deliveryFee);
        if (quoted === null) { setError('No pudimos calcular el envío. Intenta de nuevo.'); return; }
        if (quoted !== Math.round(deliveryFee * 100)) {
          // El envío real no es el que se mostró: se muestra y el comprador confirma de nuevo
          // (misma clave, así el segundo clic usa esta misma cotización).
          setV1Fee({ key: v1FeeKey, fee: quoted / 100 });
          setError(`El envío a esta dirección cuesta ${fmt(quoted / 100)}. Revisa el total y confirma de nuevo.`);
          return;
        }
      }
      const order = await placeOrder(apiUrl, buildOrderBody({ quoteId: quote.quoteId, fulfillment: eligibility.fulfillment,
        deliveryAddressId, paymentMethod: eligibility.paymentMethod, customer, notes,
        ...(eligibility.paymentMethod === 'ONLINE' && cardMode ? { checkoutMode: 'CARD_BRICK' } : {}) }), `${base}-o`);
      if ('ok' in order) {
        // Cotización vencida: la orden no se creó, el siguiente intento cotiza de nuevo.
        if (order.code === 'QUOTE_EXPIRED') v1Attempt.current = null;
        setError(order.message);
        return;
      }
      if (eligibility.paymentMethod === 'ONLINE' && !order.checkoutUrl && !order.cardCheckout) {
        // La orden existe pero falta el link de pago: se conserva la clave y el carrito,
        // así reintentar completa el pago sin crear otra orden.
        setError(`Tu pedido${order.orderNumber ? ` #${order.orderNumber}` : ''} quedó registrado, pero no pudimos generar el pago. Intenta de nuevo.`);
        return;
      }
      v1Attempt.current = null;
      clear();
      // Las notas son de este pedido; el siguiente empieza sin ellas.
      setOrderNotes('');
      if (!order.trackingToken) {
        // La orden existe; sin token no podemos abrir su seguimiento. Se le pide al cliente guardar el número.
        setError(`Tu pedido${order.orderNumber ? ` #${order.orderNumber}` : ''} quedó registrado, pero no pudimos abrir su seguimiento.`);
        return;
      }
      setV1Tracking({ orderId: order.orderId, orderNumber: order.orderNumber, trackingToken: order.trackingToken, fulfillment: order.fulfillment, pickupPin: order.pickupPin, deliveryPin: order.deliveryPin, checkoutUrl: order.checkoutUrl, cardCheckout: order.cardCheckout });
      // Persistimos el folio/código para que sobreviva a recargar o reabrir la
      // tienda: sin esto el código solo vivía en el estado de React.
      if (order.orderNumber) {
        saveRecentOrder(slug, {
          orderId: order.orderId,
          orderNumber: String(order.orderNumber),
          deliveryPin: order.deliveryPin ?? order.pickupPin ?? null,
          trackingToken: order.trackingToken ?? null,
          fulfillment: order.fulfillment ?? null,
        });
      }
    } catch {
      setError('Error de red al enviar el pedido.');
    } finally { setIsSubmitting(false); }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (useMarketplaceV1) { await submitMarketplaceV1(); return; }
    if (!customerName.trim()) { setError('Tu nombre es requerido.'); return; }
    if (customerEmail.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(customerEmail.trim())) {
      setError('El correo no tiene un formato válido.'); return;
    }
    if (isDelivery && !deliveryAddress.trim()) { setError('La dirección de entrega es requerida.'); return; }
    // Con token del QR la mesa la resuelve el backend (puede no tener número
    // en el nombre), así que solo exigimos el campo en el dine-in manual.
    if (orderType === 'DINE_IN' && !lockedTableToken && !tableNumber.trim()) { setError('Indica el número de mesa.'); return; }
    if (belowMin) { setError(`El pedido mínimo es de ${fmt(minOrderAmount)}.`); return; }
    if (isDelivery && preview.outOfRange) { setError('Tu ubicación está fuera del área de cobertura.'); return; }

    setIsSubmitting(true);
    try {
      const res = await fetch(`${API}/api/store/orders?r=${encodeURIComponent(slug)}`, {
        // authHeader: si el cliente tiene sesión, el token viaja y el backend
        // (resolveCustomerId) liga el pedido a su cuenta → aparece en "Mis
        // pedidos" y acumula lealtad. Sin sesión va vacío (pedido de invitado).
        method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeader(slug) },
        body: JSON.stringify({
          customerName, customerPhone,
          customerEmail: customerEmail.trim() || undefined,
          orderType,
          deliveryAddress: isDelivery ? deliveryAddress : undefined,
          deliveryLat: isDelivery ? (coords?.lat ?? null) : null,
          deliveryLng: isDelivery ? (coords?.lng ?? null) : null,
          tableNumber: orderType === 'DINE_IN' && tableNumber ? Number(tableNumber) : undefined,
          // Token firmado del QR: cuando viaja, el backend ignora el número y
          // ata el pedido al tableId que trae firmado.
          tableToken: lockedTableToken || undefined,
          locationId: locationId || selectedLocation?.id,
          paymentMethod: paymentMethod === 'ONLINE' ? 'CARD' : paymentMethod,
          tip,
          couponCode: coupon?.code || undefined,
          loyaltyQrCode: loyalty?.qrCode || undefined,
          redeemRewardId: (loyalty && rewardId) || undefined,
          items: lines.map(l => ({
            menuItemId: l.menuItemId,
            variantId: l.variantId || undefined,
            modifierIds: l.modifierIds || [],
            comboSelections: l.comboSelections || undefined,
            notes: l.note || undefined,
            quantity: l.quantity,
            weightKg: l.weightKg,
          })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setError(data?.error || 'No se pudo enviar el pedido.'); setIsSubmitting(false); return; }

      // Pedido aceptado: guardamos (o borramos) los datos del cliente.
      persistProfile();
      // Persistimos el folio + código de entrega en el dispositivo para que
      // sobrevivan a recargar/reabrir la tienda (antes solo vivían en el estado
      // de React → se perdían al reentrar; el backend no re-expone el PIN).
      if (data?.id && data?.orderNumber != null) {
        saveRecentOrder(slug, {
          orderId: String(data.id),
          orderNumber: String(data.orderNumber),
          deliveryPin: typeof data.deliveryPin === 'string' ? data.deliveryPin : null,
          status: data.status ?? null,
          fulfillment: data.orderType ?? orderType,
        });
      }

      // Pago en línea: crear checkout en la pasarela y redirigir.
      if (paymentMethod === 'ONLINE') {
        try {
          const isMarketplace = !!collectorId;
          const endpoint = isMarketplace
            ? `${API}/api/marketplace/payments/checkout`
            : `${API}/api/store/payment/create?r=${encodeURIComponent(slug)}`;

          const payload = isMarketplace
            ? {
                orderId: data.id,
                subtotal: total,
                deliveryFee,
                tip,
                collectorId,
                returnUrl: typeof window !== 'undefined' ? window.location.href : undefined,
              }
            : {
                orderId: data.id,
                returnUrl: typeof window !== 'undefined' ? window.location.origin + '/' : undefined,
              };

          const payRes = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const pay = await payRes.json().catch(() => ({}));
          if (payRes.ok && pay.checkoutUrl) { clear(); window.location.href = pay.checkoutUrl; return; }
          setError(pay?.error || 'No se pudo iniciar el pago en línea. Tu pedido quedó registrado, paga en la tienda.');
          setSuccess(data); setLiveStatus(data.status || 'PENDING'); setLiveAwaitingTable(data.awaitingTableConfirmation === true); clear();
        } catch {
          setError('No se pudo abrir la pasarela. Tu pedido quedó registrado.');
          setSuccess(data); setLiveStatus(data.status || 'PENDING'); setLiveAwaitingTable(data.awaitingTableConfirmation === true); clear();
        }
        return;
      }

      // El código de entrega (si la tienda lo usa) viene en data.deliveryPin y se
      // muestra en la pantalla de éxito; no se inventa ni se anuncia sin él.
      setSuccess(data); setLiveStatus(data.status || 'PENDING'); setLiveAwaitingTable(data.awaitingTableConfirmation === true); clear();
    } catch {
      setError('Error de red al enviar el pedido.');
    } finally { setIsSubmitting(false); }
  };

  // Seguimiento en vivo del estado del pedido
  useEffect(() => {
    if (!success?.orderNumber) return;
    let stop = false;
    const poll = async () => {
      try {
        const res = await fetch(`${API}/api/store/orders/by-number/${encodeURIComponent(success.orderNumber)}?r=${encodeURIComponent(slug)}`);
        if (res.ok) {
          const d = await res.json();
          if (!stop && d.status) {
            setLiveStatus(d.status);
            if (typeof d.awaitingTableConfirmation === 'boolean') setLiveAwaitingTable(d.awaitingTableConfirmation);
          }
        }
      } catch {}
    };
    poll();
    const id = setInterval(poll, 6000);
    return () => { stop = true; clearInterval(id); };
  }, [success, slug]);

  if (v1Tracking) {
    return (
      <MarketplaceTrackingModal orderId={v1Tracking.orderId} orderNumber={v1Tracking.orderNumber}
        trackingToken={v1Tracking.trackingToken} fulfillment={v1Tracking.fulfillment ?? null} pickupPin={v1Tracking.pickupPin ?? null} deliveryPin={v1Tracking.deliveryPin ?? null} checkoutUrl={v1Tracking.checkoutUrl ?? null} cardCheckout={v1Tracking.cardCheckout} apiUrl={getMarketplaceApiUrl()} primary={primary}
        onClose={() => { setV1Tracking(null); onClose(); }} />
    );
  }
  if (!open) return null;

  // ── Pantalla de éxito + seguimiento ──────────────────────────────────────
  if (success) {
    const awaitingTable = liveAwaitingTable && liveStatus === 'PENDING';
    // El personal rechazó la mesa: el pedido nunca entró a cocina.
    const tableRejected = success.awaitingTableConfirmation === true && liveStatus === 'CANCELLED';
    const st = awaitingTable
      ? { t: 'Esperando que el personal confirme tu mesa', c: '#f59e0b' }
      : STATUS_LABEL[liveStatus] || STATUS_LABEL.PENDING;
    // En mesa no se ofrece mandar el pedido por WhatsApp: el comensal está en el
    // local y su pedido ya entró al TPV con su mesa puesta.
    const isWa = whatsappOrder?.enabled && !!whatsappOrder?.number && !isDineIn;
    const waUrl = isWa ? `https://wa.me/${whatsappOrder.number}?text=${generateWhatsAppOrderMessage(success, '')}` : '';

    return (
      <div className="fixed inset-0 z-[120] bg-black/60 backdrop-blur-sm flex items-center justify-center p-6">
        <div className="bg-white p-8 rounded-[32px] shadow-2xl max-w-sm w-full text-center">
          <div className="text-6xl mb-3">🎉</div>
          <h2 className="text-2xl font-black mb-1">¡Pedido enviado!</h2>
          <p className="text-gray-500 mb-2 font-bold">Orden #{success.orderNumber}</p>
          {/* Pedido de mesa: cerrar el círculo del QR — el comensal confirma a
              qué mesa se mandó, no solo el folio. */}
          {lockedTable && (
            <p className="mb-5 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-black"
              style={{ background: `${primary}14`, color: primary }}>
              🍽 Mesa {lockedTable}
            </p>
          )}
          {!lockedTable && <div className="mb-5" />}
          <div className="rounded-2xl p-4 mb-5" style={{ background: `${st.c}14` }}>
            <p className="text-[10px] font-black uppercase tracking-widest text-gray-400 mb-1">Estado</p>
            <p className="text-lg font-black flex items-center justify-center gap-2" style={{ color: st.c }}>
              <span className="w-2 h-2 rounded-full animate-pulse" style={{ background: st.c }} />{st.t}
            </p>
          </div>
          {awaitingTable && (
            <p className="text-xs text-gray-500 mb-3 font-bold">
              Tu pedido entra a cocina en cuanto el personal confirme que estás en la mesa.
            </p>
          )}
          {tableRejected && (
            <p className="text-xs text-gray-500 mb-3 font-bold">
              No pudimos confirmar tu mesa. Pide ayuda al personal del local.
            </p>
          )}
          <p className="text-xs text-gray-400 mb-5">El estado se actualiza automáticamente.</p>

          {/* Código de entrega generado por el servidor (pedidos a domicilio). */}
          {typeof success.deliveryPin === 'string' && /^\d{6}$/.test(success.deliveryPin) && (
            <div className="rounded-2xl p-4 mb-5" style={{ background: `${primary}14`, border: `2px solid ${primary}` }}>
              <p className="text-[10px] font-black uppercase tracking-widest text-gray-500 mb-1">Código de entrega</p>
              <p className="text-3xl font-black tabular-nums" style={{ color: primary, letterSpacing: '0.2em' }}
                aria-label={`Código de entrega ${success.deliveryPin.split('').join(' ')}`}>
                {success.deliveryPin}
              </p>
              <p className="text-xs text-gray-600 font-bold mt-1">
                Díctaselo al repartidor al recibir tu pedido. Guárdalo: también lo verás en tus pedidos si iniciaste sesión.
              </p>
            </div>
          )}

          {isWa && (
            <a href={waUrl} target="_blank" rel="noopener noreferrer" className="block w-full py-4 text-white rounded-2xl font-black uppercase tracking-widest mb-3 bg-[#25D366] shadow-lg hover:brightness-105 active:scale-95 transition-all flex justify-center items-center gap-2">
              <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24"><path d="M12.031 6.172c-3.181 0-5.767 2.586-5.768 5.766-.001 1.298.38 2.27 1.019 3.287l-.582 2.128 2.182-.573c.978.58 1.711.927 3.145.929 3.178 0 5.767-2.587 5.768-5.766.001-3.187-2.575-5.77-5.764-5.771zm3.392 8.244c-.144.405-.837.774-1.17.824-.299.045-.677.063-1.092-.069-.252-.08-.575-.187-.988-.365-1.739-.751-2.874-2.502-2.961-2.617-.087-.116-.708-.94-.708-1.793s.448-1.273.607-1.446c.159-.173.346-.217.462-.217l.332.006c.106.005.249-.04.39.298.144.347.491 1.2.534 1.287.043.087.072.188.014.304-.058.116-.087.188-.173.289l-.26.304c-.087.086-.177.18-.076.354.101.174.449.741.964 1.201.662.591 1.221.774 1.391.86s.274.072.376-.043c.101-.116.433-.506.549-.68.116-.173.231-.145.39-.087s1.011.477 1.184.564.289.13.332.202c.045.072.045.419-.1.824zm-3.423-14.416c-6.627 0-12 5.373-12 12s5.373 12 12 12 12-5.373 12-12-5.373-12-12-12zm.029 18.88c-1.161 0-2.305-.292-3.318-.844l-3.677.964 1.003-3.582c-.605-1.054-.925-2.269-.926-3.504.001-3.882 3.161-7.042 7.046-7.044 3.881 0 7.041 3.162 7.043 7.046.002 3.884-3.159 7.044-7.043 7.044z"/></svg>
              Enviar por WhatsApp
            </a>
          )}

          <button onClick={() => { setSuccess(null); onClose(); }}
            className={`w-full py-4 rounded-2xl font-black uppercase tracking-widest ${isWa ? 'bg-gray-100 text-gray-600' : 'text-white'}`} style={!isWa ? { background: primary } : {}}>
            {isWa ? 'Cerrar' : 'Listo'}
          </button>
        </div>
      </div>
    );
  }

  const field = 'w-full p-4 bg-gray-100 rounded-2xl outline-none focus:ring-2 text-sm';
  const sectionTitle = 'text-[11px] font-black uppercase tracking-widest text-gray-400 mb-2';

  return (
    <div className="fixed inset-0 z-[110] bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center" onClick={onClose}>
      <div className="bg-white w-full max-w-lg rounded-t-[32px] sm:rounded-[32px] max-h-[94vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="sticky top-0 bg-white z-10 px-6 pt-6 pb-3 flex items-center justify-between border-b border-gray-50">
          <h2 className="text-2xl font-black uppercase tracking-tighter">{fromTableQr ? 'Confirma tu pedido' : 'Finalizar Compra'}</h2>
          <button onClick={onClose} className="p-2 text-gray-400 hover:text-gray-800" aria-label="Cerrar">
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
          </button>
        </div>

        {lines.length === 0 ? (
          <div className="py-12 text-center text-gray-400 font-bold">Tu carrito está vacío</div>
        ) : (
          <form onSubmit={handleSubmit} className="p-6 space-y-6">
            {/* Resumen de productos */}
            <div>
              <p className={sectionTitle}>Tu pedido</p>
              <div className="space-y-2">
                {lines.map(l => (
                  <div key={l.id} className="flex items-center gap-3 bg-gray-50 rounded-2xl p-3">
                    <div className="flex-1 min-w-0">
                      <p className="font-bold text-sm text-gray-800 leading-tight">{l.name}</p>
                      <p className="text-xs font-bold" style={{ color: primary }}>{fmt(l.price)} × {l.quantity}</p>
                      {l.note && <p className="mt-1 text-xs text-gray-500">Nota: {l.note}</p>}
                    </div>
                    <div className="flex items-center gap-1 bg-white rounded-xl p-1 border border-gray-100">
                      <button type="button" onClick={() => remove(l.id)} aria-label={`Quitar uno de ${l.name}`} className="w-11 h-11 font-bold text-lg text-gray-500">−</button>
                      <span className="text-sm font-bold w-5 text-center">{l.quantity}</span>
                      <button type="button" onClick={() => add({ ...l, quantity: 1 })} aria-label={`Agregar uno de ${l.name}`} className="w-11 h-11 font-bold text-lg text-white rounded-lg" style={{ background: primary }}>+</button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Compartir el carrito por link (deep-link que rehidrata la tienda). */}
            {!fromTableQr && <button type="button" onClick={shareCart} className="w-full py-2.5 rounded-2xl text-xs font-black uppercase tracking-widest border-2 transition-all active:scale-95" style={{ borderColor: `${primary}40`, color: primary }}>
              {shared ? '✓ Link copiado' : '🔗 Compartir mi pedido'}
            </button>}

            {/* Tipo de pedido — oculto cuando el pedido viene de un QR de mesa */}
            {fromTableQr ? (
              <div className="flex items-center gap-2 rounded-2xl px-4 py-3" style={{ background: `${primary}14` }}>
                <span className="text-lg">🍽</span>
                <span className="text-sm font-bold" style={{ color: primary }}>{lockedTable ? `Pedido para la Mesa ${lockedTable}` : 'Pedido desde tu mesa'}</span>
              </div>
            ) : (
              <div>
                <p className={sectionTitle}>Tipo de pedido</p>
                <div className="grid grid-cols-3 gap-2">
                  {([['DELIVERY', '🛵 Domicilio'], ['TAKEOUT', '🥡 Para llevar'], ['DINE_IN', '🍽 En mesa']] as [OrderType, string][])
                    .filter(([t]) => allowed.includes(t))
                    .map(([t, label]) => (
                      <button key={t} type="button" onClick={() => setOrderType(t)}
                        className="py-3 rounded-2xl text-xs font-bold border-2 transition-all"
                        style={{ borderColor: orderType === t ? primary : '#e5e7eb', background: orderType === t ? `${primary}14` : 'transparent', color: orderType === t ? primary : '#6b7280' }}>
                        {label}
                      </button>
                    ))}
                </div>
              </div>
            )}

            {/* Sucursal (si hay más de una) — fija cuando el QR trae sucursal */}
            {locations.length > 1 && !lockedLocationId && (
              <div>
                <p className={sectionTitle}>Sucursal</p>
                <select value={locationId} onChange={e => setLocationId(e.target.value)} className={field}>
                  {locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select>
              </div>
            )}

            {/* Datos del cliente */}
            <div className="space-y-3">
              {expressMode && (
                <div className="rounded-2xl border-2 p-4" style={{ borderColor: `${primary}40`, background: `${primary}0a` }}>
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-black" style={{ color: primary }}>👋 Hola de nuevo, {(customerName || savedName).split(' ')[0]}</span>
                    <button type="button" onClick={forgetProfile} className="text-[11px] font-bold text-gray-400 hover:text-gray-700">No soy yo</button>
                  </div>
                  <div className="mt-2 space-y-0.5 text-sm text-gray-600">
                    <p className="font-bold text-gray-800">{customerName}</p>
                    {customerPhone && <p>📞 {customerPhone}</p>}
                    {isDelivery && deliveryAddress && <p>📍 {deliveryAddress}</p>}
                  </div>
                  <button type="button" onClick={() => setEditData(true)} className="mt-3 text-xs font-black uppercase tracking-widest" style={{ color: primary }}>Editar mis datos</button>
                </div>
              )}
              {!expressMode && (<>
              {savedName && (
                <div className="flex items-center justify-between rounded-2xl px-4 py-2.5" style={{ background: `${primary}14` }}>
                  <span className="text-sm font-bold" style={{ color: primary }}>👋 Hola de nuevo, {savedName.split(' ')[0]}</span>
                  <button type="button" onClick={forgetProfile} className="text-[11px] font-bold text-gray-500 hover:text-gray-800">No soy yo</button>
                </div>
              )}
              <label className="block text-sm font-bold" htmlFor="checkout-customer-name">{fromTableQr ? 'Tu nombre para identificar el pedido' : 'Tu nombre'}</label>
              <input id="checkout-customer-name" required autoComplete="name" placeholder="Tu nombre" className={field} value={customerName} onChange={e => setCustomerName(e.target.value)} />
              <OptionalSection collapsed={fromTableQr} title="Teléfono y correo (opcional)">
              <input aria-label="Tu teléfono" type="tel" inputMode="tel" autoComplete="tel" placeholder={isDineIn ? 'Tu teléfono (opcional, para tus puntos)' : 'Tu teléfono'} className={field} value={customerPhone} onChange={e => setCustomerPhone(e.target.value)} />
              <input aria-label="Tu correo" type="email" inputMode="email" autoComplete="email" placeholder="Tu correo (opcional, para tu confirmación)" className={field} value={customerEmail} onChange={e => setCustomerEmail(e.target.value)} />
              </OptionalSection>
              {useMarketplaceV1 && (
                <textarea rows={2} maxLength={1000} placeholder="Notas para la tienda (opcional)" aria-label="Notas para la tienda" className={field} value={orderNotes} onChange={e => setOrderNotes(e.target.value)} />
              )}

              {isDelivery && (
                <>
                  {useMarketplaceV1 && (
                    <MarketplaceSavedAddresses apiUrl={getMarketplaceApiUrl()} primary={primary}
                      current={{ address: deliveryAddress, coords }}
                      onPick={a => { setDeliveryAddress(a.address); setCoords({ lat: a.lat, lng: a.lng }); }} />
                  )}
                  <textarea required placeholder="Dirección de entrega" className={`${field} h-20`} value={deliveryAddress} onChange={e => setDeliveryAddress(e.target.value)} />
                  {needsMapPoint && (
                    <>
                      <button type="button" onClick={useMyLocation} className="w-full p-4 rounded-2xl font-bold text-sm border-2"
                        style={{ borderColor: coords ? '#10b981' : primary, color: coords ? '#10b981' : primary }}>
                        {geoStatus === 'loading' ? 'Obteniendo ubicación…' : coords ? '✓ Ubicación marcada — ajústala en el mapa' : '📍 Usar mi ubicación para calcular el envío'}
                      </button>
                      <MapLocationPicker
                        value={coords}
                        onChange={setCoords}
                        accent={primary}
                        defaultCenter={delivery?.origin || undefined}
                      />
                    </>
                  )}
                  {geoStatus === 'error' && <p className="text-amber-600 text-xs font-bold">No pudimos obtener tu ubicación. Revisa los permisos.</p>}
                  {useMarketplaceV1 && (
                    <p className="px-1 text-[11px] text-gray-400">Guardamos esta dirección para tus próximos pedidos en este navegador; puedes quitarla cuando quieras.</p>
                  )}
                </>
              )}
              {/* Con QR la mesa ya viene fija y se anuncia arriba ("Pedido para
                  la Mesa N") + en la banda de la portada: repetirla en un campo
                  gris deshabilitado solo agrega ruido. Sin QR sí se pide. */}
              {isDineIn && !fromTableQr && (
                <input required placeholder="Número de mesa" type="number" min="1" className={field}
                  value={tableNumber} onChange={e => setTableNumber(e.target.value)} />
              )}

              {/* Registro rápido: guardar datos para próximos pedidos */}
              <label className="flex items-center gap-3 px-1 pt-1 cursor-pointer select-none">
                <span
                  onClick={() => setSaveInfo(v => !v)}
                  className="relative w-11 h-6 rounded-full transition-all shrink-0"
                  style={{ background: saveInfo ? primary : '#d1d5db' }}
                >
                  <span className="absolute top-0.5 w-5 h-5 bg-white rounded-full shadow transition-all" style={{ left: saveInfo ? '22px' : '2px' }} />
                </span>
                <span className="text-xs font-bold text-gray-500">Guardar mis datos para la próxima vez</span>
              </label>
              </>)}
            </div>

            {!useMarketplaceV1 && (<>
            <OptionalSection collapsed={fromTableQr} title="Puntos, cupón y propina (opcional)">
            {/* Cliente frecuente (lealtad) */}
            <div>
              <p className={sectionTitle}>Cliente frecuente (opcional)</p>
              {loyalty ? (
                <div className="flex items-center justify-between bg-emerald-50 border border-emerald-200 rounded-2xl p-3">
                  <span className="text-sm font-bold text-emerald-700">✓ {loyalty.name} · {loyalty.points} pts</span>
                  <button type="button" onClick={() => { setLoyalty(null); setLoyaltyCode(''); }} className="text-xs font-bold text-emerald-600">Quitar</button>
                </div>
              ) : (
                <div className="flex gap-2">
                  <input placeholder="Tu código de cliente" className={field} value={loyaltyCode} onChange={e => setLoyaltyCode(e.target.value)} />
                  <button type="button" onClick={lookupLoyalty} className="px-4 rounded-2xl font-bold text-sm text-white shrink-0" style={{ background: primary }}>Identificar</button>
                </div>
              )}
              {loyaltyMsg && <p className="text-amber-600 text-xs font-bold mt-1">{loyaltyMsg}</p>}
            </div>

            {/* Recompensas por puntos (lealtad Fase 3) */}
            {loyalty && rewards.length > 0 && (
              <div>
                <p className={sectionTitle}>Canjea tus puntos</p>
                <div className="space-y-2">
                  {rewards.map(rw => {
                    const afford = loyalty.points >= rw.pointsCost;
                    const selected = rewardId === rw.id;
                    return (
                      <button
                        key={rw.id} type="button" disabled={!afford}
                        onClick={() => setRewardId(selected ? null : rw.id)}
                        className="w-full flex items-center justify-between gap-2 rounded-2xl border-2 p-3 text-left transition-all disabled:opacity-45"
                        style={{ borderColor: selected ? primary : '#e5e7eb', background: selected ? `${primary}14` : 'transparent' }}
                      >
                        <span className="min-w-0">
                          <span className="block text-sm font-bold truncate" style={{ color: selected ? primary : '#374151' }}>
                            {rw.menuItem ? `${rw.menuItem.name} gratis` : `−${fmt(rw.discountAmount || 0)} de descuento`}
                          </span>
                          <span className="block text-xs text-gray-500 truncate">
                            {rw.name}{afford ? '' : ' · te faltan puntos'}
                          </span>
                        </span>
                        <span className="text-xs font-bold shrink-0" style={{ color: selected ? primary : '#9ca3af' }}>
                          {rw.pointsCost} pts
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Cupón */}
            <div>
              <p className={sectionTitle}>Cupón de descuento</p>
              {coupon ? (
                <div className="flex items-center justify-between bg-emerald-50 border border-emerald-200 rounded-2xl p-3">
                  <span className="text-sm font-bold text-emerald-700">✓ {coupon.code} · −{fmt(coupon.discount)}</span>
                  <button type="button" onClick={() => { setCoupon(null); setCouponCode(''); }} className="text-xs font-bold text-emerald-600">Quitar</button>
                </div>
              ) : (
                <div className="flex gap-2">
                  <input placeholder="Código" className={field} value={couponCode} onChange={e => setCouponCode(e.target.value)} />
                  <button type="button" onClick={applyCoupon} className="px-4 rounded-2xl font-bold text-sm text-white shrink-0" style={{ background: primary }}>Aplicar</button>
                </div>
              )}
              {couponMsg && <p className="text-amber-600 text-xs font-bold mt-1">{couponMsg}</p>}
            </div>

            {/* Propina */}
            <div>
              <p className={sectionTitle}>Propina</p>
              <div className="grid grid-cols-4 gap-2">
                {[0, 10, 15, 20].map(p => (
                  <button key={p} type="button" onClick={() => { setTipPct(p); setTip(Math.round(total * (p / 100))); }}
                    className="py-2.5 rounded-xl text-sm font-bold border-2 transition-all"
                    style={{ borderColor: tipPct === p ? primary : '#e5e7eb', background: tipPct === p ? `${primary}14` : 'transparent', color: tipPct === p ? primary : '#6b7280' }}>
                    {p === 0 ? 'Sin' : `${p}%`}
                  </button>
                ))}
              </div>
            </div>
            </OptionalSection>
            </>)}

            <OptionalSection collapsed={fromTableQr} title="Forma de pago al terminar">
            {/* Método de pago */}
            <div>
              <p className={sectionTitle}>Pago</p>
              <div className={`grid ${useMarketplaceV1 ? 'grid-cols-1' : 'grid-cols-3'} gap-2`}>
                {/* El marketplace solo acepta efectivo o pago en línea. */}
                {([['CASH', '💵 Efectivo'], ['CARD', isDineIn ? '💳 Tarjeta' : '💳 Al recibir'], ['TRANSFER', '🏦 Transfer.']] as ['CASH'|'CARD'|'TRANSFER', string][])
                  .filter(([m]) => !useMarketplaceV1 || m === 'CASH').map(([m, label]) => (
                  <button key={m} type="button" onClick={() => setPaymentMethod(m)}
                    className="py-3 rounded-2xl text-xs font-bold border-2 transition-all"
                    style={{ borderColor: paymentMethod === m ? primary : '#e5e7eb', background: paymentMethod === m ? `${primary}14` : 'transparent', color: paymentMethod === m ? primary : '#6b7280' }}>
                    {label}
                  </button>
                ))}
              </div>
              {/* Pago en línea: fuera del pedido en mesa. Además de que pagar
                  con pasarela estando sentado en el local es raro, hoy el pago
                  dispara `releaseTableAfterPayment` en el backend y la mesa se
                  liberaría en el mapa del TPV con el comensal todavía comiendo. */}
              {onlinePayment && !isDineIn && (
                <button type="button" onClick={() => { setCardMode(false); setPaymentMethod('ONLINE'); }}
                  className="w-full mt-2 py-3 rounded-2xl text-sm font-bold border-2 transition-all flex items-center justify-center gap-2"
                  style={{ borderColor: paymentMethod === 'ONLINE' && !cardMode ? primary : '#e5e7eb', background: paymentMethod === 'ONLINE' && !cardMode ? `${primary}14` : 'transparent', color: paymentMethod === 'ONLINE' && !cardMode ? primary : '#374151' }}>
                  💳 Pagar ahora con tarjeta (en línea)
                </button>
              )}
              {onlinePayment && !isDineIn && useMarketplaceV1 && marketplaceMerchant?.cardBrick && (
                <button type="button" onClick={() => { setCardMode(true); setPaymentMethod('ONLINE'); }}
                  className="w-full mt-2 py-3 rounded-2xl text-sm font-bold border-2 transition-all"
                  style={{ borderColor: paymentMethod === 'ONLINE' && cardMode ? primary : '#e5e7eb', color: paymentMethod === 'ONLINE' && cardMode ? primary : '#374151' }}>
                  💳 Tarjeta de crédito o débito (sin salir de la tienda)
                </button>
              )}
              <p className="text-[10px] text-gray-400 mt-1">
                {paymentMethod === 'ONLINE'
                  ? (cardMode ? 'Introduce tu tarjeta en el formulario seguro. Tu banco puede solicitar una verificación.' : 'Te llevaremos a la pasarela segura para completar el pago.')
                  : isDineIn
                    ? 'Pagas al terminar, en tu mesa o en la caja.'
                    : 'El pago se realiza al recibir o en la sucursal.'}
              </p>
            </div>

            </OptionalSection>
            {fromTableQr && <p className="text-sm text-gray-500">Pagas al terminar, en tu mesa o en la caja. Este paso solo envía tu pedido a cocina.</p>}

            {/* Desglose (scrollea) */}
            <div className="pt-4 border-t border-gray-100 space-y-1.5">
              <Row label="Subtotal" value={fmt(total)} />
              {isDelivery && (
                <Row label={`Envío${preview.distanceKm != null ? ` · ${preview.distanceKm} km` : ''}`}
                  value={v1Quoted !== null ? (v1Quoted === 0 ? 'Gratis' : fmt(v1Quoted))
                    : preview.outOfRange ? 'Fuera de cobertura' : needsLocationForFee ? 'Usa tu ubicación'
                    : v1FeePending ? 'Se calcula al confirmar' : deliveryFee === 0 ? 'Gratis' : fmt(deliveryFee)} />
              )}
              {discount > 0 && <Row label="Descuento" value={`−${fmt(discount)}`} green />}
              {chargedTip > 0 && <Row label="Propina" value={fmt(chargedTip)} />}
            </div>

            {/* Footer sticky: Total + CTA siempre visibles (patrón del ProductModal),
                para no enterrar el botón de pago al fondo del scroll. */}
            <div className="sticky bottom-0 -mx-6 -mb-6 space-y-2 border-t border-gray-100 bg-white px-6 pt-3 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
              <div className="flex items-center justify-between">
                <span className="font-bold text-gray-400">Total</span>
                <span className="text-2xl font-black" style={{ color: primary }}>{fmt(grandTotal)}</span>
              </div>

              {belowMin && <p className="text-amber-600 text-xs font-bold">Pedido mínimo: {fmt(minOrderAmount)}.</p>}
              {error && <p className="text-red-500 text-xs font-bold">{error}</p>}

              <button disabled={isSubmitting || belowMin || (isDelivery && preview.outOfRange)} type="submit"
                className="w-full py-4 text-white font-black rounded-2xl shadow-xl transition-all active:scale-95 disabled:opacity-50"
                style={{ background: primary }}>
                {isSubmitting ? 'PROCESANDO...' : `${paymentMethod === 'ONLINE' ? 'PAGAR' : isDineIn ? 'ENVIAR A COCINA' : (whatsappOrder?.enabled && !!whatsappOrder?.number ? 'CONFIRMAR Y ENVIAR POR WA' : 'CONFIRMAR')} · ${fmt(grandTotal)}`}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

function Row({ label, value, green }: { label: string; value: string; green?: boolean }) {
  return (
    <div className="flex items-center justify-between text-sm font-bold" style={{ color: green ? '#10b981' : '#6b7280' }}>
      <span>{label}</span><span>{value}</span>
    </div>
  );
}

/** En mesa, los campos opcionales no deben interrumpir el camino a cocina.
 * Fuera del QR se conserva la presentación abierta del checkout habitual. */
function OptionalSection({ collapsed, title, children }: {
  collapsed: boolean; title: string; children: ReactNode;
}) {
  if (!collapsed) return <>{children}</>;
  return (
    <details className="rounded-2xl border border-gray-200 px-4">
      <summary className="min-h-11 cursor-pointer py-3 text-sm font-bold">{title}</summary>
      <div className="space-y-4 pb-4">{children}</div>
    </details>
  );
}
