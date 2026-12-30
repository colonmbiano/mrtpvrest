"use client";
import { useAuthStore } from "@/store/authStore";
import { roleLabel } from "@/lib/roles";

interface UserBadgeProps {
  /** Si `true`, muestra avatar + nombre + rol. Si `false`, solo avatar. */
  expanded?: boolean;
  className?: string;
}

/**
 * Pill compacta con el empleado activo. Pensada para layouts globales
 * (Panel Operación, Configuración, etc.) donde el cajero debe poder
 * confirmar siempre quién está logueado sin volver a la pantalla de orden.
 *
 * No interactúa: solo muestra. El logout/cambio se sigue haciendo desde
 * los menús específicos (avatar de /pos/menu, dropdown del admin layout).
 */
export default function UserBadge({ expanded = true, className = "" }: UserBadgeProps) {
  const employee = useAuthStore((s) => s.employee);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  if (!isAuthenticated || !employee) return null;

  const initial = employee.name?.charAt(0).toUpperCase() || "—";

  return (
    <div
      className={`inline-flex items-center gap-2 rounded-full border border-bd bg-surf-1 px-2 py-1.5 ${className}`}
    >
      <div
        className="flex h-[32px] w-[32px] shrink-0 items-center justify-center rounded-full bg-surf-3 text-[14px] font-bold text-tx-pri"
        aria-hidden
      >
        {initial}
      </div>
      {expanded && (
        <div className="flex flex-col leading-tight pr-2 min-w-0">
          <span className="max-w-[160px] truncate text-[14px] font-semibold text-tx-pri">
            {employee.name}
          </span>
          <span className="text-[12px] text-tx-sec">
            {roleLabel(employee.role)}
          </span>
        </div>
      )}
    </div>
  );
}
