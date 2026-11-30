import React, { useMemo, useState } from 'react';
import { Check, DollarSign, ThumbsDown, ThumbsUp } from 'lucide-react';
import type { AttendanceStatus, BoardRole, FullAppState, PaymentMethod } from '../types';
import { attendanceStatusLabel, formatDateES, formatPEN, MONTH_NAMES_ES } from '../lib/format';

interface AsistenciaViewProps {
  state: FullAppState;
  currentRole: BoardRole;
  onAction: (url: string, method: 'POST', body: Record<string, unknown>, offlineSummary?: string) => Promise<void>;
}

export const AsistenciaView: React.FC<AsistenciaViewProps> = ({ state, currentRole, onAction }) => {
  const [selectedMonth, setSelectedMonth] = useState<number>(
    Math.min(12, Math.max(1, state.meetings[state.meetings.length - 1]?.month || 1))
  );
  const [reasonDraft, setReasonDraft] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);

  const activeMembers = useMemo(
    () => state.member_summaries.filter((ms) => ms.member.status === 'activo'),
    [state.member_summaries]
  );

  const monthRecords = useMemo(
    () => state.attendance.filter((a) => a.month === selectedMonth),
    [state.attendance, selectedMonth]
  );

  const allPendingFines = useMemo(
    () => state.attendance.filter((a) => a.fine_cents > 0 && a.fine_paid === 0),
    [state.attendance]
  );

  const runOp = async (url: string, body: Record<string, unknown>, okMsg: string, offlineSummary?: string) => {
    setFeedback(null);
    setBusy(true);
    try {
      await onAction(url, 'POST', body, offlineSummary);
      setFeedback({ type: 'ok', msg: okMsg });
    } catch (err) {
      setFeedback({ type: 'err', msg: err instanceof Error ? err.message : 'Error al registrar asistencia.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Month selector & Rules note */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1.5">
          {MONTH_NAMES_ES.map((m, idx) => (
            <button
              key={m}
              type="button"
              onClick={() => setSelectedMonth(idx + 1)}
              className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                selectedMonth === idx + 1
                  ? 'bg-emerald-800 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {m.slice(0, 3)}
            </button>
          ))}
        </div>

        <div className="text-xs text-slate-600">
          Multa por inasistencia injustificada:{' '}
          <strong className="font-mono text-slate-900">{formatPEN(state.organization.absence_fine_cents)}</strong> ·
          Exoneración con 2/3 votos · Solo multas cobradas suman a ganancia
        </div>
      </div>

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

      {/* Roll Call Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h3 className="text-base font-semibold text-slate-900">
            Control de Asistencia — {MONTH_NAMES_ES[selectedMonth - 1]} {state.cycle.year}
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2.5 px-4 text-left font-semibold">Socio</th>
                <th className="py-2.5 px-4 text-left font-semibold">Estado Actual</th>
                <th className="py-2.5 px-4 text-left font-semibold">Registrar / Cambiar Asistencia</th>
                <th className="py-2.5 px-4 text-left font-semibold">Justificación (2/3 votos)</th>
                <th className="py-2.5 px-4 text-right font-semibold">Multa</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {activeMembers.map((ms) => {
                const rec = monthRecords.find((r) => r.member_id === ms.member.id);
                const status: AttendanceStatus | null = rec ? rec.status : null;
                const yesVotes = rec
                  ? (rec.vote_presidente === 1 ? 1 : 0) +
                    (rec.vote_tesorero === 1 ? 1 : 0) +
                    (rec.vote_secretario === 1 ? 1 : 0)
                  : 0;

                return (
                  <tr key={ms.member.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-4 font-medium text-slate-900">
                      {ms.member.code} — {ms.member.last_names}, {ms.member.first_names}
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      {status ? (
                        <span
                          className={`font-medium ${
                            status === 'presente'
                              ? 'text-emerald-700'
                              : status === 'ausente_justificado'
                              ? 'text-slate-700'
                              : status === 'ausente_justificacion_pendiente'
                              ? 'text-amber-700'
                              : 'text-rose-700'
                          }`}
                        >
                          {attendanceStatusLabel(status)}
                        </span>
                      ) : (
                        <span className="text-slate-400">Sin registrar</span>
                      )}
                    </td>
                    <td className="py-2.5 px-4">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            runOp(
                              '/api/attendance',
                              { member_id: ms.member.id, month: selectedMonth, status: 'presente' },
                              `${ms.member.code} marcado presente.`,
                              `Asistencia ${ms.member.code}: Presente`
                            )
                          }
                          className={`px-2 py-1 rounded border text-[11px] font-medium ${
                            status === 'presente'
                              ? 'bg-emerald-800 text-white border-emerald-800'
                              : 'border-slate-200 hover:bg-slate-100 text-slate-700'
                          }`}
                        >
                          Presente
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            runOp(
                              '/api/attendance',
                              { member_id: ms.member.id, month: selectedMonth, status: 'ausente_injustificado' },
                              `Inasistencia injustificada registrada (${formatPEN(state.organization.absence_fine_cents)} multa).`,
                              `Asistencia ${ms.member.code}: Ausente injustificado`
                            )
                          }
                          className={`px-2 py-1 rounded border text-[11px] font-medium ${
                            status === 'ausente_injustificado'
                              ? 'bg-rose-700 text-white border-rose-700'
                              : 'border-slate-200 hover:bg-slate-100 text-slate-700'
                          }`}
                        >
                          Falta (S/ 5)
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            const reason = reasonDraft[ms.member.id] || 'Motivo de salud / fuerza mayor';
                            runOp(
                              '/api/attendance',
                              {
                                member_id: ms.member.id,
                                month: selectedMonth,
                                status: 'ausente_justificacion_pendiente',
                                justification_reason: reason,
                              },
                              `Justificación registrada para votación de directiva.`
                            );
                          }}
                          className={`px-2 py-1 rounded border text-[11px] font-medium ${
                            status === 'ausente_justificacion_pendiente'
                              ? 'bg-amber-600 text-white border-amber-600'
                              : 'border-slate-200 hover:bg-slate-100 text-slate-700'
                          }`}
                        >
                          Justificar
                        </button>
                      </div>
                    </td>
                    <td className="py-2.5 px-4">
                      {rec?.status === 'ausente_justificacion_pendiente' ? (
                        <div className="space-y-1">
                          <div className="text-[11px] text-slate-600">
                            {rec.justification_reason || 'Justificación pendiente'} ({yesVotes}/3 votos)
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                runOp(
                                  `/api/attendance/${rec.id}/vote-justification`,
                                  { vote: true, as_role: currentRole },
                                  `Voto de aprobación registrado (${currentRole}).`
                                )
                              }
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px]"
                            >
                              <ThumbsUp className="w-3 h-3" /> Exonerar
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                runOp(
                                  `/api/attendance/${rec.id}/vote-justification`,
                                  { vote: false, as_role: currentRole },
                                  `Voto de rechazo registrado (${currentRole}).`
                                )
                              }
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-50 border border-rose-200 text-rose-800 text-[11px]"
                            >
                              <ThumbsDown className="w-3 h-3" /> Denegar
                            </button>
                          </div>
                        </div>
                      ) : rec?.justification_reason ? (
                        <span className="text-[11px] text-slate-500">{rec.justification_reason}</span>
                      ) : (
                        <input
                          type="text"
                          value={reasonDraft[ms.member.id] || ''}
                          onChange={(e) => setReasonDraft({ ...reasonDraft, [ms.member.id]: e.target.value })}
                          placeholder="Motivo si solicita justificación..."
                          className="w-full max-w-[180px] px-2 py-1 text-[11px] border border-slate-200 rounded"
                        />
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                      {rec && rec.fine_cents > 0 ? (
                        <div className="inline-flex items-center gap-2">
                          <span className={rec.fine_paid ? 'text-emerald-700' : 'text-rose-700 font-semibold'}>
                            {formatPEN(rec.fine_cents)} ({rec.fine_paid ? 'Cobrada' : 'Pendiente'})
                          </span>
                          {!rec.fine_paid && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                runOp(
                                  `/api/attendance/${rec.id}/pay-fine`,
                                  { payment_method: 'efectivo' as PaymentMethod },
                                  'Multa cobrada e ingresada a caja.'
                                )
                              }
                              className="inline-flex items-center gap-1 px-2 py-1 bg-emerald-800 text-white rounded text-[11px] font-sans font-semibold"
                            >
                              <Check className="w-3 h-3" /> Cobrar
                            </button>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-400">S/ 0.00</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Pending Fines Receivables */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Cuentas por Cobrar — Multas Pendientes del Ciclo
            </h3>
            <p className="text-xs text-slate-500">
              No forman parte del dinero disponible ni de la ganancia hasta ser efectivamente cobradas.
            </p>
          </div>
          <span className="font-mono tabular-nums text-sm font-bold text-amber-800">
            Total por cobrar: {formatPEN(state.kpis.fines_pending_cents)}
          </span>
        </div>

        {allPendingFines.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            No existen multas pendientes de cobro en el ciclo vigente.
          </div>
        ) : (
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2.5 px-4 text-left font-semibold">Mes</th>
                <th className="py-2.5 px-4 text-left font-semibold">Socio</th>
                <th className="py-2.5 px-4 text-right font-semibold">Importe Multa</th>
                <th className="py-2.5 px-4 text-right font-semibold">Acción</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {allPendingFines.map((f) => {
                const mem = state.members.find((m) => m.id === f.member_id);
                return (
                  <tr key={f.id}>
                    <td className="py-2.5 px-4">{MONTH_NAMES_ES[f.month - 1]}</td>
                    <td className="py-2.5 px-4 font-medium text-slate-900">
                      {mem ? `${mem.code} — ${mem.last_names}, ${mem.first_names}` : `#${f.member_id}`}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-rose-700">
                      {formatPEN(f.fine_cents)}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          runOp(
                            `/api/attendance/${f.id}/pay-fine`,
                            { payment_method: 'efectivo', paid_date: new Date().toISOString().slice(0, 10) },
                            'Multa cobrada correctamente.'
                          )
                        }
                        className="inline-flex items-center gap-1 px-3 py-1 bg-emerald-800 hover:bg-emerald-900 text-white rounded text-xs font-semibold"
                      >
                        <DollarSign className="w-3.5 h-3.5" /> Registrar cobro
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Collected Fines History */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">Multas Efectivamente Cobradas</h3>
          <span className="font-mono text-xs font-semibold text-emerald-700">
            Total cobrado: {formatPEN(state.kpis.fines_collected_cents)}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2 px-4 text-left font-semibold">Mes Falta</th>
                <th className="py-2 px-4 text-left font-semibold">Fecha Cobro</th>
                <th className="py-2 px-4 text-left font-semibold">Socio</th>
                <th className="py-2 px-4 text-right font-semibold">Importe</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {state.attendance
                .filter((a) => a.fine_paid === 1)
                .map((a) => {
                  const mem = state.members.find((m) => m.id === a.member_id);
                  return (
                    <tr key={a.id}>
                      <td className="py-2 px-4">{MONTH_NAMES_ES[a.month - 1]}</td>
                      <td className="py-2 px-4 font-mono text-slate-600">{formatDateES(a.fine_paid_date)}</td>
                      <td className="py-2 px-4 font-medium">
                        {mem ? `${mem.code} — ${mem.last_names}, ${mem.first_names}` : `#${a.member_id}`}
                      </td>
                      <td className="py-2 px-4 text-right font-mono tabular-nums text-emerald-700 font-semibold">
                        {formatPEN(a.fine_cents)}
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
