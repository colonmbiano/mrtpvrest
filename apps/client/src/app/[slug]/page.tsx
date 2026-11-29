import type { Metadata, Viewport } from 'next';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { MapPin, Phone, MessageCircle } from 'lucide-react';
import { MochiTheme } from '@/components/themes/MochiTheme';
import { BeverageTheme } from '@/components/themes/BeverageTheme';
import { MundialistaTheme } from '@/components/themes/MundialistaTheme';
import { AntojitosTheme } from '@/components/themes/AntojitosTheme';
import {
  fetchStore, fetchMenu, fetchLocations, tableNumberFromToken,
  type StoreInfo, type StoreLocation,
} from '@/lib/store-data';
import { cldImage } from '@/lib/cloudinary';
import { getMarketplaceApiUrl, getStorePublicUrl, isMarketplaceCatalogEnabled, isMarketplaceIsolated } from '@/lib/config';
import { fetchMerchantRef } from '@/lib/marketplace';
import { MarketplaceMerchantProvider } from '@/components/MarketplaceMerchantProvider';
import InstallPWABanner from '@/components/InstallPWABanner';
import CartDeepLinkLoader from '@/components/CartDeepLinkLoader';
import PaymentReturn from '@/components/PaymentReturn';
import RecentOrderBanner from '@/components/RecentOrderBanner';
import { DineInBanner } from '@/components/DineInBanner';
import MarketplaceStoreBar from '@/components/MarketplaceStoreBar';

// Normaliza un número a dígitos para construir el link de wa.me.
function waLink(number?: string | null): string | null {
  if (!number) return null;
  const digits = number.replace(/\D/g, '');
  if (!digits) return null;
  return `https://wa.me/${digits}`;
}

// Temas activos: BEVERAGE (bebidas/cafeterías), KAWAII (alias MOCHI),
// MUNDIALISTA y ANTOJITOS
// (fonda mexicana artesanal). Cualquier otro valor (incluidos los temas retirados
// HALO/BRUTALIST/ANTOJO) cae a DEFAULT, que renderiza el cliente legacy como red
// de seguridad.
function normalizeTheme(raw?: string | null): 'BEVERAGE' | 'MOCHI' | 'MUNDIALISTA' | 'ANTOJITOS' {
  const map: Record<string, 'BEVERAGE' | 'MOCHI' | 'MUNDIALISTA' | 'ANTOJITOS'> = {
    BEVERAGE: 'BEVERAGE', DRINKS: 'BEVERAGE', CAFE: 'BEVERAGE', CAFETERIA: 'BEVERAGE', TOKKI: 'BEVERAGE',
    MOCHI: 'MOCHI', KAWAII: 'MOCHI',
    MUNDIALISTA: 'MUNDIALISTA', MUNDIAL: 'MUNDIALISTA',
    ANTOJITOS: 'ANTOJITOS', ANTOJITO: 'ANTOJITOS', FONDA: 'ANTOJITOS',
  };
  // Cualquier tema legacy/desconocido (Kawaii/Halo/Brutalist retirados, 'DEFAULT'
  // o nulo) cae en Mochi, el tema v2 por defecto.
  return map[(raw || '').toUpperCase()] || 'MOCHI';
}

// Metadata dinámico por tenant: title/description/OG/favicon/canonical. Clave
// para el preview de WhatsApp (necesita imagen y URL absolutas). fetchStore se
// memoiza por request, así que reusar la misma llamada del render no recobra.
export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  // metadata no debe caer si /store/info falla: degrada a defaults.
  let store: StoreInfo | null = null;
  try { store = await fetchStore(slug); } catch { /* usa defaults */ }
  const name = store?.name ?? 'Tienda';
  // Subdominio productivo, o /<slug> del mismo origen en el marketplace; null
  // = sin URL pública configurada, se omiten las URLs absolutas.
  const base = getStorePublicUrl(slug);
  const description = `Haz tu pedido en línea en ${name}. Rápido y fácil, directo a tu domicilio.`;
  // store.logo ya es URL absoluta de Cloudinary. WhatsApp no resuelve relativas.
  const logo = store?.logo || undefined;
  // Favicon pequeño y imagen OG recortada a 1.91:1 (en vez del logo cuadrado
  // declarado como 1200x630), ambas optimizadas vía Cloudinary.
  const iconUrl = cldImage(logo, { width: 96 });
  const ogImage = cldImage(logo, { width: 800, ar: '1200:630', crop: 'fill' });
  const ogImages = ogImage ? [{ url: ogImage, width: 800, height: 420, alt: name }] : undefined;

  return {
    metadataBase: base ? new URL(base) : undefined,
    title: `${name} | Pedidos en línea`,
    description,
    applicationName: name,
    icons: iconUrl ? { icon: iconUrl } : undefined,
    // Canonical absoluto: con base /<slug>, un '/' relativo apuntaría a la raíz.
    alternates: base ? { canonical: base } : undefined,
    robots: isMarketplaceIsolated() ? { index: false, follow: false } : undefined,
    openGraph: {
      type: 'website',
      locale: 'es_MX',
      url: base ?? undefined,
      siteName: name,
      title: `${name} | Pedidos en línea`,
      description,
      images: ogImages,
    },
    twitter: {
      card: 'summary_large_image',
      title: name,
      description,
      images: ogImage ? [ogImage] : undefined,
    },
  };
}

