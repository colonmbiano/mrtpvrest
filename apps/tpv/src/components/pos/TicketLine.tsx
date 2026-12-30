"use client";
import React, { useState, useRef } from "react";
import { X, Plus, Minus, MessageSquare, Check, Pencil, Trash2 } from "lucide-react";
import { money } from "@/lib/format";

interface TicketLineProps {
  id?: string;
  name: string;
  price: number;
  quantity: number;
  // Peso en kg para líneas por báscula. Cuando está presente, `price` es por
  // kg, el total = price × weightKg y se oculta el stepper de unidades.
  weightKg?: number | null;
  // Unidad de medida mostrada (pz/orden/bolsa/…). Cosmética en el "$X / unit".
  unit?: string;
  notes?: string;
  // `id` (id de la fila OrderItemModifier) sólo viene en líneas ya guardadas;
  // cuando está presente junto con `onRemoveModifier` se muestra la ✕ por extra.
  modifiers?: { id?: string; name: string; priceAdd: number }[];
  onUpdateQty?: (qty: number) => void;
  onIncrease?: () => void;
  onDecrease?: () => void;
  onRemove?: () => void;
  // Quitar un solo extra del producto (sólo líneas ya enviadas a la cuenta).
  onRemoveModifier?: (modifierRowId: string) => void;
  onUpdateNotes?: (notes: string) => void;
  // Reabre el configurador (variantes/modificadores/complementos) para
  // editar este item. Solo se pasa cuando el producto tiene opciones.
  onEdit?: () => void;
  // Solo lectura (pedido del marketplace): sin stepper de cantidad; se muestra la cantidad fija.
  readOnly?: boolean;
}

