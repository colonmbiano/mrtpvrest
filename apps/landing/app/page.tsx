import type { ReactNode } from 'react'
import Image from 'next/image'
import Link from 'next/link'
import { APKS, FUNCIONES, WHATSAPP_SALES_DEMO } from '../lib/links'
import { siteUrl, registerUrl, loginUrl, contactEmail } from './_data/site'
import { testimonials } from '../lib/testimonials'
import styles from './page.module.css'
import OrderDemo from './OrderDemo'
import OperationTour from './OperationTour'
import { features } from './_data/features'

// ---------------------------------------------------------------------------
// Iconos inline (sin dependencias — la landing no trae lucide). Estilo Lucide.
// ---------------------------------------------------------------------------
type IconName =
  | 'monitor' | 'chefHat' | 'tablet' | 'bike' | 'smartphone' | 'barChart'
  | 'zap' | 'cloud' | 'headphones' | 'shield'
  | 'calendar' | 'play' | 'arrowRight' | 'check'

const ICON_PATHS: Record<IconName, ReactNode> = {
  monitor: (<><rect width="20" height="14" x="2" y="3" rx="2" /><line x1="8" x2="16" y1="21" y2="21" /><line x1="12" x2="12" y1="17" y2="21" /></>),
  chefHat: (<><path d="M6 13.87A4 4 0 0 1 7.41 6a5.11 5.11 0 0 1 1.05-1.54 5 5 0 0 1 7.08 0A5.11 5.11 0 0 1 16.59 6 4 4 0 0 1 18 13.87V21H6Z" /><line x1="6" x2="18" y1="17" y2="17" /></>),
  tablet: (<><rect width="16" height="20" x="4" y="2" rx="2" ry="2" /><line x1="12" x2="12.01" y1="18" y2="18" /></>),
  bike: (<><circle cx="18.5" cy="17.5" r="3.5" /><circle cx="5.5" cy="17.5" r="3.5" /><circle cx="15" cy="5" r="1" /><path d="M12 17.5V14l-3-3 4-3 2 3h2" /></>),
  smartphone: (<><rect width="14" height="20" x="5" y="2" rx="2" ry="2" /><path d="M12 18h.01" /></>),
  barChart: (<><path d="M3 3v18h18" /><path d="M18 17V9" /><path d="M13 17V5" /><path d="M8 17v-3" /></>),
  zap: (<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />),
  cloud: (<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />),
  headphones: (<path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3" />),
  shield: (<><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1Z" /><path d="m9 12 2 2 4-4" /></>),
  calendar: (<><rect width="18" height="18" x="3" y="4" rx="2" /><path d="M3 10h18M8 2v4M16 2v4" /></>),
  play: (<><circle cx="12" cy="12" r="10" /><polygon points="10 8 16 12 10 16 10 8" /></>),
  arrowRight: (<path d="M5 12h14M12 5l7 7-7 7" />),
  check: (<path d="M20 6 9 17l-5-5" />),
}

function Icon({ name }: { name: IconName }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICON_PATHS[name]}
    </svg>
  )
}

// ---------------------------------------------------------------------------
// Datos
// ---------------------------------------------------------------------------
const modules: { icon: IconName; name: string; text: string; href: string }[] = [
  { icon: 'monitor', name: 'TPV', text: 'Vende más rápido y cobra de forma segura. Mesas, cuentas, comandas y caja en una sola pantalla.', href: FUNCIONES.tpv },
  { icon: 'chefHat', name: 'KDS Cocina', text: 'Órdenes claras y en tiempo real para una cocina más eficiente y sin tickets perdidos.', href: FUNCIONES.kds },
  { icon: 'tablet', name: 'Kiosko', text: 'Autoservicio que aumenta el ticket promedio y mejora la experiencia en horas pico.', href: FUNCIONES.kiosko },
  { icon: 'bike', name: 'Delivery', text: 'Gestiona pedidos a domicilio y repartidores conectados con la operación y la caja.', href: FUNCIONES.delivery },
  { icon: 'smartphone', name: 'App Cliente', text: 'Pedidos por QR y en línea, con tu marca al frente y sin comisiones de terceros.', href: FUNCIONES.appCliente },
  { icon: 'barChart', name: 'Administración', text: 'Reportes inteligentes, inventario, usuarios y sucursales bajo control desde la nube.', href: FUNCIONES.admin },
]

