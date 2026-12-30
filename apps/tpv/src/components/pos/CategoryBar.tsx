import React from "react";
import { ChevronLeft } from "lucide-react";
import { CategoryButton } from "./CategoryGrid";
import type { CategoryLite } from "./CategoryGrid";

export function CategoryBar({
  categories,
  counts,
  favoritesCount,
  activeId,
  onSelect,
}: {
  categories: CategoryLite[];
  counts: Record<string, number>;
  favoritesCount: number;
  activeId: string;
  onSelect: (id: string) => void;
}) {
  return (
    <nav className="shrink-0 border-b border-bd bg-surf-1 px-3 py-2">
      <div className="flex h-[58px] gap-2 overflow-x-auto scrollbar-hide">
        <CategoryButton
          label="Todos"
          count={Object.values(counts).reduce((sum, count) => sum + count, 0)}
          active={activeId === "all"}
          onClick={() => onSelect("all")}
        />
        {favoritesCount > 0 && (
          <CategoryButton
            label="Favoritos"
            count={favoritesCount}
            active={activeId === "favorites"}
            onClick={() => onSelect("favorites")}
          />
        )}
        {categories.map((category) => (
          <CategoryButton
            key={category.id}
            label={category.name}
            count={counts[category.id] ?? counts[category.name] ?? 0}
            active={activeId === category.id}
            onClick={() => onSelect(category.id)}
          />
        ))}
      </div>
    </nav>
  );
}

export function DrilldownHeader({
  title,
  onBack,
}: {
  title: string;
  onBack: () => void;
}) {
  return (
    <nav className="shrink-0 border-b border-bd bg-surf-1 px-3 py-2">
      <div className="flex h-[48px] items-center gap-3">
        <button
          type="button"
          onClick={onBack}
          className="flex h-[48px] items-center gap-1.5 rounded-md border border-bd-strong bg-surf-2 px-3 text-tx-pri active:bg-surf-hover"
        >
          <ChevronLeft size={20} strokeWidth={3} />
          <span className="text-[15px] font-semibold">Categorías</span>
        </button>
        <span className="min-w-0 flex-1 truncate text-[18px] font-bold text-tx-pri">
          {title}
        </span>
      </div>
    </nav>
  );
}

