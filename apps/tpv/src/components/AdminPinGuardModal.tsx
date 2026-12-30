'use client';

import { useState } from 'react';
import { useAuthStore } from '@/store/authStore';
import useOfflineStore from '@/store/useOfflineStore';
import NumpadPIN from './NumpadPIN';
import BaseModal from '@/components/ui/BaseModal';
import { hashPin } from '@/lib/hash';

interface AdminPinGuardModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void | Promise<void>;
}

/**
 * Guard de PIN para entrar a Ajustes (/admin) desde sesiones que NO
 * son ADMIN ni OWNER. Cajeros, meseros y managers deben demostrar que tienen
 * un PIN administrativo válido del mismo restaurante antes de entrar.
 *
 * Reutiliza el mismo motor offline-friendly que ManagerOverrideModal:
 *   - hash SHA256 del PIN tecleado
 *   - lookup en useAuthStore.employees (cache offline)
 *   - log del override en useOfflineStore para auditoría
 */
export default function AdminPinGuardModal({
  isOpen,
  onClose,
  onSuccess,
}: AdminPinGuardModalProps) {
  const [error, setError] = useState('');
  const [validating, setValidating] = useState(false);
  const employees = useAuthStore((s) => s.employees);
  const addToQueue = useOfflineStore((s) => s.addToQueue);

  const handlePinSubmit = async (pin: string) => {
    if (pin.length !== 4) return;

    setValidating(true);
    setError('');

    try {
      const hash = await hashPin(pin);
      const admin = employees.find(
        (emp) =>
          emp.offlinePin === hash &&
          emp.isActive !== false &&
          (emp.role === 'ADMIN' || emp.role === 'OWNER')
      );

      if (!admin) {
        setError('PIN inválido o sin permiso de administrador');
        setValidating(false);
        return;
      }

      addToQueue({
        id: `admin-access-${Date.now()}`,
        type: 'override',
        data: { permission: 'access_admin_panel' as const },
        timestamp: Date.now(),
        synced: false,
        supervisor: admin.id,
      });

      setValidating(false);
      onClose();
      await onSuccess();
    } catch (err) {
      console.error('Admin PIN guard error:', err);
      setError('Error al validar');
      setValidating(false);
    }
  };

  // zIndex 210: el PIN se pide encima de otra ventana abierta (descuento, gastos).
  return (
    <BaseModal
      open={isOpen}
      onClose={() => { setError(''); onClose(); }}
      busy={validating}
      size="sm"
      zIndex={210}
      title="Entrar a Ajustes"
      description="PIN de un administrador"
    >
      <NumpadPIN onSubmit={handlePinSubmit} disabled={validating} maxDigits={4} />
      {error && (
        <p role="alert" className="mt-3 rounded-md border border-[var(--danger)] bg-danger-soft px-3 py-2.5 text-center text-[15px] text-tx-pri">
          {error}
        </p>
      )}
    </BaseModal>
  );
}