// Datos del caso publicado: 30 días de pedidos no cancelados, corte 3 de julio de 2026.
const stats = [
  { num: '1,050', label: 'pedidos procesados en 30 días' },
  { num: '46%', label: 'pedidos por delivery con reparto propio' },
  { num: '3', label: 'canales: mostrador, WhatsApp y tienda online' },
] as const

const caseSteps = [
  { title: 'Recibe el pedido', text: 'Centralizamos los pedidos del mostrador, WhatsApp y la tienda en línea en la misma operación.', href: FUNCIONES.appCliente },
  { title: 'Prepara y entrega', text: 'Cocina recibe las comandas y el equipo de reparto controla sus entregas desde el teléfono.', href: FUNCIONES.kds },
  { title: 'Controla el negocio', text: 'Revisamos caja, ventas, recetas, costos e inventario para saber qué debemos comprar y cómo vender.', href: FUNCIONES.admin },
] as const

// Promo de lanzamiento: un solo plan con acceso total. Los primeros 100
// negocios entran 6 meses gratis; después, 3 meses gratis para todo nuevo.
const plans = [
  {
    name: 'Acceso Total',
    price: '$699',
    local: 'MXN / mes · hasta 6 meses gratis por lanzamiento',
    text: 'Todos los módulos y las 6 apps conectados desde el día uno. Un solo precio cuando termina tu periodo gratis, sin niveles ni sorpresas.',
    features: [
      'Sucursales y empleados ilimitados',
      'TPV + KDS + Delivery + Kiosko',
      'Tienda en línea y app de cliente',
      'Reportes IA, inventario, finanzas y nómina',
      'Soporte en español',
    ],
    featured: true,
  },
] as const

const faqs = [
  ['¿Necesito saber de tecnología?', 'No. MRTPVREST está pensado para operar con pantallas táctiles, flujos claros y acompañamiento en español.'],
  ['¿En cuánto tiempo puedo estar vendiendo?', 'La primera operación puede quedar lista el mismo día si ya tienes menú, usuarios y conexión a internet.'],
  ['¿Qué pasa si ya tengo un POS?', 'Puedes migrar por etapas: empezar por reportes, cocina o TPV sin apagar tu operación actual de golpe.'],
  ['¿Tengo que contratar todos los módulos desde el inicio?', 'No. Puedes empezar solo con el TPV para ordenar caja y ventas, y activar cocina (KDS), reparto propio, WhatsApp o tienda en línea cuando tu operación los pida. Todo se conecta a la misma caja.'],
  ['¿Cuánto cuesta después del periodo gratis?', 'El plan Acceso Total cuesta $699 MXN al mes e incluye todos los módulos. Durante el lanzamiento los primeros 100 negocios entran 6 meses gratis y, a partir de ahí, todo negocio nuevo entra 3 meses gratis.'],
  ['¿Qué pasa cuando termina el trial?', 'Decides si sigues con un plan. No necesitas tarjeta para probar y no hay bloqueo de datos al evaluar.'],
] as const

const realTestimonials = testimonials.filter((item) => item.real)

const structuredData = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'Organization',
      '@id': `${siteUrl}/#organization`,
      name: 'MRTPVREST',
      url: siteUrl,
      logo: `${siteUrl}/brand/mrtpvrest-logo-current.png`,
      email: contactEmail,
      description:
        'Software de punto de venta para restaurantes que conecta caja, cocina, delivery, kiosko y administración en tiempo real.',
    },
    {
      '@type': 'WebSite',
      '@id': `${siteUrl}/#website`,
      url: siteUrl,
      name: 'MRTPVREST',
      inLanguage: 'es-MX',
      publisher: { '@id': `${siteUrl}/#organization` },
    },
    {
      '@type': 'SoftwareApplication',
      '@id': `${siteUrl}/#software`,
      name: 'MRTPVREST',
      applicationCategory: 'BusinessApplication',
      operatingSystem: 'Web, Android',
      inLanguage: 'es-MX',
      url: siteUrl,
      description:
        'Punto de venta para restaurantes con TPV, KDS de cocina, delivery, kiosko de autoservicio, app de cliente y administración en tiempo real.',
      publisher: { '@id': `${siteUrl}/#organization` },
      offers: plans.map((plan) => ({
        '@type': 'Offer',
        name: plan.name,
        price: plan.price.replace('$', ''),
        priceCurrency: 'MXN',
        url: `${siteUrl}/#precios`,
      })),
      ...(realTestimonials.length > 0
        ? {
            aggregateRating: {
              '@type': 'AggregateRating',
              ratingValue: '5',
              reviewCount: realTestimonials.length,
            },
          }
        : {}),
    },
    {
      '@type': 'FAQPage',
      '@id': `${siteUrl}/#faq`,
      mainEntity: faqs.map(([question, answer]) => ({
        '@type': 'Question',
        name: question,
        acceptedAnswer: { '@type': 'Answer', text: answer },
      })),
    },
  ],
}

