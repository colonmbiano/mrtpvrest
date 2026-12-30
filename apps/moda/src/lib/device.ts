// Ajustes de ESTE dispositivo: la impresora y el cajón están conectados a una
// caja en particular, así que no viajan al servidor.

const KEY = "moda-device-settings";

export interface DeviceSettings {
  /** Imprimir el recibo solo, al completar la venta. */
  autoPrint: boolean;
  copies: 1 | 2;
  paper: 80 | 58;
  /** Hay un cajón de dinero conectado a la impresora. */
  drawer: boolean;
  theme: "light" | "dark";
}

const DEFAULTS: DeviceSettings = { autoPrint: false, copies: 1, paper: 80, drawer: false, theme: "light" };

export function getDevice(): DeviceSettings {
  if (typeof window === "undefined") return DEFAULTS;
  try {
    return { ...DEFAULTS, ...JSON.parse(window.localStorage.getItem(KEY) || "{}") };
  } catch {
    return DEFAULTS;
  }
}

export function setDevice(change: Partial<DeviceSettings>): DeviceSettings {
  const next = { ...getDevice(), ...change };
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next));
  } catch { /* cuota llena */ }
  return next;
}
