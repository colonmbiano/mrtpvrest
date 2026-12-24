"use client";
import { useState } from "react";

// Logo oficial de MRTPV Retail (public/mrtpv-logo.png) redibujado en vector: el
// PNG mide 145 px de alto y se veía borroso. La parte blanca toma el color del
// texto, así funciona sobre fondo oscuro y sobre fondo claro.
const ORANGE = "#ff6600";
const V = "M322 55h210l108 141L778 55h167L601 428z";
const R = "M976 70A167 167 0 01962 373L1070 524H915L754 308l39-42h122a41 41 0 000-83h-43zM730 336l141 188H672l-53-70z";
const SPEED = "M214 171h154l142 187-24 166H322a20 20 0 010-40h58a20.500 20.500 0 000-41H256a24.500 24.500 0 010-49h117a26.500 26.500 0 000-54H84a28.500 28.500 0 010-57h261a28 28 0 000-56H214a28 28 0 010-56zM116 419h77a21 21 0 010 42h-77a21 21 0 010-42z";
const MRT = "M43 666h43l62 90 62-90h43v200h-43V745l-50 72q-12 8-24 0l-50-72v121H43zM287 666h129q56 0 56 56v23q0 42-39 54l45 67h-49l-47-65h-53v65h-42zM329 709v48h83q18 0 18-18v-12q0-18-18-18zM491 666h183v43h-70v157h-43V709h-70z";
const PV = "M703 666h127q56 0 56 56v24q0 55-56 55h-85v65h-42zM745 709v48h81q19 0 19-17v-13q0-18-19-18zM891 666h45l58 144 60-144h43l-78 200h-49z";

/** Monograma. `speed` agrega las líneas de velocidad: solo desde unos 40 px de
 *  alto, más chicas se funden en una mancha. `size` es el alto. */
export const Mark = ({ size = 40, speed = false }) => (
  <svg height={size} width={(size * (speed ? 1035 : 768)) / 489} viewBox={speed ? "45 45 1035 489" : "312 45 768 489"} aria-hidden="true" className="shrink-0">
    <path fill={ORANGE} d={speed ? V + SPEED : V} /><path fill="currentColor" d={R} />
  </svg>
);

/** Logo completo: monograma, MRTPV y Retail. `size` es el alto del monograma. */
export const Logo = ({ size = 44, className = "text-white" }) => (
  <span role="img" aria-label="MRTPV Retail" className={"inline-flex items-center shrink-0 " + className} style={{ gap: size * 0.26 }}>
    <Mark size={size} speed={size >= 36} />
    <span aria-hidden="true" className="flex flex-col items-center" style={{ gap: size * 0.13 }}>
      <svg height={size * 0.5} width={(size * 0.5 * 1054) / 200} viewBox="43 666 1054 200"><path fill="currentColor" fillRule="evenodd" d={MRT} /><path fill={ORANGE} fillRule="evenodd" d={PV} /></svg>
      <span className="self-stretch flex items-center font-medium leading-none" style={{ gap: size * 0.14, fontSize: Math.max(10, size * 0.27) }}>
        <span className="flex-1 h-px" style={{ background: ORANGE, height: Math.max(1, size * 0.035) }} /><span style={{ letterSpacing: ".22em", marginRight: "-.22em" }}>Retail</span><span className="flex-1" style={{ background: ORANGE, height: Math.max(1, size * 0.035), marginLeft: ".22em" }} />
      </span>
    </span>
  </span>
);

/** Logo de la tienda en su propia proporción. Si no hay o no carga (sin
 *  internet), se dibuja `fallback`. */
export function StoreLogo({ url, name, w, h, className = "", fallback = null }) {
  const [broken, setBroken] = useState("");
  if (!url || broken === url) return fallback;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={logoSrc(url)} alt={`Logo de ${name || "la tienda"}`} onError={() => setBroken(url)} className={"shrink-0 bg-white rounded-lg " + className} style={{ maxWidth: w, maxHeight: h }} />;
}

/** Cloudinary entrega la versión chica: baja rápido y queda guardada en el equipo. */
export const logoSrc = (url) => url.replace(/^(https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/)(?!c_)/, "$1c_limit,w_320,h_320,f_auto,q_auto/");
