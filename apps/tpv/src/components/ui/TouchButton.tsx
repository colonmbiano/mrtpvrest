"use client";
import React from "react";

// Altura fija y no mínima: globals.css fuerza min-height: 44px en todo botón
// activo y le gana a las clases min-h-*, así que el botón se encogía al activarse.
const SIZES = {
  sm: "h-[44px] text-[14px]",
  md: "h-[48px] text-[15px]",
  lg: "h-[60px] text-[15px]",
  xl: "h-[64px] text-[15px]",
  key: "text-[26px]",
};

const TONES = {
  neutral: "border-bd-strong bg-surf-2 text-tx-pri active:bg-surf-hover disabled:text-tx-dis",
  // Solo para la acción principal de la pantalla (cobrar, enviar a cocina).
  primary:
    "border-transparent bg-[var(--brand)] text-[var(--brand-fg)] active:bg-[var(--brand-active)] disabled:bg-surf-3 disabled:text-tx-dis",
  danger: "border-[var(--danger)] bg-danger-soft text-tx-pri active:bg-surf-hover disabled:border-bd disabled:text-tx-dis",
};

/** Botón táctil del punto de venta. Lo elegido se marca invirtiendo el color; el
 *  color de la marca se reserva para la acción principal. */
export function TouchButton({
  selected,
  size = "md",
  tone = "neutral",
  className = "",
  children,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  selected?: boolean;
  size?: keyof typeof SIZES;
  tone?: keyof typeof TONES;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      className={`${SIZES[size]} touch-manipulation rounded-md border px-2 font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand)] disabled:cursor-not-allowed ${
        selected ? "border-tx-pri bg-tx-pri text-surf-0" : TONES[tone]
      } ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}
