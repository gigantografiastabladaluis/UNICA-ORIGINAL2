import React, { useMemo, useState } from 'react';
import { Lock, Receipt, ThumbsDown, ThumbsUp } from 'lucide-react';
import type { BoardRole, FullAppState, PaymentMethod } from '../types';
import { expenseStatusLabel, formatDateES, formatPEN, MONTH_NAMES_ES, roleLabel } from '../lib/format';
import { checkDietaMonthAllowed } from '../lib/unicaEngine';

interface GastosDietasViewProps {
  state: FullAppState;
  currentRole: BoardRole;
  onAction: (url: string, method: 'POST', body: Record<string, unknown>, offlineSummary?: string) => Promise<void>;
}

export const GastosDietasView: React.FC<GastosDietasViewProps> = ({ state, currentRole, onAction }) => {
  const defaultMonth = Math.min(12, Math.max(1, state.meetings[state.meetings.length - 1]?.month || 1));
  const [dietaMonth, setDietaMonth] = useState<number>(defaultMonth);
  const [dietaAmounts, setDietaAmounts] = useState<Record<BoardRole, string>>({
    presidente: (state.organization.default_dieta_cents / 100).toFixed(2),
    tesorero: (state.organization.default_dieta_cents / 100).toFixed(2),
    secretario: (state.organization.default_dieta_cents / 100).toFixed(2),
  });

  const [expForm, setExpForm] = useState({
    month: defaultMonth,
    concept: '',
    category: 'Materiales',
    amount_soles: '',
    expense_date: new Date().toISOString().slice(0, 10),
    payment_method: 'efectivo' as PaymentMethod,
    voucher_number: '',
  });

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);

  const monthDietas = useMemo(
    () => state.dietas.filter((d) => d.month === dietaMonth),
    [state.dietas, dietaMonth]
  );

  const dietaMonthCheck = useMemo(
    () => checkDietaMonthAllowed(state.meetings, state.cycle.year, dietaMonth),
    [state.meetings, state.cycle.year, dietaMonth]
  );

  const runOp = async (url: string, body: Record<string, unknown>, okMsg: string, offlineSummary?: string) => {
    setFeedback(null);
    setBusy(true);
    try {
      await onAction(url, 'POST', body, offlineSummary);
      setFeedback({ type: 'ok', msg: okMsg });
    } catch (err) {
      setFeedback({ type: 'err', msg: err instanceof Error ? err.message : 'Error al registrar gasto/dieta.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {feedback && (
        <div
          className={`p-3 rounded-lg text-xs border ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          {feedback.msg}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Monthly Board Dietas */}
        <div className="xl:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-slate-900">Dietas Mensuales de la Directiva</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Importe habitual S/ 10.00 por directivo (editable). Se descuentan antes de la ganancia neta anual, independientes de la reserva del 10%.
              </p>
            </div>
            <select
              value={dietaMonth}
              onChange={(e) => setDietaMonth(Number(e.target.value))}
              className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white font-medium"
            >
              {MONTH_NAMES_ES.map((m, i) => {
                const mNum = i + 1;
                const check = checkDietaMonthAllowed(state.meetings, state.cycle.year, mNum);
                return (
                  <option key={m} value={mNum}>
                    {m} {state.cycle.year}
                    {!check.allowed ? ` · ${check.shortLockLabel}` : ''}
                  </option>
                );
              })}
            </select>
          </div>

          {!dietaMonthCheck.allowed && (
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-950 flex items-start gap-2">
              <Lock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>{dietaMonthCheck.reason}</span>
            </div>
          )}

          <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
            {(['presidente', 'tesorero', 'secretario'] as BoardRole[]).map((role) => {
              const boardUser = state.board_users.find((u) => u.role === role);
              const existing = monthDietas.find((d) => d.role === role);
              const isDietaLocked = !dietaMonthCheck.allowed;

              return (
                <div key={role} className="p-3.5 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold text-slate-900">{roleLabel(role)}</div>
                    <div className="text-xs text-slate-600">{boardUser?.full_name || roleLabel(role)}</div>
                    <div className="text-[11px] text-slate-400">
                      {existing
                        ? `Registrada: ${formatPEN(existing.amount_cents)} (${formatDateES(existing.paid_date)})`
                        : 'Pendiente de registro este mes'}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      disabled={busy || isDietaLocked}
                      value={
                        existing && dietaAmounts[role] === (state.organization.default_dieta_cents / 100).toFixed(2)
                          ? (existing.amount_cents / 100).toFixed(2)
                          : dietaAmounts[role]
                      }
                      onChange={(e) => setDietaAmounts({ ...dietaAmounts, [role]: e.target.value })}
                      className="w-24 px-2.5 py-1.5 text-right font-mono text-xs border border-slate-300 rounded-md disabled:bg-slate-100 disabled:text-slate-400"
                    />
                    <button
                      type="button"
                      disabled={busy || isDietaLocked}
                      onClick={() => {
                        if (isDietaLocked) return;
                        runOp(
                          '/api/dietas',
                          {
                            month: dietaMonth,
                            role,
                            beneficiary_name: boardUser?.full_name || roleLabel(role),
                            amount_soles: Number(dietaAmounts[role]),
                            payment_method: 'efectivo',
                          },
                          `Dieta de ${roleLabel(role)} (${MONTH_NAMES_ES[dietaMonth - 1]}) guardada.`
                        );
                      }}
                      className="px-3 py-1.5 bg-emerald-800 hover:bg-emerald-900 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold rounded-md whitespace-nowrap"
                    >
                      {isDietaLocked ? 'Caja cerrada' : existing ? 'Actualizar' : 'Pagar dieta'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Occasional Expenses Form (Requires President Approval) */}
        <div className="xl:col-span-6 bg-white border border-slate-200 rounded-xl p-5">
          <h3 className="text-base font-semibold text-slate-900">Registrar Gasto Ocasional</h3>
          <p className="text-xs text-slate-500 mt-0.5 mb-4">
            Impresiones, materiales, movilidad o refrigerios. Basta con la aprobación del Presidente.
          </p>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              runOp(
                '/api/expenses',
                expForm,
                currentRole === 'presidente'
                  ? 'Gasto registrado y aprobado por el Presidente.'
                  : 'Gasto registrado. Queda pendiente de aprobación del Presidente.',
                `Gasto: ${expForm.concept} (S/ ${expForm.amount_soles})`
              ).then(() => setExpForm({ ...expForm, concept: '', amount_soles: '', voucher_number: '' }));
            }}
            className="space-y-3.5"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Concepto</label>
                <input
                  type="text"
                  required
                  value={expForm.concept}
                  onChange={(e) => setExpForm({ ...expForm, concept: e.target.value })}
                  placeholder="Ej. Impresión de boletas / Movilidad"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Categoría</label>
                <select
                  value={expForm.category}
                  onChange={(e) => setExpForm({ ...expForm, category: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="Materiales">Materiales</option>
                  <option value="Impresiones">Impresiones</option>
                  <option value="Movilidad">Movilidad</option>
                  <option value="Refrigerios">Refrigerios</option>
                  <option value="Otros">Otros gastos autorizados</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Mes</label>
                <select
                  value={expForm.month}
                  onChange={(e) => setExpForm({ ...expForm, month: Number(e.target.value) })}
                  className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                >
                  {MONTH_NAMES_ES.map((m, i) => (
                    <option key={m} value={i + 1}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Importe (S/)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.10"
                  required
                  value={expForm.amount_soles}
                  onChange={(e) => setExpForm({ ...expForm, amount_soles: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Fecha</label>
                <input
                  type="date"
                  required
                  value={expForm.expense_date}
                  onChange={(e) => setExpForm({ ...expForm, expense_date: e.target.value })}
                  className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Comprobante / Boleta</label>
                <input
                  type="text"
                  value={expForm.voucher_number}
                  onChange={(e) => setExpForm({ ...expForm, voucher_number: e.target.value })}
                  placeholder="Opcional"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Medio de pago</label>
                <select
                  value={expForm.payment_method}
                  onChange={(e) => setExpForm({ ...expForm, payment_method: e.target.value as PaymentMethod })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="efectivo">Efectivo</option>
                  <option value="transferencia">Transferencia</option>
                  <option value="digital">Digital</option>
                </select>
              </div>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-emerald-800 hover:bg-emerald-900 text-white text-xs font-semibold rounded-lg"
            >
              <Receipt className="w-4 h-4" />
              {currentRole === 'presidente'
                ? 'Registrar y aprobar gasto'
                : 'Registrar gasto para aprobación del Presidente'}
            </button>
          </form>
        </div>
      </div>

      {/* Occasional Expenses Approval & Ledger Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">
            Registro de Gastos Ocasionales (Aprobación del Presidente)
          </h3>
          <span className="text-xs font-mono text-slate-600">
            Total dietas + gastos aprobados: {formatPEN(state.kpis.period_expenses_cents)}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2.5 px-4 text-left font-semibold">Fecha / Mes</th>
                <th className="py-2.5 px-4 text-left font-semibold">Concepto</th>
                <th className="py-2.5 px-4 text-left font-semibold">Comprobante</th>
                <th className="py-2.5 px-4 text-right font-semibold">Importe</th>
                <th className="py-2.5 px-4 text-left font-semibold">Visto Presidente</th>
                <th className="py-2.5 px-4 text-left font-semibold">Estado</th>
                <th className="py-2.5 px-4 text-right font-semibold">Autorizar</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {state.expenses.map((ex) => (
                <tr key={ex.id}>
                  <td className="py-2.5 px-4 whitespace-nowrap">
                    <div className="font-mono text-slate-700">{formatDateES(ex.expense_date)}</div>
                    <div className="text-[11px] text-slate-400">{MONTH_NAMES_ES[ex.month - 1]}</div>
                  </td>
                  <td className="py-2.5 px-4">
                    <div className="font-medium text-slate-900">{ex.concept}</div>
                    <div className="text-[11px] text-slate-500">{ex.category} · {ex.created_by_name}</div>
                  </td>
                  <td className="py-2.5 px-4 font-mono text-slate-600">{ex.voucher_number || '—'}</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                    {formatPEN(ex.amount_cents)}
                  </td>
                  <td className="py-2.5 px-4 text-slate-600">
                    {ex.vote_presidente === 1
                      ? 'Aprobado'
                      : ex.vote_presidente === 0
                      ? 'Rechazado'
                      : 'Pendiente'}
                  </td>
                  <td className="py-2.5 px-4">
                    <span
                      className={`font-medium ${
                        ex.status === 'aprobado'
                          ? 'text-emerald-700'
                          : ex.status === 'rechazado'
                          ? 'text-rose-700'
                          : 'text-amber-700'
                      }`}
                    >
                      {expenseStatusLabel(ex.status)}
                    </span>
                  </td>
                  <td className="py-2.5 px-4 text-right whitespace-nowrap">
                    {ex.status === 'pendiente' && (
                      currentRole === 'presidente' ? (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              runOp(
                                `/api/expenses/${ex.id}/vote`,
                                { vote: true, as_role: 'presidente' },
                                'Gasto ocasional aprobado por el Presidente.'
                              )
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 rounded font-medium"
                          >
                            <ThumbsUp className="w-3 h-3" /> Aprobar
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              runOp(
                                `/api/expenses/${ex.id}/vote`,
                                { vote: false, as_role: 'presidente' },
                                'Gasto ocasional rechazado por el Presidente.'
                              )
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-800 rounded font-medium"
                          >
                            <ThumbsDown className="w-3 h-3" /> Rechazar
                          </button>
                        </div>
                      ) : (
                        <span className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-md font-medium">
                          Requiere aprobación del Presidente
                        </span>
                      )
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
