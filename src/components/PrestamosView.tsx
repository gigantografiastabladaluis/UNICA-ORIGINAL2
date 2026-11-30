import React, { useEffect, useMemo, useState } from 'react';
import { Calculator, Check, History, Lock, Send, ThumbsDown, ThumbsUp, Trash2 } from 'lucide-react';
import type { BoardRole, FullAppState, MemberFinancialSummary } from '../types';
import { formatDateES, formatPEN, loanStatusLabel, MONTH_NAMES_ES, paymentMethodLabel } from '../lib/format';
import { checkLoanRequestMonthAllowed, checkMemberMonthlyLoanLimit } from '../lib/unicaEngine';
import { OpeningBalanceModal } from './OpeningBalanceModal';

interface PrestamosViewProps {
  state: FullAppState;
  currentRole: BoardRole;
  onGoToPayMember?: (memberId: number) => void;
  onAction: (
    url: string,
    method: 'POST' | 'PUT' | 'DELETE',
    body: Record<string, unknown>,
    offlineSummary?: string
  ) => Promise<void>;
}

export const PrestamosView: React.FC<PrestamosViewProps> = ({
  state,
  currentRole,
  onAction,
}) => {
  const activeMembers = useMemo(
    () => state.member_summaries.filter((ms) => ms.member.status === 'activo'),
    [state.member_summaries]
  );

  const lastMeeting = state.meetings[state.meetings.length - 1];
  const currentMonthDefault = Math.min(12, Math.max(1, lastMeeting?.month || 1));
  const defaultLoanReqMonth =
    lastMeeting?.status === 'cerrada'
      ? Math.min(12, lastMeeting.month + 1)
      : currentMonthDefault;

  // New Request Form
  const [reqForm, setReqForm] = useState({
    member_id: activeMembers[0]?.member.id || 0,
    month: defaultLoanReqMonth,
    requested_soles: '1000',
    term_months: 6,
    purpose: '',
    credit_evaluation_note: '',
  });

  // Opening Balance Modal (Prior-Year Carry-Over Debt)
  const [openingModalOpen, setOpeningModalOpen] = useState(false);
  const [openingTargetMember, setOpeningTargetMember] = useState<MemberFinancialSummary | null>(null);

  useEffect(() => {
    if (
      activeMembers.length > 0 &&
      !activeMembers.some((ms) => ms.member.id === reqForm.member_id)
    ) {
      setReqForm((prev) => ({ ...prev, member_id: activeMembers[0].member.id }));
    }
  }, [activeMembers, reqForm.member_id]);

  const [accrualMonth, setAccrualMonth] = useState<number>(currentMonthDefault);
  const [busy, setBusy] = useState(false);
  const [confirmRemoveLoanId, setConfirmRemoveLoanId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);

  const openPriorBalanceModal = (ms?: MemberFinancialSummary) => {
    const target = ms || state.member_summaries[0];
    if (!target) {
      setFeedback({ type: 'err', msg: 'Primero registre al menos un socio en el módulo Socios.' });
      return;
    }
    setOpeningTargetMember(target);
    setOpeningModalOpen(true);
  };

  const selectedReqMember = useMemo(
    () => state.member_summaries.find((ms) => ms.member.id === reqForm.member_id),
    [state.member_summaries, reqForm.member_id]
  );

  const reqMonthCheck = useMemo(
    () => checkLoanRequestMonthAllowed(state.meetings, state.cycle.year, reqForm.month),
    [state.meetings, state.cycle.year, reqForm.month]
  );

  const reqMonthlyLimitCheck = useMemo(
    () =>
      checkMemberMonthlyLoanLimit(
        state.loan_requests,
        reqForm.member_id,
        state.cycle.year,
        reqForm.month
      ),
    [state.loan_requests, reqForm.member_id, state.cycle.year, reqForm.month]
  );

  const reqBlockedReason = !reqMonthCheck.allowed
    ? reqMonthCheck.reason
    : !reqMonthlyLimitCheck.allowed
    ? reqMonthlyLimitCheck.reason
    : null;
  const reqBlockedShortLabel = !reqMonthCheck.allowed
    ? reqMonthCheck.shortLockLabel
    : !reqMonthlyLimitCheck.allowed
    ? reqMonthlyLimitCheck.shortLockLabel
    : null;

  const reqMemberAvailability = useMemo(() => {
    const map = new Map<number, boolean>();
    let available = 0;
    let blocked = 0;
    for (const ms of activeMembers) {
      const check = checkMemberMonthlyLoanLimit(
        state.loan_requests,
        ms.member.id,
        state.cycle.year,
        reqForm.month
      );
      map.set(ms.member.id, check.allowed);
      if (check.allowed) available += 1;
      else blocked += 1;
    }
    return { map, available, blocked };
  }, [activeMembers, state.loan_requests, state.cycle.year, reqForm.month]);

  const priorPendingLock = state.kpis.prior_cycle_pending_liquidations_count > 0;

  const runAction = async (
    url: string,
    body: Record<string, unknown>,
    okMsg: string,
    offlineSummary?: string,
    method: 'POST' | 'PUT' | 'DELETE' = 'POST'
  ): Promise<boolean> => {
    setFeedback(null);
    setBusy(true);
    try {
      await onAction(url, method, body, offlineSummary);
      setFeedback({ type: 'ok', msg: okMsg });
      return true;
    } catch (err) {
      setFeedback({ type: 'err', msg: err instanceof Error ? err.message : 'Error en operación.' });
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Bar + Prior Balance + Monthly 3% Accrual Control */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="text-base font-semibold text-slate-900">
            Solicitudes y Aprobación ({state.loan_requests.filter((r) => r.status === 'solicitado' || r.status === 'aprobado').length})
          </h3>
          <button
            type="button"
            disabled={busy || state.member_summaries.length === 0}
            onClick={() => openPriorBalanceModal()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <History className="w-3.5 h-3.5" />
            Saldo año anterior
          </button>
        </div>

        {/* Accrue Monthly 3% Simple Interest */}
        <div className="flex items-center gap-2 bg-white border border-slate-200 rounded-lg p-1.5">
          <select
            value={accrualMonth}
            onChange={(e) => setAccrualMonth(Number(e.target.value))}
            className="text-xs px-2 py-1.5 bg-transparent font-medium text-slate-700 focus:outline-none"
          >
            {MONTH_NAMES_ES.map((m, i) => (
              <option key={m} value={i + 1}>
                Devengar 3% — {m}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              runAction(
                '/api/loans/accrue-interest',
                { month: accrualMonth },
                `Se devengó el 3% de interés simple para ${MONTH_NAMES_ES[accrualMonth - 1]} (nuevos desembolsos pasan al siguiente mes).`
              )
            }
            className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-800 hover:bg-emerald-900 text-white text-xs font-semibold rounded-md whitespace-nowrap shrink-0"
          >
            <Calculator className="w-3.5 h-3.5" />
            Generar interés 3%
          </button>
        </div>
      </div>

      {priorPendingLock && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 flex items-center gap-3 text-xs text-rose-900">
          <Lock className="w-4 h-4 text-rose-700 shrink-0" />
          <span>
            <strong>Desembolsos bloqueados:</strong> existen {state.kpis.prior_cycle_pending_liquidations_count} liquidación(es)
            pendiente(s) del ciclo anterior. Se permite recibir pagos y evaluar solicitudes, pero no entregar nuevos desembolsos hasta cancelarlas.
          </span>
        </div>
      )}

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

      {/* Loan Requests, Indicative Evaluation, President Approval & Disbursement */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
          <div className="xl:col-span-4 bg-white border border-slate-200 rounded-xl p-5">
            <h3 className="text-base font-semibold text-slate-900 mb-1">Nueva Solicitud de Préstamo</h3>
            <p className="text-xs text-slate-500 mb-4">
              Requiere evaluación crediticia; basta la aprobación del Presidente para aprobar y desembolsar automáticamente.
            </p>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (reqBlockedReason) {
                  setFeedback({
                    type: 'err',
                    msg: reqBlockedReason,
                  });
                  return;
                }
                runAction(
                  '/api/loans/request',
                  reqForm,
                  'Solicitud de préstamo registrada para votación de la directiva.',
                  `Solicitud préstamo ${reqForm.requested_soles} soles`
                ).then((ok) => {
                  if (!ok) return;
                  setReqForm((prev) => ({
                    ...prev,
                    purpose: '',
                    credit_evaluation_note: '',
                  }));
                });
              }}
              className="space-y-3.5"
            >
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-xs font-medium text-slate-700">Socio solicitante</label>
                  <span className="text-[11px] text-slate-500">
                    {reqMemberAvailability.available} disponible{reqMemberAvailability.available === 1 ? '' : 's'}
                    {reqMemberAvailability.blocked > 0
                      ? ` · ${reqMemberAvailability.blocked} ya solicitó en ${MONTH_NAMES_ES[reqForm.month - 1]}`
                      : ''}
                  </span>
                </div>
                <select
                  value={reqForm.member_id}
                  onChange={(e) => setReqForm({ ...reqForm, member_id: Number(e.target.value) })}
                  className={`w-full px-3 py-2 text-sm border border-slate-300 rounded-lg ${
                    !reqMonthlyLimitCheck.allowed ? 'bg-slate-100 text-slate-500' : 'bg-white'
                  }`}
                >
                  {activeMembers.map((ms) => {
                    const isAllowed = reqMemberAvailability.map.get(ms.member.id) ?? true;
                    const isDisabledOpt = !isAllowed;
                    return (
                      <option key={ms.member.id} value={ms.member.id} disabled={isDisabledOpt}>
                        {ms.member.code} — {ms.member.last_names}, {ms.member.first_names}
                        {isDisabledOpt ? ` (Ya solicitó en ${MONTH_NAMES_ES[reqForm.month - 1]})` : ''}
                      </option>
                    );
                  })}
                </select>
              </div>

              {selectedReqMember && (
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs space-y-1">
                  <div className="font-semibold text-slate-900">Evaluación crediticia orientativa:</div>
                  <div className="flex justify-between text-slate-600">
                    <span>Capital en acciones ({selectedReqMember.total_shares} acc.):</span>
                    <span className="font-mono font-medium">{formatPEN(selectedReqMember.share_capital_cents)}</span>
                  </div>
                  <div className="flex justify-between text-slate-600">
                    <span>Rango orientativo (2x – 3x):</span>
                    <span className="font-mono font-semibold text-emerald-800">
                      {formatPEN(selectedReqMember.indicative_min_loan_cents)} –{' '}
                      {formatPEN(selectedReqMember.indicative_max_loan_cents)}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-600">
                    <span>Deuda vigente actual:</span>
                    <span className="font-mono text-amber-800">{formatPEN(selectedReqMember.total_debt_cents)}</span>
                  </div>
                  <div className="flex justify-between text-slate-600">
                    <span>Disponibilidad real en caja:</span>
                    <span className="font-mono">{formatPEN(state.kpis.available_cash_cents)}</span>
                  </div>
                  <div className="flex justify-between text-slate-600">
                    <span>Cumplimiento mínimo acciones:</span>
                    <span>{selectedReqMember.meets_min_compliance ? 'Al día' : 'Con meses bajo mínimo'}</span>
                  </div>
                  {selectedReqMember.principal_balance_cents > 0 && (() => {
                    const activeOpeningPending =
                      selectedReqMember.opening_remaining_principal_cents > 0
                        ? selectedReqMember.opening_schedule.filter(
                            (q) => (q.status ?? 'pendiente') === 'pendiente'
                          ).length
                        : 0;
                    const activeLoanSchedule = selectedReqMember.loan_schedules.find((ls) =>
                      ls.installments.some((q) => (q.status ?? 'pendiente') === 'pendiente')
                    );
                    const activeLoanPending = activeLoanSchedule
                      ? activeLoanSchedule.installments.filter(
                          (q) => (q.status ?? 'pendiente') === 'pendiente'
                        ).length
                      : 0;
                    const remCuotas = activeOpeningPending > 0 ? activeOpeningPending : activeLoanPending;
                    return (
                      <div className="mt-1.5 p-2 rounded bg-amber-50 border border-amber-200 text-[11px] text-amber-950">
                        <strong>Regla de consolidación:</strong> El socio ya mantiene un préstamo activo (
                        {formatPEN(selectedReqMember.principal_balance_cents)} de capital pendiente
                        {remCuotas > 0
                          ? `, ${remCuotas} ${remCuotas === 1 ? 'cuota restante' : 'cuotas restantes'}`
                          : ''}
                        ). Al desembolsarse, ambos préstamos se sumarán en uno solo y el saldo total se dividirá
                        entre las cuotas pendientes del primer préstamo.
                      </div>
                    );
                  })()}
                </div>
              )}

              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Mes</label>
                  <select
                    value={reqForm.month}
                    onChange={(e) => setReqForm({ ...reqForm, month: Number(e.target.value) })}
                    className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    {MONTH_NAMES_ES.map((m, idx) => (
                      <option key={m} value={idx + 1}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Monto (S/)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="10"
                    required
                    value={reqForm.requested_soles}
                    onChange={(e) => setReqForm({ ...reqForm, requested_soles: e.target.value })}
                    className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Cuotas (1–12)</label>
                  <select
                    value={reqForm.term_months}
                    onChange={(e) => setReqForm({ ...reqForm, term_months: Number(e.target.value) })}
                    className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-lg bg-white font-mono"
                  >
                    {Array.from({ length: 12 }, (_, idx) => idx + 1).map((n) => (
                      <option key={n} value={n}>
                        {n} {n === 1 ? 'cuota' : 'cuotas'}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Destino / Motivo</label>
                <input
                  type="text"
                  required
                  value={reqForm.purpose}
                  onChange={(e) => setReqForm({ ...reqForm, purpose: e.target.value })}
                  placeholder="Ej. Capital de trabajo / Campaña agrícola"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Criterio de evaluación</label>
                <textarea
                  rows={2}
                  value={reqForm.credit_evaluation_note}
                  onChange={(e) => setReqForm({ ...reqForm, credit_evaluation_note: e.target.value })}
                  placeholder="Antigüedad, puntualidad, garantías morales..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              {reqBlockedReason && (
                <div className="p-3 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-950 flex items-start gap-2">
                  <Lock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  <span>{reqBlockedReason}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={busy || Boolean(reqBlockedReason)}
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-emerald-800 hover:bg-emerald-900 disabled:opacity-50 text-white text-xs font-semibold rounded-lg"
              >
                <Send className="w-4 h-4" />
                {reqBlockedShortLabel || 'Registrar solicitud'}
              </button>
            </form>
          </div>

          {/* Requests List with Exclusive Presidente Approval & Automatic Disbursement */}
          <div className="xl:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 space-y-2">
              <h3 className="text-base font-semibold text-slate-900">
                Solicitudes, Aprobación del Presidente y Desembolsos
              </h3>
              {feedback && (
                <div
                  className={`p-2.5 rounded-lg text-xs border ${
                    feedback.type === 'ok'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-rose-50 border-rose-200 text-rose-800'
                  }`}
                >
                  {feedback.msg}
                </div>
              )}
            </div>
            <div className="divide-y divide-slate-100">
              {state.loan_requests.map((lr) => {
                const mem = state.members.find((m) => m.id === lr.member_id);
                const memSummary = state.member_summaries.find((ms) => ms.member.id === lr.member_id);
                const willMergeOnDisburse =
                  (lr.status === 'solicitado' || lr.status === 'aprobado') &&
                  (memSummary?.principal_balance_cents ?? 0) > 0;
                const lrMonthCheck = checkLoanRequestMonthAllowed(
                  state.meetings,
                  lr.cycle_year,
                  lr.month
                );
                const lrLimitCheck = checkMemberMonthlyLoanLimit(
                  state.loan_requests,
                  lr.member_id,
                  lr.cycle_year,
                  lr.month,
                  lr.id
                );
                const isBlockedByRule =
                  lr.status !== 'desembolsado' &&
                  lr.status !== 'rechazado' &&
                  (!lrMonthCheck.allowed || !lrLimitCheck.allowed);
                const lrBlockReason = !lrMonthCheck.allowed
                  ? lrMonthCheck.reason
                  : lrLimitCheck.reason;

                return (
                  <div key={lr.id} className="p-5 flex flex-col gap-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="text-xs text-slate-500 font-mono">
                          {lr.digital_confirmation_code} · {MONTH_NAMES_ES[lr.month - 1]} {lr.cycle_year} · Plazo {lr.term_months}m
                        </div>
                        <div className="text-sm font-bold text-slate-900 mt-0.5">
                          {mem ? `${mem.code} — ${mem.last_names}, ${mem.first_names}` : `Socio #${lr.member_id}`}
                        </div>
                        <div className="text-xs text-slate-600 mt-0.5">{lr.purpose}</div>
                        {lr.credit_evaluation_note && (
                          <div className="text-[11px] text-slate-500 mt-0.5">Eval.: {lr.credit_evaluation_note}</div>
                        )}
                        {willMergeOnDisburse && memSummary && (
                          <div className="text-[11px] text-amber-800 mt-1 font-medium">
                            Se consolidará al desembolsar con el préstamo vigente ({formatPEN(memSummary.principal_balance_cents)}) en sus cuotas pendientes.
                          </div>
                        )}
                      </div>

                      <div className="text-right">
                        <div className="text-base font-bold font-mono tabular-nums text-slate-900">
                          {formatPEN(lr.approved_cents)}
                        </div>
                        <div
                          className={`text-xs font-semibold mt-0.5 ${
                            lr.status === 'desembolsado'
                              ? 'text-emerald-700'
                              : lr.status === 'aprobado'
                              ? 'text-amber-700'
                              : lr.status === 'rechazado'
                              ? 'text-rose-700'
                              : 'text-slate-600'
                          }`}
                        >
                          {loanStatusLabel(lr.status)} ·{' '}
                          {lr.status === 'desembolsado' || lr.vote_presidente === 1
                            ? 'Aprobado por Presidente'
                            : lr.status === 'rechazado' || lr.vote_presidente === 0
                            ? 'Rechazado por Presidente'
                            : 'Pendiente de Presidente'}
                        </div>
                      </div>
                    </div>

                    {isBlockedByRule && (
                      <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-950 flex items-center gap-2">
                        <Lock className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                        <span>
                          Aprobación y desembolso bloqueados: {lrBlockReason}
                        </span>
                      </div>
                    )}

                    {/* Exclusive Presidente approval & automatic disbursement controls */}
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 text-xs">
                      <div className="flex flex-wrap items-center gap-3 text-slate-600">
                        <span>
                          Aprobación del Presidente:{' '}
                          <strong className="text-slate-900">
                            {lr.status === 'desembolsado' || lr.vote_presidente === 1
                              ? 'Aprobado'
                              : lr.status === 'rechazado' || lr.vote_presidente === 0
                              ? 'Rechazado'
                              : 'Pendiente'}
                          </strong>
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {lr.status !== 'rechazado' && (
                          <div className="inline-flex items-center gap-1.5 mr-1">
                            <span className="text-[11px] text-slate-500">Dividir:</span>
                            <select
                              disabled={busy}
                              aria-label={`Dividir préstamo ${lr.digital_confirmation_code} en cuotas`}
                              value={Math.min(12, Math.max(1, lr.term_months || 1))}
                              onChange={(e) => {
                                const nextTerm = Number(e.target.value);
                                runAction(
                                  `/api/loans/${lr.id}/term`,
                                  { term_months: nextTerm },
                                  `Cronograma de ${lr.digital_confirmation_code} dividido en ${nextTerm} ${
                                    nextTerm === 1 ? 'cuota' : 'cuotas'
                                  }.`
                                );
                              }}
                              className="px-2 py-1 text-[11px] font-semibold bg-slate-50 hover:bg-slate-100 text-slate-800 border border-slate-300 rounded-md"
                            >
                              {Array.from({ length: 12 }, (_, idx) => idx + 1).map((n) => (
                                <option key={n} value={n}>
                                  {n} {n === 1 ? 'cuota' : 'cuotas'}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                        {lr.status !== 'desembolsado' && (
                          currentRole === 'presidente' ? (
                            <>
                              <button
                                type="button"
                                disabled={busy || isBlockedByRule}
                                onClick={() =>
                                  runAction(
                                    `/api/loans/${lr.id}/vote`,
                                    {
                                      vote: true,
                                      as_role: 'presidente',
                                      payment_method: 'efectivo',
                                      disbursed_at: new Date().toISOString().slice(0, 10),
                                    },
                                    'Préstamo aprobado por el Presidente y desembolsado automáticamente. Generará 3% desde la próxima reunión mensual.'
                                  )
                                }
                                className="inline-flex items-center gap-1 px-3 py-1.5 bg-emerald-800 hover:bg-emerald-900 disabled:opacity-50 text-white rounded-md font-semibold"
                              >
                                <ThumbsUp className="w-3.5 h-3.5" /> Aprobar y desembolsar
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  runAction(
                                    `/api/loans/${lr.id}/vote`,
                                    { vote: false, as_role: 'presidente' },
                                    'Solicitud rechazada por el Presidente.'
                                  )
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 rounded-md font-medium"
                              >
                                <ThumbsDown className="w-3.5 h-3.5" /> Rechazar
                              </button>
                            </>
                          ) : (
                            <span className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-md font-medium">
                              Requiere aprobación del Presidente
                            </span>
                          )
                        )}

                        {lr.status === 'aprobado' && (
                          <button
                            type="button"
                            disabled={busy || priorPendingLock || isBlockedByRule}
                            onClick={() =>
                              runAction(
                                `/api/loans/${lr.id}/disburse`,
                                { payment_method: 'efectivo', disbursed_at: new Date().toISOString().slice(0, 10) },
                                'Préstamo desembolsado. Generará 3% desde la próxima reunión mensual.'
                              )
                            }
                            className="inline-flex items-center gap-1 px-3 py-1.5 bg-emerald-800 hover:bg-emerald-900 disabled:opacity-50 text-white rounded-md font-semibold"
                          >
                            <Check className="w-3.5 h-3.5" /> Entregar desembolso
                          </button>
                        )}

                        {lr.status !== 'desembolsado' && (
                          confirmRemoveLoanId === lr.id ? (
                            <div className="inline-flex items-center gap-1.5 bg-rose-50 border border-rose-200 px-2 py-1 rounded-md">
                              <span className="text-[11px] font-medium text-rose-900">¿Quitar?</span>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={async () => {
                                  await runAction(
                                    `/api/loans/${lr.id}`,
                                    {},
                                    `Solicitud ${lr.digital_confirmation_code} quitada del listado.`,
                                    undefined,
                                    'DELETE'
                                  );
                                  setConfirmRemoveLoanId(null);
                                }}
                                className="px-2 py-0.5 text-[11px] font-semibold bg-rose-700 hover:bg-rose-800 text-white rounded"
                              >
                                Confirmar
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setConfirmRemoveLoanId(null)}
                                className="px-1.5 py-0.5 text-[11px] font-medium text-slate-600 hover:text-slate-900"
                              >
                                Cancelar
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setConfirmRemoveLoanId(lr.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-slate-100 hover:bg-rose-50 text-slate-700 hover:text-rose-800 border border-slate-200 hover:border-rose-200 rounded-md font-medium"
                            >
                              <Trash2 className="w-3.5 h-3.5" /> Quitar
                            </button>
                          )
                        )}
                      </div>
                    </div>

                    {lr.status === 'desembolsado' && (
                      <div className="text-[11px] text-slate-500">
                        Desembolsado el {formatDateES(lr.disbursed_at)} · {paymentMethodLabel(lr.payment_method)} · Entregado por {lr.disbursed_by_name}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
      </div>

      <OpeningBalanceModal
        open={openingModalOpen}
        state={state}
        initialMember={openingTargetMember}
        busy={busy}
        onClose={() => setOpeningModalOpen(false)}
        onSave={async (payload, okMsg) => {
          await runAction('/api/loans/opening-balance', payload, okMsg);
        }}
      />
    </div>
  );
};
