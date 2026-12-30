import {
  Armchair, BarChart3, BookOpen, CreditCard, MonitorPlay, Palette, Printer, ReceiptText, Scissors, TrendingUp, Users,
} from "lucide-react";

/** Secciones de Ajustes: las usan el menú lateral y la portada, para que no
 *  vuelvan a tener listas distintas. */
export const ADMIN_SECTIONS = [
  { href: "/admin/reportes", short: "Reportes", label: "Reportes", desc: "Ventas y productos más vendidos", icon: BarChart3 },
  { href: "/admin/cortes", short: "Cortes", label: "Cortes de caja", desc: "Turnos y repartidores", icon: Scissors },
  // Módulo FINANCE: solo si el plan lo incluye y el negocio lo tiene activo.
  { href: "/centro", short: "Finanzas", label: "Finanzas", desc: "Costos, márgenes y mermas", icon: TrendingUp, finance: true },
  { href: "/admin/menu", short: "Menú", label: "Menú", desc: "Productos, categorías y precios", icon: BookOpen },
  { href: "/admin/mesas", short: "Mesas", label: "Mesas y zonas", desc: "Capacidad y estado", icon: Armchair },
  { href: "/admin/usuarios", short: "Personal", label: "Personal y seguridad", desc: "Empleados, PIN y permisos", icon: Users },
  { href: "/admin/pagos", short: "Pagos", label: "Pagos", desc: "Formas de pago y propinas", icon: CreditCard },
  { href: "/admin/impresoras", short: "Impresión", label: "Impresoras", desc: "Equipos y qué imprime cada uno", icon: Printer },
  { href: "/admin/tickets", short: "Tickets", label: "Tickets", desc: "Formato del recibo y la comanda", icon: ReceiptText },
  { href: "/admin/pantalla", short: "Cliente", label: "Pantalla del cliente", desc: "Segunda pantalla y publicidad", icon: MonitorPlay },
  { href: "/admin/apariencia", short: "Aspecto", label: "Apariencia", desc: "Letra, colores y modo claro", icon: Palette },
] as { href: string; short: string; label: string; desc: string; icon: React.ElementType; finance?: boolean }[];