export default function HomePage() {
  return (
    <div className={styles.page} id="inicio">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData) }}
      />

      {/* NAV */}
      <nav className={styles.nav}>
        <a className={styles.navBrand} href="#inicio" aria-label="MRTPVREST inicio">
          <Image src="/brand/mrtpvrest-logo-current.png" alt="MRTPVREST" width={2400} height={810} priority />
        </a>
        <div className={styles.navLinks} aria-label="Navegación principal">
          <a href="#demo">Prueba el sistema</a>
          <a href="#master">Caso real</a>
          <a href="#recorrido">Recorrido</a>
          <a href="#modulos">Funciones</a>
          <a href="#precios">Precios</a>
          <Link href="/blog">Recursos</Link>
        </div>
        <div className={styles.navActions}>
          <a className={styles.navLogin} href={loginUrl}>Iniciar sesión</a>
          <a className={`${styles.btn} ${styles.btnPrimary} ${styles.btnSm}`} href={registerUrl}>Empieza gratis</a>
        </div>
      </nav>

      <main>
      {/* HERO: de la promesa al flujo de un pedido */}
      <header className={styles.hero}>
        <div className={styles.heroInner}>
          <div className={styles.heroCopy}>
            <span className={styles.heroLabel}><span className={styles.badgeDot} /> Punto de venta para restaurantes</span>
            <h1 className={styles.heroTitle}>Tu restaurante.<br />Todo conectado.<br /><span className={styles.accent}>En tus manos.</span></h1>
            <p className={styles.heroSub}>Así operamos Master Burguer&apos;s en Colorines, Estado de México. Conecta ventas, cocina, reparto, menú digital e inventario, desde el primer pedido hasta el corte de caja.</p>
            <div className={styles.heroCtas}>
              <a className={`${styles.btn} ${styles.btnPrimary}`} href={registerUrl}>Crea tu negocio gratis <Icon name="arrowRight" /></a>
              <a className={`${styles.btn} ${styles.btnGhostDark}`} href="#demo"><Icon name="play" /> Haz un pedido de prueba</a>
            </div>
            <div className={styles.heroTrust}>Sin tarjeta · Soporte en español · Acceso a todos los módulos</div>
            <a className={styles.caseJump} href="#master">Conoce nuestro restaurante real <Icon name="arrowRight" /></a>
            <a className={styles.caseJump} href="#recorrido">Recorre la operación paso a paso <Icon name="play" /></a>
          </div>
          <div id="demo" className={styles.heroDemo}>
            <OrderDemo />
          </div>
        </div>
      </header>

      {/* Caso de uso real: evidencia histórica, no una cifra en directo */}
      <section className={styles.caseSection} id="master" aria-labelledby="master-title">
        <div className={styles.caseInner}>
          <div className={styles.caseTop}>
            <div className={styles.caseCopy}>
              <span className={styles.kicker}>Nuestro caso real · Colorines, Estado de México</span>
              <h2 id="master-title" className={styles.sectionTitle}>Esto no nació en una oficina. <span>Lo usamos en Master Burguer&apos;s.</span></h2>
              <p>Pedidos de hamburguesas, alitas y tacos; mesas, promociones y entregas a domicilio. Cada turno nos ayuda a mejorar las herramientas que tú también puedes usar.</p>
              <div className={styles.caseLinks}><Link className={styles.textLink} href="/casos/master-burguers">Conoce el caso completo <Icon name="arrowRight" /></Link><a className={styles.textLink} href="https://master-burguer-s.mrtpvrest.com/" target="_blank" rel="noopener noreferrer">Visita nuestra tienda real <Icon name="arrowRight" /></a></div>
            </div>
            <figure className={styles.caseMedia}>
              <Image src="/showcase-warm/tpv.png" alt="Imagen ilustrativa de una terminal del punto de venta de MRTPVREST" width={1536} height={672} sizes="(max-width: 900px) 100vw, 48vw" />
              <figcaption>Imagen ilustrativa del TPV de MRTPVREST</figcaption>
            </figure>
          </div>
          <div className={styles.caseStats}>
            {stats.map((item) => <div className={styles.caseStat} key={item.label}><strong>{item.num}</strong><span>{item.label}</span></div>)}
          </div>
          <p className={styles.caseSource}>Datos publicados del caso Master Burguer&apos;s: 30 días de pedidos no cancelados, con corte al 3 de julio de 2026. No son cifras en tiempo real ni una promesa de resultados.</p>
          <div className={styles.caseSteps}>
            {caseSteps.map((step, i) => <article key={step.title}><span className={styles.stepNumber}>0{i + 1}</span><h3>{step.title}</h3><p>{step.text}</p><Link className={styles.textLink} href={step.href}>Ver cómo funciona <Icon name="arrowRight" /></Link></article>)}
          </div>
        </div>
      </section>

      <OperationTour />

      {/* Soluciones: cada función con su presentación visual y enlace real */}
      <section className={styles.modules} id="modulos">
        <div className={styles.modulesInner}>
          <div className={styles.sectionHead}>
            <span className={styles.kicker}>Un ecosistema para cada parte de tu negocio</span>
            <h2 className={styles.sectionTitle}>Todo lo que puedes hacer con MRTPVREST</h2>
            <p className={styles.sectionLede}>Empieza por lo que necesitas hoy. Conecta más funciones conforme crece tu negocio.</p>
          </div>
          <div className={styles.moduleGrid}>
            {modules.map((mod) => {
              const feature = features.find((item) => mod.href === `/funciones/${item.slug}`)
              return (
                <Link className={styles.moduleCard} href={mod.href} key={mod.name}>
                  {feature && <div className={styles.moduleMedia}><Image src={feature.image} alt={mod.name} width={1536} height={672} sizes="(max-width: 560px) 100vw, (max-width: 980px) 50vw, 33vw" /></div>}
                  <div className={styles.moduleContent}><span className={styles.moduleIcon}><Icon name={mod.icon} /></span>
                  <span className={styles.moduleName}>{mod.name}</span>
                  <span className={styles.moduleText}>{mod.text}</span>
                  <span className={styles.moduleLink}>Explorar <Icon name="arrowRight" /></span></div>
                </Link>
              )
            })}
          </div>
          <div className={styles.extras}>
            <Link href={FUNCIONES.asistente}><strong>Asistente de voz</strong><span>Dicta y revisa pedidos antes de cobrar.</span><Icon name="arrowRight" /></Link>
            <Link href="/funciones/facturacion"><strong>Autofactura por QR</strong><span>Conecta el ticket con tu propio portal de facturación.</span><Icon name="arrowRight" /></Link>
            <Link href="/punto-de-venta"><strong>¿Tienes otro tipo de negocio?</strong><span>Explora las soluciones por giro comercial.</span><Icon name="arrowRight" /></Link>
          </div>
        </div>
      </section>
      
      {/* PRECIOS */}
      <section className={styles.pricing} id="precios">
        <div className={styles.pricingInner}>
          <div className={styles.sectionHead}>
            <span className={styles.kicker}>Precios</span>
            <h2 className={styles.sectionTitle}>Acceso total gratis: 6 meses para los primeros 100</h2>
            <p className={styles.sectionLede}>
              Por lanzamiento, entras con acceso total — TPV, cocina, reparto, tienda en línea y todos
              los módulos. Los primeros 100 negocios lo usan 6 meses gratis; a partir de ahí, todo
              negocio nuevo entra con 3 meses gratis. Sin tarjeta y con soporte en español durante el arranque.
            </p>
          </div>
          <div className={`${styles.plans} ${plans.length === 1 ? styles.plansOne : ''}`}>
            {plans.map((plan) => (
              <article className={`${styles.plan} ${plan.featured ? styles.planFeatured : ''}`} key={plan.name}>
                {plan.featured ? <span className={styles.planTag}>Oferta de lanzamiento</span> : null}
                <div className={styles.planName}>{plan.name}</div>
                <div className={styles.planPrice}><b>{plan.price}</b><span>/mes</span></div>
                <div className={styles.planLocal}>{plan.local}</div>
                <p className={styles.planText}>{plan.text}</p>
                <a className={`${styles.btn} ${plan.featured ? styles.btnPrimary : styles.btnGhostLight}`} href={registerUrl}>
                  Probar {plan.name}
                </a>
                <ul className={styles.planFeatures}>
                  {plan.features.map((feature) => (
                    <li key={feature}><Icon name="check" /> {feature}</li>
                  ))}
                </ul>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section className={styles.faq} id="faq">
        <div className={styles.faqInner}>
          <div className={styles.sectionHead}>
            <span className={styles.kicker}>FAQ</span>
            <h2 className={styles.sectionTitle}>Preguntas antes de encender cocina</h2>
          </div>
          {faqs.map(([question, answer], index) => (
            <details className={styles.faqItem} key={question} open={index === 0}>
              <summary>{question}</summary>
              <p>{answer}</p>
            </details>
          ))}
        </div>
      </section>

      {/* CTA FINAL */}
      <section className={styles.finalCta}>
        <h2 className={styles.finalTitle}>Tu restaurante merece tecnología de verdad</h2>
        <p className={styles.finalSub}>
          Registra tu negocio, conecta tus pantallas y toma decisiones con datos desde el primer turno.
        </p>
        <div className={styles.finalCtas}>
          <a className={`${styles.btn} ${styles.btnPrimary}`} href={registerUrl}><Icon name="calendar" /> Empieza gratis</a>
          <a className={`${styles.btn} ${styles.btnGhostDark}`} href={WHATSAPP_SALES_DEMO} target="_blank" rel="noopener">Hablar con ventas por WhatsApp</a>
        </div>
      </section>

      </main>

      {/* FOOTER */}
      <footer className={styles.footer}>
        <div className={styles.footerInner}>
          <div className={styles.footerBrand}>
            <Image src="/brand/mrtpvrest-logo-current.png" alt="MRTPVREST" width={2400} height={810} />
            <p className={styles.footerTag}>
              Tu restaurante, siempre conectado. Punto de venta para restaurantes en México y LATAM.
            </p>
          </div>
          <div className={styles.footerCols}>
            <div className={styles.footerCol}>
              <h4>Producto</h4>
              <Link href="/funciones/punto-de-venta">TPV</Link>
              <Link href="/funciones/kds-cocina">KDS Cocina</Link>
              <Link href="/funciones/kiosko">Kiosko</Link>
              <Link href="/funciones/delivery">Delivery</Link>
              <Link href="/funciones/administracion">Administración</Link>
            </div>
            <div className={styles.footerCol}>
              <h4>Recursos</h4>
              <Link href="/casos/master-burguers">Caso Master Burguer&apos;s</Link>
              <Link href="/funciones">Funciones</Link>
              <Link href="/punto-de-venta">Giros</Link>
              <Link href="/moda">Tienda de ropa</Link>
              <Link href="/blog">Blog</Link>
              <Link href="/comparativa/parrot">Comparativas</Link>
            </div>
            <div className={styles.footerCol}>
              <h4>Apps</h4>
              <a href={APKS.tpv}>Descargar TPV</a>
              <a href={APKS.kiosko}>Descargar Kiosko</a>
              <a href={APKS.kds}>Descargar KDS</a>
              <a href={APKS.delivery}>Descargar Delivery</a>
              <a href={APKS.meserosLite}>Descargar Meseros Lite</a>
            </div>
            <div className={styles.footerCol}>
              <h4>Empresa</h4>
              <a href={loginUrl}>Iniciar sesión</a>
              <a href={registerUrl}>Empieza gratis</a>
              <a href={`mailto:${contactEmail}`}>Contacto</a>
            </div>
          </div>
        </div>
        <div className={styles.footerBottom}>© 2026 MRTPVREST · Punto de venta para restaurantes</div>
      </footer>
    </div>
  )
}
