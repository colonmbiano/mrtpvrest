"use client";
import { createContext, useContext, useState } from "react";
import * as Retail from "@/lib/retail";
import { DEFAULT_GIRO } from "@/lib/giro";
import { Icon } from "./icons";
import { Btn, Modal, Note, inputCls, useAction } from "./ui";

/** Datos y acciones de la caja: catálogo, sesión, conexión, turno y avisos. */
export const DataCtx = createContext(null);
const EMPTY = { products: [], pending: [], priceLists: [], online: false, session: null, giro: DEFAULT_GIRO, settings: Retail.DEFAULT_SETTINGS, alias: {}, offlineProducts: false, outbox: { pending: 0, rejected: 0, products: 0, review: 0 } };
export const useData = () => useContext(DataCtx) || EMPTY;
export const useProducts = () => useData().products;
export const useGiro = () => useData().giro || DEFAULT_GIRO;

// Roles con acceso total. La regla REAL vive en el servidor; aquí solo decide si
// se pide el PIN de un supervisor antes de intentar.
const ADMIN_ROLES = ["OWNER", "ADMIN", "MANAGER", "SUPER_ADMIN"];
const ROLE_ES = { OWNER: "Dueño", ADMIN: "Administrador", MANAGER: "Encargado", CASHIER: "Cajero", WAITER: "Vendedor", SUPER_ADMIN: "Super Admin" };
export const roleEs = (r) => ROLE_ES[(r || "").toUpperCase()] || r || "";
export const isAdmin = (session) => ADMIN_ROLES.includes((session?.role || "").toUpperCase());

const PERM_LABEL = {
  apply_discount: "Aplicar un descuento",
  cancel_items: "Devolver o corregir una venta",
  open_cash_drawer: "Abrir el cajón sin venta",
};

/** can(perm) · authorize(perm, fn): corre fn() si el cajero tiene el permiso; si
 *  no, pide PIN de supervisor y corre fn(token). La autorización vale para ESA
 *  acción: antes, un PIN abría descuentos para todo el turno. */
export const PermCtx = createContext(null);
export const usePerm = () => useContext(PermCtx);

export function PermProvider({ children }) {
  const { session } = useData();
  const [ask, setAsk] = useState(null);
  const can = (perm) => isAdmin(session) || (Array.isArray(session?.permissions) && session.permissions.includes(perm));
  const authorize = (perm, fn) => (can(perm) ? fn() : setAsk({ perm, fn }));
  return (
    <PermCtx.Provider value={{ can, authorize }}>
      {children}
      {ask && <SupervisorModal perm={ask.perm} onClose={() => setAsk(null)} onOk={(token) => { setAsk(null); ask.fn(token); }} />}
    </PermCtx.Provider>
  );
}

function SupervisorModal({ perm, onClose, onOk }) {
  const { notify } = useData();
  const [pin, setPin] = useState("");
  const { busy, error, setError, run } = useAction();
  const submit = () => {
    if (pin.length < 4) { setError("Ingresa el PIN de 4 dígitos."); return; }
    run(async () => {
      try {
        const r = await Retail.verifyPermission(pin, perm);
        notify(`Autorizó ${r.supervisor?.name || "un supervisor"}`);
        onOk(r.token);
      } catch (e) {
        setPin("");
        throw new Error(e?.status === 0 ? "Sin internet no se puede validar el PIN del supervisor. Inténtalo cuando vuelva la conexión."
          : e?.status === 401 ? "PIN incorrecto."
          : e?.status === 403 ? "Esa persona no tiene este permiso." : e?.message);
      }
    });
  };
  return (
    <Modal title="Autorización de supervisor" onClose={onClose} footer={<>
      <Btn className="flex-1" onClick={onClose}>Cancelar</Btn>
      <Btn tone="primary" icon="check" className="flex-1" busy={busy} onClick={submit}>Autorizar</Btn>
    </>}>
      <div className="text-center">
        <Icon n="lock" s={26} cls="mx-auto text-amber-700" />
        <div className="text-[15px] font-semibold text-ink-900 mt-2">{PERM_LABEL[perm] || perm}</div>
        <p className="text-[13px] text-ink-500 mt-1">Un encargado autoriza con su PIN. Vale solo para esta vez.</p>
        <input value={pin} type="password" inputMode="numeric" autoComplete="off" data-autofocus aria-label="PIN del supervisor" placeholder="••••"
          onChange={(e) => { setPin(e.target.value.replace(/\D/g, "").slice(0, 4)); setError(""); }}
          onKeyDown={(e) => { if (e.key === "Enter") submit(); }}
          className={inputCls + " mt-4 !w-44 mx-auto block text-center tnum !text-2xl tracking-[0.5em]"} />
        {error && <Note type="error" className="mt-3">{error}</Note>}
      </div>
    </Modal>
  );
}
