"use client";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { AdminScreen, AdminHeader } from "@/components/admin/AdminScreen";
import { ADMIN_SECTIONS } from "@/lib/admin-sections";
import { useFinanceEnabled } from "@/hooks/useFinanceEnabled";

export default function AdminLandingPage() {
  const financeEnabled = useFinanceEnabled();
  return (
    <AdminScreen>
      <AdminHeader
        back={false}
        title="Ajustes"
        action={
          <Link href="/" className="flex h-[48px] items-center gap-2 rounded-md border border-bd-strong bg-surf-2 px-4 text-[15px] font-semibold text-tx-pri active:bg-surf-hover md:hidden">
            <ArrowLeft size={18} aria-hidden /> Caja
          </Link>
        }
      />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {ADMIN_SECTIONS.filter((section) => !section.finance || financeEnabled).map(({ href, label, desc, icon: Icon }) => (
          <Link key={href} href={href} prefetch={false} className="flex min-h-[76px] items-center gap-4 rounded-lg border border-bd-strong bg-surf-1 px-4 py-3 active:bg-surf-hover">
            <Icon size={24} className="shrink-0 text-tx-sec" aria-hidden />
            <span className="min-w-0">
              <span className="block text-[16px] font-semibold text-tx-pri">{label}</span>
              <span className="block text-[14px] leading-snug text-tx-sec">{desc}</span>
            </span>
          </Link>
        ))}
      </div>
    </AdminScreen>
  );
}
