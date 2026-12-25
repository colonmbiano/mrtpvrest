'use client'

import { useState } from 'react'
import styles from './page.module.css'

const channels = ['Mostrador', 'Mesa / QR', 'En línea / reparto'] as const
type Channel = typeof channels[number]
const payments = ['Efectivo', 'Tarjeta', 'Transferencia'] as const
type Payment = typeof payments[number]
const products = [
  { name: 'Hamburguesa clásica', detail: 'Con papas', price: 99 },
  { name: 'Alitas BBQ', detail: 'Porción', price: 110 },
] as const
const steps = ['Pedido', 'Cocina', 'Entrega', 'Cobro', 'Control'] as const
const money = (value: number) => new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 0 }).format(value)

export default function OrderDemo() {
  const [channel, setChannel] = useState<Channel>('En línea / reparto')
  const [quantities, setQuantities] = useState([1, 1])
  const [stage, setStage] = useState(0)
  const [payment, setPayment] = useState<Payment>('Efectivo')
  const total = products.reduce((sum, product, i) => sum + product.price * quantities[i], 0)
  const delivery = channel === 'En línea / reparto'
  const descriptions = [
    'Elige un canal de venta y arma un pedido.',
    'El equipo recibe la comanda sin volver a escribirla.',
    delivery ? 'Asigna el pedido listo al reparto propio.' : 'El equipo entrega el pedido listo al cliente.',
    'Selecciona cómo se pagó para registrarlo en caja.',
    'La venta y el método de pago quedan en el reporte.',
  ]
  const next = ['Enviar a cocina', 'Marcar pedido listo', delivery ? 'Simular entrega' : 'Confirmar entrega', 'Registrar cobro', 'Probar otro pedido']
  function adjust(index: number, delta: number) {
    setQuantities((current) => current.map((q, i) => i === index ? Math.max(0, Math.min(9, q + delta)) : q))
  }
  function advance() {
    if (stage === 4) {
      setStage(0)
      setQuantities([1, 1])
      setPayment('Efectivo')
    } else if (total > 0) setStage((value) => Math.min(4, value + 1))
  }
  return (
    <div className={styles.demoCard} aria-label="Demostración interactiva de MRTPVREST">
      <div className={styles.demoHeader}>
        <div><span className={styles.demoBrand}>Master Burguer&apos;s</span><strong>Prueba un pedido</strong></div>
        <span className={styles.demoBadge}>Simulación</span>
      </div>
      <ol className={styles.demoProgress} aria-label="Estado del pedido">
        {steps.map((step, i) => <li key={step} className={i <= stage ? styles.demoCurrent : ''} aria-current={i === stage ? 'step' : undefined}><span>{i < stage ? '✓' : i + 1}</span>{step}</li>)}
      </ol>
      <div className={styles.demoBody}>
        <div className={styles.demoState} aria-live="polite">
          <div><h2>{stage === 0 ? 'Nuevo pedido' : stage === 1 ? 'Comanda en cocina' : stage === 2 ? 'Pedido preparado' : stage === 3 ? 'Cobrar pedido' : 'Venta registrada'}</h2><p>{descriptions[stage]}</p></div>
          <span className={styles.demoFolio}>DEMO-001</span>
        </div>
        {stage === 0 ? <div className={styles.demoChannels} role="group" aria-label="Canal de venta">
          {channels.map((item) => <button type="button" key={item} aria-pressed={channel === item} className={channel === item ? styles.demoSelected : ''} onClick={() => setChannel(item)}>{item}</button>)}
        </div> : <div className={styles.demoStatus}><span className={styles.demoStatusDot} />{channel} · {stage === 1 ? 'En preparación' : stage === 2 ? 'Listo' : stage === 3 ? 'Entregado, por cobrar' : 'Pagado'}</div>}
        <div className={styles.demoItems}>
          {products.map((product, i) => (stage === 0 || quantities[i] > 0) && <div className={styles.demoItem} key={product.name}>
            <div><strong>{stage > 0 ? quantities[i] + ' × ' : ''}{product.name}</strong><small>{product.detail}</small></div>
            {stage === 0 && <div className={styles.demoQuantity}><button type="button" aria-label={'Quitar ' + product.name} disabled={quantities[i] === 0} onClick={() => adjust(i, -1)}>−</button><span aria-live="polite">{quantities[i]}</span><button type="button" aria-label={'Añadir ' + product.name} disabled={quantities[i] === 9} onClick={() => adjust(i, 1)}>+</button></div>}
            <b>{money(product.price * quantities[i])}</b>
          </div>)}
        </div>
        {stage === 3 && <div className={styles.demoChannels} role="group" aria-label="Método de pago">{payments.map((item) => <button type="button" key={item} className={payment === item ? styles.demoSelected : ''} aria-pressed={payment === item} onClick={() => setPayment(item)}>{item}</button>)}</div>}
        {stage === 4 && <div className={styles.demoReport} aria-live="polite"><span>Ventas registradas <b>1</b></span><span>Método de pago <b>{payment}</b></span><span>Canal <b>{channel}</b></span></div>}
        <div className={styles.demoTotal}><span>Total de ejemplo (MXN)</span><strong>{money(total)}</strong></div>
        <button type="button" className={styles.demoAdvance} onClick={advance} disabled={total === 0}>{next[stage]} <span aria-hidden="true">→</span></button>
        <p className={styles.demoNote}>Ejemplo interactivo: no envía pedidos, no cobra y no usa datos de clientes ni precios vigentes.</p>
      </div>
    </div>
  )
}
