"use client";
import { useState } from "react";
import * as Retail from "@/lib/retail";
import * as Outbox from "@/lib/outbox";
import { loadOps } from "@/lib/product-queue";
import { setDevice } from "@/lib/device";
import { buildTest, getPrinterConfig, isNativePrinter, isPrinterIp, setPrinterIp } from "@/lib/printer";
import { APP_VERSION } from "@/lib/version";
import { isAdmin, usePerm, useData } from "./context";
import LogoPicker from "@/components/LogoPicker";
import { OtaStatus } from "./access";
import { Icon } from "./icons";
import { kickDrawer, sendToPrinter } from "./print";
import { PICKER_VARS, Btn, Card, Confirm, Fld, Note, ScreenHead, Segmented, SetRow, Toggle, inputCls, useAction } from "./ui";

const TABS = [["printer", "Impresora y cajón", "printer"], ["store", "Tienda y ticket", "receipt"], ["rules", "Cobro y seguridad", "shield"], ["device", "Este equipo", "tablet"]];

export function SettingsScreen() {
  const [tab, setTab] = useState("printer");
  const Panel = { printer: PrinterPanel, store: StorePanel, rules: RulesPanel, device: DevicePanel }[tab];
  return (
    <div className="flex flex-col pos:h-full pos:min-h-0">
      <ScreenHead title="Configuración" />
      <div className="flex flex-col pos:grid pos:grid-cols-[208px_minmax(0,1fr)] xl:grid-cols-[250px_minmax(0,820px)] gap-3 pos:min-h-0 pos:flex-1 pos:grid-rows-[minmax(0,1fr)]">
        <div role="radiogroup" aria-label="Sección" className="flex pos:flex-col gap-1.5 overflow-x-auto shrink-0 -m-0.5 p-0.5 [scrollbar-width:none]">
          {TABS.map(([k, t, icon]) => (
            <button key={k} type="button" role="radio" aria-checked={tab === k} onClick={() => setTab(k)}
              className={"min-h-[52px] px-3 rounded-xl flex items-center gap-2.5 text-[14px] text-left whitespace-nowrap transition duration-100 active:scale-[.98] outline-none focus-visible:ring-2 focus-visible:ring-brand-500 " + (tab === k ? "bg-card text-brand-700 font-semibold shadow-card ring-1 ring-line" : "text-ink-700 font-medium hover:bg-card")}><Icon n={icon} s={20} cls="shrink-0" />{t}</button>))}
        </div>
        <Card className="p-4 pos:p-5 pos:overflow-y-auto min-h-0 w-full"><Panel key={tab} /></Card>
      </div>
    </div>
  );
}

