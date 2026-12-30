"use client";
import { bill, money } from "@/lib/format";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Trash2, Camera, Loader2, AlertTriangle, Sparkles, FileWarning, History, RefreshCw, HandCoins, ChevronLeft, Users, Vault, Banknote, CreditCard } from "lucide-react";
import ManagerOverrideModal from "@/components/ManagerOverrideModal";
import api from "@/lib/api";
import { toast } from "sonner";
import { roleLabel } from "@/lib/roles";
import BaseModal from "@/components/ui/BaseModal";
import { TouchButton } from "@/components/ui/TouchButton";

// Normaliza un string para fuzzy match: lowercase, sin acentos, sin caracteres
// no alfanuméricos. "Pan Brioche" → "pan brioche", "Habañero" → "habanero".
function normalize(s: string): string {
  return (s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Match básico: busca el Ingredient cuyo nombre normalizado contiene
// el nombre escaneado normalizado, o viceversa. Si hay múltiples,
// devuelve el de mayor coincidencia por longitud relativa.
function findBestIngredient(
  scannedName: string,
  ingredients: Array<{ id: string; name: string }>,
): { id: string; name: string } | null {
  const norm = normalize(scannedName);
  if (!norm) return null;
  let best: { id: string; name: string; score: number } | null = null;
  for (const ing of ingredients) {
    const ingNorm = normalize(ing.name);
    if (!ingNorm) continue;
    let score = 0;
    if (ingNorm === norm) score = 100;
    else if (ingNorm.includes(norm) || norm.includes(ingNorm)) {
      // Coincidencia parcial — premia coincidencias largas relativas a la
      // longitud del candidato (evita que "pan" matchee "pantalón" si
      // existiera y prefiere "pan brioche" como match más específico).
      const overlap = Math.min(norm.length, ingNorm.length);
      const maxLen = Math.max(norm.length, ingNorm.length);
      score = Math.round((overlap / maxLen) * 80);
    }
    if (score > 0 && (!best || score > best.score)) {
      best = { id: ing.id, name: ing.name, score };
    }
  }
  // Umbral mínimo: por debajo de 40% de coincidencia preferimos NO sugerir
  // (mejor que el cajero elija que un mal match silencioso).
  return best && best.score >= 40 ? { id: best.id, name: best.name } : null;
}

// PurchasesExpensesModal · captura desde el TPV de gastos operativos y
// compras de inventario. 2 tabs:
//   · "Gasto"  → /api/expenses     (luz, agua, sueldos, propinas pagadas)
//   · "Compra" → /api/purchases    (compra de ingredientes, afecta stock)
//
// Pago en efectivo (CASH_DRAWER) requiere CashShift abierto — el backend
// valida y devuelve 409 NO_OPEN_SHIFT. El UI muestra el mensaje.

type Tab = "expense" | "purchase" | "salary" | "history";
type PaymentMethod = "CASH_DRAWER" | "CASH_VAULT" | "CORPORATE_CARD" | "TRANSFER";

interface PayrollEmployee {
  id: string;
  name: string;
  role: string;
  payType: string | null;
  dailyRate: number | null;
}

// Item del historial — unifica gasto y compra para mostrar en una lista.
interface HistoryItem {
  id: string;
  kind: "expense" | "purchase";
  occurredAt: string;
  amount: number;
  paymentMethod: PaymentMethod;
  title: string;       // concept (gasto) o "Compra: <supplier>" (compra)
  subtitle: string;    // categoría (gasto) o "N items" (compra)
  icon: string;        // emoji para diferenciar visualmente
  createdBy?: string | null;
}

const PAYMENT_LABELS: Record<PaymentMethod, string> = {
  CASH_DRAWER: "Efectivo de caja",
  CASH_VAULT: "Efectivo acumulado",
  CORPORATE_CARD: "Tarjeta corporativa",
  TRANSFER: "Transferencia",
};

// Etiqueta corta para el historial y los resúmenes, donde no cabe la larga.
const PAYMENT_SHORT: Record<PaymentMethod, string> = {
  CASH_DRAWER: "Efectivo",
  CASH_VAULT: "Acumulado",
  CORPORATE_CARD: "Tarjeta",
  TRANSFER: "Transfer",
};

const PAYMENT_TEXT_COLOR: Record<PaymentMethod, string> = {
  CASH_DRAWER: "text-warning",
  CASH_VAULT: "text-success",
  CORPORATE_CARD: "text-info",
  TRANSFER: "text-info",
};

// El método se elige en dos pasos: primero de qué tipo de dinero salió
// (billetes o banco) y después de qué bolsa exactamente. Cuatro botones en
// fila obligaban al cajero a leerlos todos; así son dos decisiones cortas.
type Channel = "CASH" | "DIGITAL";

const CHANNEL_OF: Record<PaymentMethod, Channel> = {
  CASH_DRAWER: "CASH",
  CASH_VAULT: "CASH",
  CORPORATE_CARD: "DIGITAL",
  TRANSFER: "DIGITAL",
};

const METHODS_BY_CHANNEL: Record<Channel, PaymentMethod[]> = {
  CASH: ["CASH_DRAWER", "CASH_VAULT"],
  DIGITAL: ["CORPORATE_CARD", "TRANSFER"],
};

// Al cambiar de canal caemos siempre en la opción más común de ese canal.
const DEFAULT_METHOD: Record<Channel, PaymentMethod> = {
  CASH: "CASH_DRAWER",
  DIGITAL: "TRANSFER",
};

interface ExpenseCategory {
  id: string;
  name: string;
  icon: string | null;
  color: string | null;
}

interface Supplier {
  id: string;
  name: string;
}

interface Ingredient {
  id: string;
  name: string;
  baseUnit: "GRAM" | "ML" | "PIECE";
  unit: string | null;
  category?: { name: string } | null;
}

interface PurchaseLine {
  ingredientId: string;
  ingredientName: string;
  baseUnit: string;
  qty: string;       // string para evitar problemas de decimal en input
  unitPrice: string;
  // Si la línea vino de un escaneo IA y no se pudo matchear contra un
  // Ingredient existente, guardamos el nombre original para que el
  // cajero sepa qué item del ticket era.
  scannedName?: string;
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
}

export default function PurchasesExpensesModal({ isOpen, onClose }: Props) {
  const [overrideAction, setOverrideAction] = useState<"expense" | "salary" | null>(null);
  const [tab, setTab] = useState<Tab>("expense");
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("CASH_DRAWER");

  // Estado de pago: PAID = se paga ahora (afecta caja); PENDING = cuenta por
  // pagar (queda como deuda, NO toca la caja hasta liquidarla en el admin).
  const [settlement, setSettlement] = useState<"PAID" | "PENDING">("PAID");
  const [dueDate, setDueDate] = useState("");            // YYYY-MM-DD
  const [expenseSupplierId, setExpenseSupplierId] = useState("");

  // GASTO
  const [categories, setCategories] = useState<ExpenseCategory[]>([]);
  const [categoryId, setCategoryId] = useState<string>("");
  const [concept, setConcept] = useState("");
  const [amount, setAmount] = useState("");

  // COMPRA
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [supplierId, setSupplierId] = useState<string>("");
  const [ingredients, setIngredients] = useState<Ingredient[]>([]);
  const [lines, setLines] = useState<PurchaseLine[]>([]);

  // SUELDOS
  const [employees, setEmployees] = useState<PayrollEmployee[]>([]);
  const [selectedEmp, setSelectedEmp] = useState<PayrollEmployee | null>(null);
  const [salaryDays, setSalaryDays] = useState("1");
  const [salaryAmount, setSalaryAmount] = useState("");   // sugerido (tarifa×días), editable
  const [salaryMethod, setSalaryMethod] = useState<PaymentMethod>("CASH_DRAWER");
  const [paidToday, setPaidToday] = useState<any[]>([]);
  // Reporte histórico por trabajador
  const [showReport, setShowReport] = useState(false);
  const [reportRange, setReportRange] = useState<"week" | "month">("week");
  const [report, setReport] = useState<any | null>(null);
  const [loadingReport, setLoadingReport] = useState(false);

  // BÓVEDA · saldos de las dos bolsas de dinero que ya salió de la caja.
  // null = todavía no cargó o el rol no puede verlo.
  const [vault, setVault] = useState<{ cash: number; digital: number } | null>(null);

  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [scanning, setScanning] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ── Historial del día ──
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // Cargar catálogos cuando abre
  useEffect(() => {
    if (!isOpen) return;
    api.get<ExpenseCategory[]>("/api/expenses/categories").then((r) => setCategories(r.data || [])).catch(() => setCategories([]));
    api.get<Supplier[]>("/api/purchases/lookup/suppliers").then((r) => setSuppliers(r.data || [])).catch(() => setSuppliers([]));
    api.get<Ingredient[]>("/api/purchases/lookup/ingredients").then((r) => setIngredients(r.data || [])).catch(() => setIngredients([]));
    api.get<PayrollEmployee[]>("/api/expenses/payroll-employees").then((r) => setEmployees(r.data || [])).catch(() => setEmployees([]));
    api.get<{ balanceCash: number; balanceDigital: number }>("/api/vault")
      .then((r) => setVault({ cash: Number(r.data?.balanceCash ?? 0), digital: Number(r.data?.balanceDigital ?? 0) }))
      .catch(() => setVault(null));
  }, [isOpen]);

  // Cargar los sueldos pagados hoy al entrar al tab "salary".
  useEffect(() => {
    if (!isOpen || tab !== "salary") return;
    loadPaidToday();
  }, [isOpen, tab]);

  // Cargar historial cuando entras al tab "history".
  useEffect(() => {
    if (!isOpen || tab !== "history") return;
    loadHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, tab]);

  async function loadHistory() {
    setLoadingHistory(true);
    try {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const fromIso = today.toISOString();

      const [expRes, purRes] = await Promise.all([
        api.get<any[]>(`/api/expenses?from=${encodeURIComponent(fromIso)}`).catch(() => ({ data: [] })),
        api.get<any[]>(`/api/purchases?from=${encodeURIComponent(fromIso)}`).catch(() => ({ data: [] })),
      ]);

      const expenses: HistoryItem[] = (expRes.data || []).map((e: any) => ({
        id: `e_${e.id}`,
        kind: "expense",
        occurredAt: e.occurredAt || e.createdAt,
        amount: Number(e.amount || 0),
        paymentMethod: e.paymentMethod,
        title: e.concept || "Gasto",
        subtitle: e.category?.name?.replace(/_/g, " ") || "OTROS",
        icon: e.category?.icon || "📝",
        createdBy: e.createdBy?.name || null,
      }));

      const purchases: HistoryItem[] = (purRes.data || []).map((p: any) => {
        const itemsCount = Array.isArray(p.items) ? p.items.length : 0;
        return {
          id: `p_${p.id}`,
          kind: "purchase",
          occurredAt: p.receivedAt || p.createdAt,
          amount: Number(p.totalAmount || 0),
          paymentMethod: p.paymentMethod,
          title: `Compra · ${p.supplier?.name || "Sin proveedor"}`,
          subtitle: `${itemsCount} item${itemsCount === 1 ? "" : "s"} · ${p.poNumber || ""}`,
          icon: "🛒",
          createdBy: p.createdBy?.name || null,
        };
      });

      const merged = [...expenses, ...purchases].sort(
        (a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime(),
      );
      setHistory(merged);
    } catch (err: any) {
      toast.error("Error al cargar historial: " + (err?.message || "fallo"));
    } finally {
      setLoadingHistory(false);
    }
  }

  // Reset al cerrar. Render-phase (ver CategoryModal): equivalente al
  // efecto pero sin set-state-in-effect.
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
  if (prevIsOpen !== isOpen) {
    setPrevIsOpen(isOpen);
    if (!isOpen) {
      setTab("expense");
      setPaymentMethod("CASH_DRAWER");
      setSettlement("PAID");
      setDueDate("");
      setExpenseSupplierId("");
      setCategoryId("");
      setConcept("");
      setAmount("");
      setSupplierId("");
      setLines([]);
      setNotes("");
      setSelectedEmp(null);
      setSalaryDays("1");
      setSalaryAmount("");
      setSalaryMethod("CASH_DRAWER");
    }
  }

  const purchaseTotal = useMemo(() => {
    return lines.reduce((s, l) => {
      const q = parseFloat(l.qty) || 0;
      const p = parseFloat(l.unitPrice) || 0;
      return s + q * p;
    }, 0);
  }, [lines]);

  function addLine() {
    setLines((prev) => [...prev, { ingredientId: "", ingredientName: "", baseUnit: "PIECE", qty: "", unitPrice: "" }]);
  }

  function updateLine(idx: number, patch: Partial<PurchaseLine>) {
    setLines((prev) => prev.map((l, i) => (i === idx ? { ...l, ...patch } : l)));
  }

  function removeLine(idx: number) {
    setLines((prev) => prev.filter((_, i) => i !== idx));
  }

  function pickIngredient(idx: number, ingredientId: string) {
    const ing = ingredients.find((i) => i.id === ingredientId);
    if (!ing) return;
    updateLine(idx, {
      ingredientId: ing.id,
      ingredientName: ing.name,
      baseUnit: ing.baseUnit,
      // Limpiar scannedName cuando el cajero elige manualmente — ya no
      // necesita el hint del nombre original del ticket.
      scannedName: undefined,
    });
  }

  // ── Foto/archivo del ticket → IA → pre-llena líneas ──
  // Reusa el endpoint /api/ai/scan-inventory que ya hace detección de
  // mime-type (foto, PDF, Excel, CSV). Devuelve un array de ingredientes
  // genéricos { name, totalCost, quantityFound } y aquí los mapeamos a
  // Ingredients existentes con fuzzy match básico.
  async function scanReceipt(file: File) {
    if (ingredients.length === 0) {
      toast.error("Aún cargando catálogo de ingredientes, espera un momento.");
      return;
    }
    setScanning(true);
    const toastId = toast.loading("Escaneando ticket con IA…");
    try {
      const fd = new FormData();
      // El endpoint usa upload.array('images', 10) — el field name es 'images'
      // aunque acepta también PDFs/Excel/CSV.
      fd.append("images", file);
      const res = await api.post<{ data: { ingredients: Array<{ name: string; totalCost: number; quantityFound: number }> }; source: string }>(
        "/api/ai/scan-inventory",
        fd,
        { headers: { "Content-Type": "multipart/form-data" } },
      );
      const scanned = res.data?.data?.ingredients || [];
      if (scanned.length === 0) {
        toast.warning("No se detectaron items en el ticket.", { id: toastId });
        return;
      }

      // Mapear cada item escaneado a un Ingredient existente (o dejarlo
      // sin match para que el cajero lo elija manualmente).
      let matched = 0;
      const newLines: PurchaseLine[] = scanned.map((s) => {
        const match = findBestIngredient(s.name, ingredients);
        const qty = Number(s.quantityFound || 1);
        // totalCost es el TOTAL de la línea; pasamos a precio unitario.
        const unitPrice = qty > 0 ? Number(s.totalCost || 0) / qty : Number(s.totalCost || 0);
        if (match) matched++;
        const matchedIng = match ? ingredients.find((i) => i.id === match.id) : null;
        return {
          ingredientId: match?.id || "",
          ingredientName: match?.name || s.name,
          baseUnit: matchedIng?.baseUnit || "PIECE",
          qty: String(qty || ""),
          unitPrice: String(unitPrice.toFixed(2)),
          scannedName: match ? undefined : s.name,
        };
      });

      // Reemplaza las líneas existentes (no agrega) — la idea es que el
      // cajero escanea UN ticket por vez y revisa.
      setLines(newLines);

      const unmatched = newLines.length - matched;
      if (unmatched === 0) {
        toast.success(`${matched} items reconocidos · revisa precios`, { id: toastId });
      } else {
        toast.warning(
          `${matched} matched · ${unmatched} requieren elegir ingrediente`,
          { id: toastId },
        );
      }
    } catch (err: any) {
      const msg = err?.response?.data?.error || err?.message || "fallo al escanear";
      toast.error("Error al escanear: " + msg, { id: toastId });
    } finally {
      setScanning(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  function triggerScan() {
    fileInputRef.current?.click();
  }

  function onScanFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) scanReceipt(file);
  }

  // ── SUELDOS ──
  async function loadPaidToday() {
    try {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const r = await api.get<any[]>(`/api/expenses?from=${encodeURIComponent(today.toISOString())}`);
      setPaidToday((r.data || []).filter((e: any) => e.employeeId));
    } catch {
      setPaidToday([]);
    }
  }

  // Reporte histórico por trabajador (semana = 7 días, mes = 30 días).
  async function loadReport(range: "week" | "month") {
    setReportRange(range);
    setLoadingReport(true);
    try {
      const from = new Date();
      from.setDate(from.getDate() - (range === "week" ? 6 : 29));
      from.setHours(0, 0, 0, 0);
      const r = await api.get(`/api/expenses/salary-report?from=${encodeURIComponent(from.toISOString())}`);
      setReport(r.data);
    } catch {
      setReport(null);
    } finally {
      setLoadingReport(false);
    }
  }

  function openReport() {
    setShowReport(true);
    loadReport(reportRange);
  }

  // Selecciona un trabajador y precarga el monto sugerido (tarifa × días).
  function pickEmployee(emp: PayrollEmployee) {
    setSelectedEmp(emp);
    const d = parseFloat(salaryDays) || 1;
    setSalaryAmount(emp.dailyRate != null ? String(round2(emp.dailyRate * d)) : "");
  }

  // Al cambiar los días, recalcula la sugerencia (si el trabajador tiene tarifa).
  function changeSalaryDays(v: string) {
    setSalaryDays(v);
    const d = parseFloat(v);
    if (selectedEmp?.dailyRate != null && Number.isFinite(d) && d > 0) {
      setSalaryAmount(String(round2(selectedEmp.dailyRate * d)));
    }
  }
  // Redondeo a 2 decimales local (el frontend no importa lib/money del backend).
  function round2(n: number) {
    return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  }

  async function submitSalary() {
    if (!selectedEmp) return toast.error("Elige un trabajador");
    const amt = parseFloat(salaryAmount);
    if (!Number.isFinite(amt) || amt <= 0) return toast.error("Monto inválido");
    const days = parseFloat(salaryDays);
    const sueldos = categories.find((c) => c.name === "SUELDOS");
    const daysLabel = Number.isFinite(days) && days > 0 ? ` (${days} día${days === 1 ? "" : "s"})` : "";

    setSubmitting(true);
    try {
      await api.post("/api/expenses", {
        categoryId: sueldos?.id || null,
        concept: `Sueldo: ${selectedEmp.name.trim()}${daysLabel}`,
        amount: amt,
        paymentMethod: salaryMethod,
        settlementStatus: "PAID",
        employeeId: selectedEmp.id,
        payrollDays: Number.isFinite(days) && days > 0 ? days : null,
        payrollRate: selectedEmp.dailyRate ?? null,
      });
      toast.success(`Pagado a ${selectedEmp.name.trim()}: ${money(amt)}`);
      setSelectedEmp(null);
      setSalaryDays("1");
      setSalaryAmount("");
      loadPaidToday();
    } catch (err: any) {
      const code = err?.response?.data?.code;
      if (code === "NO_OPEN_SHIFT") {
        toast.error("No hay turno de caja abierto. Ábrelo antes de pagar en efectivo.");
      } else if (code === "ADMIN_AUTH_REQUIRED") {
        setOverrideAction("salary");
      } else {
        toast.error("Error: " + (err?.response?.data?.error || err?.message));
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function submitExpense() {
    if (!concept.trim()) return toast.error("Concepto requerido");
    const amt = parseFloat(amount);
    if (!Number.isFinite(amt) || amt <= 0) return toast.error("Monto inválido");

    setSubmitting(true);
    try {
      await api.post("/api/expenses", {
        categoryId: categoryId || null,
        concept: concept.trim(),
        amount: amt,
        paymentMethod,
        notes: notes || null,
        settlementStatus: settlement,
        ...(settlement === "PENDING" && {
          supplierId: expenseSupplierId || null,
          dueDate: dueDate || null,
        }),
      });
      toast.success(settlement === "PENDING" ? "Deuda registrada" : "Gasto registrado");
      onClose();
    } catch (err: any) {
      const code = err?.response?.data?.code;
      if (code === "NO_OPEN_SHIFT") {
        toast.error("No hay turno de caja abierto. Abre uno antes de pagar en efectivo.");
      } else if (code === "ADMIN_AUTH_REQUIRED") {
        // Puede ser por tope de cajero o por mover la bóveda: el backend ya
        // manda el motivo exacto, no lo adivinemos aquí.
        setOverrideAction("expense");
      } else {
        toast.error("Error: " + (err?.response?.data?.error || err?.message));
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function submitPurchase() {
    if (!supplierId) return toast.error("Selecciona un proveedor");
    if (lines.length === 0) return toast.error("Agrega al menos un ingrediente");
    for (const l of lines) {
      if (!l.ingredientId) return toast.error("Una línea no tiene ingrediente");
      const q = parseFloat(l.qty);
      const p = parseFloat(l.unitPrice);
      if (!Number.isFinite(q) || q <= 0) return toast.error(`Cantidad inválida en ${l.ingredientName}`);
      if (!Number.isFinite(p) || p < 0) return toast.error(`Precio inválido en ${l.ingredientName}`);
    }

    setSubmitting(true);
    try {
      await api.post("/api/purchases", {
        supplierId,
        paymentMethod,
        items: lines.map((l) => ({
          ingredientId: l.ingredientId,
          qty: parseFloat(l.qty),
          unitPrice: parseFloat(l.unitPrice),
        })),
        notes: notes || null,
        settlementStatus: settlement,
        ...(settlement === "PENDING" && { dueDate: dueDate || null }),
      });
      toast.success(
        settlement === "PENDING"
          ? `Compra a crédito registrada · ${money(purchaseTotal)}`
          : `Compra registrada · ${money(purchaseTotal)}`,
      );
      onClose();
    } catch (err: any) {
      const code = err?.response?.data?.code;
      if (code === "NO_OPEN_SHIFT") {
        toast.error("No hay turno de caja abierto.");
      } else if (code === "ADMIN_AUTH_REQUIRED") {
        toast.error(err?.response?.data?.error || "Requiere PIN de admin.");
      } else {
        toast.error("Error: " + (err?.response?.data?.error || err?.message));
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <ManagerOverrideModal isOpen={overrideAction !== null} onClose={() => setOverrideAction(null)} permission="manage_driver_cash" onSuccess={() => { const action = overrideAction; setOverrideAction(null); if (action === "salary") void submitSalary(); else void submitExpense(); }} />
    <BaseModal
      open={isOpen}
      onClose={onClose}
      busy={submitting}
      size="lg"
      zIndex={100}
      title="Gastos y compras"
      footer={(tab === "expense" || tab === "purchase") && (
        <TouchButton tone="primary" size="lg" disabled={submitting} onClick={tab === "expense" ? submitExpense : submitPurchase} className="flex-1 text-[16px]">
          {submitting ? "Guardando…" : tab === "expense" ? "Registrar gasto" : `Registrar compra · ${money(purchaseTotal)}`}
        </TouchButton>
      )}
    >
          <div role="group" aria-label="Qué registrar" className="mb-4 grid grid-cols-4 gap-2">
            {([
              ["expense", "Gasto"],
              ["purchase", "Compra"],
              ["salary", "Sueldos"],
              ["history", "Hoy"],
            ] as const).map(([id, label]) => (
              <TouchButton key={id} selected={tab === id} onClick={() => setTab(id)}>{label}</TouchButton>
            ))}
          </div>
          {tab === "expense" && (
            <ExpenseTab
              categories={categories}
              categoryId={categoryId}
              setCategoryId={setCategoryId}
              concept={concept}
              setConcept={setConcept}
              amount={amount}
              setAmount={setAmount}
              notes={notes}
              setNotes={setNotes}
            />
          )}
          {tab === "purchase" && (
            <PurchaseTab
              suppliers={suppliers}
              supplierId={supplierId}
              setSupplierId={setSupplierId}
              ingredients={ingredients}
              lines={lines}
              addLine={addLine}
              updateLine={updateLine}
              removeLine={removeLine}
              pickIngredient={pickIngredient}
              purchaseTotal={purchaseTotal}
              notes={notes}
              setNotes={setNotes}
              onScanReceipt={triggerScan}
              scanning={scanning}
            />
          )}
          {tab === "salary" && (
            <SalaryTab
              employees={employees}
              selectedEmp={selectedEmp}
              onPick={pickEmployee}
              onBack={() => setSelectedEmp(null)}
              salaryDays={salaryDays}
              onChangeDays={changeSalaryDays}
              salaryAmount={salaryAmount}
              setSalaryAmount={setSalaryAmount}
              salaryMethod={salaryMethod}
              setSalaryMethod={setSalaryMethod}
              vault={vault}
              onPay={submitSalary}
              submitting={submitting}
              paidToday={paidToday}
              onRefreshPaid={loadPaidToday}
              showReport={showReport}
              onOpenReport={openReport}
              onCloseReport={() => setShowReport(false)}
              report={report}
              reportRange={reportRange}
              loadingReport={loadingReport}
              onChangeReportRange={loadReport}
            />
          )}
          {tab === "history" && (
            <HistoryTab
              items={history}
              loading={loadingHistory}
              onRefresh={loadHistory}
            />
          )}
          {/* Input oculto para foto/archivo del ticket. Soporta imágenes,
              PDF y Excel/CSV — el endpoint scan-inventory detecta el tipo. */}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,application/pdf,.xlsx,.csv"
            onChange={onScanFileChange}
            className="hidden"
          />

          {/* Estado de pago — Pagado ahora vs Pendiente (cuenta por pagar) */}
          {(tab === "expense" || tab === "purchase") && (
          <div className="mt-6">
            <p className="mb-1.5 text-[14px] text-tx-sec">¿Ya se pagó?</p>
            <div className="grid grid-cols-2 gap-2">
              {([
                { id: "PAID", label: "Pagado" },
                { id: "PENDING", label: "Pendiente" },
              ] as const).map((s) => {
                const isActive = settlement === s.id;
                return (
                  <TouchButton key={s.id} selected={isActive} onClick={() => setSettlement(s.id)}>{s.label}</TouchButton>
                );
              })}
            </div>

            {settlement === "PENDING" && (
              <div className="mt-3 space-y-3 rounded-2xl bg-white/5 border border-white/10 p-3">
                <p className="text-[12px] text-tx-sec flex items-center gap-1.5">
                  <AlertTriangle size={12} className="text-[var(--warning)]" />
                  Se guarda como cuenta por pagar. No afecta la caja hasta liquidarla.
                </p>
                {tab === "expense" && (
                  <div>
                    <label className="text-[12px] font-semibold text-tx-sec block mb-1.5">Proveedor (opcional)</label>
                    <select
                      value={expenseSupplierId}
                      onChange={(e) => setExpenseSupplierId(e.target.value)}
                      className="w-full h-11 bg-white/5 border border-white/10 rounded-xl px-3 text-sm text-white outline-none focus:border-[var(--brand)]"
                    >
                      <option value="">Sin proveedor</option>
                      {suppliers.map((s) => (
                        <option key={s.id} value={s.id} className="bg-[var(--surface-1)]">{s.name}</option>
                      ))}
                    </select>
                  </div>
                )}
                <div>
                  <label className="text-[12px] font-semibold text-tx-sec block mb-1.5">Vence (opcional)</label>
                  <input
                    type="date"
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                    className="w-full h-11 bg-white/5 border border-white/10 rounded-xl px-3 text-sm text-white outline-none focus:border-[var(--brand)]"
                  />
                </div>
              </div>
            )}
          </div>
          )}

          {/* Método de pago — solo cuando se paga ahora (no en pendiente) */}
          {(tab === "expense" || tab === "purchase") && settlement === "PAID" && (
            <PaymentMethodPicker
              className="mt-6"
              value={paymentMethod}
              onChange={setPaymentMethod}
              vault={vault}
            />
          )}
    </BaseModal>
    </>
  );
}

// ── Sub-componentes ──

function ExpenseTab(props: {
  categories: ExpenseCategory[];
  categoryId: string;
  setCategoryId: (v: string) => void;
  concept: string;
  setConcept: (v: string) => void;
  amount: string;
  setAmount: (v: string) => void;
  notes: string;
  setNotes: (v: string) => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      <label className="block text-[14px] text-tx-sec">
        Monto
        <input
          type="number"
          inputMode="decimal"
          autoFocus
          value={props.amount}
          onChange={(e) => props.setAmount(e.target.value)}
          placeholder="0.00"
          step="0.01"
          min="0"
          className="mt-1 h-[60px] w-full rounded-md border border-bd-strong bg-surf-2 px-4 text-[26px] font-bold tabular-nums text-tx-pri outline-none placeholder:text-tx-sec focus:border-[var(--brand)]"
        />
      </label>
      <label className="block text-[14px] text-tx-sec">
        En qué se gastó
        <input
          type="text"
          value={props.concept}
          onChange={(e) => props.setConcept(e.target.value)}
          placeholder="Ej. Recibo de luz de mayo"
          className="mt-1 h-[52px] w-full rounded-md border border-bd-strong bg-surf-2 px-3 text-[16px] text-tx-pri outline-none placeholder:text-tx-sec focus:border-[var(--brand)]"
        />
      </label>
      <div role="group" aria-label="Categoría">
        <p className="mb-1.5 text-[14px] text-tx-sec">Categoría (opcional)</p>
        {props.categories.length === 0 ? (
          <p className="rounded-md bg-surf-3 px-3 py-2.5 text-[15px]">No hay categorías en este negocio. El gasto se guarda igual, en Otros.</p>
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {props.categories.map((c) => (
              <TouchButton key={c.id} selected={props.categoryId === c.id} onClick={() => props.setCategoryId(props.categoryId === c.id ? "" : c.id)}>
                {sentence(c.name)}
              </TouchButton>
            ))}
          </div>
        )}
      </div>
      <label className="block text-[14px] text-tx-sec">
        Notas (opcional)
        <input
          value={props.notes}
          onChange={(e) => props.setNotes(e.target.value)}
          placeholder="Folio del recibo o proveedor"
          className="mt-1 h-[52px] w-full rounded-md border border-bd-strong bg-surf-2 px-3 text-[16px] text-tx-pri outline-none placeholder:text-tx-sec focus:border-[var(--brand)]"
        />
      </label>
    </div>
  );
}

/** RENTA_LOCAL → Renta local. */
function sentence(name: string): string {
  const text = name.replace(/_/g, " ").toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function PurchaseTab(props: {
  suppliers: Supplier[];
  supplierId: string;
  setSupplierId: (v: string) => void;
  ingredients: Ingredient[];
  lines: PurchaseLine[];
  addLine: () => void;
  updateLine: (idx: number, patch: Partial<PurchaseLine>) => void;
  removeLine: (idx: number) => void;
  pickIngredient: (idx: number, id: string) => void;
  purchaseTotal: number;
  notes: string;
  setNotes: (v: string) => void;
  onScanReceipt: () => void;
  scanning: boolean;
}) {
  return (
    <div className="space-y-5">
      <Field label="Proveedor">
        <select
          value={props.supplierId}
          onChange={(e) => props.setSupplierId(e.target.value)}
          className="w-full h-12 bg-white/5 border border-white/10 rounded-xl px-4 text-sm text-white outline-none focus:border-[var(--brand)]"
        >
          <option value="">Selecciona proveedor…</option>
          {props.suppliers.map((s) => (
            <option key={s.id} value={s.id} className="bg-[var(--surface-1)]">
              {s.name}
            </option>
          ))}
        </select>
      </Field>

      <div>
        <div className="flex items-center justify-between mb-2">
          <label className="text-[12px] font-semibold text-tx-sec">
            Productos comprados
          </label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={props.onScanReceipt}
              disabled={props.scanning}
              className="h-[44px] px-3 rounded-md border border-bd-strong bg-surf-2 text-tx-pri text-[14px] font-semibold flex items-center gap-1 active:scale-95 disabled:opacity-50"
            >
              {props.scanning ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
              {props.scanning ? "Escaneando…" : "Escanear ticket"}
            </button>
            <button
              type="button"
              onClick={props.addLine}
              className="h-[44px] px-3 rounded-md border border-bd-strong bg-surf-2 text-tx-pri text-[14px] font-semibold flex items-center gap-1 active:scale-95"
            >
              <Plus size={12} /> Agregar
            </button>
          </div>
        </div>

        {props.lines.length === 0 ? (
          <div className="rounded-2xl bg-white/5 border border-dashed border-white/10 p-6 text-center space-y-2">
            <Camera size={28} className="text-tx-sec mx-auto" />
            <p className="text-[12px] text-tx-sec">
              Toca <strong className="text-tx-pri">&quot;Escanear ticket&quot;</strong> para llenar la lista con IA,
              o <strong className="text-[var(--brand)]">&quot;Agregar&quot;</strong> para meterlos a mano.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {props.lines.map((line, idx) => {
              const needsMatch = !line.ingredientId && line.scannedName;
              return (
              <div
                key={idx}
                className={`grid grid-cols-12 gap-2 items-center rounded-xl p-2 border ${
                  needsMatch
                    ? "bg-[var(--warning-soft)] border-[var(--warning)]"
                    : "bg-white/5 border-white/10"
                }`}
              >
                {needsMatch && (
                  <div className="col-span-12 flex items-center gap-2 text-[12px] font-bold text-[var(--warning)] pb-1 pl-1">
                    <FileWarning size={12} />
                    <span>IA detectó &quot;{line.scannedName}&quot; — elige el ingrediente correcto:</span>
                  </div>
                )}
                <select
                  value={line.ingredientId}
                  onChange={(e) => props.pickIngredient(idx, e.target.value)}
                  className={`col-span-12 sm:col-span-5 h-10 bg-white/5 border rounded-lg px-3 text-xs text-white outline-none ${
                    needsMatch ? "border-[var(--warning)]" : "border-white/10"
                  }`}
                >
                  <option value="">Ingrediente…</option>
                  {props.ingredients.map((i) => (
                    <option key={i.id} value={i.id} className="bg-[var(--surface-1)]">
                      {i.name} ({i.baseUnit.toLowerCase()})
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  inputMode="decimal"
                  placeholder="Cantidad"
                  value={line.qty}
                  onChange={(e) => props.updateLine(idx, { qty: e.target.value })}
                  className="col-span-4 sm:col-span-2 h-10 bg-white/5 border border-white/10 rounded-lg px-3 text-xs text-white outline-none tabular-nums"
                />
                <span className="col-span-2 sm:col-span-1 text-[12px] text-tx-sec text-center">
                  {line.baseUnit.toLowerCase()}
                </span>
                <input
                  type="number"
                  inputMode="decimal"
                  placeholder="Precio c/u"
                  value={line.unitPrice}
                  onChange={(e) => props.updateLine(idx, { unitPrice: e.target.value })}
                  className="col-span-4 sm:col-span-3 h-10 bg-white/5 border border-white/10 rounded-lg px-3 text-xs text-white outline-none tabular-nums"
                />
                <button
                  type="button"
                  onClick={() => props.removeLine(idx)}
                  className="col-span-2 sm:col-span-1 h-10 rounded-lg bg-danger-soft border border-danger text-danger flex items-center justify-center active:scale-95"
                >
                  <Trash2 size={14} />
                </button>
              </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="flex items-center justify-between pt-3 border-t border-white/5">
        <span className="text-[12px] font-semibold text-tx-sec">Total</span>
        <span className="text-2xl font-black tabular-nums text-[var(--brand)]">{money(props.purchaseTotal)}</span>
      </div>

      <Field label="Notas (opcional)">
        <textarea
          value={props.notes}
          onChange={(e) => props.setNotes(e.target.value)}
          placeholder="Folio de la factura, observaciones de calidad, etc."
          rows={2}
          className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-3 text-sm text-white outline-none focus:border-[var(--brand)] resize-none"
        />
      </Field>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="text-[12px] font-semibold text-tx-sec block mb-2">
        {label}
      </label>
      {children}
    </div>
  );
}

// ── HistoryTab · gastos y compras de hoy ─────────────────────────────────
function HistoryTab({
  items,
  loading,
  onRefresh,
}: {
  items: HistoryItem[];
  loading: boolean;
  onRefresh: () => void;
}) {
  // Totales: agrupados por método de pago para que el cajero vea el
  // impacto del día en caja (CASH_DRAWER es lo que sale de su gaveta;
  // CASH_VAULT salió del efectivo acumulado y no toca su corte).
  const totals = useMemo(() => {
    const byMethod: Record<PaymentMethod, number> = {
      CASH_DRAWER: 0, CASH_VAULT: 0, CORPORATE_CARD: 0, TRANSFER: 0,
    };
    let totalAll = 0;
    for (const i of items) {
      byMethod[i.paymentMethod] = (byMethod[i.paymentMethod] ?? 0) + i.amount;
      totalAll += i.amount;
    }
    return { byMethod, totalAll };
  }, [items]);

  const fmtTime = (iso: string) => {
    try {
      return new Date(iso).toLocaleTimeString("es-MX", { timeZone: "America/Mexico_City", hour: "2-digit", minute: "2-digit" });
    } catch {
      return "";
    }
  };

  return (
    <div className="space-y-4">
      {/* Resumen */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        <SummaryCard label="Total" amount={totals.totalAll} />
        <SummaryCard label="Efectivo" amount={totals.byMethod.CASH_DRAWER} />
        <SummaryCard label="Acumulado" amount={totals.byMethod.CASH_VAULT} />
        <SummaryCard label="Tarjeta" amount={totals.byMethod.CORPORATE_CARD} />
        <SummaryCard label="Transfer" amount={totals.byMethod.TRANSFER} />
      </div>

      {/* Lista */}
      <div className="flex items-center justify-between pt-2">
        <span className="text-[12px] font-semibold text-tx-sec">
          Movimientos de hoy ({items.length})
        </span>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="h-8 px-3 rounded-xl bg-white/5 border border-white/10 text-white/60 text-[12px] font-semibold flex items-center gap-1 active:scale-95 disabled:opacity-50"
        >
          <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
          Refrescar
        </button>
      </div>

      {loading ? (
        <div className="space-y-2">
          {[...Array(3)].map((_, i) => (
            <div key={i} className="h-16 rounded-xl bg-white/5 border border-white/10 animate-pulse" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl bg-white/5 border border-dashed border-white/10 p-8 text-center space-y-2">
          <History size={28} className="text-tx-sec mx-auto" />
          <p className="text-[12px] text-tx-sec">Sin movimientos registrados hoy.</p>
        </div>
      ) : (
        <div className="space-y-2">
          {items.map((item) => (
            <div
              key={item.id}
              className="flex items-center gap-3 p-3 rounded-xl bg-white/5 border border-white/10"
            >
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center text-xl shrink-0 ${
                  item.kind === "purchase"
                    ? "bg-info-soft border border-info"
                    : "bg-warning-soft border border-warning"
                }`}
              >
                {item.icon}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-bold text-white truncate">{item.title}</p>
                <p className="text-[12px] text-tx-sec truncate">
                  {item.subtitle}
                  {item.createdBy && <> · por {item.createdBy}</>}
                  <> · {fmtTime(item.occurredAt)}</>
                </p>
              </div>
              <div className="text-right shrink-0">
                <p className="text-base font-black tabular-nums text-white">
                  {money(item.amount)}
                </p>
                <p className={`text-[12px] font-semibold ${PAYMENT_TEXT_COLOR[item.paymentMethod]}`}>
                  {PAYMENT_SHORT[item.paymentMethod]}
                </p>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── PaymentMethodPicker · ¿de qué dinero salió? ──────────────────────────
// Dos pasos: primero el tipo de dinero (billetes o banco), luego la bolsa.
// El aviso de abajo dice siempre qué le pasa a la caja, que es lo único que
// el cajero necesita saber para no descuadrar su corte.
function PaymentMethodPicker({
  value,
  onChange,
  vault,
  className = "",
  allowed,
}: {
  value: PaymentMethod;
  onChange: (m: PaymentMethod) => void;
  vault: { cash: number; digital: number } | null;
  className?: string;
  // Restringe las opciones dentro de cada canal (los sueldos no se pagan con
  // tarjeta corporativa). Si se omite, se muestran todas.
  allowed?: PaymentMethod[];
}) {
  const channel = CHANNEL_OF[value];
  const methods = METHODS_BY_CHANNEL[channel].filter((m) => !allowed || allowed.includes(m));

  function pickChannel(next: Channel) {
    if (next === channel) return;
    const options = METHODS_BY_CHANNEL[next].filter((m) => !allowed || allowed.includes(m));
    onChange(options.includes(DEFAULT_METHOD[next]) ? DEFAULT_METHOD[next] : options[0]!);
  }

  return (
    <div className={className}>
      <p className="text-[12px] font-semibold text-tx-sec mb-2">¿Con qué se pagó?</p>

      {/* Paso 1 · efectivo o dinero digital */}
      <div className="grid grid-cols-2 gap-2">
        {(["CASH", "DIGITAL"] as Channel[]).map((c) => {
          const active = channel === c;
          const Icon = c === "CASH" ? Banknote : CreditCard;
          return (
            <button
              key={c}
              type="button"
              onClick={() => pickChannel(c)}
              className={`h-14 rounded-2xl border flex flex-col items-center justify-center gap-1 transition-all ${
                active
                  ? "border-tx-pri bg-tx-pri text-surf-0"
                  : "border-bd-strong bg-surf-2 text-tx-pri"
              }`}
            >
              <Icon size={16} />
              <span className="text-[12px] font-semibold">
                {c === "CASH" ? "Efectivo" : "Digital"}
              </span>
            </button>
          );
        })}
      </div>

      {/* Paso 2 · de qué bolsa exactamente */}
      <div className="mt-2 grid grid-cols-2 gap-2">
        {methods.map((pm) => {
          const active = value === pm;
          return (
            <button
              key={pm}
              type="button"
              onClick={() => onChange(pm)}
              className={`h-11 rounded-xl border text-[12px] font-semibold transition-all ${
                active
                  ? "border-tx-pri bg-tx-pri text-surf-0"
                  : "border-bd-strong bg-surf-2 text-tx-pri"
              }`}
            >
              {PAYMENT_LABELS[pm]}
            </button>
          );
        })}
      </div>

      {/* Qué le pasa a la caja */}
      {value === "CASH_DRAWER" ? (
        <p className="mt-2 text-[12px] text-[var(--warning)] flex items-center gap-1.5">
          <AlertTriangle size={12} />
          Se descontará del turno de caja abierto. Requiere turno activo.
        </p>
      ) : (
        <p className="mt-2 text-[12px] text-success flex items-center gap-1.5 flex-wrap">
          <Vault size={12} />
          {value === "CASH_VAULT" ? "Sale del efectivo acumulado." : "Sale del saldo digital (banco)."}
          {" "}No afecta el corte de caja.
          {vault && (
            <span className="text-tx-sec">
              · Saldo {money(value === "CASH_VAULT" ? vault.cash : vault.digital)}
            </span>
          )}
        </p>
      )}
    </div>
  );
}

function SummaryCard({ label, amount }: { label: string; amount: number }) {
  return (
    <div className="rounded-md border border-bd bg-surf-2 p-3">
      <p className="text-[14px] text-tx-sec">{label}</p>
      <p className="text-[17px] font-bold tabular-nums">{money(amount)}</p>
    </div>
  );
}

// ── SalaryTab · pago de sueldo asignado a un trabajador ──────────────────

function SalaryTab(props: {
  employees: PayrollEmployee[];
  selectedEmp: PayrollEmployee | null;
  onPick: (e: PayrollEmployee) => void;
  onBack: () => void;
  salaryDays: string;
  onChangeDays: (v: string) => void;
  salaryAmount: string;
  setSalaryAmount: (v: string) => void;
  salaryMethod: PaymentMethod;
  setSalaryMethod: (m: PaymentMethod) => void;
  vault: { cash: number; digital: number } | null;
  onPay: () => void;
  submitting: boolean;
  paidToday: any[];
  onRefreshPaid: () => void;
  showReport: boolean;
  onOpenReport: () => void;
  onCloseReport: () => void;
  report: any | null;
  reportRange: "week" | "month";
  loadingReport: boolean;
  onChangeReportRange: (r: "week" | "month") => void;
}) {
  const emp = props.selectedEmp;
  const nameById = new Map(props.employees.map((e) => [e.id, e.name.trim()]));
  const paidTotal = props.paidToday.reduce((s, p) => s + Number(p.amount || 0), 0);

  // Vista 3 · reporte histórico por trabajador
  if (props.showReport) {
    return (
      <SalaryReport
        report={props.report}
        range={props.reportRange}
        loading={props.loadingReport}
        onChangeRange={props.onChangeReportRange}
        onBack={props.onCloseReport}
      />
    );
  }

  // Vista 1 · elegir trabajador
  if (!emp) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-tx-sec">
            <Users size={14} />
            <p className="text-[12px] font-semibold">Elige un trabajador</p>
          </div>
          <button
            type="button"
            onClick={props.onOpenReport}
            className="h-8 px-3 rounded-xl bg-white/5 border border-white/10 text-white/60 text-[12px] font-semibold flex items-center gap-1 active:scale-95"
          >
            <History size={12} /> Histórico
          </button>
        </div>
        {props.employees.length === 0 ? (
          <div className="rounded-2xl bg-white/5 border border-dashed border-white/10 p-8 text-center">
            <p className="text-[12px] text-tx-sec">No hay trabajadores activos.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {props.employees.map((e) => (
              <button
                key={e.id}
                type="button"
                onClick={() => props.onPick(e)}
                className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-white/5 border border-white/10 active:scale-[0.98] transition-transform text-left"
              >
                <div className="min-w-0">
                  <p className="text-sm font-bold text-white truncate">{e.name.trim()}</p>
                  <p className="text-[12px] text-tx-sec">{roleLabel(e.role)}</p>
                </div>
                <span className={`text-[12px] font-bold tabular-nums shrink-0 ${e.dailyRate != null ? "text-[var(--brand)]" : "text-tx-sec"}`}>
                  {e.dailyRate != null ? `${bill(e.dailyRate)}/día` : "sin tarifa"}
                </span>
              </button>
            ))}
          </div>
        )}
        <PaidTodayList items={props.paidToday} nameById={nameById} total={paidTotal} onRefresh={props.onRefreshPaid} />
      </div>
    );
  }

  // Vista 2 · capturar y pagar
  return (
    <div className="space-y-5">
      <button
        type="button"
        onClick={props.onBack}
        className="flex items-center gap-1.5 text-[12px] font-semibold text-tx-sec active:scale-95"
      >
        <ChevronLeft size={14} /> Elegir otro
      </button>

      <div className="rounded-2xl bg-[var(--brand-soft)] border border-[var(--brand)] p-4">
        <p className="text-lg font-black text-white">{emp.name.trim()}</p>
        <p className="text-[12px] text-tx-sec">
          {roleLabel(emp.role)}
          {emp.dailyRate != null ? ` · tarifa ${money(emp.dailyRate)}/día` : " · sin tarifa configurada"}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Días">
          <input
            type="number"
            inputMode="decimal"
            value={props.salaryDays}
            onChange={(e) => props.onChangeDays(e.target.value)}
            step="0.5"
            min="0"
            className="w-full h-12 bg-white/5 border border-white/10 rounded-xl px-4 text-sm text-white outline-none focus:border-[var(--brand)] tabular-nums"
          />
        </Field>
        <Field label="Monto a pagar">
          <div className="relative">
            <span className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--brand)] font-semibold">$</span>
            <input
              type="number"
              inputMode="decimal"
              value={props.salaryAmount}
              onChange={(e) => props.setSalaryAmount(e.target.value)}
              step="0.01"
              min="0"
              placeholder="0.00"
              className="w-full h-12 bg-white/5 border border-white/10 rounded-xl pl-9 pr-4 text-sm text-white outline-none focus:border-[var(--brand)] tabular-nums"
            />
          </div>
        </Field>
      </div>
      {emp.dailyRate != null && (
        <p className="-mt-3 text-[12px] text-tx-sec">
          Sugerido: {money(emp.dailyRate)} × {props.salaryDays || 0} día(s). Puedes editar el monto libremente.
        </p>
      )}

      {/* Un sueldo no se paga con la tarjeta corporativa del negocio. */}
      <PaymentMethodPicker
        value={props.salaryMethod}
        onChange={props.setSalaryMethod}
        vault={props.vault}
        allowed={["CASH_DRAWER", "CASH_VAULT", "TRANSFER"]}
      />

      <button
        type="button"
        onClick={props.onPay}
        disabled={props.submitting}
        className="w-full h-12 rounded-2xl bg-[var(--brand)] text-[var(--brand-fg)] text-[12px] font-black flex items-center justify-center gap-2 active:scale-95 disabled:opacity-50"
      >
        {props.submitting ? (
          <><Loader2 size={14} className="animate-spin" /> Pagando…</>
        ) : (
          <><HandCoins size={14} /> Pagar sueldo{props.salaryAmount ? ` · ${money(parseFloat(props.salaryAmount) || 0)}` : ""}</>
        )}
      </button>

      <PaidTodayList items={props.paidToday} nameById={nameById} total={paidTotal} onRefresh={props.onRefreshPaid} />
    </div>
  );
}

function PaidTodayList({
  items,
  nameById,
  total,
  onRefresh,
}: {
  items: any[];
  nameById: Map<string, string>;
  total: number;
  onRefresh: () => void;
}) {
  return (
    <div className="pt-3 border-t border-white/5 space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-[12px] font-semibold text-tx-sec">
          Pagados hoy ({items.length}) · {money(total)}
        </span>
        <button type="button" onClick={onRefresh} aria-label="Actualizar" className="flex h-[44px] w-[44px] items-center justify-center text-tx-sec">
          <RefreshCw size={12} />
        </button>
      </div>
      {items.length === 0 ? (
        <p className="text-[12px] text-tx-sec">Aún no has pagado sueldos hoy.</p>
      ) : (
        <div className="space-y-1.5">
          {items.map((p) => (
            <div key={p.id} className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white/5 border border-white/10">
              <span className="text-[12px] text-white/80 truncate">{nameById.get(p.employeeId) || p.concept}</span>
              <span className="text-[12px] font-bold tabular-nums text-white shrink-0">{money(Number(p.amount || 0))}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── SalaryReport · histórico de sueldos pagados por trabajador ───────────
function SalaryReport({
  report,
  range,
  loading,
  onChangeRange,
  onBack,
}: {
  report: any | null;
  range: "week" | "month";
  loading: boolean;
  onChangeRange: (r: "week" | "month") => void;
  onBack: () => void;
}) {
  const rows: any[] = report?.employees || [];
  return (
    <div className="space-y-4">
      <button
        type="button"
        onClick={onBack}
        className="flex items-center gap-1.5 text-[12px] font-semibold text-tx-sec active:scale-95"
      >
        <ChevronLeft size={14} /> Volver
      </button>

      <div className="flex items-center gap-2">
        {(["week", "month"] as const).map((r) => (
          <button
            key={r}
            type="button"
            onClick={() => onChangeRange(r)}
            className={`h-9 px-4 rounded-xl border text-[12px] font-semibold ${
              range === r ? "bg-[var(--brand-soft)] border-[var(--brand)] text-[var(--brand)]" : "bg-white/5 border-white/10 text-white/60"
            }`}
          >
            {r === "week" ? "7 días" : "30 días"}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="space-y-2">
          {[...Array(3)].map((_, i) => (
            <div key={i} className="h-14 rounded-xl bg-white/5 border border-white/10 animate-pulse" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <div className="rounded-2xl bg-white/5 border border-dashed border-white/10 p-8 text-center">
          <p className="text-[12px] text-tx-sec">Sin pagos de sueldo en el periodo.</p>
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between px-1">
            <span className="text-[12px] font-semibold text-tx-sec">Total pagado</span>
            <span className="text-lg font-black tabular-nums text-[var(--brand)]">{money(Number(report?.totalPaid || 0))}</span>
          </div>
          <div className="space-y-2">
            {rows.map((r) => (
              <div key={r.employeeId} className="flex items-center justify-between gap-3 p-3 rounded-xl bg-white/5 border border-white/10">
                <div className="min-w-0">
                  <p className="text-sm font-bold text-white truncate">{r.name}</p>
                  <p className="text-[12px] text-tx-sec">
                    {r.payments} pago{r.payments === 1 ? "" : "s"}
                    {r.totalDays ? ` · ${r.totalDays} día${r.totalDays === 1 ? "" : "s"}` : ""}
                  </p>
                </div>
                <span className="text-sm font-black tabular-nums text-white shrink-0">{money(Number(r.totalPaid || 0))}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