// Viewport por tenant: themeColor con el color de marca y zoom habilitado.
export async function generateViewport({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Viewport> {
  const { slug } = await params;
  // viewport no debe caer si /store/info falla: degrada a defaults.
  let store: StoreInfo | null = null;
  try { store = await fetchStore(slug); } catch { /* usa defaults */ }
  return {
    width: 'device-width',
    initialScale: 1,
    themeColor: store?.primaryColor || '#ff5c35',
    viewportFit: 'cover',
  };
}

export default async function StorefrontPage({
  params,
  searchParams,
}: {
  // Next.js 15+/16: params es asíncrono y DEBE await-earse. Acceder a
  // params.slug de forma síncrona devuelve undefined -> fetchStore(undefined)
  // -> 404 para CUALQUIER slug. Este era el bug que tiraba 404 en toda tienda.
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ theme?: string; mesa?: string; l?: string; t?: string }>;
}) {
  const { slug } = await params;
  // Vista previa de tema: ?theme=MUNDIALISTA permite al dueño ver cualquier
  // skin ANTES de activarlo en /admin/tienda. Solo afecta el render (lectura),
  // no cambia nada en la BD ni el pedido.
  // Menú QR en mesa: ?mesa=<n>&l=<locationId> fija el pedido a DINE_IN con esa
  // mesa/sucursal (el QR pegado en cada mesa lo genera el admin).
  const { theme: themeOverride, mesa, l: qrLocationId, t: tableToken } = await searchParams;

  const [store, menu, locations] = await Promise.all([
    fetchStore(slug),
    fetchMenu(slug),
    fetchLocations(slug),
  ]);

  if (!store || !store.hasWebStore) notFound();

  const primary = store.primaryColor || store.themeConfig?.primaryColor || '#ff5c35';
  const configuredTheme = themeOverride || store.storefrontTheme || store.themeConfig?.theme;
  // Tokki usa su tema especializado aunque su configuración histórica todavía
  // diga KAWAII. Un ?theme= explícito conserva la vista previa del administrador.
  const theme = !themeOverride && slug === 'tokki-bobba'
    ? 'BEVERAGE'
    : normalizeTheme(configuredTheme);

  // Tienda cerrada: bloqueamos el catálogo para TODOS los temas y mostramos el
  // mensaje configurado. Así "activar/desactivar tienda" desde el admin tiene
  // efecto inmediato en el storefront sin depender del checkout de cada tema.
  if (store.isOpen === false) {
    const activeLocations = (locations as StoreLocation[]) || [];
    const wa = waLink(store.whatsappNumber);

    return (
      <div
        style={{ ['--color-primary' as string]: primary } as React.CSSProperties}
        className="min-h-screen bg-white flex items-center justify-center p-6"
      >
        {/* Un cliente puede pagar y volver cuando la tienda ya cerró por horario:
            igual debe ver la confirmación de su pago (no solo "Tienda cerrada"). */}
        <PaymentReturn slug={slug} primary={primary} currency={store.currency} locale={store.currencyLocale} />
        {/* Aunque la tienda esté cerrada, el cliente que vuelve debe seguir
            viendo el folio/código de su último pedido. */}
        <RecentOrderBanner slug={slug} primary={primary} />
        <div className="max-w-sm w-full text-center bg-gray-50 rounded-[40px] p-10 shadow-xl">
          {store.logo && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={cldImage(store.logo, { width: 200 })} alt={store.name} loading="lazy" decoding="async" className="w-20 h-20 object-contain mx-auto mb-6 rounded-3xl" />
          )}
          <h1 className="text-2xl font-black mb-2">{store.name}</h1>
          <div className="inline-block text-xs font-black uppercase tracking-widest px-4 py-1.5 rounded-full bg-gray-200 text-gray-600 mb-4">
            Tienda cerrada
          </div>
          <p className="text-gray-500 font-bold leading-relaxed">
            {store.closedMessage || 'En este momento no estamos recibiendo pedidos. ¡Vuelve pronto!'}
          </p>

          {/* Info de sucursal(es): nombre, dirección y teléfono. */}
          {activeLocations.length > 0 && (
            <div className="mt-8 pt-6 border-t border-gray-200 space-y-4 text-left">
              {activeLocations.map((loc) => (
                <div key={loc.id} className="space-y-1.5">
                  {activeLocations.length > 1 && (
                    <p className="text-sm font-black text-gray-700">{loc.name}</p>
                  )}
                  {loc.address && (
                    <p className="flex items-start gap-2 text-sm font-bold text-gray-500 leading-snug">
                      <MapPin className="w-4 h-4 mt-0.5 shrink-0" style={{ color: primary }} />
                      <span>{loc.address}</span>
                    </p>
                  )}
                  {loc.phone && (
                    <a
                      href={`tel:${loc.phone.replace(/\s+/g, '')}`}
                      className="flex items-center gap-2 text-sm font-bold text-gray-500 hover:text-gray-700 transition-colors"
                    >
                      <Phone className="w-4 h-4 shrink-0" style={{ color: primary }} />
                      <span>{loc.phone}</span>
                    </a>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Contacto por WhatsApp mientras la tienda está cerrada. */}
          {wa && (
            <a
              href={wa}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-6 inline-flex items-center justify-center gap-2 w-full py-3.5 rounded-full bg-[#25D366] text-white font-black text-sm shadow-lg hover:brightness-105 active:scale-[0.98] transition"
            >
              <MessageCircle className="w-5 h-5" />
              Escríbenos por WhatsApp
            </a>
          )}

          {isMarketplaceCatalogEnabled() && (
            <Link href="/" className="mt-6 block font-bold text-[#9a3412] underline underline-offset-2">
              Volver al catálogo
            </Link>
          )}
        </div>
      </div>
    );
  }

  // Menú QR en mesa. Dos formatos, ambos vigentes:
  //   · ?t=<token firmado>  — el actual. El token trae el tableId real; el
  //     backend lo verifica al crear el pedido (lib/table-qr.js).
  //   · ?mesa=<número>      — legacy, para los QR ya impresos.
  // El número que se MUESTRA sale del payload del token (mismo blob firmado que
  // el backend valida), así que la etiqueta y la mesa a la que entra el pedido
  // no pueden divergir: alterar una invalida la otra.
  const dineIn = (() => {
    const locationId = qrLocationId ? String(qrLocationId) : null;
    const token = tableToken ? String(tableToken).trim() : '';
    if (token) {
      return { table: tableNumberFromToken(token) ?? '', locationId, token };
    }
    if (mesa && String(mesa).trim()) {
      return { table: String(mesa).trim(), locationId, token: '' };
    }
    return null;
  })();

  // Los componentes de tema tipan info.themeConfig; lo sintetizamos a partir
  // de los campos planos para mantener compatibilidad de tipos y runtime.
  const info = { ...store, themeConfig: { theme, primaryColor: primary }, dineIn };
  const data = { info, menu, locations };
  // Menú aplanado para el deep-link de carrito (rehidratar `?cart=`).
  const allItems = (menu?.categories || []).flatMap((c: any) => c.items || []);
  // Comercio del marketplace (id o slug para el checkout v1). Solo con la bandera activa.
  const marketplaceMerchant = isMarketplaceCatalogEnabled() ? await fetchMerchantRef(getMarketplaceApiUrl(), slug) : null;

  return (
    <MarketplaceMerchantProvider value={marketplaceMerchant}>
    <div
      style={{ ['--color-primary' as string]: primary } as React.CSSProperties}
      className="min-h-screen bg-white"
    >
      {isMarketplaceCatalogEnabled() && <MarketplaceStoreBar store={store} />}

      {/* Llegó por el QR de mesa: que se vea desde el primer pintado, no solo
          al abrir el checkout. */}
      {dineIn && <DineInBanner table={dineIn.table} primary={primary} />}

      {theme === 'BEVERAGE' && <BeverageTheme data={data} />}
      {theme === 'MOCHI' && <MochiTheme data={data} />}
      {theme === 'MUNDIALISTA' && <MundialistaTheme data={data} />}
      {theme === 'ANTOJITOS' && <AntojitosTheme data={data} />}

      {/* Rehidrata el carrito si la URL trae ?cart= (deep-link compartible). */}
      <CartDeepLinkLoader products={allItems} slug={slug} />

      {/* Confirmación al volver de la pasarela (?status=success|failure|pending
          &orderId=): muestra éxito/revisión/fallo con el estado del pedido. */}
      <PaymentReturn slug={slug} primary={primary} currency={store.currency} locale={store.currencyLocale} />

      {/* Folio + código de entrega del último pedido, persistidos en el
          dispositivo: sobreviven a recargar/reabrir la tienda (incluido invitado
          sin cuenta), que antes perdía el código al reentrar. */}
      <RecentOrderBanner slug={slug} primary={primary} />

      {/* PWA — banner flotante de instalación con branding del tenant */}
      <InstallPWABanner
        title={`Instala ${store.name}`}
        description="Tu menú a un toque, sin abrir el navegador."
        accentColor={primary}
      />
    </div>
    </MarketplaceMerchantProvider>
  );
}
