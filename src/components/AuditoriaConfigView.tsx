import React, { useEffect, useState } from 'react';
import { AlertTriangle, Eye, History, MonitorSmartphone, PencilLine, RotateCcw, Save, ShieldAlert } from 'lucide-react';
import type { BoardUser, FullAppState, MemberPortalVisibility } from '../types';
import { apiFetch, getDefaultDeviceLabel, setDeviceLabel } from '../lib/offlineQueue';
import { formatDateES, formatDateTimeES, formatPEN, loanStatusLabel, MONTH_NAMES_ES, roleLabel } from '../lib/format';
import { DEFAULT_MEMBER_PORTAL_VISIBILITY, normalizeMemberPortalVisibility } from '../lib/unicaEngine';

interface AuditoriaConfigViewProps {
  state: FullAppState;
  currentUser: BoardUser;
  onRefreshState: () => Promise<void>;
}

export const AuditoriaConfigView: React.FC<AuditoriaConfigViewProps> = ({
  state,
  currentUser,
  onRefreshState,
}) => {
  const canCorrectOperations =
    currentUser.role === 'secretario' || currentUser.role === 'presidente';

  // Secretary Correction Tool (§18)
  const [opType, setOpType] = useState<'share_purchase' | 'loan_payment' | 'loan_request' | 'occasional_expense' | 'board_dieta'>('share_purchase');
  const [opId, setOpId] = useState<number>(state.share_purchases[0]?.id || 0);
  const [newQuantity, setNewQuantity] = useState<string>('10');
  const [newAmountSoles, setNewAmountSoles] = useState<string>('100');
  const [newMonth, setNewMonth] = useState<number>(state.share_purchases[0]?.month || 1);
  const [newDate, setNewDate] = useState<string>(state.share_purchases[0]?.operation_date || '');
  const [newTermMonths, setNewTermMonths] = useState<number>(6);
  const [newMemberId, setNewMemberId] = useState<number>(0);
  const [reason, setReason] = useState<string>('');

  // Organization Config
  const [orgForm, setOrgForm] = useState({
    name: state.organization.name,
    ruc_or_code: state.organization.ruc_or_code,
    location: state.organization.location,
    share_value_soles: (state.organization.share_value_cents / 100).toFixed(2),
    monthly_min_shares: state.organization.monthly_min_shares,
    initial_min_shares: state.organization.initial_min_shares,
    absence_fine_soles: (state.organization.absence_fine_cents / 100).toFixed(2),
    default_dieta_soles: (state.organization.default_dieta_cents / 100).toFixed(2),
  });

  // Personal Credentials & Device Label
  const [credForm, setCredForm] = useState({
    full_name: currentUser.full_name,
    phone: currentUser.phone,
    new_password: '',
    device_label: getDefaultDeviceLabel(),
  });

  // All 3 Board Officers (Presidente, Tesorero, Secretario)
  const buildBoardDrafts = (users: BoardUser[]) => {
    const order: Record<BoardUser['role'], number> = {
      presidente: 1,
      tesorero: 2,
      secretario: 3,
    };
    return [...users]
      .filter((u) => u.active === 1)
      .sort((a, b) => (order[a.role] ?? 99) - (order[b.role] ?? 99) || a.id - b.id)
      .map((u) => ({
        id: u.id,
        role: u.role,
        username: u.username,
        full_name: u.full_name,
        phone: u.phone || '',
      }));
  };

  const [boardDrafts, setBoardDrafts] = useState(() => buildBoardDrafts(state.board_users));

  useEffect(() => {
    setBoardDrafts(buildBoardDrafts(state.board_users));
  }, [state.board_users]);

  useEffect(() => {
    setCredForm((prev) => ({
      ...prev,
      full_name: currentUser.full_name,
      phone: currentUser.phone,
    }));
  }, [currentUser.full_name, currentUser.phone]);

  const [portalVisibility, setPortalVisibility] = useState<MemberPortalVisibility>(() =>
    normalizeMemberPortalVisibility(state.organization.portal_visibility)
  );

  useEffect(() => {
    setPortalVisibility(normalizeMemberPortalVisibility(state.organization.portal_visibility));
  }, [state.organization.portal_visibility]);

  const [sessions, setSessions] = useState<
    { device_id: string; device_label: string; created_at: string; last_seen_at: string; full_name: string; role: string }[]
  >([]);
  const [busy, setBusy] = useState(false);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [clearFromMonth, setClearFromMonth] = useState<number>(4);
  const [clearIncludeMembers, setClearIncludeMembers] = useState(false);
  const [confirmClearMonthsOpen, setConfirmClearMonthsOpen] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);
  const [visibilityFeedback, setVisibilityFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);

  useEffect(() => {
    apiFetch<{ sessions: typeof sessions }>('/api/auth/sessions')
      .then((res) => setSessions(res.sessions || []))
      .catch(() => {});
  }, []);

  const selectableOps: {
    id: number;
    month: number;
    cycleYear: number;
    date: string;
    quantity: number;
    amountSoles: string;
    memberId?: number;
    termMonths?: number;
    status?: string;
    label: string;
  }[] = (() => {
    if (opType === 'share_purchase') {
      return state.share_purchases.map((s) => {
        const m = state.members.find((x) => x.id === s.member_id);
        return {
          id: s.id,
          month: s.month,
          cycleYear: s.cycle_year,
          date: s.operation_date,
          quantity: s.quantity,
          amountSoles: (s.total_cents / 100).toFixed(2),
          label: `#${s.id} · ${MONTH_NAMES_ES[s.month - 1]} (${formatDateES(s.operation_date)}) · ${m?.code || s.member_id} · ${s.quantity} acc (${formatPEN(s.total_cents)})`,
        };
      });
    }
    if (opType === 'loan_payment') {
      return state.loan_payments.map((p) => {
        const m = state.members.find((x) => x.id === p.member_id);
        return {
          id: p.id,
          month: p.month,
          cycleYear: p.cycle_year,
          date: p.payment_date,
          quantity: 0,
          amountSoles: (p.amount_cents / 100).toFixed(2),
          label: `#${p.id} · ${MONTH_NAMES_ES[p.month - 1]} (${formatDateES(p.payment_date)}) · ${m?.code || p.member_id} · Pago ${formatPEN(p.amount_cents)}`,
        };
      });
    }
    if (opType === 'loan_request') {
      return state.loan_requests.map((lr) => {
        const m = state.members.find((x) => x.id === lr.member_id);
        const amountCents = lr.approved_cents > 0 ? lr.approved_cents : lr.requested_cents;
        return {
          id: lr.id,
          month: lr.month,
          cycleYear: lr.cycle_year,
          date: lr.disbursed_at || `${lr.cycle_year}-${String(lr.month).padStart(2, '0')}-15`,
          quantity: 0,
          amountSoles: (amountCents / 100).toFixed(2),
          memberId: lr.member_id,
          termMonths: lr.term_months,
          status: lr.status,
          label: `#${lr.id} · ${MONTH_NAMES_ES[lr.month - 1]} · ${m?.code || lr.member_id} · ${formatPEN(amountCents)} · ${lr.term_months}c · ${loanStatusLabel(lr.status)}`,
        };
      });
    }
    if (opType === 'occasional_expense') {
      return state.expenses.map((e) => ({
        id: e.id,
        month: e.month,
        cycleYear: e.cycle_year,
        date: e.expense_date,
        quantity: 0,
        amountSoles: (e.amount_cents / 100).toFixed(2),
        label: `#${e.id} · ${MONTH_NAMES_ES[e.month - 1]} · ${e.concept} (${formatPEN(e.amount_cents)})`,
      }));
    }
    return state.dietas.map((d) => ({
      id: d.id,
      month: d.month,
      cycleYear: d.cycle_year,
      date: d.paid_date,
      quantity: 0,
      amountSoles: (d.amount_cents / 100).toFixed(2),
      label: `#${d.id} · ${MONTH_NAMES_ES[d.month - 1]} · Dieta ${roleLabel(d.role)} (${formatPEN(d.amount_cents)})`,
    }));
  })();

  const selectedOp =
    selectableOps.find((o) => o.id === opId) || selectableOps[0] || null;

  useEffect(() => {
    if (!selectedOp) return;
    setNewMonth(selectedOp.month);
    setNewDate(selectedOp.date);
    if (selectedOp.memberId !== undefined) {
      setNewMemberId(selectedOp.memberId);
    }
    if (selectedOp.termMonths) {
      setNewTermMonths(selectedOp.termMonths);
    }
    if (opType === 'share_purchase') {
      setNewQuantity(String(selectedOp.quantity));
    } else {
      setNewAmountSoles(selectedOp.amountSoles);
    }
  }, [
    opType,
    selectedOp?.id,
    selectedOp?.month,
    selectedOp?.date,
    selectedOp?.quantity,
    selectedOp?.amountSoles,
    selectedOp?.memberId,
    selectedOp?.termMonths,
  ]);

  const handleCorrect = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setBusy(true);
    try {
      await apiFetch('/api/corrections', {
        method: 'POST',
        body: JSON.stringify({
          operation_type: opType,
          operation_id: selectedOp?.id || opId,
          new_quantity: Number(newQuantity),
          new_amount_soles: Number(newAmountSoles),
          new_month:
            opType === 'share_purchase' || opType === 'loan_payment' || opType === 'loan_request'
              ? newMonth
              : undefined,
          new_date:
            opType === 'share_purchase' ||
            opType === 'loan_payment' ||
            (opType === 'loan_request' && selectedOp?.status === 'desembolsado')
              ? newDate
              : undefined,
          new_term_months: opType === 'loan_request' ? newTermMonths : undefined,
          new_member_id: opType === 'loan_request' ? newMemberId : undefined,
          reason,
        }),
      });
      await onRefreshState();
      setReason('');
      setFeedback({
        type: 'ok',
        msg: 'Corrección registrada en auditoría y saldos derivados recalculados automáticamente.',
      });
    } catch (err) {
      setFeedback({ type: 'err', msg: err instanceof Error ? err.message : 'Error en corrección.' });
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

      {/* Secretary Corrections & Audit Trail (§18) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-start justify-between gap-2 mb-3">
            <div>
              <h3 className="text-base font-semibold text-slate-900">Corrección de Operaciones</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Autorizado para el Presidente y el Secretario (incluso tras cierres aprobados). Conserva evidencia original y recalcula saldos.
              </p>
            </div>
            <PencilLine className="w-5 h-5 text-slate-400 shrink-0" />
          </div>

          {!canCorrectOperations ? (
            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600 flex items-start gap-2.5">
              <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>
                Sesión actual: <strong>{roleLabel(currentUser.role)}</strong>. Únicamente las cuentas de{' '}
                <strong>Presidente</strong> o <strong>Secretario</strong> pueden ejecutar correcciones auditadas sobre operaciones registradas.
              </span>
            </div>
          ) : (
            <form onSubmit={handleCorrect} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Tipo de operación</label>
                <select
                  value={opType}
                  onChange={(e) => {
                    const next = e.target.value as typeof opType;
                    setOpType(next);
                    setOpId(0);
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="share_purchase">Compra de acciones</option>
                  <option value="loan_payment">Pago de préstamo</option>
                  <option value="loan_request">Solicitud / Préstamo</option>
                  <option value="occasional_expense">Gasto ocasional</option>
                  <option value="board_dieta">Dieta de directivo</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Registro original a corregir</label>
                <select
                  value={opId || selectableOps[0]?.id || 0}
                  onChange={(e) => setOpId(Number(e.target.value))}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white font-mono"
                >
                  {selectableOps.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>

              {opType === 'loan_request' && selectedOp && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Socio destinatario del préstamo
                  </label>
                  <select
                    value={newMemberId || selectedOp.memberId || 0}
                    onChange={(e) => setNewMemberId(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    {state.members
                      .filter((m) => m.status === 'activo' || m.id === selectedOp.memberId)
                      .map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.code} — {m.last_names}, {m.first_names}
                        </option>
                      ))}
                  </select>
                </div>
              )}

              {(opType === 'share_purchase' || opType === 'loan_payment' || opType === 'loan_request') && selectedOp && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Mes asignado
                    </label>
                    <select
                      value={newMonth}
                      onChange={(e) => setNewMonth(Number(e.target.value))}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                    >
                      {MONTH_NAMES_ES.map((mName, idx) => (
                        <option key={idx + 1} value={idx + 1}>
                          {mName}
                        </option>
                      ))}
                    </select>
                  </div>
                  {(opType !== 'loan_request' || selectedOp.status === 'desembolsado') ? (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        {opType === 'share_purchase'
                          ? 'Fecha de operación'
                          : opType === 'loan_payment'
                          ? 'Fecha de pago'
                          : 'Fecha de desembolso'}
                      </label>
                      <input
                        type="date"
                        required
                        value={newDate}
                        onChange={(e) => {
                          const val = e.target.value;
                          setNewDate(val);
                          if (/^\d{4}-\d{2}-\d{2}$/.test(val)) {
                            const y = Number(val.slice(0, 4));
                            const m = Number(val.slice(5, 7));
                            if (y === selectedOp.cycleYear && m >= 1 && m <= 12) {
                              setNewMonth(m);
                            }
                          }
                        }}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white font-mono"
                      />
                    </div>
                  ) : (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Plazo (cuotas 1–12)
                      </label>
                      <select
                        value={newTermMonths}
                        onChange={(e) => setNewTermMonths(Number(e.target.value))}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white font-mono"
                      >
                        {Array.from({ length: 12 }, (_, idx) => idx + 1).map((n) => (
                          <option key={n} value={n}>
                            {n} {n === 1 ? 'cuota' : 'cuotas'}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}

              {opType === 'share_purchase' ? (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Cantidad de acciones</label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    required
                    value={newQuantity}
                    onChange={(e) => setNewQuantity(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                </div>
              ) : opType === 'loan_request' && selectedOp?.status === 'desembolsado' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Monto (S/)</label>
                    <input
                      type="number"
                      step="0.01"
                      min="1"
                      required
                      value={newAmountSoles}
                      onChange={(e) => setNewAmountSoles(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Plazo (cuotas 1–12)
                    </label>
                    <select
                      value={newTermMonths}
                      onChange={(e) => setNewTermMonths(Number(e.target.value))}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white font-mono"
                    >
                      {Array.from({ length: 12 }, (_, idx) => idx + 1).map((n) => (
                        <option key={n} value={n}>
                          {n} {n === 1 ? 'cuota' : 'cuotas'}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {opType === 'loan_request' ? 'Monto solicitado (S/)' : 'Importe (S/)'}
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={newAmountSoles}
                    onChange={(e) => setNewAmountSoles(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Motivo obligatorio de corrección</label>
                <textarea
                  rows={2}
                  required
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Explique la causa del ajuste de auditoría..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <button
                type="submit"
                disabled={busy || selectableOps.length === 0}
                className="w-full py-2.5 px-4 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg"
              >
                Aplicar corrección y recalcular saldos
              </button>
            </form>
          )}
        </div>

        {/* Immutable Audit Log */}
        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h3 className="text-base font-semibold text-slate-900">Bitácora de Auditoría de Correcciones</h3>
              <p className="text-xs text-slate-500">
                Conserva valor anterior, valor nuevo, usuario, dispositivo, fecha y saldos afectados.
              </p>
            </div>
            <History className="w-4 h-4 text-slate-400" />
          </div>

          {state.audit_corrections.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              No se han registrado correcciones sobre operaciones en el historial.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
              {state.audit_corrections.map((ac) => (
                <div key={ac.id} className="p-4 text-xs space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">{ac.affected_balances_summary}</span>
                    <span className="font-mono text-[11px] text-slate-400">{formatDateTimeES(ac.created_at)}</span>
                  </div>
                  <div className="text-slate-600">Motivo: {ac.reason}</div>
                  <div className="font-mono text-[11px] text-slate-500">
                    Anterior: {ac.previous_value} · Nuevo: {ac.new_value}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Responsable: {ac.user_name} ({roleLabel(ac.user_role)}) · Dispositivo: {ac.device_label}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Directivos de la UNICA (Presidente, Tesorero y Secretario) */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="mb-4">
          <h3 className="text-base font-semibold text-slate-900">
            Directivos de la UNICA
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Edite en un solo lugar los nombres y teléfonos de Presidente, Tesorero y Secretario. Se actualizarán en la pantalla de acceso y en los nuevos registros.
          </p>
        </div>

        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setFeedback(null);
            try {
              await apiFetch('/api/board-users', {
                method: 'PUT',
                body: JSON.stringify({
                  users: boardDrafts.map((d) => ({
                    id: d.id,
                    full_name: d.full_name,
                    phone: d.phone,
                  })),
                }),
              });
              await onRefreshState();
              setFeedback({
                type: 'ok',
                msg: 'Nombres y datos de los directivos actualizados correctamente.',
              });
            } catch (err) {
              setFeedback({
                type: 'err',
                msg: err instanceof Error ? err.message : 'No se pudieron actualizar los directivos.',
              });
            } finally {
              setBusy(false);
            }
          }}
          className="space-y-4"
        >
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {boardDrafts.map((officer, idx) => (
              <div
                key={officer.id}
                className="p-4 rounded-lg border border-slate-200 bg-slate-50/50 space-y-3"
              >
                <div className="flex items-center justify-between gap-2 border-b border-slate-200 pb-2">
                  <span className="text-xs font-bold text-slate-900">
                    {roleLabel(officer.role)}
                  </span>
                  <span className="text-[11px] font-mono text-slate-500">
                    {officer.username}
                  </span>
                </div>

                <div>
                  <label
                    htmlFor={`board-name-${officer.id}`}
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Nombre completo
                  </label>
                  <input
                    id={`board-name-${officer.id}`}
                    type="text"
                    required
                    maxLength={120}
                    value={officer.full_name}
                    onChange={(e) => {
                      const val = e.target.value;
                      setBoardDrafts((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, full_name: val } : item))
                      );
                    }}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  />
                </div>

                <div>
                  <label
                    htmlFor={`board-phone-${officer.id}`}
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Teléfono
                  </label>
                  <input
                    id={`board-phone-${officer.id}`}
                    type="text"
                    maxLength={30}
                    value={officer.phone}
                    onChange={(e) => {
                      const val = e.target.value;
                      setBoardDrafts((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, phone: val } : item))
                      );
                    }}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white font-mono"
                  />
                </div>
              </div>
            ))}
          </div>

          <button
            type="submit"
            disabled={busy || boardDrafts.length === 0}
            className="inline-flex items-center gap-2 px-4 py-2 bg-emerald-800 hover:bg-emerald-900 text-white text-xs font-semibold rounded-lg disabled:opacity-60 transition-colors"
          >
            <Save className="w-4 h-4" />
            Guardar nombres de directivos
          </button>
        </form>
      </div>

      {/* Visibilidad del Estado de Cuenta Personal (Socios) */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 mb-4">
          <div>
            <div className="flex items-center gap-2">
              <Eye className="w-4 h-4 text-emerald-800 shrink-0" />
              <h3 className="text-base font-semibold text-slate-900">
                Visibilidad del Estado de Cuenta Personal (Socios)
              </h3>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Seleccione qué recuadros superiores y módulos del menú hamburguesa pueden visualizar los socios al consultar su estado de cuenta con su teléfono.
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => setPortalVisibility({ ...DEFAULT_MEMBER_PORTAL_VISIBILITY })}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg whitespace-nowrap shrink-0 transition-colors"
          >
            Mostrar todo
          </button>
        </div>

        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setFeedback(null);
            setVisibilityFeedback(null);
            try {
              const res = await apiFetch<{
                portalSync?: { syncedCount: number; failedCount: number };
              }>('/api/config/portal-visibility', {
                method: 'PUT',
                body: JSON.stringify(portalVisibility),
              });
              await onRefreshState();
              const failedCount = res?.portalSync?.failedCount ?? 0;
              if (failedCount > 0) {
                const warnMsg = `Visibilidad guardada, pero ${failedCount} portal(es) de socio no pudieron sincronizarse por permisos o conflicto de propietario.`;
                setVisibilityFeedback({ type: 'err', msg: warnMsg });
                setFeedback({ type: 'err', msg: warnMsg });
              } else {
                const okMsg =
                  'Visibilidad del estado de cuenta personal actualizada y sincronizada para todos los socios.';
                setVisibilityFeedback({ type: 'ok', msg: okMsg });
                setFeedback({ type: 'ok', msg: okMsg });
              }
            } catch (err) {
              const errMsg =
                err instanceof Error ? err.message : 'No se pudo actualizar la visibilidad del portal.';
              setVisibilityFeedback({ type: 'err', msg: errMsg });
              setFeedback({ type: 'err', msg: errMsg });
            } finally {
              setBusy(false);
            }
          }}
          className="space-y-5"
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div className="p-4 rounded-lg border border-slate-200 bg-slate-50/50 space-y-2.5">
              <div className="text-xs font-bold text-slate-800 uppercase tracking-wider border-b border-slate-200 pb-2">
                Recuadros superiores (KPIs)
              </div>
              {(
                [
                  { key: 'show_kpi_shares', label: 'Acciones acumuladas' },
                  { key: 'show_kpi_share_capital', label: 'Capital en acciones' },
                  { key: 'show_kpi_loan_debt', label: 'Deuda de préstamos' },
                  { key: 'show_kpi_fines', label: 'Multas pendientes' },
                  { key: 'show_kpi_final_debt', label: 'Deuda Final' },
                ] as { key: keyof MemberPortalVisibility; label: string }[]
              ).map((item) => (
                <label
                  key={item.key}
                  className="flex items-center justify-between gap-3 py-1.5 px-2 rounded-md hover:bg-white cursor-pointer text-xs text-slate-700"
                >
                  <span className="font-medium">{item.label}</span>
                  <input
                    type="checkbox"
                    checked={portalVisibility[item.key]}
                    onChange={(e) =>
                      setPortalVisibility((prev) => ({ ...prev, [item.key]: e.target.checked }))
                    }
                    className="w-4 h-4 rounded border-slate-300 text-emerald-800 focus:ring-emerald-700"
                  />
                </label>
              ))}
            </div>

            <div className="p-4 rounded-lg border border-slate-200 bg-slate-50/50 space-y-2.5">
              <div className="text-xs font-bold text-slate-800 uppercase tracking-wider border-b border-slate-200 pb-2">
                Módulos del menú hamburguesa
              </div>
              {(
                [
                  { key: 'show_section_resumen', label: 'Resúmenes' },
                  { key: 'show_section_acciones', label: 'Acciones' },
                  { key: 'show_section_prestamos', label: 'Préstamos' },
                  { key: 'show_section_pagos', label: 'Pagos' },
                  { key: 'show_section_asistencia', label: 'Asistencia y Liquidación' },
                ] as { key: keyof MemberPortalVisibility; label: string }[]
              ).map((item) => (
                <label
                  key={item.key}
                  className="flex items-center justify-between gap-3 py-1.5 px-2 rounded-md hover:bg-white cursor-pointer text-xs text-slate-700"
                >
                  <span className="font-medium">{item.label}</span>
                  <input
                    type="checkbox"
                    checked={portalVisibility[item.key]}
                    onChange={(e) =>
                      setPortalVisibility((prev) => ({ ...prev, [item.key]: e.target.checked }))
                    }
                    className="w-4 h-4 rounded border-slate-300 text-emerald-800 focus:ring-emerald-700"
                  />
                </label>
              ))}
            </div>
          </div>

          {visibilityFeedback && (
            <div
              className={`p-3 rounded-lg text-xs border ${
                visibilityFeedback.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-rose-50 border-rose-200 text-rose-800'
              }`}
            >
              {visibilityFeedback.msg}
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-2 px-4 py-2 bg-emerald-800 hover:bg-emerald-900 text-white text-xs font-semibold rounded-lg disabled:opacity-60 transition-colors"
          >
            <Save className="w-4 h-4" />
            Guardar visibilidad del portal de socios
          </button>
        </form>
      </div>

      {/* Organization Parameters + Credentials & Devices */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-6 bg-white border border-slate-200 rounded-xl p-5">
          <h3 className="text-base font-semibold text-slate-900 mb-1">Configuración de la UNICA</h3>
          <p className="text-xs text-slate-500 mb-4">
            El valor de la acción aplica solo a operaciones nuevas; nunca altera el valor histórico ya registrado.
          </p>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setFeedback(null);
              try {
                await apiFetch('/api/config', { method: 'PUT', body: JSON.stringify(orgForm) });
                await onRefreshState();
                setFeedback({ type: 'ok', msg: 'Configuración de la organización actualizada.' });
              } catch (err) {
                setFeedback({ type: 'err', msg: err instanceof Error ? err.message : 'Error al guardar.' });
              } finally {
                setBusy(false);
              }
            }}
            className="space-y-3.5"
          >
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Nombre oficial de la UNICA</label>
              <input
                type="text"
                required
                value={orgForm.name}
                onChange={(e) => setOrgForm({ ...orgForm, name: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Código / Registro</label>
                <input
                  type="text"
                  value={orgForm.ruc_or_code}
                  onChange={(e) => setOrgForm({ ...orgForm, ruc_or_code: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Ubicación</label>
                <input
                  type="text"
                  value={orgForm.location}
                  onChange={(e) => setOrgForm({ ...orgForm, location: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Valor acción (S/)</label>
                <input
                  type="number"
                  step="0.01"
                  value={orgForm.share_value_soles}
                  onChange={(e) => setOrgForm({ ...orgForm, share_value_soles: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Mín. mensual (acc)</label>
                <input
                  type="number"
                  min="0.01"
                  step="any"
                  value={orgForm.monthly_min_shares}
                  onChange={(e) => setOrgForm({ ...orgForm, monthly_min_shares: Number(e.target.value) })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Mín. ingreso (acc)</label>
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={orgForm.initial_min_shares}
                  onChange={(e) => setOrgForm({ ...orgForm, initial_min_shares: Number(e.target.value) })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Multa inasistencia (S/)</label>
                <input
                  type="number"
                  step="0.01"
                  value={orgForm.absence_fine_soles}
                  onChange={(e) => setOrgForm({ ...orgForm, absence_fine_soles: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Dieta habitual (S/)</label>
                <input
                  type="number"
                  step="0.01"
                  value={orgForm.default_dieta_soles}
                  onChange={(e) => setOrgForm({ ...orgForm, default_dieta_soles: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="flex items-center gap-2 px-4 py-2 bg-emerald-800 hover:bg-emerald-900 text-white text-xs font-semibold rounded-lg"
            >
              <Save className="w-4 h-4" />
              Guardar configuración
            </button>
          </form>
        </div>

        {/* Credentials & Active Multi-Device Sessions */}
        <div className="xl:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-5">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Mi Cuenta y Dispositivos Conectados</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Una misma cuenta de directivo puede utilizarse desde múltiples equipos y celulares simultáneamente.
            </p>
          </div>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setFeedback(null);
              try {
                setDeviceLabel(credForm.device_label);
                await apiFetch('/api/auth/credentials', {
                  method: 'PUT',
                  body: JSON.stringify({
                    full_name: credForm.full_name,
                    phone: credForm.phone,
                    new_password: credForm.new_password || undefined,
                  }),
                });
                await onRefreshState();
                setCredForm({ ...credForm, new_password: '' });
                setFeedback({ type: 'ok', msg: 'Credenciales y nombre de dispositivo actualizados.' });
              } catch (err) {
                setFeedback({ type: 'err', msg: err instanceof Error ? err.message : 'Error al actualizar cuenta.' });
              } finally {
                setBusy(false);
              }
            }}
            className="space-y-3"
          >
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Nombre completo</label>
                <input
                  type="text"
                  required
                  value={credForm.full_name}
                  onChange={(e) => setCredForm({ ...credForm, full_name: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Teléfono</label>
                <input
                  type="text"
                  value={credForm.phone}
                  onChange={(e) => setCredForm({ ...credForm, phone: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Nombre de este dispositivo</label>
                <input
                  type="text"
                  value={credForm.device_label}
                  onChange={(e) => setCredForm({ ...credForm, device_label: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Nueva contraseña (opcional)</label>
                <input
                  type="password"
                  minLength={6}
                  value={credForm.new_password}
                  onChange={(e) => setCredForm({ ...credForm, new_password: e.target.value })}
                  placeholder="Mínimo 6 caracteres"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg"
            >
              Actualizar mi perfil y dispositivo
            </button>
          </form>

          <div className="pt-4 border-t border-slate-200">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-800 mb-2.5">
              <MonitorSmartphone className="w-4 h-4 text-slate-400" />
              Dispositivos recientes con sesión activa
            </div>
            <div className="space-y-2 max-h-40 overflow-y-auto text-xs">
              {sessions.map((s, idx) => (
                <div key={idx} className="flex items-center justify-between py-1.5 border-b border-slate-100">
                  <div>
                    <span className="font-medium text-slate-900">{s.device_label}</span>
                    <span className="text-slate-500"> · {s.full_name} ({s.role})</span>
                  </div>
                  <span className="font-mono text-[11px] text-slate-400">{formatDateTimeES(s.last_seen_at)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Partial Month Range Purge (e.g., Abril y Mayo) */}
      <div className="bg-white border border-amber-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Eliminar Registros Desde un Mes (Evaluación / Reproceso)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Borra todas las acciones, solicitudes y desembolsos de préstamos, pagos, intereses 3%, reuniones de caja, arqueos, asistencias, dietas, gastos, acuerdos y bitácoras registrados desde el mes elegido en adelante en el ciclo {state.cycle.year}, conservando intactos los meses anteriores y recalculando saldos y reportes.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <select
              value={clearFromMonth}
              onChange={(e) => setClearFromMonth(Number(e.target.value))}
              className="px-3 py-2 text-xs font-medium border border-slate-300 rounded-lg bg-white text-slate-800"
            >
              {MONTH_NAMES_ES.map((mName, idx) => (
                <option key={mName} value={idx + 1}>
                  Desde {mName} {idx + 1 < 12 ? `(${mName} a Diciembre)` : '(solo Diciembre)'}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmClearMonthsOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap"
            >
              <RotateCcw className="w-4 h-4" />
              Borrar desde {MONTH_NAMES_ES[clearFromMonth - 1]}
            </button>
          </div>
        </div>

        <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
          <input
            type="checkbox"
            checked={clearIncludeMembers}
            onChange={(e) => setClearIncludeMembers(e.target.checked)}
            className="rounded border-slate-300 text-amber-700 focus:ring-amber-600"
          />
          También eliminar socios cuya fecha de ingreso sea desde {MONTH_NAMES_ES[clearFromMonth - 1]} {state.cycle.year}
        </label>
      </div>

      {/* Clean Reset for Testing */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-base font-semibold text-slate-900">Reiniciar Datos de Prueba en Blanco</h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Elimina todos los socios, acciones, préstamos, pagos, reuniones, asistencias, gastos, cierres y bitácoras para comenzar una prueba limpia desde cero. Conserva las credenciales de los directivos y la configuración de la UNICA.
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => setConfirmResetOpen(true)}
          className="shrink-0 inline-flex items-center gap-2 px-4 py-2.5 bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 text-xs font-semibold rounded-lg transition-colors"
        >
          <RotateCcw className="w-4 h-4" />
          Vaciar registros y empezar en blanco
        </button>
      </div>

      {confirmClearMonthsOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-5 shadow-xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-amber-100 text-amber-800 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h4 className="text-sm font-semibold text-slate-900">
                  Confirmar eliminación desde {MONTH_NAMES_ES[clearFromMonth - 1]} {state.cycle.year}
                </h4>
                <p className="text-xs text-slate-600 mt-1">
                  Se eliminarán permanentemente todas las operaciones y reportes generados desde{' '}
                  <strong>{MONTH_NAMES_ES[clearFromMonth - 1]}</strong> en adelante (incluyendo{' '}
                  {clearFromMonth <= 4 ? 'Abril, Mayo y meses posteriores' : `${MONTH_NAMES_ES[clearFromMonth - 1]} y meses posteriores`}).{' '}
                  {clearFromMonth > 1
                    ? `Los registros de ${
                        clearFromMonth === 2
                          ? 'Enero'
                          : `Enero a ${MONTH_NAMES_ES[clearFromMonth - 2]}`
                      } permanecerán intactos y los saldos se recalcularán automáticamente.`
                    : 'Todos los meses del ciclo serán eliminados.'}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmClearMonthsOpen(false)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setFeedback(null);
                  try {
                    const res = await apiFetch<{ deletedCount: number; fromLabel: string }>(
                      '/api/admin/clear-months',
                      {
                        method: 'POST',
                        body: JSON.stringify({
                          cycle_year: state.cycle.year,
                          from_month: clearFromMonth,
                          include_members: clearIncludeMembers,
                        }),
                      }
                    );
                    await onRefreshState();
                    setConfirmClearMonthsOpen(false);
                    setFeedback({
                      type: 'ok',
                      msg: `Se eliminaron ${res.deletedCount} registros desde ${res.fromLabel} ${state.cycle.year} en adelante. Todos los saldos y reportes fueron recalculados.`,
                    });
                  } catch (err) {
                    setConfirmClearMonthsOpen(false);
                    setFeedback({
                      type: 'err',
                      msg:
                        err instanceof Error
                          ? err.message
                          : 'Error al eliminar los registros del período seleccionado.',
                    });
                  } finally {
                    setBusy(false);
                  }
                }}
                className="px-3.5 py-2 text-xs font-semibold text-white bg-amber-700 hover:bg-amber-800 rounded-lg disabled:opacity-60"
              >
                {busy ? 'Eliminando...' : `Sí, borrar desde ${MONTH_NAMES_ES[clearFromMonth - 1]}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmResetOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-5 shadow-xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-rose-100 text-rose-700 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h4 className="text-sm font-semibold text-slate-900">Confirmar reinicio completo en blanco</h4>
                <p className="text-xs text-slate-600 mt-1">
                  Esta acción eliminará permanentemente todos los socios y operaciones financieras registradas en la base de datos. Las cuentas de Presidente, Tesorero y Secretario permanecerán intactas.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmResetOpen(false)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setFeedback(null);
                  try {
                    await apiFetch('/api/admin/reset-clean', { method: 'POST' });
                    await onRefreshState();
                    setConfirmResetOpen(false);
                    setFeedback({
                      type: 'ok',
                      msg: 'Base de datos reiniciada en blanco. Todos los registros de prueba fueron eliminados.',
                    });
                  } catch (err) {
                    setConfirmResetOpen(false);
                    setFeedback({
                      type: 'err',
                      msg: err instanceof Error ? err.message : 'Error al reiniciar los datos.',
                    });
                  } finally {
                    setBusy(false);
                  }
                }}
                className="px-3.5 py-2 text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 rounded-lg disabled:opacity-60"
              >
                {busy ? 'Vaciando...' : 'Sí, vaciar todo'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