const TicketLine: React.FC<TicketLineProps> = ({
  name,
  price,
  quantity,
  weightKg,
  unit,
  notes,
  modifiers,
  onUpdateQty,
  onIncrease,
  onDecrease,
  onRemove,
  onRemoveModifier,
  onUpdateNotes,
  onEdit,
  readOnly = false,
}) => {
  const inc = () => (onIncrease ? onIncrease() : onUpdateQty?.(quantity + 1));
  const dec = () =>
    onDecrease ? onDecrease() : onUpdateQty?.(Math.max(0, quantity - 1));

  // Línea por peso: el multiplicador del total es el peso (kg), no las unidades.
  const isWeight = weightKg != null;
  const lineTotal = isWeight ? price * (weightKg as number) : price * quantity;
  // Texto de precio unitario: "/ kg" si es por peso; "/ {unit}" si tiene una
  // unidad distinta de pieza; "c/u" para piezas.
  const perUnitLabel = isWeight ? "/ kg" : unit && unit !== "pz" ? `/ ${unit}` : "c/u";

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(notes ?? "");
  // Escape descarta sin guardar; como también disparamos blur al cancelar,
  // este flag evita que el commit de onBlur sobrescriba con el borrador.
  const cancelNextCommit = useRef(false);

  const startEdit = () => {
    if (!onUpdateNotes) return;
    setDraft(notes ?? "");
    setEditing(true);
  };

  // Se invoca al pulsar ✓, Enter Y al perder el foco (onBlur). Antes solo
  // ✓/Enter guardaban: si el cajero escribía la nota y tocaba "Cobrar/Guardar"
  // sin confirmar, la nota se perdía y la comanda salía sin ella.
  const commitEdit = () => {
    if (!onUpdateNotes) return;
    if (cancelNextCommit.current) {
      cancelNextCommit.current = false;
      setDraft(notes ?? "");
      setEditing(false);
      return;
    }
    onUpdateNotes(draft);
    setEditing(false);
  };

  // ── Swipe-to-reveal ──────────────────────────────────────────────────────
  // Deslizar la línea a la izquierda revela acciones rápidas (Editar/Borrar),
  // estilo iOS. Es un atajo además de los botones inline (✕ / lápiz), que se
  // quedan como affordance visible porque el gesto no es descubrible solo.
  // Solo se arman las acciones que el consumidor realmente pasó.
  const ACTION_W = 68;
  const hasEdit = !!onEdit;
  const hasDelete = !!onRemove;
  const revealWidth = (hasEdit ? ACTION_W : 0) + (hasDelete ? ACTION_W : 0);

  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  // Estado mutable del gesto en curso. `axis` bloquea la dirección en el primer
  // movimiento: 'y' = scroll vertical de la lista (no interferimos); 'x' =
  // swipe horizontal (traducimos la línea).
  const swipe = useRef<{ x: number; y: number; base: number; axis: "" | "x" | "y" }>({
    x: 0, y: 0, base: 0, axis: "",
  });

  const closeSwipe = () => setDragX(0);

  const onTouchStart = (e: React.TouchEvent) => {
    if (revealWidth === 0) return;
    const t = e.touches[0]!;
    swipe.current = { x: t.clientX, y: t.clientY, base: dragX, axis: "" };
    setDragging(true);
  };
  const onTouchMove = (e: React.TouchEvent) => {
    if (revealWidth === 0) return;
    const t = e.touches[0]!;
    const dx = t.clientX - swipe.current.x;
    const dy = t.clientY - swipe.current.y;
    if (swipe.current.axis === "") {
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
      swipe.current.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
    }
    if (swipe.current.axis !== "x") return; // scroll vertical: no estorbar
    setDragX(Math.max(-revealWidth, Math.min(0, swipe.current.base + dx)));
  };
  const onTouchEnd = () => {
    setDragging(false);
    if (swipe.current.axis !== "x") return;
    // Snap: si pasó de la mitad queda abierto; si no, se cierra.
    setDragX((x) => (x <= -revealWidth / 2 ? -revealWidth : 0));
  };

  return (
    <div className="relative overflow-hidden border-b border-bd last:border-0">
      {/* Acciones reveladas al deslizar a la izquierda. */}
      {revealWidth > 0 && (
        <div className={`absolute inset-y-0 right-0 flex ${dragX === 0 ? "invisible" : ""}`}>
          {hasEdit && (
            <button
              type="button"
              onClick={() => { onEdit?.(); closeSwipe(); }}
              style={{ width: ACTION_W }}
              className="flex flex-col items-center justify-center gap-0.5 bg-[var(--brand)] text-[var(--brand-fg)] active:opacity-80"
              aria-label="Editar producto"
            >
              <Pencil size={16} strokeWidth={2.5} />
              <span className="text-[13px] font-semibold">Editar</span>
            </button>
          )}
          {hasDelete && (
            <button
              type="button"
              onClick={() => { onRemove?.(); closeSwipe(); }}
              style={{ width: ACTION_W }}
              className="flex flex-col items-center justify-center gap-0.5 bg-danger-soft text-tx-pri active:opacity-80"
              aria-label="Eliminar producto"
            >
              <Trash2 size={16} strokeWidth={2.5} />
              <span className="text-[13px] font-semibold">Borrar</span>
            </button>
          )}
        </div>
      )}
      <div
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        style={{
          transform: `translateX(${dragX}px)`,
          transition: dragging ? "none" : "transform 0.18s ease-out",
          // pan-y: el scroll vertical de la lista lo maneja el navegador; el
          // movimiento horizontal nos lo cede a nosotros (sin jank ni scroll-x).
          touchAction: "pan-y",
        }}
        className="relative flex flex-col gap-1.5 bg-surf-0 py-2.5"
      >
        <div className="flex items-baseline justify-between gap-3 text-[15px] font-semibold leading-snug text-tx-pri">
          {onEdit ? (
            <button type="button" onClick={onEdit} aria-label={`Editar ${name}`} className="ticket-line-name flex min-w-0 flex-1 items-center gap-2 text-left active:text-[var(--brand)]">
              <span className="line-clamp-2">{name}</span>
              <Pencil size={14} className="shrink-0 text-tx-sec" aria-hidden />
            </button>
          ) : (
            <span className="line-clamp-2 min-w-0 flex-1">{name}</span>
          )}
          <span className="shrink-0 tabular-nums">{money(lineTotal)}</span>
        </div>

        {modifiers && modifiers.length > 0 && (
          <ul className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-tx-sec">
            {modifiers.map((m, i) => (
              <li key={m.id ?? i}>
                {onRemoveModifier && m.id ? (
                  <button
                    type="button"
                    onClick={() => onRemoveModifier(m.id as string)}
                    aria-label={`Quitar ${m.name}`}
                    className="flex h-[44px] items-center gap-1.5 rounded-md border border-bd-strong px-2.5 active:bg-surf-hover"
                  >
                    {m.name}{m.priceAdd > 0 && ` +${money(m.priceAdd)}`}
                    <X size={14} aria-hidden />
                  </button>
                ) : (
                  <>{m.name}{m.priceAdd > 0 && ` +${money(m.priceAdd)}`}</>
                )}
              </li>
            ))}
          </ul>
        )}

        {editing && onUpdateNotes ? (
          <div className="flex items-center gap-2">
            <input
              autoFocus
              value={draft}
              aria-label={`Nota de ${name}`}
              onChange={(e) => setDraft(e.target.value.slice(0, 200))}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitEdit();
                if (e.key === "Escape") {
                  cancelNextCommit.current = true;
                  (e.target as HTMLInputElement).blur();
                }
              }}
              onBlur={commitEdit}
              placeholder="Nota para cocina"
              className="h-[48px] min-w-0 flex-1 rounded-md border border-[var(--brand)] bg-surf-2 px-3 text-[15px] text-tx-pri outline-none placeholder:text-tx-sec"
            />
            <button
              type="button"
              onClick={commitEdit}
              aria-label="Guardar nota"
              className="flex h-[48px] w-[48px] shrink-0 items-center justify-center rounded-md border border-bd-strong bg-surf-2 text-tx-pri active:bg-surf-hover"
            >
              <Check size={20} aria-hidden />
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            {isWeight || readOnly ? (
              <span className="flex h-[44px] items-center gap-2 text-[15px] font-semibold tabular-nums text-tx-pri">
                {isWeight ? `${(weightKg as number).toFixed(3).replace(/\.?0+$/, "")} kg` : `${quantity}×`}
                {isWeight && !readOnly && onRemove && (
                  <button type="button" onClick={onRemove} aria-label={`Quitar ${name}`} className={STEP}>
                    <Trash2 size={18} aria-hidden />
                  </button>
                )}
              </span>
            ) : (
              <div className="flex shrink-0 items-center rounded-md border border-bd-strong bg-surf-2">
                {/* Con una sola pieza, restar es quitar: el botón lo dice con el bote. */}
                <button
                  type="button"
                  onClick={quantity <= 1 && onRemove ? onRemove : dec}
                  aria-label={quantity <= 1 ? `Quitar ${name}` : `Quitar uno de ${name}`}
                  className={STEP}
                >
                  {quantity <= 1 ? <Trash2 size={18} aria-hidden /> : <Minus size={20} aria-hidden />}
                </button>
                <span className="min-w-[28px] text-center text-[16px] font-bold tabular-nums text-tx-pri">{quantity}</span>
                <button type="button" onClick={inc} aria-label={`Agregar uno de ${name}`} className={STEP}>
                  <Plus size={20} aria-hidden />
                </button>
              </div>
            )}
            {(notes || onUpdateNotes) && (
              <button
                type="button"
                onClick={startEdit}
                disabled={!onUpdateNotes}
                aria-label={notes ? `Cambiar nota de ${name}: ${notes}` : `Agregar nota a ${name}`}
                className="flex h-[44px] min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 text-left text-[14px] text-tx-sec active:bg-surf-hover"
              >
                <MessageSquare size={16} className="shrink-0" aria-hidden />
                <span className={notes ? "line-clamp-2 leading-tight text-tx-pri" : ""}>{notes || "Nota"}</span>
              </button>
            )}
            {(isWeight || quantity > 1) && (
              <span className="ml-auto shrink-0 text-[13px] tabular-nums text-tx-sec">{money(price)} {perUnitLabel}</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

const STEP = "flex h-[44px] w-[48px] touch-manipulation items-center justify-center rounded-md text-tx-pri active:bg-surf-hover";

export default TicketLine;