function PrinterPanel() {
  const { device, setDeviceState } = useData();
  const { authorize } = usePerm();
  const [cfg] = useState(getPrinterConfig);
  const [ip, setIp] = useState(cfg.ip);
  const [port, setPort] = useState(String(cfg.port));
  const [result, setResult] = useState(null);
  const { busy, run } = useAction();
  const set = (c) => setDeviceState(setDevice(c));
  const badIp = ip.trim() !== "" && !isPrinterIp(ip);
  const badPort = !(Number(port) >= 1 && Number(port) <= 65535);
  const save = () => { setPrinterIp(ip, Number(port)); setResult({ ok: true, msg: ip.trim() ? "Impresora guardada." : "Se quitó la impresora." }); };
  return (
    <div className="space-y-3">
      {!isNativePrinter() && <Note>En el navegador se imprime con la ventana de impresión del sistema. La impresora de red y el cajón funcionan desde la app instalada.</Note>}
      <div className="grid sm:grid-cols-[1fr_120px] gap-3">
        <Fld label="Dirección IP de la impresora" hint={badIp ? "" : "La imprime la propia impresora al encenderla con el botón de avance oprimido"}><input value={ip} onChange={(e) => setIp(e.target.value.replace(/[^\d.]/g, ""))} inputMode="decimal" placeholder="192.168.1.50" aria-invalid={badIp} className={inputCls + " tnum"} /></Fld>
        <Fld label="Puerto"><input value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, "").slice(0, 5))} inputMode="numeric" className={inputCls + " tnum"} /></Fld>
      </div>
      {badIp && <Note type="error">Esa dirección no es válida. Lleva cuatro números, como 192.168.1.50.</Note>}
      <div className="flex flex-wrap gap-2">
        <Btn tone="primary" disabled={badIp || badPort} onClick={save}>Guardar</Btn>
        <Btn icon="printer" busy={busy} disabled={badIp || badPort || (isNativePrinter() && !ip.trim())} onClick={() => run(async () => { setPrinterIp(ip, Number(port)); setResult(null); setResult(isNativePrinter() ? await sendToPrinter(buildTest()) : { ok: false, msg: "La prueba solo funciona desde la app instalada." }); })}>Imprimir prueba</Btn>
        {device.drawer && <Btn icon="wallet" onClick={() => authorize("open_cash_drawer", () => run(async () => { const e = await kickDrawer(); setResult({ ok: !e, msg: e || "Se mandó abrir el cajón." }); }))}>Probar cajón</Btn>}
      </div>
      {result && <Note type={result.ok ? "ok" : "error"}>{result.msg}</Note>}
      <div className="pt-2">
        <SetRow label="Ancho del papel"><Segmented label="Ancho del papel" value={device.paper} set={(paper) => set({ paper })} options={[[80, "80 mm"], [58, "58 mm"]]} /></SetRow>
        <SetRow label="Imprimir al cobrar" sub="El ticket sale solo al terminar cada venta"><Toggle label="Imprimir al cobrar" on={device.autoPrint} set={(autoPrint) => set({ autoPrint })} /></SetRow>
        <SetRow label="Copias por venta"><Segmented label="Copias por venta" value={device.copies} set={(copies) => set({ copies })} options={[[1, "1"], [2, "2"]]} /></SetRow>
        <SetRow label="Cajón de dinero" sub="Conectado a la impresora. Se abre al cobrar en efectivo"><Toggle label="Cajón de dinero" on={device.drawer} set={(drawer) => set({ drawer })} /></SetRow>
      </div>
    </div>
  );
}

/** Guarda en el servidor y vuelve a leer: lo que se ve es lo que quedó. */
function useSave() {
  const { refreshCatalog, notify } = useData();
  const a = useAction();
  return { ...a, save: (input) => a.run(async () => { await Retail.saveStoreConfig(input); await refreshCatalog(); notify("Configuración guardada"); }) };
}
const OnlyAdmin = () => <Note>Esto lo configura el dueño o un administrador. Entra con su PIN para cambiarlo.</Note>;

const STORE_FIELDS = [["businessName", "Nombre del negocio"], ["phone", "Teléfono"], ["rfc", "RFC"], ["address", "Dirección"], ["footer", "Mensaje al final del ticket"]];
function StorePanel() {
  const { session, storeInfo, online, refreshCatalog, notify } = useData();
  const [v, setV] = useState(() => Object.fromEntries(STORE_FIELDS.map(([k]) => [k, storeInfo?.[k] || ""])));
  const { busy, error, save } = useSave();
  if (!isAdmin(session)) return <OnlyAdmin />;
  return (
    <div className="space-y-3">
      <div style={PICKER_VARS}>
        <h2 className="text-[15px] font-semibold text-ink-900">Logo de la tienda</h2>
        <p className="text-[13px] text-ink-500 mb-2">Se ve en la caja y en la pantalla del PIN, en todos tus equipos.</p>
        <LogoPicker auth="caja" value={storeInfo?.logoUrl || null} disabled={!online || busy} onChange={async (logoUrl) => { await Retail.saveStoreConfig({ logoUrl }); await refreshCatalog(); notify(logoUrl ? "Logo guardado" : "Se quitó el logo"); }} />
      </div>
      <h2 className="text-[15px] font-semibold text-ink-900 pt-3 border-t border-line">Datos del ticket</h2>
      <p className="!mt-0.5 text-[13px] text-ink-500">Es lo que sale impreso en tickets, cotizaciones y cortes.</p>
      <div className="grid sm:grid-cols-2 gap-3">{STORE_FIELDS.map(([k, label], i) => <Fld key={k} label={label} className={i > 2 ? "sm:col-span-2" : ""}><input value={v[k]} onChange={(e) => setV({ ...v, [k]: k === "rfc" ? e.target.value.toUpperCase() : e.target.value })} maxLength={k === "rfc" ? 13 : 200} className={inputCls} /></Fld>)}</div>
      {error && <Note type="error">{error}</Note>}
      <Btn tone="primary" busy={busy} disabled={!online || !v.businessName.trim()} onClick={() => save({ store: v })}>Guardar</Btn>
    </div>
  );
}

