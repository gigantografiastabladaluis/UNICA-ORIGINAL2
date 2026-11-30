import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, FileText, Lock, Plus, Scale } from 'lucide-react';
import type { BoardRole, FullAppState } from '../types';
import { formatDateES, formatPEN, MONTH_NAMES_ES } from '../lib/format';

interface CajaMensualViewProps {
  state: FullAppState;
  currentRole: BoardRole;
  isOffline: boolean;
  onAction: (url: string, method: 'POST', body: Record<string, unknown>, offlineSummary?: string) => Promise<void>;
}

export const CajaMensualView: React.FC<CajaMensualViewProps> = ({
  state,
  currentRole,
  isOffline,
  onAction,
}) => {
  const [selectedMonth, setSelectedMonth] = useState<number>(
    Math.min(12, Math.max(1, state.meetings[state.meetings.length - 1]?.month || 1))
  );
  const [showOptionalArqueo, setShowOptionalArqueo] = useState<boolean>(false);

  const ledger = state.monthly_cash_ledger[selectedMonth - 1];
  const meeting = state.meetings.find((m) => m.month === selectedMonth);
  const existingTreasCount = state.treasurer_counts.find((c) => c.month === selectedMonth);
  const monthAgreements = state.agreements.filter((a) => a.month === selectedMonth);

  const [treasForm, setTreasForm] = useState({
    shares_in_soles: '0',
    principal_in_soles: '0',
    interest_in_soles: '0',
    fines_in_soles: '0',
    disbursements_out_soles: '0',
    expenses_dietas_out_soles: '0',
    physical_cash_counted_soles: '0',
    digital_bank_balance_soles: '0',
    notes: '',
  });

  useEffect(() => {
    if (existingTreasCount) {
      setTreasForm({
        shares_in_soles: (existingTreasCount.shares_in_cents / 100).toFixed(2),
        principal_in_soles: (existingTreasCount.principal_in_cents / 100).toFixed(2),
        interest_in_soles: (existingTreasCount.interest_in_cents / 100).toFixed(2),
        fines_in_soles: (existingTreasCount.fines_in_cents / 100).toFixed(2),
        disbursements_out_soles: (existingTreasCount.disbursements_out_cents / 100).toFixed(2),
        expenses_dietas_out_soles: (existingTreasCount.expenses_dietas_out_cents / 100).toFixed(2),
        physical_cash_counted_soles: (existingTreasCount.physical_cash_counted_cents / 100).toFixed(2),
        digital_bank_balance_soles: (existingTreasCount.digital_bank_balance_cents / 100).toFixed(2),
        notes: existingTreasCount.notes,
      });
    } else {
      setTreasForm({
        shares_in_soles: (ledger.shares_in_cents / 100).toFixed(2),
        principal_in_soles: (ledger.principal_in_cents / 100).toFixed(2),
        interest_in_soles: (ledger.interest_in_cents / 100).toFixed(2),
        fines_in_soles: (ledger.fines_in_cents / 100).toFixed(2),
        disbursements_out_soles: (ledger.disbursements_out_cents / 100).toFixed(2),
        expenses_dietas_out_soles: ((ledger.dietas_out_cents + ledger.expenses_out_cents) / 100).toFixed(2),
        physical_cash_counted_soles: (Math.max(0, ledger.closing_cash_cents) / 100).toFixed(2),
        digital_bank_balance_soles: '0.00',
        notes: '',
      });
    }
  }, [selectedMonth, existingTreasCount, ledger]);

  const [agreementForm, setAgreementForm] = useState({ title: '', description: '' });
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);

  const reconciliationRows = useMemo(() => {
    const tShares = Math.round(Number(treasForm.shares_in_soles || 0) * 100);
    const tPrin = Math.round(Number(treasForm.principal_in_soles || 0) * 100);
    const tInt = Math.round(Number(treasForm.interest_in_soles || 0) * 100);
    const tFines = Math.round(Number(treasForm.fines_in_soles || 0) * 100);
    const tDisb = Math.round(Number(treasForm.disbursements_out_soles || 0) * 100);
    const tExp = Math.round(Number(treasForm.expenses_dietas_out_soles || 0) * 100);

    const secExp = ledger.dietas_out_cents + ledger.expenses_out_cents;
    return [
      { label: 'Compra de acciones (Ingresos)', sec: ledger.shares_in_cents, treas: tShares },
      { label: 'Recuperación de préstamos (Capital)', sec: ledger.principal_in_cents, treas: tPrin },
      { label: 'Intereses cobrados', sec: ledger.interest_in_cents, treas: tInt },
      { label: 'Multas cobradas', sec: ledger.fines_in_cents, treas: tFines },
      { label: 'Desembolsos de préstamos (Egresos)', sec: ledger.disbursements_out_cents, treas: tDisb },
      { label: 'Dietas y gastos operativos (Egresos)', sec: secExp, treas: tExp },
    ];
  }, [ledger, treasForm]);

  const arqueoTotalCents =
    Math.round(Number(treasForm.physical_cash_counted_soles || 0) * 100) +
    Math.round(Number(treasForm.digital_bank_balance_soles || 0) * 100);
  const arqueoDiffCents = arqueoTotalCents - ledger.closing_cash_cents;

  const handleOp = async (url: string, body: Record<string, unknown>, okMsg: string, offlineSummary?: string) => {
    setFeedback(null);
    setBusy(true);
    try {
      await onAction(url, 'POST', body, offlineSummary);
      setFeedback({ type: 'ok', msg: okMsg });
    } catch (err) {
      setFeedback({ type: 'err', msg: err instanceof Error ? err.message : 'Error en operación.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Month selector bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1.5">
          {MONTH_NAMES_ES.map((m, idx) => {
            const mNum = idx + 1;
            const mt = state.meetings.find((x) => x.month === mNum);
            const isSel = selectedMonth === mNum;
            return (
              <button
                key={m}
                type="button"
                onClick={() => setSelectedMonth(mNum)}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  isSel
                    ? 'bg-emerald-800 text-white'
                    : mt?.status === 'cerrada'
                    ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                    : mt
                    ? 'bg-amber-50 text-amber-800 border border-amber-200'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {m.slice(0, 3)}
              </button>
            );
          })}
        </div>

        {!meeting ? (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              handleOp(
                '/api/meetings',
                {
                  month: selectedMonth,
                  meeting_date: `${state.cycle.year}-${String(selectedMonth).padStart(2, '0')}-15`,
                  agenda_notes: `Reunión ordinaria ${MONTH_NAMES_ES[selectedMonth - 1]} ${state.cycle.year}`,
                },
                `Reunión de ${MONTH_NAMES_ES[selectedMonth - 1]} abierta.`
              )
            }
            className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-800 hover:bg-emerald-900 text-white text-xs font-semibold rounded-lg whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            Abrir reunión de {MONTH_NAMES_ES[selectedMonth - 1]}
          </button>
        ) : (
          <div className="text-xs text-slate-600">
            Reunión {formatDateES(meeting.meeting_date)} · Estado:{' '}
            <strong className={meeting.status === 'cerrada' ? 'text-emerald-700' : 'text-amber-700'}>
              {meeting.status === 'cerrada' ? 'Cerrada (Aprobado por Presidente)' : 'Abierta'}
            </strong>
            {meeting.needs_review === 1 && (
              <span className="ml-2 text-rose-700 font-semibold">· Requiere revisión por corrección posterior</span>
            )}
          </div>
        )}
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

      {/* Primary Workspace: Official Cash Summary + President Monthly Close & Meeting Acta */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Official Cash Summary & President Monthly Close */}
        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Resumen Oficial de Caja — {MONTH_NAMES_ES[selectedMonth - 1]}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Saldo final = Saldo inicial + Entradas efectivas − Salidas efectivas
            </p>
          </div>

          <div className="space-y-2 text-xs">
            <div className="flex justify-between py-1.5 border-b border-slate-100">
              <span className="text-slate-600">Saldo inicial del mes</span>
              <span className="font-mono tabular-nums font-semibold">{formatPEN(ledger.opening_cash_cents)}</span>
            </div>
            <div className="flex justify-between py-1">
              <span className="text-slate-600">(+) Aportes por compra de acciones</span>
              <span className="font-mono tabular-nums text-emerald-700">+{formatPEN(ledger.shares_in_cents)}</span>
            </div>
            <div className="flex justify-between py-1">
              <span className="text-slate-600">(+) Recuperación de capital prestado</span>
              <span className="font-mono tabular-nums text-emerald-700">+{formatPEN(ledger.principal_in_cents)}</span>
            </div>
            <div className="flex justify-between py-1">
              <span className="text-slate-600">(+) Intereses cobrados (ingreso financiero)</span>
              <span className="font-mono tabular-nums text-emerald-700">+{formatPEN(ledger.interest_in_cents)}</span>
            </div>
            <div className="flex justify-between py-1 border-b border-slate-100 pb-2">
              <span className="text-slate-600">(+) Multas cobradas (ingreso financiero)</span>
              <span className="font-mono tabular-nums text-emerald-700">+{formatPEN(ledger.fines_in_cents)}</span>
            </div>

            <div className="flex justify-between py-1">
              <span className="text-slate-600">(−) Préstamos desembolsados</span>
              <span className="font-mono tabular-nums text-rose-700">-{formatPEN(ledger.disbursements_out_cents)}</span>
            </div>
            <div className="flex justify-between py-1">
              <span className="text-slate-600">(−) Dietas y gastos operativos</span>
              <span className="font-mono tabular-nums text-rose-700">
                -{formatPEN(ledger.dietas_out_cents + ledger.expenses_out_cents)}
              </span>
            </div>
            {(ledger.withdrawals_out_cents > 0 || ledger.liquidations_out_cents > 0) && (
              <div className="flex justify-between py-1">
                <span className="text-slate-600">(−) Retiros / Liquidaciones pagadas</span>
                <span className="font-mono tabular-nums text-rose-700">
                  -{formatPEN(ledger.withdrawals_out_cents + ledger.liquidations_out_cents)}
                </span>
              </div>
            )}

            <div className="flex justify-between pt-3 border-t border-slate-200 text-sm font-bold text-slate-900">
              <span>Saldo final oficial de caja</span>
              <span className="font-mono tabular-nums text-emerald-800">{formatPEN(ledger.closing_cash_cents)}</span>
            </div>
          </div>

          {/* President-only Monthly Close */}
          <div className="pt-4 border-t border-slate-200 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <span className="text-xs font-semibold text-slate-900">
                  Cierre de Caja Mensual (Solo aprobación del Presidente)
                </span>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  No requiere guardar arqueo ni esperar otros votos; basta la aprobación del Presidente.
                </p>
              </div>
              <Lock className="w-4 h-4 text-slate-400 shrink-0" />
            </div>

            <div className="grid grid-cols-3 gap-2 text-[11px]">
              <div
                className={`p-2 rounded-lg border text-center ${
                  meeting?.president_approved
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                    : 'bg-amber-50/70 border-amber-200 text-amber-900'
                }`}
              >
                <div className="font-semibold">Presidente</div>
                <div>{meeting?.president_approved ? 'Aprobado' : 'Pendiente (Req.)'}</div>
              </div>
              <div
                className={`p-2 rounded-lg border text-center ${
                  meeting?.treasurer_approved
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-slate-50 border-slate-200 text-slate-500'
                }`}
              >
                <div className="font-semibold">Tesorero</div>
                <div>{meeting?.treasurer_approved ? 'Visto bueno' : 'Opcional'}</div>
              </div>
              <div
                className={`p-2 rounded-lg border text-center ${
                  meeting?.secretary_approved
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-slate-50 border-slate-200 text-slate-500'
                }`}
              >
                <div className="font-semibold">Secretario</div>
                <div>{meeting?.secretary_approved ? 'Visto bueno' : 'Opcional'}</div>
              </div>
            </div>

            {(!meeting || meeting.status !== 'cerrada' || meeting.needs_review === 1) && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  handleOp(
                    `/api/meetings/${selectedMonth}/approve-close`,
                    { as_role: currentRole },
                    currentRole === 'presidente'
                      ? `Cierre de caja de ${MONTH_NAMES_ES[selectedMonth - 1]} aprobado y cerrado por el Presidente.`
                      : `Visto bueno registrado como ${currentRole}. El cierre definitivo se completa al aprobar el Presidente.`
                  )
                }
                className="w-full flex items-center justify-center gap-2 py-2.5 px-3 bg-emerald-800 hover:bg-emerald-900 disabled:opacity-50 text-white text-xs font-semibold rounded-lg"
              >
                <CheckCircle2 className="w-4 h-4" />
                {currentRole === 'presidente'
                  ? 'Aprobar y cerrar caja mensual (Presidente)'
                  : `Registrar visto bueno (${currentRole})`}
              </button>
            )}
          </div>
        </div>

        {/* Right: Meeting Agreements & Acta Section (supports Offline Recording!) */}
        <div className="xl:col-span-7 space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-semibold text-slate-900">
                Registrar Acuerdo / Acta de Reunión — {MONTH_NAMES_ES[selectedMonth - 1]}
              </h3>
              {isOffline && (
                <span className="text-xs font-semibold text-amber-700">Modo sin internet activo</span>
              )}
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleOp(
                  `/api/meetings/${selectedMonth}/agreements`,
                  { ...agreementForm, recorded_offline: isOffline ? 1 : 0 },
                  'Acuerdo registrado en el acta de la reunión.',
                  `Acuerdo mes ${selectedMonth}: ${agreementForm.title}`
                ).then(() => setAgreementForm({ title: '', description: '' }));
              }}
              className="space-y-3"
            >
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Título del acuerdo</label>
                <input
                  type="text"
                  required
                  value={agreementForm.title}
                  onChange={(e) => setAgreementForm({ ...agreementForm, title: e.target.value })}
                  placeholder="Ej. Acuerdo de fecha próxima reunión / Evaluación"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Detalle del acta</label>
                <textarea
                  rows={3}
                  required
                  value={agreementForm.description}
                  onChange={(e) => setAgreementForm({ ...agreementForm, description: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="w-full flex items-center justify-center gap-2 py-2 px-4 bg-emerald-800 hover:bg-emerald-900 text-white text-xs font-semibold rounded-lg"
              >
                <FileText className="w-4 h-4" />
                {isOffline ? 'Guardar acuerdo presencial (sin internet)' : 'Registrar acuerdo en acta'}
              </button>
            </form>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <h3 className="text-sm font-semibold text-slate-900 mb-3">
              Acuerdos y Acta de {MONTH_NAMES_ES[selectedMonth - 1]} {state.cycle.year}
            </h3>
            {monthAgreements.length === 0 ? (
              <p className="text-xs text-slate-500 py-4">No hay acuerdos registrados para este mes.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {monthAgreements.map((ag) => (
                  <div key={ag.id} className="py-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-sm font-semibold text-slate-900">{ag.title}</div>
                      <span className="text-[11px] text-slate-500">
                        {ag.recorded_offline ? 'Presencial offline · ' : ''}
                        {ag.created_by_name}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 mt-1">{ag.description}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Optional Collapsible Treasurer Reconciliation */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <button
          type="button"
          onClick={() => setShowOptionalArqueo((prev) => !prev)}
          className="w-full px-5 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-slate-50/70 transition-colors"
        >
          <div className="flex items-center gap-2.5">
            <Scale className="w-4 h-4 text-slate-500 shrink-0" />
            <div>
              <div className="text-xs font-semibold text-slate-800">
                Arqueo del Tesorero y Conciliación (Opcional — no necesario para el cierre)
              </div>
              <div className="text-[11px] text-slate-500">
                {existingTreasCount
                  ? `Arqueo registrado (${formatPEN(existingTreasCount.physical_cash_counted_cents + existingTreasCount.digital_bank_balance_cents)} contados).`
                  : 'Puede omitirse; el cierre mensual se realiza directamente con la aprobación del Presidente.'}
              </div>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 shrink-0">
            {showOptionalArqueo ? (
              <>
                Ocultar <ChevronUp className="w-4 h-4" />
              </>
            ) : (
              <>
                Ver / registrar opcional <ChevronDown className="w-4 h-4" />
              </>
            )}
          </span>
        </button>

        {showOptionalArqueo && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleOp(
                `/api/meetings/${selectedMonth}/treasurer-count`,
                treasForm,
                'Arqueo opcional guardado.'
              );
            }}
            className="p-5 pt-2 border-t border-slate-200 space-y-4"
          >
            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="py-2 px-3 text-left font-semibold">Rubro</th>
                    <th className="py-2 px-3 text-right font-semibold">Registro Sistema</th>
                    <th className="py-2 px-3 text-right font-semibold">Conteo Físico (S/)</th>
                    <th className="py-2 px-3 text-right font-semibold">Diferencia</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {[
                    { key: 'shares_in_soles', ...reconciliationRows[0] },
                    { key: 'principal_in_soles', ...reconciliationRows[1] },
                    { key: 'interest_in_soles', ...reconciliationRows[2] },
                    { key: 'fines_in_soles', ...reconciliationRows[3] },
                    { key: 'disbursements_out_soles', ...reconciliationRows[4] },
                    { key: 'expenses_dietas_out_soles', ...reconciliationRows[5] },
                  ].map((r) => {
                    const diff = r.treas - r.sec;
                    return (
                      <tr key={r.key}>
                        <td className="py-2 px-3 text-slate-800">{r.label}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-700">
                          {formatPEN(r.sec)}
                        </td>
                        <td className="py-1.5 px-3 text-right">
                          <input
                            type="number"
                            step="0.01"
                            value={(treasForm as Record<string, string>)[r.key]}
                            onChange={(e) => setTreasForm({ ...treasForm, [r.key]: e.target.value })}
                            className="w-28 px-2 py-1 text-right font-mono border border-slate-300 rounded text-xs"
                          />
                        </td>
                        <td
                          className={`py-2 px-3 text-right font-mono tabular-nums font-semibold ${
                            diff === 0 ? 'text-emerald-700' : 'text-rose-700'
                          }`}
                        >
                          {diff === 0 ? 'S/ 0.00' : formatPEN(diff)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Arqueo efectivo físico (S/)</label>
                <input
                  type="number"
                  step="0.01"
                  value={treasForm.physical_cash_counted_soles}
                  onChange={(e) => setTreasForm({ ...treasForm, physical_cash_counted_soles: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Saldo en cuentas / digital (S/)</label>
                <input
                  type="number"
                  step="0.01"
                  value={treasForm.digital_bank_balance_soles}
                  onChange={(e) => setTreasForm({ ...treasForm, digital_bank_balance_soles: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 flex flex-col justify-center">
                <span className="text-[11px] text-slate-500">Diferencia arqueo vs caja final</span>
                <span
                  className={`text-sm font-bold font-mono tabular-nums ${
                    arqueoDiffCents === 0 ? 'text-emerald-700' : 'text-rose-700'
                  }`}
                >
                  {arqueoDiffCents === 0 ? 'Cuadre exacto (S/ 0.00)' : formatPEN(arqueoDiffCents)}
                </span>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Observaciones de arqueo</label>
              <input
                type="text"
                value={treasForm.notes}
                onChange={(e) => setTreasForm({ ...treasForm, notes: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg"
              >
                Guardar arqueo opcional
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
