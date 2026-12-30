// Nombre del puesto en español. Antes varias pantallas mostraban "CASHIER".
const ROLES: Record<string, string> = {
  OWNER: "Propietario",
  SUPER_ADMIN: "Administrador",
  ADMIN: "Administrador",
  MANAGER: "Gerente",
  CASHIER: "Cajero",
  WAITER: "Mesero",
  KITCHEN: "Cocina",
  COOK: "Cocinero",
  DELIVERY: "Repartidor",
};
export const roleLabel = (role?: string | null) => ROLES[String(role ?? "")] ?? String(role ?? "");
