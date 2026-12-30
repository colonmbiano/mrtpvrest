import React from "react";
import { categoryTone, itemsLabel } from "@/lib/catalog-helpers";
import { type CatalogDensity } from "@/store/catalogPrefsStore";

export type CategoryLite = {
  id: string;
  name: string;
  isActive?: boolean;
};

export function CategoryGrid({
  categories,
  counts,
  favoritesCount,
  density,
  onSelect,
}: {
  categories: CategoryLite[];
  counts: Record<string, number>;
  favoritesCount: number;
  density: CatalogDensity;
  onSelect: (id: string) => void;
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
        {favoritesCount > 0 && (
          <button
            type="button"
            onClick={() => onSelect("favorites")}
            className="relative flex h-full flex-col justify-between overflow-hidden rounded-lg border border-bd-strong bg-surf-1 p-3 text-left text-tx-pri active:bg-surf-2 focus:outline-none focus:ring-2 focus:ring-iris-500"
            style={{ touchAction: "manipulation", WebkitTapHighlightColor: "transparent" }}
          >
            <span aria-hidden className="absolute inset-x-0 top-0 h-1.5 bg-amber-400" />
            <span className="line-clamp-2 pt-1 text-[17px] font-semibold leading-tight">
              Favoritos
            </span>
            <span className="text-[14px] text-tx-sec">
              {itemsLabel(favoritesCount)}
            </span>
          </button>
        )}
        {categories.map((category) => {
          const tone = categoryTone(category.name);
          const accent = {
            food: "bg-orange-500",
            wings: "bg-red-500",
            snack: "bg-amber-400",
            drink: "bg-blue-500",
            neutral: "bg-iris-500",
          }[tone];
          return (
            <button
              key={category.id}
              type="button"
              onClick={() => onSelect(category.id)}
              className={`relative flex h-full flex-col justify-between overflow-hidden rounded-lg border p-3 text-left border-bd-strong bg-surf-1 text-tx-pri active:bg-surf-hover focus:outline-none focus:ring-2 focus:ring-iris-500`}
              style={{ touchAction: "manipulation", WebkitTapHighlightColor: "transparent" }}
            >
              <span aria-hidden className={`absolute inset-x-0 top-0 h-1.5 ${accent}`} />
              <span className="line-clamp-2 pt-1 text-[17px] font-semibold leading-tight">
                {category.name}
              </span>
              <span className="text-[14px] text-tx-sec">
                {itemsLabel(counts[category.id] ?? counts[category.name] ?? 0)}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function CategoryButton({ label, count, active, onClick }: {
  label: string;
  count: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`flex h-[56px] min-w-[112px] max-w-[180px] shrink-0 flex-col justify-center rounded-md border px-3 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand)] ${
        active ? "border-tx-pri bg-tx-pri text-surf-0" : "border-bd-strong bg-surf-2 text-tx-pri active:bg-surf-hover"
      }`}
    >
      <span className="block w-full truncate text-[15px] font-semibold leading-tight">{label}</span>
      <span className={`block text-[13px] ${active ? "" : "text-tx-sec"}`}>{itemsLabel(count)}</span>
    </button>
  );
}
