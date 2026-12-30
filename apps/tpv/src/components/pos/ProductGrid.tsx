import React from "react";
import { Search } from "lucide-react";
import { type CatalogDensity } from "@/store/catalogPrefsStore";
import { type Product, useTicketStore } from "@/store/ticketStore";
import { categoryTone, type ProductMatch } from "@/lib/catalog-helpers";
import { bill } from "@/lib/format";

export function ProductGrid({
  matches,
  onPick,
  onLongPress,
  density,
}: {
  matches: ProductMatch[];
  onPick: (product: Product) => void;
  onLongPress: (product: Product) => void;
  density: CatalogDensity;
}) {
  // Columnas fluidas: el nº de tarjetas se calcula del ANCHO REAL disponible
  // (catálogo junto al sidebar), no de breakpoints de viewport. La density
  // (S/M/L) controla el ancho mínimo de tarjeta → más densidad = más columnas.
  const minColWidth = density === 6 ? 120 : density === 3 ? 180 : 140;
  const rowHeight = density === 6 ? 108 : density === 3 ? 144 : 124;

  return (
    <div className="h-full overflow-y-auto overscroll-contain scrollbar-hide">
      <div
        className="grid gap-2.5 pb-4"
        style={{
          gridTemplateColumns: `repeat(auto-fill, minmax(${minColWidth}px, 1fr))`,
          gridAutoRows: `${rowHeight}px`,
        }}
      >
        {matches.map(({ product, variant }) => (
          <ProductTile
            key={product.id}
            product={product}
            matchedVariant={variant}
            onPick={() => onPick(product)}
            onLongPress={() => onLongPress(product)}
          />
        ))}
      </div>
    </div>
  );
}

export function ProductTile({
  product,
  matchedVariant,
  onPick,
  onLongPress,
}: {
  product: Product;
  matchedVariant?: string;
  onPick: () => void;
  onLongPress: () => void;
}) {
  const quantity = useTicketStore((s) => s.quantitiesByProduct?.[product.id] ?? 0);
  const tone = categoryTone(product.category || product.name);
  const accent = {
    food: "bg-orange-500", wings: "bg-red-500", snack: "bg-amber-400", drink: "bg-blue-500", neutral: "bg-iris-500",
  }[tone];
  const price = Number(product.promoPrice || product.price || 0);
  // Sin precio propio, cobra el de la variante que se elija.
  const variantPrices = (product.variants ?? []).map((v) => Number(v.price || 0)).filter((p) => p > 0);
  const from = price === 0 && variantPrices.length > 0 ? Math.min(...variantPrices) : null;
  const isDisabled = product.isAvailable === false;

  return (
    <button
      type="button"
      onClick={onPick}
      onContextMenu={(event) => {
        event.preventDefault();
        onLongPress();
      }}
      disabled={isDisabled}
      className="product-card relative flex h-full flex-col overflow-hidden rounded-lg border border-bd-strong bg-surf-1 p-3 text-left text-tx-pri active:bg-surf-hover disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand)]"
      style={{ touchAction: "manipulation", WebkitTapHighlightColor: "transparent" }}
    >
      <span aria-hidden className={`absolute inset-x-0 top-0 h-1.5 ${accent}`} />
      <span className="line-clamp-3 pt-1 text-[16px] font-semibold leading-tight">{product.name}</span>
      {matchedVariant && <span className="mt-1 truncate text-[14px] text-tx-sec">{matchedVariant}</span>}
      <span className="mt-auto flex items-end justify-between gap-2 pt-1">
        <span className="text-[22px] font-bold leading-none">
          {from != null && <span className="text-[13px] font-normal text-tx-sec">Desde </span>}
          {bill(from ?? price)}
        </span>
        {isDisabled ? (
          <span className="text-[13px] font-semibold text-tx-sec">Agotado</span>
        ) : quantity > 0 && (
          <span aria-label={`${quantity} en el ticket`} className="flex h-[28px] min-w-[28px] items-center justify-center rounded-full bg-tx-pri px-2 text-[14px] font-bold text-surf-0">
            {quantity}
          </span>
        )}
      </span>
    </button>
  );
}

export function ProductSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
      {Array.from({ length: 12 }).map((_, index) => (
        <div key={index} className="h-[132px] rounded-lg border-2 border-bd bg-surf-1 animate-pulse" />
      ))}
    </div>
  );
}

export function EmptyState({ query }: { query: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
      <Search size={34} className="text-tx-sec" aria-hidden />
      <p className="text-[16px] font-semibold text-tx-sec">
        {query.trim() ? `No hay productos con “${query.trim()}”` : "Esta categoría no tiene productos"}
      </p>
    </div>
  );
}

