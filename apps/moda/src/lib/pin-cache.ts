// Desbloqueo sin conexión. La caja se bloquea sola por inactividad y el PIN lo
// valida el servidor; sin internet, el cajero en turno quedaría afuera de su
// propia caja. Se guarda una huella (PBKDF2 con sal) del último PIN que el
// servidor aceptó, que solo sirve para REABRIR esa misma sesión.

import { getPinCheck, setPinCheck } from "./token-vault";

const ITERATIONS = 210_000;
const MAX_FAILS = 5;
const WAIT_MS = 60_000;

interface Row { employeeId: string; salt: string; hash: string; fails: number; until: number }

const hex = (b: ArrayBuffer | Uint8Array) =>
  Array.from(b instanceof Uint8Array ? b : new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");

async function derive(pin: string, salt: string): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const enc = new TextEncoder();
  const base = await subtle.importKey("raw", enc.encode(pin), "PBKDF2", false, ["deriveBits"]);
  return hex(await subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: ITERATIONS }, base, 256));
}

const read = (): Row | null => {
  try { return JSON.parse(getPinCheck() || "null"); } catch { return null; }
};
const write = (r: Row) => setPinCheck(JSON.stringify(r));

export async function rememberPin(employeeId: string, pin: string): Promise<void> {
  const salt = hex(globalThis.crypto.getRandomValues(new Uint8Array(16)));
  const hash = await derive(pin, salt);
  if (hash) write({ employeeId, salt, hash, fails: 0, until: 0 });
}

export type PinCheck = "ok" | "bad" | "wait" | "unavailable";

export async function checkPin(employeeId: string, pin: string): Promise<PinCheck> {
  const row = read();
  if (!row || row.employeeId !== employeeId) return "unavailable";
  if (Date.now() < row.until) return "wait";
  const ok = (await derive(pin, row.salt)) === row.hash;
  const fails = ok ? 0 : row.fails + 1;
  write({ ...row, fails: fails >= MAX_FAILS ? 0 : fails, until: fails >= MAX_FAILS ? Date.now() + WAIT_MS : 0 });
  return ok ? "ok" : "bad";
}

export const forgetPin = () => setPinCheck(null);
