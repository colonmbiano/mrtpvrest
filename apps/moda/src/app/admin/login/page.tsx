"use client";

import { FormEvent, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Eye, EyeOff, LockKeyhole, Mail, ArrowRight, Store, AlertCircle } from "lucide-react";
import { btnPrimary } from "@/components/admin/atoms";
import { Mark } from "@/pos/shell";
import api from "@/lib/admin-api";
import { ADMIN_KEYS, setAdminRefreshToken, setAdminToken } from "@/lib/admin-auth";

interface Loc {
  id: string;
  name: string;
  businessType?: string | null;
}

export default function AdminLoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");
    try {
      const { data } = await api.post<{ accessToken: string; refreshToken?: string; user: { restaurantId?: string } & Record<string, unknown> }>(
        "/api/auth/login",
        { email, password },
      );
      setAdminToken(data.accessToken);
      setAdminRefreshToken(data.refreshToken || null);
      localStorage.setItem(ADMIN_KEYS.user, JSON.stringify(data.user));
      if (data.user?.restaurantId) localStorage.setItem(ADMIN_KEYS.restaurantId, data.user.restaurantId);

      if (!data.user?.restaurantId) {
        setError("Esta cuenta no tiene una tienda asociada. Crea tu tienda desde la app MRTPV Retail primero.");
        setLoading(false);
        return;
      }

      // Sucursal por defecto: la RETAIL si existe, si no la primera.
      try {
        const locRes = await api.get<Loc[]>("/api/admin/locations");
        const locs = Array.isArray(locRes.data) ? locRes.data : [];
        const chosen = locs.find((l) => l.businessType === "RETAIL") || locs[0];
        if (chosen?.id) {
          localStorage.setItem(ADMIN_KEYS.locationId, chosen.id);
          localStorage.setItem(ADMIN_KEYS.locationName, chosen.name || "");
        }
      } catch {
        /* sin sucursales todavía */
      }

      // Solo rutas internas del panel: nunca un "next" que saque del sitio.
      const next = new URLSearchParams(window.location.search).get("next") || "";
      router.push(/^\/admin\/[^/\\]/.test(next) && !next.startsWith("//") ? next : "/admin");
    } catch (err) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error || "Credenciales incorrectas";
      setError(msg);
      setLoading(false);
    }
  }

  return (
    <main className="grid min-h-dvh grid-rows-[auto_1fr] md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] md:grid-rows-1">
      <div className="flex flex-col justify-between gap-6 px-6 pb-12 pt-6 text-white md:p-10" style={{ background: "var(--sidebar)" }}>
        <div className="flex items-center gap-3"><Mark size={44} /><span className="font-display text-[20px] font-extrabold leading-5">MRTPV<span className="block text-[13px] font-semibold text-[#fdba74]">Retail</span></span></div>
        <div>
          <p className="font-display text-[26px] font-bold leading-tight md:text-[40px]">Tu tienda,<br className="hidden md:block" /> al día.</p>
          <p className="mt-2 max-w-sm text-[15px] text-[#b6c2d4]">Ventas, existencias, precios y clientes en un solo lugar.</p>
        </div>
        <Link href="/" className="hidden h-11 w-fit items-center gap-2 rounded-xl border px-4 text-[14px] font-semibold hover:bg-white/10 md:inline-flex" style={{ borderColor: "var(--sidebar-bd)" }}><Store size={18} />Ir a la caja</Link>
      </div>
      <div className="-mt-6 grid content-start rounded-t-[24px] px-5 pb-8 pt-8 md:mt-0 md:content-center md:rounded-none md:p-8" style={{ background: "var(--bg)" }}>
      <div className="mx-auto w-full max-w-[400px]">
        <h1 className="font-display text-[26px] font-bold text-[var(--tx-hi)]">Entra a tu panel</h1>
        <p className="mb-5 mt-1 text-[14px] text-[var(--tx-mut)]">Con el correo y la contraseña de tu cuenta.</p>

        <form
          onSubmit={handleSubmit}
          className="space-y-4"
        >
          {error && (
            <div role="alert" className="flex items-start gap-2 rounded-xl border border-[var(--err)]/30 bg-[var(--err-soft)] px-3 py-2.5 text-[13px] font-semibold text-[var(--err)]">
              <AlertCircle size={16} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <label className="block">
            <span className="mb-1.5 block text-[14px] font-medium text-[var(--tx-hi)]">
              Correo
            </span>
            <div className="flex h-[52px] items-center gap-3 rounded-xl border border-[var(--bd-2)] bg-[var(--surf-1)] px-4 focus-within:border-[var(--brand-primary)]">
              <Mail size={17} className="text-[var(--tx-dim)]" />
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                autoComplete="email"
                placeholder="dueno@mitienda.com"
                className="min-w-0 flex-1 bg-transparent text-[16px] text-[var(--tx-hi)] outline-none placeholder:text-[var(--tx-dim)]"
              />
            </div>
          </label>

          <label className="block">
            <span className="mb-1.5 block text-[14px] font-medium text-[var(--tx-hi)]">
              Contraseña
            </span>
            <div className="flex h-[52px] items-center gap-3 rounded-xl border border-[var(--bd-2)] bg-[var(--surf-1)] px-4 focus-within:border-[var(--brand-primary)]">
              <LockKeyhole size={17} className="text-[var(--tx-dim)]" />
              <input
                type={showPass ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                autoComplete="current-password"
                placeholder="••••••••"
                className="min-w-0 flex-1 bg-transparent text-[16px] text-[var(--tx-hi)] outline-none placeholder:text-[var(--tx-dim)]"
              />
              <button
                type="button"
                onClick={() => setShowPass((v) => !v)}
                aria-label={showPass ? "Ocultar contraseña" : "Mostrar contraseña"}
                className="-mr-3 grid h-11 w-11 place-items-center rounded-xl text-[var(--tx-mut)] hover:text-[var(--tx-hi)]"
              >
                {showPass ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
          </label>

          <button
            type="submit"
            disabled={loading}
            className={`${btnPrimary} !h-[52px] w-full !text-[16px]`}
          >
            {loading ? "Entrando…" : "Entrar"}
            {!loading && <ArrowRight size={17} />}
          </button>
        </form>

        <p className="mt-5 text-[14px] text-[var(--tx-mut)]">
          ¿Eres cajero? Tu acceso es por <span className="font-bold text-[var(--tx-mut)]">PIN</span> en la pantalla
          principal de la caja.
        </p>
      </div>
      </div>
    </main>
  );
}