function RulesPanel() {
  const { session, settings, online } = useData();
  const { busy, error, save } = useSave();
  if (!isAdmin(session)) return <OnlyAdmin />;
  const off = busy || !online;
  const flag = (k, label, sub) => <SetRow key={k} label={label} sub={sub}><Toggle label={label} on={settings[k]} disabled={off} set={(x) => save({ settings: { [k]: x } })} /></SetRow>;
  const pick = (k, label, sub, options) => <SetRow label={label} sub={sub}><select aria-label={label} value={settings[k]} disabled={off} onChange={(e) => save({ settings: { [k]: Number(e.target.value) } })} className={inputCls + " !w-40"}>{options.map(([x, t]) => <option key={x} value={x}>{t}</option>)}</select></SetRow>;
  return (
    <div>
      {!online && <Note type="warn" className="mb-2">Sin conexión no se pueden cambiar estas reglas.</Note>}
      {error && <Note type="error" className="mb-2">{error}</Note>}
      {flag("requireShift", "Pedir caja abierta para cobrar", "Así toda venta entra a un corte")}
      {flag("blindClose", "Corte ciego para cajeros", "Cuentan el efectivo sin ver cuánto debería haber")}
      {pick("autoLockMinutes", "Bloquear sola la caja", "Pide el PIN después de no usarla", [[0, "Nunca"], [2, "2 minutos"], [5, "5 minutos"], [10, "10 minutos"], [30, "30 minutos"]])}
      {pick("ivaRate", "IVA incluido en tus precios", "Solo se desglosa en el ticket; no cambia el total", [[16, "16%"], [8, "8% (frontera)"], [0, "Sin IVA"]])}
      {flag("acceptQr", "Aceptar código QR", "CoDi, Mercado Pago")}
      {flag("acceptMsi", "Aceptar meses sin intereses", "Se cobran en tu terminal bancaria")}
      {flag("acceptCredit", "Vender a crédito", "Solo a clientes registrados y hasta su límite")}
    </div>
  );
}

function DevicePanel() {
  const { device, setDeviceState, ota, checkOta, lock, unlinkDevice, session } = useData();
  const [ask, setAsk] = useState(false);
  const name = Retail.getLinkedName();
  const total = Outbox.loadOutbox().length + loadOps().length;
  const busy = ["checking", "downloading"].includes(ota?.status);
  return (
    <div>
      <SetRow label="Tema"><Segmented label="Tema" value={device.theme} set={(theme) => setDeviceState(setDevice({ theme }))} options={[["light", "Claro"], ["dark", "Oscuro"]]} /></SetRow>
      <SetRow label="Bloquear ahora" sub="Tus ventas en curso se conservan"><Btn icon="lock" onClick={lock}>Bloquear</Btn></SetRow>
      <SetRow label={`Versión ${APP_VERSION}`} sub={<OtaStatus ota={ota} />}>{ota?.status !== "unsupported" && <Btn icon="refresh" busy={busy} onClick={checkOta}>Buscar actualización</Btn>}</SetRow>
      <SetRow label="Caja ligada a" sub={[name.restaurant, name.location].filter(Boolean).join(" · ")}>{isAdmin(session) && <Btn className="!text-red-700" onClick={() => setAsk(true)}>Desligar</Btn>}</SetRow>
      {ask && (total
        ? <Confirm title="Falta sincronizar" action="Entendido" tone="primary" onOk={() => setAsk(false)} onClose={() => setAsk(false)}>Quedan {total} venta(s) o producto(s) guardados solo en esta caja. Sincronízalos o resuélvelos antes de desligarla.</Confirm>
        : <Confirm title="¿Desligar esta caja?" action="Desligar" onOk={unlinkDevice} onClose={() => setAsk(false)}>Para volver a usarla hará falta el correo y la contraseña del dueño.</Confirm>)}
    </div>
  );
}
