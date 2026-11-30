import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRight, History, LayoutGrid, Save } from 'lucide-react';
import type { FullAppState } from '../types';
import { formatDateES, formatPEN, MONTH_NAMES_ES, paymentMethodLabel } from '../lib/format';

interface AccionesViewProps {
  state: FullAppState;
  onGoToAccionesPagos?: () => void;
  onAction: (url: string, method: 'POST', body: Record<string, unknown>, offlineSummary?: string) => Promise<void>;
}

interface PriorYearDraft {
  quantity: string;
  unit_value_soles: string;
  observations: string;
}

export const AccionesView: React.FC<AccionesViewProps> = ({
  state,
  onGoToAccionesPagos,
  onAction,
}) => {
  const [subTab, setSubTab] = useState<'ciclo' | 'anterior'>('ciclo');

  const priorYear = state.cycle.year - 1;
  const isPriorCycleClosed = state.all_cycles.some((c) => c.year === priorYear && c.status === 'cerrado');
  const unitCents = state.organization.share_value_cents;
  const defaultUnitSoles = (unitCents / 100).toFixed(2);

  const buildInitialPriorDrafts = useMemo(() => {
    const map: Record<number, PriorYearDraft> = {};
    for (const ms of state.member_summaries) {
      const priorRecords = state.prior_year_share_purchases.filter((s) => s.member_id === ms.member.id);
      const qty = ms.prior_year_shares;
      const firstRec = priorRecords[0];
      const unitSoles = firstRec ? (firstRec.unit_value_cents / 100).toFixed(2) : defaultUnitSoles;
      const obs = firstRec?.observations || `Acciones acumuladas ${priorYear}`;
      map[ms.member.id] = {
        quantity: qty > 0 ? String(qty) : '0',
        unit_value_soles: unitSoles,
        observations: obs,
      };
    }
    return map;
  }, [state.member_summaries, state.prior_year_share_purchases, defaultUnitSoles, priorYear]);

  const [priorDrafts, setPriorDrafts] = useState<Record<number, PriorYearDraft>>(buildInitialPriorDrafts);
  const [priorFeedback, setPriorFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);
  const [savingMemberId, setSavingMemberId] = useState<number | null>(null);
  const [savingAllPrior, setSavingAllPrior] = useState(false);

  useEffect(() => {
    setPriorDrafts(buildInitialPriorDrafts);
  }, [buildInitialPriorDrafts]);

  const updatePriorDraft = (targetMemberId: number, patch: Partial<PriorYearDraft>) => {
    setPriorDrafts((prev) => {
      const current = prev[targetMemberId] || {
        quantity: '0',
        unit_value_soles: defaultUnitSoles,
        observations: `Acciones acumuladas ${priorYear}`,
      };
      return {
        ...prev,
        [targetMemberId]: { ...current, ...patch },
      };
    });
  };

  const handleSaveSinglePrior = async (targetMemberId: number) => {
    setPriorFeedback(null);
    const draft = priorDrafts[targetMemberId] || {
      quantity: '0',
      unit_value_soles: defaultUnitSoles,
      observations: `Acciones acumuladas ${priorYear}`,
    };
    const qty = Math.round(Number(draft.quantity || 0) * 10000) / 10000;
    const unitVal = Number(draft.unit_value_soles || 0);
    if (!Number.isFinite(qty) || qty < 0) {
      setPriorFeedback({ type: 'err', msg: 'La cantidad de acciones del año anterior no puede ser negativa.' });
      return;
    }
    if (!Number.isFinite(unitVal) || unitVal < 0) {
      setPriorFeedback({ type: 'err', msg: 'El valor unitario no puede ser negativo.' });
      return;
    }

    setSavingMemberId(targetMemberId);
    try {
      const ms = state.member_summaries.find((m) => m.member.id === targetMemberId);
      await onAction('/api/shares/prior-year', 'POST', {
        cycle_year: state.cycle.year,
        member_id: targetMemberId,
        quantity: qty,
        unit_value_soles: unitVal,
        observations: draft.observations,
      });
      setPriorFeedback({
        type: 'ok',
        msg:
          qty > 0
            ? `Acciones ${priorYear} guardadas para ${ms?.member.last_names || ''}, ${ms?.member.first_names || ''}: ${qty} acc. (${formatPEN(Math.round(qty * Math.round(unitVal * 100)))}).`
            : `Saldo de acciones ${priorYear} limpiado para ${ms?.member.last_names || ''}, ${ms?.member.first_names || ''}.`,
      });
    } catch (err) {
      setPriorFeedback({
        type: 'err',
        msg: err instanceof Error ? err.message : 'Error al guardar acciones del año anterior.',
      });
    } finally {
      setSavingMemberId(null);
    }
  };

  const handleSaveAllPrior = async () => {
    setPriorFeedback(null);
    const entries = state.member_summaries.map((ms) => {
      const draft = priorDrafts[ms.member.id] || {
        quantity: '0',
        unit_value_soles: defaultUnitSoles,
        observations: `Acciones acumuladas ${priorYear}`,
      };
      return {
        member_id: ms.member.id,
        quantity: Math.round(Number(draft.quantity || 0) * 10000) / 10000,
        unit_value_soles: Number(draft.unit_value_soles || 0),
        observations: draft.observations,
      };
    });

    for (const ent of entries) {
      if (!Number.isFinite(ent.quantity) || ent.quantity < 0 || !Number.isFinite(ent.unit_value_soles) || ent.unit_value_soles < 0) {
        setPriorFeedback({
          type: 'err',
          msg: 'Revise que todas las cantidades y valores unitarios sean números mayores o iguales a cero.',
        });
        return;
      }
    }

    setSavingAllPrior(true);
    try {
      await onAction('/api/shares/prior-year', 'POST', {
        cycle_year: state.cycle.year,
        entries,
      });
      setPriorFeedback({
        type: 'ok',
        msg: `Se guardaron las acciones del año anterior (${priorYear}) para todos los socios (${entries.length} registros procesados).`,
      });
    } catch (err) {
      setPriorFeedback({
        type: 'err',
        msg: err instanceof Error ? err.message : 'Error al guardar acciones del año anterior.',
      });
    } finally {
      setSavingAllPrior(false);
    }
  };

  const totalSharesMonths =
    Math.round(state.member_summaries.reduce((acc, m) => acc + m.shares_months_score, 0) * 10000) / 10000;

  const priorDraftStats = useMemo(() => {
    let totalQty = 0;
    let totalCents = 0;
    let membersWithPrior = 0;
    for (const ms of state.member_summaries) {
      const draft = priorDrafts[ms.member.id];
      const qty = Math.max(0, Math.round(Number(draft?.quantity || 0) * 10000) / 10000);
      const uCents = Math.max(0, Math.round(Number(draft?.unit_value_soles || 0) * 100));
      if (qty > 0) {
        membersWithPrior += 1;
        totalQty = Math.round((totalQty + qty) * 10000) / 10000;
        totalCents += Math.round(qty * uCents);
      }
    }
    return { totalQty, totalCents, membersWithPrior };
  }, [state.member_summaries, priorDrafts]);

  const savedPriorSharesTotal = useMemo(
    () => Math.round(state.member_summaries.reduce((acc, m) => acc + m.prior_year_shares, 0) * 10000) / 10000,
    [state.member_summaries]
  );

  const combinedLedgerRows = useMemo(() => {
    const currentRows = [...state.share_purchases].reverse().map((sp) => ({
      ...sp,
      isPriorYear: false,
    }));
    const priorRows = [...state.prior_year_share_purchases].reverse().map((sp) => ({
      ...sp,
      isPriorYear: true,
    }));
    return [...currentRows, ...priorRows];
  }, [state.share_purchases, state.prior_year_share_purchases]);

  return (
    <div className="space-y-6">
      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSubTab('ciclo')}
            className={`flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border transition-colors ${
              subTab === 'ciclo'
                ? 'bg-emerald-800 text-white border-emerald-800'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
            }`}
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            Matriz e Historial ({state.cycle.year})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('anterior')}
            className={`flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border transition-colors ${
              subTab === 'anterior'
                ? 'bg-emerald-800 text-white border-emerald-800'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            Acciones Año Anterior ({priorYear})
            {savedPriorSharesTotal > 0 && (
              <span
                className={`ml-1 font-mono text-[11px] px-1.5 py-0.5 rounded ${
                  subTab === 'anterior' ? 'bg-emerald-900 text-emerald-100' : 'bg-slate-100 text-slate-700'
                }`}
              >
                {savedPriorSharesTotal} acc.
              </span>
            )}
          </button>
        </div>

        {onGoToAccionesPagos && (
          <button
            type="button"
            onClick={onGoToAccionesPagos}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-emerald-900 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg whitespace-nowrap"
          >
            Registrar compra mensual en Acciones y Pagos
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {subTab === 'ciclo' && (
        <>
          {/* Full-width Share Capital Matrix by Month */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Matriz de Acciones y Acciones-Mes — Ciclo {state.cycle.year}
                </h3>
                <p className="text-xs text-slate-500">
                  Ponderación de utilidades: Año Ant.×12, Ene×12, Feb×11, Mar×10 ... Dic×1.
                </p>
              </div>
              <div className="text-xs font-mono tabular-nums text-slate-700 font-semibold">
                Total Acciones-Mes: {totalSharesMonths.toLocaleString('es-PE', { maximumFractionDigits: 4 })}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-[11px]">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="py-2.5 px-3 text-left font-semibold sticky left-0 bg-slate-50">Socio</th>
                    <th className="py-2.5 px-2 text-right font-semibold text-amber-800">Año Ant.</th>
                    {MONTH_NAMES_ES.map((m) => (
                      <th key={m} className="py-2.5 px-1.5 text-right font-semibold">
                        {m.slice(0, 3)}
                      </th>
                    ))}
                    <th className="py-2.5 px-2 text-right font-semibold">Ciclo</th>
                    <th className="py-2.5 px-2.5 text-right font-semibold">Total</th>
                    <th className="py-2.5 px-2.5 text-right font-semibold">Capital</th>
                    <th className="py-2.5 px-2.5 text-right font-semibold">Acc-Mes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {state.member_summaries.map((ms) => (
                    <tr key={ms.member.id} className="hover:bg-slate-50/70">
                      <td className="py-2 px-3 font-medium text-slate-900 whitespace-nowrap sticky left-0 bg-white">
                        {ms.member.code} · {ms.member.last_names.split(' ')[0]}
                      </td>
                      <td
                        className={`py-2 px-2 text-right font-mono tabular-nums ${
                          ms.prior_year_shares > 0 ? 'text-amber-800 font-semibold' : 'text-slate-300'
                        }`}
                      >
                        {ms.prior_year_shares || '·'}
                      </td>
                      {MONTH_NAMES_ES.map((_, idx) => {
                        const mNum = idx + 1;
                        const val = ms.monthly_shares[mNum] || 0;
                        const hasZeroException =
                          val === 0 &&
                          state.share_purchases.some(
                            (sp) =>
                              sp.member_id === ms.member.id &&
                              sp.cycle_year === state.cycle.year &&
                              sp.month === mNum
                          );
                        return (
                          <td
                            key={idx}
                            title={hasZeroException ? 'Excepción mensual: sin compra de acciones (0)' : undefined}
                            className={`py-2 px-1.5 text-right font-mono tabular-nums ${
                              val > 0
                                ? 'text-slate-900'
                                : hasZeroException
                                  ? 'text-amber-700 font-semibold'
                                  : 'text-slate-300'
                            }`}
                          >
                            {val > 0 ? val : hasZeroException ? '0' : '·'}
                          </td>
                        );
                      })}
                      <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-600">
                        {ms.cycle_shares}
                      </td>
                      <td className="py-2 px-2.5 text-right font-mono tabular-nums font-bold text-slate-900">
                        {ms.total_shares}
                      </td>
                      <td className="py-2 px-2.5 text-right font-mono tabular-nums text-emerald-800 font-medium">
                        {formatPEN(ms.share_capital_cents)}
                      </td>
                      <td className="py-2 px-2.5 text-right font-mono tabular-nums font-semibold text-slate-700">
                        {ms.shares_months_score}
                      </td>
                    </tr>
                  ))}
                  {state.member_summaries.length === 0 && (
                    <tr>
                      <td colSpan={18} className="py-8 text-center text-xs text-slate-500">
                        No hay socios registrados todavía.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Detailed Purchase Ledger */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-slate-900">
                Registro Histórico de Compras de Acciones (Valor Unitario Histórico Inmutable)
              </h3>
            </div>
            <div className="overflow-x-auto max-h-96">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
                  <tr>
                    <th className="py-2.5 px-4 text-left font-semibold">Fecha</th>
                    <th className="py-2.5 px-4 text-left font-semibold">Período</th>
                    <th className="py-2.5 px-4 text-left font-semibold">Socio</th>
                    <th className="py-2.5 px-4 text-right font-semibold">Cantidad</th>
                    <th className="py-2.5 px-4 text-right font-semibold">Valor Unit.</th>
                    <th className="py-2.5 px-4 text-right font-semibold">Importe</th>
                    <th className="py-2.5 px-4 text-left font-semibold">Medio</th>
                    <th className="py-2.5 px-4 text-left font-semibold">Observaciones / Responsable</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {combinedLedgerRows.map((sp) => {
                    const mem = state.members.find((m) => m.id === sp.member_id);
                    return (
                      <tr key={sp.id} className="hover:bg-slate-50/70">
                        <td className="py-2 px-4 font-mono text-slate-600 whitespace-nowrap">
                          {formatDateES(sp.operation_date)}
                        </td>
                        <td className="py-2 px-4 text-slate-800 whitespace-nowrap">
                          {sp.isPriorYear ? (
                            <span className="font-semibold text-amber-800">Año Ant. ({sp.cycle_year})</span>
                          ) : (
                            MONTH_NAMES_ES[sp.month - 1]
                          )}
                        </td>
                        <td className="py-2 px-4 font-medium text-slate-900">
                          {mem ? `${mem.code} — ${mem.last_names}, ${mem.first_names}` : `#${sp.member_id}`}
                        </td>
                        <td className="py-2 px-4 text-right font-mono tabular-nums font-semibold">
                          {sp.quantity === 0 ? (
                            <span className="text-amber-800">0 (Excep.)</span>
                          ) : (
                            sp.quantity
                          )}
                        </td>
                        <td className="py-2 px-4 text-right font-mono tabular-nums text-slate-600">
                          {formatPEN(sp.unit_value_cents)}
                        </td>
                        <td className="py-2 px-4 text-right font-mono tabular-nums font-semibold text-emerald-800">
                          {formatPEN(sp.total_cents)}
                        </td>
                        <td className="py-2 px-4 text-slate-600">{paymentMethodLabel(sp.payment_method)}</td>
                        <td className="py-2 px-4 text-slate-500">
                          {sp.observations ? `${sp.observations} · ` : ''}
                          {sp.created_by_name} · {sp.device_label}
                        </td>
                      </tr>
                    );
                  })}
                  {combinedLedgerRows.length === 0 && (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-xs text-slate-500">
                        Aún no hay compras o saldos de acciones registrados en este ciclo.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {subTab === 'anterior' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Registro de Acciones del Año Anterior ({priorYear}) por Socio
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Ingrese la cantidad de acciones que cada socio trae del año {priorYear}. Se suman a su total de acciones y capital,
                ponderan ×12 en Acciones-Mes del ciclo {state.cycle.year} y no alteran la caja de las reuniones de {state.cycle.year}.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <div className="text-right text-xs">
                <div className="text-slate-500">Total {priorYear} ({priorDraftStats.membersWithPrior} socios)</div>
                <div className="font-mono font-bold text-slate-900">
                  {priorDraftStats.totalQty} acc. · {formatPEN(priorDraftStats.totalCents)}
                </div>
              </div>
              <button
                type="button"
                disabled={savingAllPrior || isPriorCycleClosed || state.member_summaries.length === 0}
                onClick={handleSaveAllPrior}
                className="flex items-center gap-1.5 px-4 py-2 bg-emerald-800 hover:bg-emerald-900 disabled:opacity-50 text-white text-xs font-semibold rounded-lg whitespace-nowrap"
              >
                <Save className="w-3.5 h-3.5" />
                {savingAllPrior ? 'Guardando todos...' : 'Guardar todos los socios'}
              </button>
            </div>
          </div>

          {isPriorCycleClosed && (
            <div className="mx-5 mt-4 p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
              El ciclo {priorYear} ya fue cerrado y liquidado formalmente en la aplicación, por lo que no se admiten modificaciones manuales de sus acciones.
            </div>
          )}

          {priorFeedback && (
            <div
              className={`mx-5 mt-4 p-3 rounded-lg text-xs border ${
                priorFeedback.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-rose-50 border-rose-200 text-rose-800'
              }`}
            >
              {priorFeedback.msg}
            </div>
          )}

          <div className="overflow-x-auto mt-2">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-y border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2.5 px-4 text-left font-semibold">Socio</th>
                  <th className="py-2.5 px-3 text-left font-semibold w-32">Acciones {priorYear}</th>
                  <th className="py-2.5 px-3 text-left font-semibold w-28">Valor Unit. (S/)</th>
                  <th className="py-2.5 px-3 text-right font-semibold">Capital {priorYear}</th>
                  <th className="py-2.5 px-3 text-right font-semibold">Ciclo {state.cycle.year}</th>
                  <th className="py-2.5 px-3 text-right font-semibold">Total Acc.</th>
                  <th className="py-2.5 px-3 text-left font-semibold">Observaciones</th>
                  <th className="py-2.5 px-4 text-right font-semibold">Acción</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {state.member_summaries.map((ms) => {
                  const draft = priorDrafts[ms.member.id] || {
                    quantity: '0',
                    unit_value_soles: defaultUnitSoles,
                    observations: `Acciones acumuladas ${priorYear}`,
                  };
                  const draftQty = Math.max(0, Math.round(Number(draft.quantity || 0) * 10000) / 10000);
                  const draftUnitCents = Math.max(0, Math.round(Number(draft.unit_value_soles || 0) * 100));
                  const draftCapCents = Math.round(draftQty * draftUnitCents);
                  const previewTotalShares = Math.round((draftQty + ms.cycle_shares) * 10000) / 10000;
                  const isRowSaving = savingMemberId === ms.member.id;

                  return (
                    <tr key={ms.member.id} className="hover:bg-slate-50/60">
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-slate-900">
                          <span className="font-mono text-emerald-900">{ms.member.code}</span> — {ms.member.last_names}, {ms.member.first_names}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {ms.member.status === 'activo' ? 'Activo' : ms.member.status}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <input
                          type="number"
                          min="0"
                          step="any"
                          disabled={isPriorCycleClosed || savingAllPrior || isRowSaving}
                          value={draft.quantity}
                          onChange={(e) => updatePriorDraft(ms.member.id, { quantity: e.target.value })}
                          className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-lg font-mono text-right bg-white"
                        />
                      </td>
                      <td className="py-2.5 px-3">
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          disabled={isPriorCycleClosed || savingAllPrior || isRowSaving}
                          value={draft.unit_value_soles}
                          onChange={(e) => updatePriorDraft(ms.member.id, { unit_value_soles: e.target.value })}
                          className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-lg font-mono text-right bg-white"
                        />
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-emerald-800 whitespace-nowrap">
                        {formatPEN(draftCapCents)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600">
                        {ms.cycle_shares}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-slate-900">
                        {previewTotalShares}
                      </td>
                      <td className="py-2.5 px-3">
                        <input
                          type="text"
                          disabled={isPriorCycleClosed || savingAllPrior || isRowSaving}
                          value={draft.observations}
                          onChange={(e) => updatePriorDraft(ms.member.id, { observations: e.target.value })}
                          placeholder={`Acciones acumuladas ${priorYear}`}
                          className="w-full min-w-[180px] px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                        />
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          disabled={isPriorCycleClosed || savingAllPrior || isRowSaving}
                          onClick={() => handleSaveSinglePrior(ms.member.id)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-[11px] font-semibold rounded-lg"
                        >
                          <Save className="w-3 h-3" />
                          {isRowSaving ? 'Guardando...' : 'Guardar'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {state.member_summaries.length === 0 && (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-xs text-slate-500">
                      No hay socios registrados aún. Agregue socios en el módulo de Socios para asignar sus acciones del año anterior.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 text-[11px] text-slate-600">
            <strong>Tip:</strong> Para anular o borrar el saldo de acciones de {priorYear} de un socio, coloque <span className="font-mono">0</span> en Cantidad y presione <strong>Guardar</strong>.
          </div>
        </div>
      )}
    </div>
  );
};
