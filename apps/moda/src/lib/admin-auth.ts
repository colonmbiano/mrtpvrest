// Sesión del ADMIN (dueño) — namespace propio en localStorage para NO chocar con
// la sesión de caja (PIN) que vive en el token-vault. El dueño entra con
// email/contraseña en /admin; los cajeros siguen en / con PIN.

export const ADMIN_KEYS = {
  token: "moda-admin-token",
  refresh: "moda-admin-refresh",
  user: "moda-admin-user",
  restaurantId: "moda-admin-restaurantId",
  locationId: "moda-admin-locationId",
  locationName: "moda-admin-locationName",
  restaurantName: "moda-admin-restaurantName",
} as const;

export interface AdminUser {
  id: string;
  name?: string;
  email?: string;
  role?: string;
  restaurantId?: string | null;
}

export function getAdminUser(): AdminUser | null {
  if (typeof window === "undefined") return null;
  try {
    const u = localStorage.getItem(ADMIN_KEYS.user);
    return u ? (JSON.parse(u) as AdminUser) : null;
  } catch {
    return null;
  }
}

// Único punto de acceso al JWT del dueño (igual que token-vault para la caja):
// nadie más lee ni escribe ADMIN_KEYS.token directo. En web sigue respaldado en
// localStorage; cuando haya APK release se cambia aquí por almacenamiento seguro.
let memoryAdminToken: string | null = null;

export function getAdminToken(): string | null {
  if (typeof window === "undefined") return null;
  if (!memoryAdminToken) memoryAdminToken = localStorage.getItem(ADMIN_KEYS.token);
  return memoryAdminToken;
}

export function setAdminToken(token: string | null): void {
  memoryAdminToken = token;
  if (typeof window === "undefined") return;
  if (token) localStorage.setItem(ADMIN_KEYS.token, token);
  else localStorage.removeItem(ADMIN_KEYS.token);
}

export function getAdminRefreshToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(ADMIN_KEYS.refresh);
}

export function setAdminRefreshToken(token: string | null): void {
  if (typeof window === "undefined") return;
  if (token) localStorage.setItem(ADMIN_KEYS.refresh, token);
  else localStorage.removeItem(ADMIN_KEYS.refresh);
}

export function clearAdminSession(): void {
  memoryAdminToken = null;
  if (typeof window === "undefined") return;
  Object.values(ADMIN_KEYS).forEach((k) => localStorage.removeItem(k));
}

export function isAdminAuthed(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean(getAdminToken() && localStorage.getItem(ADMIN_KEYS.restaurantId));
}

export function getAdminLocationName(): string {
  if (typeof window === "undefined") return "";
  return localStorage.getItem(ADMIN_KEYS.locationName) || "";
}

export function adminLogout(): void {
  if (typeof window === "undefined") return;
  clearAdminSession();
  window.location.href = "/admin/login";
}
