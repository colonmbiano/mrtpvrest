'use client';

import { useState } from 'react';
import { Permission, useAuthStore } from '@/store/authStore';
import useOfflineStore from '@/store/useOfflineStore';
import NumpadPIN from './NumpadPIN';
import BaseModal from '@/components/ui/BaseModal';
import { hashPin } from '@/lib/hash';
import api from '@/lib/api';
import { setPendingOverride } from '@/lib/overrideTokens';

interface ManagerOverrideModalProps {
  isOpen: boolean;
  onClose: () => void;
  permission: Permission;
  onSuccess: () => void | Promise<void>;
}

export default function ManagerOverrideModal({
  isOpen,
  onClose,
  permission,
  onSuccess,
}: ManagerOverrideModalProps) {
  const [error, setError] = useState('');
  const [validating, setValidating] = useState(false);
  const employees = useAuthStore((state) => state.employees);
  const addToQueue = useOfflineStore((state) => state.addToQueue);

  const handlePINSubmit = async (pin: string) => {
    if (pin.length < 4) return;

    setValidating(true);
    setError('');

    try {
      // 1) Validación REAL contra backend → emite override token que el
      //    interceptor de `api` adjunta a la acción reintentada. Esto
      //    reemplaza la validación client-side (cache offline spoofeable).
      try {
        const { data } = await api.post('/api/employees/verify-permission', {
          pin,
          permission,
        });
        if (data?.token) {
          setPendingOverride(
            permission,
            data.token,
            (data.expiresIn ?? 900) * 1000,
          );
          addToQueue({
            id: `override-${Date.now()}`,
            type: 'override',
            data: { permission },
            timestamp: Date.now(),
            synced: false,
            supervisor: data.supervisor?.id,
          });
          setValidating(false);
          onClose();
          await onSuccess();
          return;
        }
      } catch (apiErr: any) {
        // El backend respondió (401/403) → PIN o permiso inválido. No es
        // problema de red, así que no caemos al fallback offline.
        if (apiErr?.response) {
          setError(apiErr.response?.data?.error || 'PIN incorrecto o sin permiso');
          setValidating(false);
          return;
        }
        // Sin response → red caída → intentamos validación offline.
      }

      // 2) Fallback OFFLINE: validar contra el cache local. Sin token de
      //    backend; las acciones online-only no se ejecutarán offline de
      //    todos modos, pero descuentos/flujos locales sí pueden continuar.
      const hash = await hashPin(pin);
      const supervisor = employees.find(
        (emp) =>
          emp.offlinePin === hash &&
          (emp.role === 'ADMIN' || emp.role === 'MANAGER' || emp.role === 'OWNER') &&
          Array.isArray(emp.permissions) &&
          emp.permissions.includes(permission)
      );

      if (!supervisor) {
        setError('PIN incorrecto o sin permiso');
        setValidating(false);
        return;
      }

      addToQueue({
        id: `override-${Date.now()}`,
        type: 'override',
        data: { permission },
        timestamp: Date.now(),
        synced: false,
        supervisor: supervisor.id,
      });

      setValidating(false);
      onClose();
      await onSuccess();
    } catch (err) {
      console.error('Override validation error:', err);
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
      title="Autorización"
      description="PIN de un supervisor"
    >
      <NumpadPIN onSubmit={handlePINSubmit} disabled={validating} maxDigits={4} />
      {error && (
        <p role="alert" className="mt-3 rounded-md border border-[var(--danger)] bg-danger-soft px-3 py-2.5 text-center text-[15px] text-tx-pri">
          {error}
        </p>
      )}
    </BaseModal>
  );
}
