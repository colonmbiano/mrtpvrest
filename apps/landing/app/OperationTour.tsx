'use client'

import { useEffect, useState } from 'react'
import Image from 'next/image'
import styles from './OperationTour.module.css'

const chapters = [
  { label: 'Menú digital', title: 'Todo empieza con un pedido.', image: 'app-cliente.png', status: 'Pedido recibido', description: 'El cliente consulta el menú digital y elige lo que quiere desde su celular. En Master Burguer’s también atendemos pedidos en el local y para llevar.', outcome: 'Un pedido, distintos canales.', href: 'https://master-burguer-s.mrtpvrest.com/', link: 'Explorar el menú real', external: true },
  { label: 'Punto de venta', title: 'Caja recibe y organiza.', image: 'tpv.png', status: 'Enviado a cocina', description: 'El equipo captura los productos, cantidades y las indicaciones del pedido. La comanda pasa a cocina para que todos trabajen sobre el mismo pedido.', outcome: 'Cada pedido tiene su seguimiento.', href: '/funciones/punto-de-venta', link: 'Conocer el punto de venta' },
  { label: 'Cocina', title: 'Cocina sabe qué preparar.', image: 'kds.png', status: 'En preparación', description: 'La pantalla de cocina organiza las comandas y facilita seguir su preparación, revisar las cantidades y distinguir los pedidos listos.', outcome: 'Menos confusión entre caja y cocina.', href: '/funciones/kds-cocina', link: 'Conocer la pantalla de cocina' },
  { label: 'Reparto', title: 'El pedido sale a domicilio.', image: 'delivery.png', status: 'En reparto', description: 'El equipo puede organizar los pedidos de entrega y darles seguimiento hasta que llegan al cliente. Si el pedido es para el local, esta etapa no aplica.', outcome: 'Conoce el estado de cada entrega.', href: '/funciones/delivery', link: 'Conocer el reparto' },
  { label: 'Administración', title: 'Al cerrar, tienes el panorama.', image: 'admin.png', status: 'Pedido completado', description: 'Consulta las ventas, revisa los métodos de pago y analiza los productos vendidos para tomar decisiones y preparar el siguiente turno.', outcome: 'Información para dirigir el negocio.', href: '/funciones/administracion', link: 'Conocer la administración' },
]

export default function OperationTour() {
  const [step, setStep] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [voiceAvailable, setVoiceAvailable] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const chapter = chapters[step]

  useEffect(() => {
    setVoiceAvailable('speechSynthesis' in window && 'SpeechSynthesisUtterance' in window)
    return () => { if ('speechSynthesis' in window) window.speechSynthesis.cancel() }
  }, [])

  useEffect(() => {
    if (!playing) return
    const timer = window.setTimeout(() => {
      if (step === chapters.length - 1) setPlaying(false)
      else setStep(step + 1)
    }, 12000)
    return () => window.clearTimeout(timer)
  }, [step, playing])

  function stopVoice() {
    if (voiceAvailable) window.speechSynthesis.cancel()
    setSpeaking(false)
  }

  function selectChapter(index: number) {
    stopVoice()
    setPlaying(false)
    setStep(index)
  }

  function togglePlay() {
    stopVoice()
    if (playing) setPlaying(false)
    else {
      if (step === chapters.length - 1) setStep(0)
      setPlaying(true)
    }
  }

  function readChapter() {
    if (!voiceAvailable) return
    if (speaking) { stopVoice(); return }
    setPlaying(false)
    window.speechSynthesis.cancel()
    const utterance = new SpeechSynthesisUtterance(chapter.title + ' ' + chapter.description + ' ' + chapter.outcome)
    utterance.lang = 'es-MX'
    utterance.rate = 0.97
    utterance.onend = () => setSpeaking(false)
    utterance.onerror = () => setSpeaking(false)
    setSpeaking(true)
    window.speechSynthesis.speak(utterance)
  }

  return (
    <section id="recorrido" className={styles.section} aria-labelledby="tour-title">
      <div className={styles.inner}>
        <div className={styles.intro}>
          <div>
            <p className={styles.eyebrow}>Del pedido al corte de caja</p>
            <h2 id="tour-title">Así se conecta un restaurante.</h2>
            <p className={styles.lead}>Recorre en un minuto el flujo de un pedido inspirado en nuestra operación en Master Burguer’s, desde el menú hasta la administración.</p>
          </div>
          <button type="button" onClick={togglePlay} className={styles.mainButton}>{playing ? 'Ⅱ  Pausar recorrido' : '▶  Reproducir recorrido'}</button>
        </div>
        <div className={styles.player}>
          <div className={styles.stage}>
            <div className={styles.visual}>
              {chapters.map((item, index) => (
                <div key={item.label} className={styles.frame} hidden={index !== step}>
                  <Image src={'/showcase-warm/' + item.image} alt={'Ilustración del módulo ' + item.label} fill sizes="(max-width: 820px) 100vw, 60vw" />
                </div>
              ))}
              <div className={styles.visualTop}>
                <span className={styles.tag}>Demostración visual · Imagen ilustrativa</span>
                <span className={styles.status}><span />{chapter.status}</span>
              </div>
            </div>
            <div className={styles.story} aria-live="polite" aria-atomic="true">
              <p className={styles.chapterLabel}>{step + 1} de {chapters.length} · {chapter.label}</p>
              <h3>{chapter.title}</h3>
              <p className={styles.description}>{chapter.description}</p>
              <p className={styles.outcome}>{chapter.outcome}</p>
              <a className={styles.chapterLink} href={chapter.href} target={chapter.external ? '_blank' : undefined} rel={chapter.external ? 'noopener noreferrer' : undefined}>{chapter.link} ↗</a>
              {voiceAvailable && <button type="button" className={styles.readButton} onClick={readChapter}>{speaking ? 'Detener lectura' : 'Escuchar explicación'}</button>}
            </div>
          </div>
          <div className={styles.controls}>
            <div className={styles.timeline} aria-label="Capítulos del recorrido">
              {chapters.map((item, index) => (
                <button key={item.label} type="button" aria-current={step === index ? 'step' : undefined} onClick={() => selectChapter(index)} className={step === index ? styles.activeChapter : ''}>
                  <span className={styles.track}><span className={styles.fill} data-completed={index < step} data-active={index === step} /></span>
                  <span className={styles.stepLabel}>{item.label}</span>
                </button>
              ))}
            </div>
            <div className={styles.arrows}>
              <button type="button" disabled={step === 0} aria-label="Capítulo anterior" onClick={() => selectChapter(step - 1)}>←</button>
              <button type="button" disabled={step === chapters.length - 1} aria-label="Capítulo siguiente" onClick={() => selectChapter(step + 1)}>→</button>
            </div>
          </div>
        </div>
        <p className={styles.note}>Recorrido simulado, sin acceso a órdenes ni datos reales. Las imágenes ilustran los módulos; no son grabaciones del restaurante. Puedes visitar el menú público de Master Burguer’s en el primer capítulo.</p>
      </div>
    </section>
  )
}
