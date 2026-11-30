import React, { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import type { FullAppState, MemberFinancialSummary } from '../types';
import { formatPEN, MONTH_NAMES_ES } from '../lib/format';
import { buildOpeningDebtSchedule } from '../lib/unicaEngine';

interface OpeningBalanceModalProps {
  open: boolean;
  state: FullAppState;
  initialMember: MemberFinancialSummary | null;
  busy: boolean;
  onClose: () => void;
  onSave: (payload: Record<string, unknown>, okMsg: string) => Promise<void>;
}

export const OpeningBalanceModal: React.FC<OpeningBalanceModalProps> = ({
  open,
  state,
  initialMember,
  busy,
  onClose,
  onSave,
}) => {
  const [openingForm, setOpeningForm] = useState({
    member_id: initialMember?.member.id || state.member_summaries[0]?.member.id || 0,
    principal_soles: initialMember ? (initialMember.opening_principal_debt_cents / 100).toFixed(2) : '0.00',
    interest_soles: initialMember ? (initialMember.opening_interest_debt_cents / 100).toFixed(2) : '0.00',
    installments: initialMember?.opening_installments || 1,
    accrue_january_interest: true,
  });

  useEffect(() => {
    if (!open) return;
    const target = initialMember || state.member_summaries[0];
    if (!target) return;
    setOpeningForm({
      member_id: target.member.id,
      principal_soles: (target.opening_principal_debt_cents / 100).toFixed(2),
      interest_soles: (target.opening_interest_debt_cents / 100).toFixed(2),
      installments: target.opening_installments || 1,
      accrue_january_interest: true,
    });
  }, [open, initialMember, state.member_summaries]);

  const handleOpenMemberSelectChange = (memberId: number) => {
    const target = state.member_summaries.find((m) => m.member.id === memberId);
    setOpeningForm({
      member_id: memberId,
      principal_soles: target ? (target.opening_principal_debt_cents / 100).toFixed(2) : '0.00',
      interest_soles: target ? (target.opening_interest_debt_cents / 100).toFixed(2) : '0.00',
      installments: target ? target.opening_installments || 1 : 1,
      accrue_january_interest: true,
    });
  };

  const openingPreviewSchedule = useMemo(() => {
    const pCents = Math.max(0, Math.round(Number(openingForm.principal_soles || 0) * 100));
    const iCents = Math.max(0, Math.round(Number(openingForm.interest_soles || 0) * 100));
    return buildOpeningDebtSchedule(
      pCents,
      iCents,
      openingForm.installments,
      state.organization.monthly_interest_rate
    );
  }, [
    openingForm.principal_soles,
    openingForm.interest_soles,
    openingForm.installments,
    state.organization.monthly_interest_rate,
  ]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[1px] flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-lg w-full overflow-hidden max-h-[92vh] flex flex-col">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between shrink-0">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Saldo de Deuda del Año Anterior ({state.cycle.year - 1})
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Divisible en cuotas desde la 1ª reunión de Enero {state.cycle.year} con 3% de interés mensual.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form
          onSubmit={async (e) => {
            e.preventDefault();
            await onSave(
              {
                member_id: openingForm.member_id,
                principal_soles: Number(openingForm.principal_soles || 0),
                interest_soles: Number(openingForm.interest_soles || 0),
                installments: openingForm.installments,
                accrue_january_interest: openingForm.accrue_january_interest,
                cycle_year: state.cycle.year,
              },
              `Saldo anterior guardado (${openingForm.installments} ${
                openingForm.installments === 1 ? 'cuota' : 'cuotas'
              } desde la 1ª reunión de Enero ${state.cycle.year}).`
            );
            onClose();
          }}
          className="p-5 space-y-4 overflow-y-auto"
        >
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Socio</label>
            <select
              value={openingForm.member_id}
              onChange={(e) => handleOpenMemberSelectChange(Number(e.target.value))}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            >
              {state.member_summaries.map((ms) => (
                <option key={ms.member.id} value={ms.member.id}>
                  {ms.member.code} — {ms.member.last_names}, {ms.member.first_names}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Capital adeudado {state.cycle.year - 1} (S/)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={openingForm.principal_soles}
                onChange={(e) => setOpeningForm({ ...openingForm, principal_soles: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Interés pendiente {state.cycle.year - 1} (S/)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={openingForm.interest_soles}
                onChange={(e) => setOpeningForm({ ...openingForm, interest_soles: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Dividir capital en cuotas (desde Enero)
              </label>
              <select
                value={openingForm.installments}
                onChange={(e) =>
                  setOpeningForm({ ...openingForm, installments: Number(e.target.value) })
                }
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                {Array.from({ length: 12 }, (_, idx) => idx + 1).map((n) => (
                  <option key={n} value={n}>
                    {n === 1
                      ? '1 cuota (Pago total en 1ª reunión de Enero)'
                      : `${n} cuotas (Enero – ${MONTH_NAMES_ES[n - 1]})`}
                  </option>
                ))}
              </select>
            </div>

            <label className="flex items-start gap-2 p-2.5 rounded-lg border border-slate-200 bg-slate-50 cursor-pointer text-xs text-slate-800">
              <input
                type="checkbox"
                checked={openingForm.accrue_january_interest}
                onChange={(e) =>
                  setOpeningForm({ ...openingForm, accrue_january_interest: e.target.checked })
                }
                className="mt-0.5 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
              />
              <span>
                Devengar automáticamente el <strong>3% de Enero</strong> (1ª reunión)
              </span>
            </label>
          </div>

          {openingPreviewSchedule.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50/60 overflow-hidden">
              <div className="px-3 py-2 border-b border-amber-200 flex items-center justify-between text-xs font-semibold text-amber-950">
                <span>Cronograma estimado (3% mensual sobre saldo)</span>
                <span className="font-mono">
                  1ª cuota Ene:{' '}
                  {formatPEN(openingPreviewSchedule[0].total_due_cents)}
                </span>
              </div>
              <div className="max-h-44 overflow-y-auto">
                <table className="w-full text-[11px]">
                  <thead className="bg-amber-100/70 text-amber-900 sticky top-0">
                    <tr>
                      <th className="py-1.5 px-2.5 text-left font-semibold">Cuota</th>
                      <th className="py-1.5 px-2.5 text-right font-semibold">Capital</th>
                      <th className="py-1.5 px-2.5 text-right font-semibold">Int. 3%</th>
                      <th className="py-1.5 px-2.5 text-right font-semibold">Total a pagar</th>
                      <th className="py-1.5 px-2.5 text-right font-semibold">Saldo rest.</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-amber-200/60 text-amber-950">
                    {openingPreviewSchedule.map((row) => (
                      <tr
                        key={row.installment_number}
                        className={row.installment_number === 1 ? 'bg-amber-100/40 font-semibold' : ''}
                      >
                        <td className="py-1.5 px-2.5">
                          {row.installment_number}. {row.month_label}
                        </td>
                        <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">
                          {formatPEN(row.principal_cents)}
                        </td>
                        <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">
                          {formatPEN(row.interest_cents + row.prior_interest_cents)}
                        </td>
                        <td className="py-1.5 px-2.5 text-right font-mono tabular-nums font-bold">
                          {formatPEN(row.total_due_cents)}
                        </td>
                        <td className="py-1.5 px-2.5 text-right font-mono tabular-nums text-amber-800">
                          {formatPEN(row.remaining_principal_after_cents)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-600 leading-relaxed">
            <strong>Pago en la 1ª reunión de Enero:</strong> la Cuota 1 incluye el 3% de interés de Enero sobre el capital anterior (más cualquier interés pendiente del año pasado). Para anular un saldo anterior, guarde ambos campos en <span className="font-mono">0.00</span>.
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 text-xs font-semibold text-white bg-emerald-800 hover:bg-emerald-900 rounded-lg disabled:opacity-50"
            >
              Guardar plan y saldo
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
