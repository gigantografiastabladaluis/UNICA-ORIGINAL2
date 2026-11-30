import React, { useMemo, useState } from 'react';
import {
  ArrowRightCircle,
  Calculator,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CreditCard,
  FileSpreadsheet,
  Lock,
} from 'lucide-react';
import type { AnnualLiquidation, BoardRole, FullAppState, PaymentMethod } from '../types';
import { formatDateES, formatPEN, liquidationStatusLabel, roleLabel } from '../lib/format';
import { exportAnnualCloseExcel } from '../lib/reports';
import {
  buildCarryOver12MonthProjection,
  computeAnnualCloseScenario,
  getLiquidationChristmasBonusCents,
} from '../lib/unicaEngine';

interface CierreAnualViewProps {
  state: FullAppState;
  currentRole: BoardRole;
  onAction: (url: string, method: 'POST', body: Record<string, unknown>) => Promise<void>;
}

function formatSignedPEN(cents: number): string {
  if (cents === 0) return 'S/ 0.00';
  return cents > 0 ? `+${formatPEN(cents)}` : `-${formatPEN(Math.abs(cents))}`;
}

export const CierreAnualView: React.FC<CierreAnualViewProps> = ({ state, currentRole, onAction }) => {
  const [includeRetiredProfit, setIncludeRetiredProfit] = useState<boolean>(true);
  const [payingLiq, setPayingLiq] = useState<AnnualLiquidation | null>(null);
  const [payForm, setPayForm] = useState({
    payment_method: 'efectivo' as PaymentMethod,
    payment_date: new Date().toISOString().slice(0, 10),
    operation_number: '',
    voucher_ref: '',
  });
  const [offlineNote, setOfflineNote] = useState('');
  const [expandedProjMemberId, setExpandedProjMemberId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);

  const runOp = async (url: string, body: Record<string, unknown>, okMsg: string) => {
    setFeedback(null);
    setBusy(true);
    try {
      await onAction(url, 'POST', body);
      setFeedback({ type: 'ok', msg: okMsg });
    } catch (err) {
      setFeedback({ type: 'err', msg: err instanceof Error ? err.message : 'Error en cierre anual.' });
    } finally {
      setBusy(false);
    }
  };

  const scenarioWithoutRetired = useMemo(
    () => computeAnnualCloseScenario(state, false),
    [state]
  );
  const scenarioWithRetired = useMemo(
    () => computeAnnualCloseScenario(state, true),
    [state]
  );

  const withoutRowByMember = useMemo(() => {
    const map = new Map<number, (typeof scenarioWithoutRetired.rows)[number]>();
    for (const r of scenarioWithoutRetired.rows) {
      map.set(r.member_id, r);
    }
    return map;
  }, [scenarioWithoutRetired]);

  const retiredComparisonRows = useMemo(
    () => scenarioWithRetired.rows.filter((r) => r.is_retired),
    [scenarioWithRetired]
  );

  const retiredProfitTotalCents = useMemo(
    () => retiredComparisonRows.reduce((acc, r) => acc + r.profit_share_cents, 0),
    [retiredComparisonRows]
  );

  const savedIncludesRetired = useMemo(() => {
    if (state.liquidations.length === 0) return null;
    return state.liquidations.some((liq) => {
      const mem = state.members.find((m) => m.id === liq.member_id);
      return mem ? mem.status !== 'activo' && mem.status !== 'retiro_solicitado' : false;
    });
  }, [state.liquidations, state.members]);

  const sumDistributedProfit = state.liquidations.reduce((acc, l) => acc + l.profit_share_cents, 0);

  const liqTotals = useMemo(() => {
    let sumSharesMonths = 0;
    let sumPct = 0;
    let sumShareCapCents = 0;
    let sumProfitCents = 0;
    let sumNavidadCents = 0;
    let sumAccUtilNavCents = 0;
    let sumDebtCents = 0;
    let sumNetPayoutCents = 0;
    let sumCarryOverCents = 0;
    let missingNavidadCount = 0;

    for (const liq of state.liquidations) {
      const mem = state.members.find((m) => m.id === liq.member_id);
      const isRetired = Boolean(
        mem && mem.status !== 'activo' && mem.status !== 'retiro_solicitado'
      );
      const navidadCents = getLiquidationChristmasBonusCents(liq);
      if (!isRetired && navidadCents === 0) {
        missingNavidadCount += 1;
      }
      const carryOver = liq.carry_over_principal_debt_cents + liq.carry_over_interest_debt_cents;
      const totalDebt =
        liq.pending_interest_deducted_cents +
        liq.pending_principal_deducted_cents +
        carryOver;

      sumSharesMonths += liq.shares_months_score;
      sumPct += liq.participation_pct;
      sumShareCapCents += liq.share_capital_cents;
      sumProfitCents += liq.profit_share_cents;
      sumNavidadCents += navidadCents;
      sumAccUtilNavCents += liq.share_capital_cents + liq.profit_share_cents + navidadCents;
      sumDebtCents += totalDebt;
      sumNetPayoutCents += liq.net_payout_cents;
      sumCarryOverCents += carryOver;
    }

    return {
      sumSharesMonths,
      sumPct,
      sumShareCapCents,
      sumProfitCents,
      sumNavidadCents,
      sumAccUtilNavCents,
      sumDebtCents,
      sumNetPayoutCents,
      sumCarryOverCents,
      missingNavidadCount,
    };
  }, [state.liquidations, state.members]);

  const carryOverProjections = useMemo(() => {
    const nextYear = state.cycle.year + 1;
    return state.liquidations
      .filter(
        (liq) => liq.carry_over_principal_debt_cents > 0 || liq.carry_over_interest_debt_cents > 0
      )
      .map((liq) => {
        const mem = state.members.find((m) => m.id === liq.member_id);
        const projection = buildCarryOver12MonthProjection(
          liq.carry_over_principal_debt_cents,
          liq.carry_over_interest_debt_cents,
          state.organization.monthly_interest_rate,
          nextYear
        );
        return {
          liq,
          member: mem || null,
          isRetired: Boolean(
            mem && mem.status !== 'activo' && mem.status !== 'retiro_solicitado'
          ),
          carryOverTotalCents:
            liq.carry_over_principal_debt_cents + liq.carry_over_interest_debt_cents,
          projection,
        };
      });
  }, [state.liquidations, state.members, state.cycle.year, state.organization.monthly_interest_rate]);

  const carryOverTotals = useMemo(() => {
    return carryOverProjections.reduce(
      (acc, item) => ({
        principalCents: acc.principalCents + item.liq.carry_over_principal_debt_cents,
        priorInterestCents: acc.priorInterestCents + item.liq.carry_over_interest_debt_cents,
        carryOverTotalCents: acc.carryOverTotalCents + item.carryOverTotalCents,
        projectedInterestCents: acc.projectedInterestCents + item.projection.totalInterestCents,
        projectedTotalCents: acc.projectedTotalCents + item.projection.totalDueCents,
      }),
      {
        principalCents: 0,
        priorInterestCents: 0,
        carryOverTotalCents: 0,
        projectedInterestCents: 0,
        projectedTotalCents: 0,
      }
    );
  }, [carryOverProjections]);

  const compTotals = useMemo(() => {
    const sumPctWithout = scenarioWithoutRetired.rows.reduce((acc, r) => acc + r.participation_pct, 0);
    const sumProfitWithout = scenarioWithoutRetired.rows.reduce((acc, r) => acc + r.profit_share_cents, 0);
    const sumNetWithout = scenarioWithoutRetired.rows.reduce((acc, r) => acc + r.net_payout_cents, 0);

    const sumPctWith = scenarioWithRetired.rows.reduce((acc, r) => acc + r.participation_pct, 0);
    const sumProfitWith = scenarioWithRetired.rows.reduce((acc, r) => acc + r.profit_share_cents, 0);
    const sumNetWith = scenarioWithRetired.rows.reduce((acc, r) => acc + r.net_payout_cents, 0);

    return {
      sumPctWithout,
      sumProfitWithout,
      sumNetWithout,
      sumPctWith,
      sumProfitWith,
      sumNetWith,
      diffProfit: sumProfitWith - sumProfitWithout,
      diffNet: sumNetWith - sumNetWithout,
    };
  }, [scenarioWithoutRetired, scenarioWithRetired]);

  return (
    <div className="space-y-6">
      {/* Annual Summary & Profit Distribution Header */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-200">
          <div>
            <h3 className="text-base font-bold text-slate-900">
              Cierre Anual, Cálculo de Utilidades y Liquidación — Ciclo {state.cycle.year}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Distribución de ganancia neta: 10% regalos · 10% administración · 80% socios (ponderado por acciones-mes con redondeo exacto a céntimos). Puede calcular con o sin utilidad a socios retirados.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => exportAnnualCloseExcel(state)}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-800 hover:bg-emerald-900 text-white text-xs font-semibold rounded-lg whitespace-nowrap"
            >
              <FileSpreadsheet className="w-4 h-4" />
              Exportar Excel
            </button>

            {state.cycle.status === 'abierto' && (
              <>
                <div
                  className="inline-flex rounded-lg border border-slate-300 bg-slate-50 p-0.5 text-xs"
                  role="group"
                  aria-label="Modalidad de cálculo de utilidades para socios retirados"
                >
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setIncludeRetiredProfit(true)}
                    className={`px-2.5 py-1.5 rounded-md font-medium transition-colors whitespace-nowrap ${
                      includeRetiredProfit
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                    title="Incluye a socios retirados del ciclo en la utilidad proporcional sin contar su mes de retiro"
                  >
                    Con retirados
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setIncludeRetiredProfit(false)}
                    className={`px-2.5 py-1.5 rounded-md font-medium transition-colors whitespace-nowrap ${
                      !includeRetiredProfit
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                    title="Reparte el 80% únicamente entre los socios activos y con retiro pendiente"
                  >
                    Sin retirados
                  </button>
                </div>

                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    runOp(
                      '/api/annual-close/calculate',
                      { cycle_year: state.cycle.year, include_retired_profit: includeRetiredProfit },
                      includeRetiredProfit
                        ? 'Utilidades y liquidaciones calculadas incluyendo socios retirados (sin mes de retiro).'
                        : 'Utilidades y liquidaciones calculadas solo para socios activos (sin retirados).'
                    )
                  }
                  className="flex items-center gap-1.5 px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg whitespace-nowrap"
                >
                  <Calculator className="w-4 h-4" />
                  Calcular utilidades y liquidaciones
                </button>
              </>
            )}

            {state.cycle.status === 'cerrado' && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  runOp(
                    '/api/cycles/start-next',
                    {},
                    `Ciclo ${state.cycle.year + 1} iniciado con traslado de caja y deudas pendientes.`
                  )
                }
                className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-800 hover:bg-emerald-900 text-white text-xs font-semibold rounded-lg whitespace-nowrap"
              >
                <ArrowRightCircle className="w-4 h-4" />
                Iniciar ciclo {state.cycle.year + 1} (trasladar caja)
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-4 text-xs">
          <div>
            <div className="text-slate-500">Ganancia neta del ejercicio</div>
            <div className="text-lg font-bold font-mono tabular-nums text-slate-900 mt-0.5">
              {formatPEN(state.kpis.net_profit_cents)}
            </div>
          </div>
          <div>
            <div className="text-slate-500">10% Regalos fin de año</div>
            <div className="text-lg font-bold font-mono tabular-nums text-slate-800 mt-0.5">
              {formatPEN(state.kpis.gift_reserve_cents)}
            </div>
          </div>
          <div>
            <div className="text-slate-500">10% Gastos administrativos</div>
            <div className="text-lg font-bold font-mono tabular-nums text-slate-800 mt-0.5">
              {formatPEN(state.kpis.admin_reserve_cents)}
            </div>
          </div>
          <div>
            <div className="text-slate-500">80% Utilidad socios</div>
            <div className="text-lg font-bold font-mono tabular-nums text-emerald-800 mt-0.5">
              {formatPEN(state.kpis.distributable_profit_cents)}
            </div>
          </div>
        </div>

        {/* Annual Approval Box (President approval suffices) */}
        {state.liquidations.length > 0 && (
          <div className="mt-5 pt-4 border-t border-slate-200 flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span className="font-semibold text-slate-800 inline-flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-slate-400" />
                Aprobación del cierre anual (Basta aprobación del Presidente):
              </span>
              <span className={state.cycle.president_approved ? 'text-emerald-700 font-semibold' : 'text-amber-800 font-medium'}>
                Presidente: {state.cycle.president_approved ? 'Aprobado' : 'Pendiente (Req.)'}
              </span>
              <span>·</span>
              <span className={state.cycle.treasurer_approved ? 'text-emerald-700 font-semibold' : 'text-slate-500'}>
                Tesorero: {state.cycle.treasurer_approved ? 'Visto bueno' : 'Opcional'}
              </span>
              <span>·</span>
              <span className={state.cycle.secretary_approved ? 'text-emerald-700 font-semibold' : 'text-slate-500'}>
                Secretario: {state.cycle.secretary_approved ? 'Visto bueno' : 'Opcional'}
              </span>
            </div>

            {state.cycle.status === 'abierto' && (
              <div className="flex flex-wrap items-center gap-2">
                {currentRole === 'presidente' ? (
                  <>
                    <input
                      type="text"
                      value={offlineNote}
                      onChange={(e) => setOfflineNote(e.target.value)}
                      placeholder="Acuerdo presencial (opcional)"
                      className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        runOp(
                          '/api/annual-close/approve',
                          {
                            cycle_year: state.cycle.year,
                            as_role: currentRole,
                            offline_agreement_note: offlineNote || undefined,
                          },
                          `Cierre anual del ciclo ${state.cycle.year} aprobado y cerrado por el Presidente.`
                        )
                      }
                      className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-800 hover:bg-emerald-900 text-white text-xs font-semibold rounded-lg whitespace-nowrap"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      Aprobar cierre anual (Presidente)
                    </button>
                  </>
                ) : (
                  <>
                    {!(
                      (currentRole === 'tesorero' && state.cycle.treasurer_approved) ||
                      (currentRole === 'secretario' && state.cycle.secretary_approved)
                    ) && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          runOp(
                            '/api/annual-close/approve',
                            {
                              cycle_year: state.cycle.year,
                              as_role: currentRole,
                            },
                            `Visto bueno registrado como ${roleLabel(currentRole)}. El cierre definitivo se completa al aprobar el Presidente.`
                          )
                        }
                        className="flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-medium rounded-lg whitespace-nowrap"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Registrar visto bueno ({roleLabel(currentRole)})
                      </button>
                    )}
                    <span className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-md font-medium">
                      Requiere aprobación del Presidente
                    </span>
                  </>
                )}
              </div>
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

      {/* Official Liquidations Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                Cuadro de Liquidación Individual y Compensación de Deudas
              </h3>
              {state.liquidations.length > 0 && retiredComparisonRows.length > 0 && (
                <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                  {savedIncludesRetired
                    ? 'Modalidad guardada: Con utilidad a retirados (sin mes retiro)'
                    : 'Modalidad guardada: Sin utilidad a retirados (solo activos)'}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Liquidación neta = Capital acciones (si no fue retirado) + Utilidad + Navidad (S/ 100.00 por socio activo) − Intereses pendientes − Capital pendiente. Solo pago completo (sin pagos parciales).
            </p>
          </div>
          {state.liquidations.length > 0 && (
            <span className="text-xs font-mono text-slate-600">
              Suma utilidades asignadas: {formatPEN(sumDistributedProfit)}
            </span>
          )}
        </div>

        {state.cycle.status === 'abierto' &&
          state.liquidations.length > 0 &&
          liqTotals.missingNavidadCount > 0 && (
            <div className="px-5 py-2.5 bg-amber-50 border-b border-amber-200 text-xs text-amber-900">
              Hay liquidaciones guardadas anteriormente sin el bono <strong>Navidad (S/ 100.00)</strong>. Presione <strong>&ldquo;Calcular utilidades y liquidaciones&rdquo;</strong> para recalcular y descontar S/ 100.00 de la deuda trasladada.
            </div>
          )}

        {state.liquidations.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Seleccione <strong>&ldquo;Con retirados&rdquo;</strong> o <strong>&ldquo;Sin retirados&rdquo;</strong> y presione <strong>&ldquo;Calcular utilidades y liquidaciones&rdquo;</strong> para generar el cierre anual del ciclo {state.cycle.year}.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2.5 px-3 text-left font-semibold">Socio</th>
                  <th className="py-2.5 px-3 text-right font-semibold whitespace-nowrap">Valor Acción x Meses</th>
                  <th className="py-2.5 px-3 text-right font-semibold">% Part.</th>
                  <th className="py-2.5 px-3 text-right font-semibold whitespace-nowrap">Acc. Tot.</th>
                  <th className="py-2.5 px-3 text-right font-semibold">Utilidad</th>
                  <th className="py-2.5 px-3 text-right font-semibold">Navidad</th>
                  <th className="py-2.5 px-3 text-right font-semibold whitespace-nowrap">Acc+Util+Nav</th>
                  <th className="py-2.5 px-3 text-right font-semibold">Deuda</th>
                  <th className="py-2.5 px-3 text-right font-semibold">Liquidación Neta</th>
                  <th className="py-2.5 px-3 text-right font-semibold">Deuda Trasladada</th>
                  <th className="py-2.5 px-3 text-left font-semibold">Estado</th>
                  <th className="py-2.5 px-3 text-right font-semibold">Pago Completo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {state.liquidations.map((liq) => {
                  const mem = state.members.find((m) => m.id === liq.member_id);
                  const carryOver = liq.carry_over_principal_debt_cents + liq.carry_over_interest_debt_cents;
                  const navidadCents = getLiquidationChristmasBonusCents(liq);
                  const accUtilNavCents = liq.share_capital_cents + liq.profit_share_cents + navidadCents;
                  const totalDebt =
                    liq.pending_interest_deducted_cents +
                    liq.pending_principal_deducted_cents +
                    carryOver;
                  const isRetired =
                    mem && mem.status !== 'activo' && mem.status !== 'retiro_solicitado';
                  return (
                    <tr key={liq.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-3 font-medium text-slate-900 whitespace-nowrap">
                        <div>{mem ? `${mem.code} — ${mem.last_names}` : `#${liq.member_id}`}</div>
                        {isRetired && (
                          <div className="text-[10px] font-normal text-amber-800">
                            Retirado{mem.withdrawal_date ? ` · ${formatDateES(mem.withdrawal_date)}` : ''}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {liq.shares_months_score.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600">
                        {liq.participation_pct.toFixed(2)}%
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        <div>{formatPEN(liq.share_capital_cents)}</div>
                        {isRetired && liq.share_capital_cents === 0 && (
                          <div className="text-[10px] font-sans text-slate-400">Devuelto al retiro</div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-700 font-medium">
                        {formatPEN(liq.profit_share_cents)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-700 font-medium">
                        <div>{formatPEN(navidadCents)}</div>
                        {isRetired && navidadCents === 0 && (
                          <div className="text-[10px] font-sans text-slate-400">Retirado</div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                        {formatPEN(accUtilNavCents)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                        {totalDebt > 0 ? formatPEN(totalDebt) : 'S/ 0.00'}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-slate-900">
                        {formatPEN(liq.net_payout_cents)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-amber-800">
                        <div>{carryOver > 0 ? formatPEN(carryOver) : 'S/ 0.00'}</div>
                        {carryOver > 0 && (
                          <div className="text-[10px] font-sans text-slate-500">
                            12 cuotas ({state.cycle.year + 1})
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={`font-medium ${
                            liq.status === 'pagada'
                              ? 'text-emerald-700'
                              : liq.status === 'pendiente'
                              ? 'text-rose-700'
                              : 'text-slate-700'
                          }`}
                        >
                          {liquidationStatusLabel(liq.status)}
                        </span>
                        {liq.payment_date && (
                          <div className="text-[10px] text-slate-400">{formatDateES(liq.payment_date)}</div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        {(liq.status === 'aprobada' || liq.status === 'pendiente') && liq.net_payout_cents > 0 && (
                          <button
                            type="button"
                            onClick={() => setPayingLiq(liq)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-800 hover:bg-emerald-900 text-white rounded text-[11px] font-semibold whitespace-nowrap"
                          >
                            <CreditCard className="w-3 h-3" /> Pagar 100%
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="bg-slate-50 border-t-2 border-slate-200 font-semibold text-slate-900">
                <tr>
                  <td className="py-2.5 px-3">TOTALES</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                    {liqTotals.sumSharesMonths.toFixed(2)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                    {liqTotals.sumPct.toFixed(2)}%
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                    {formatPEN(liqTotals.sumShareCapCents)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-800">
                    {formatPEN(liqTotals.sumProfitCents)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-800">
                    {formatPEN(liqTotals.sumNavidadCents)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                    {formatPEN(liqTotals.sumAccUtilNavCents)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                    {formatPEN(liqTotals.sumDebtCents)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                    {formatPEN(liqTotals.sumNetPayoutCents)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-amber-800">
                    {formatPEN(liqTotals.sumCarryOverCents)}
                  </td>
                  <td colSpan={2} />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>

      {/* 12-Month Carry-Over Debt Projection */}
      {carryOverProjections.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <CalendarClock className="w-4 h-4 text-amber-700" />
                Proyección de Deudas Trasladadas a 12 Cuotas — Ciclo {state.cycle.year + 1}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Toda deuda pendiente que pasa al siguiente ciclo se proyecta automáticamente en 12 cuotas mensuales (Enero a Diciembre {state.cycle.year + 1}) con interés del {(state.organization.monthly_interest_rate * 100).toFixed(1)}% mensual sobre saldo.
              </p>
            </div>
            <span className="text-xs font-medium px-2.5 py-1 rounded-md bg-amber-50 text-amber-900 border border-amber-200">
              Plazo estándar: 12 meses
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 px-5 py-3.5 bg-slate-50/70 border-b border-slate-200 text-xs">
            <div>
              <div className="text-slate-500">Socios con deuda trasladada</div>
              <div className="font-bold text-slate-900 mt-0.5">
                {carryOverProjections.length}{' '}
                {carryOverProjections.length === 1 ? 'socio' : 'socios'}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Capital trasladado</div>
              <div className="font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                {formatPEN(carryOverTotals.principalCents)}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Interés proyectado (12 cuotas + ant.)</div>
              <div className="font-bold font-mono tabular-nums text-amber-800 mt-0.5">
                {formatPEN(carryOverTotals.projectedInterestCents)}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Total proyectado a pagar (12m)</div>
              <div className="font-bold font-mono tabular-nums text-emerald-900 mt-0.5">
                {formatPEN(carryOverTotals.projectedTotalCents)}
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2.5 px-3 text-left font-semibold">Socio</th>
                  <th className="py-2.5 px-3 text-right font-semibold">Cap. Trasladado</th>
                  <th className="py-2.5 px-3 text-right font-semibold">Int. Ant.</th>
                  <th className="py-2.5 px-3 text-right font-semibold">Deuda Trasl.</th>
                  <th className="py-2.5 px-3 text-center font-semibold">Plazo</th>
                  <th className="py-2.5 px-3 text-right font-semibold">Cuota 1 (Ene)</th>
                  <th className="py-2.5 px-3 text-right font-semibold">Cuota 12 (Dic)</th>
                  <th className="py-2.5 px-3 text-right font-semibold">Int. Total 12m</th>
                  <th className="py-2.5 px-3 text-right font-semibold">Total 12 Cuotas</th>
                  <th className="py-2.5 px-3 text-right font-semibold">Cronograma</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {carryOverProjections.map(({ liq, member, isRetired, carryOverTotalCents, projection }) => {
                  const isExpanded = expandedProjMemberId === liq.member_id;
                  return (
                    <React.Fragment key={liq.id}>
                      <tr className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-3 font-medium text-slate-900 whitespace-nowrap">
                          <div>
                            {member ? `${member.code} — ${member.last_names}` : `#${liq.member_id}`}
                          </div>
                          {isRetired && (
                            <div className="text-[10px] font-normal text-amber-800">Retirado</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          {formatPEN(liq.carry_over_principal_debt_cents)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600">
                          {formatPEN(liq.carry_over_interest_debt_cents)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-amber-800">
                          {formatPEN(carryOverTotalCents)}
                        </td>
                        <td className="py-2.5 px-3 text-center whitespace-nowrap">
                          <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-medium">
                            12 cuotas
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          {formatPEN(projection.firstQuotaCents)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          {formatPEN(projection.lastQuotaCents)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                          {formatPEN(projection.totalInterestCents)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-slate-900">
                          {formatPEN(projection.totalDueCents)}
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedProjMemberId(isExpanded ? null : liq.member_id)
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 hover:bg-slate-100 text-slate-700 rounded text-[11px] font-medium"
                          >
                            {isExpanded ? (
                              <>
                                <ChevronUp className="w-3.5 h-3.5" /> Ocultar
                              </>
                            ) : (
                              <>
                                <ChevronDown className="w-3.5 h-3.5" /> Ver 12 cuotas
                              </>
                            )}
                          </button>
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr className="bg-amber-50/40">
                          <td colSpan={10} className="px-4 py-3">
                            <div className="bg-white border border-amber-200 rounded-lg overflow-hidden">
                              <div className="px-3 py-2 bg-amber-50 border-b border-amber-200 flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold text-amber-950">
                                <span>
                                  Cronograma proyectado a 12 cuotas ({state.cycle.year + 1}) —{' '}
                                  {member
                                    ? `${member.code} ${member.last_names}, ${member.first_names}`
                                    : `Socio #${liq.member_id}`}
                                </span>
                                <span className="font-mono">
                                  Total 12 cuotas: {formatPEN(projection.totalDueCents)}
                                </span>
                              </div>
                              <div className="overflow-x-auto">
                                <table className="w-full text-[11px]">
                                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                                    <tr>
                                      <th className="py-1.5 px-3 text-left font-semibold">Cuota</th>
                                      <th className="py-1.5 px-3 text-left font-semibold">Mes</th>
                                      <th className="py-1.5 px-3 text-right font-semibold">Saldo Inicial</th>
                                      <th className="py-1.5 px-3 text-right font-semibold">Capital</th>
                                      <th className="py-1.5 px-3 text-right font-semibold">Interés (3% + ant.)</th>
                                      <th className="py-1.5 px-3 text-right font-semibold">Total Cuota</th>
                                      <th className="py-1.5 px-3 text-right font-semibold">Saldo Tras Cuota</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100">
                                    {projection.installments.map((q) => (
                                      <tr key={q.installment_number}>
                                        <td className="py-1.5 px-3 font-mono">
                                          #{q.installment_number}
                                        </td>
                                        <td className="py-1.5 px-3 whitespace-nowrap">
                                          {q.month_label} {state.cycle.year + 1}
                                        </td>
                                        <td className="py-1.5 px-3 text-right font-mono tabular-nums text-slate-600">
                                          {formatPEN(q.remaining_principal_after_cents + q.principal_cents)}
                                        </td>
                                        <td className="py-1.5 px-3 text-right font-mono tabular-nums">
                                          {formatPEN(q.principal_cents)}
                                        </td>
                                        <td className="py-1.5 px-3 text-right font-mono tabular-nums">
                                          {formatPEN(q.interest_cents + q.prior_interest_cents)}
                                        </td>
                                        <td className="py-1.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                                          {formatPEN(q.total_due_cents)}
                                        </td>
                                        <td className="py-1.5 px-3 text-right font-mono tabular-nums text-slate-600">
                                          {formatPEN(q.remaining_principal_after_cents)}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
              <tfoot className="bg-slate-50 border-t-2 border-slate-200 font-semibold text-slate-900">
                <tr>
                  <td className="py-2.5 px-3">TOTALES</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                    {formatPEN(carryOverTotals.principalCents)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                    {formatPEN(carryOverTotals.priorInterestCents)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-amber-800">
                    {formatPEN(carryOverTotals.carryOverTotalCents)}
                  </td>
                  <td className="py-2.5 px-3 text-center">12 cuotas</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-400">—</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-400">—</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                    {formatPEN(carryOverTotals.projectedInterestCents)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-900">
                    {formatPEN(carryOverTotals.projectedTotalCents)}
                  </td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {/* Live Comparative Table: Without vs With Retired Members */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Comparativo de Utilidades: Sin vs. Con Socios Retirados
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Contraste en tiempo real entre repartir el 80% solo entre socios activos versus incluir a socios retirados del ciclo (sin contar su mes de retiro).
            </p>
          </div>
          {state.cycle.status === 'abierto' && retiredComparisonRows.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setIncludeRetiredProfit(false);
                  runOp(
                    '/api/annual-close/calculate',
                    { cycle_year: state.cycle.year, include_retired_profit: false },
                    'Liquidación aplicada sin utilidad para socios retirados.'
                  );
                }}
                className="px-3 py-1.5 border border-slate-300 hover:bg-slate-50 text-slate-800 font-semibold rounded-lg whitespace-nowrap"
              >
                Aplicar: Sin retirados
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setIncludeRetiredProfit(true);
                  runOp(
                    '/api/annual-close/calculate',
                    { cycle_year: state.cycle.year, include_retired_profit: true },
                    'Liquidación aplicada incluyendo utilidad a socios retirados (sin mes de retiro).'
                  );
                }}
                className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-lg whitespace-nowrap"
              >
                Aplicar: Con retirados
              </button>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 px-5 py-3.5 bg-slate-50/70 border-b border-slate-200 text-xs">
          <div>
            <div className="text-slate-500">Retirados con acciones-mes en el ciclo</div>
            <div className="font-bold text-slate-900 mt-0.5">
              {retiredComparisonRows.length}{' '}
              {retiredComparisonRows.length === 1 ? 'socio retirado' : 'socios retirados'}
            </div>
          </div>
          <div>
            <div className="text-slate-500">Utilidad asignada a retirados (Con retirados)</div>
            <div className="font-bold font-mono tabular-nums text-emerald-800 mt-0.5">
              {formatPEN(retiredProfitTotalCents)}
            </div>
          </div>
          <div>
            <div className="text-slate-500">Impacto conjunto en socios activos (Con − Sin)</div>
            <div className="font-bold font-mono tabular-nums text-amber-800 mt-0.5">
              {formatSignedPEN(-retiredProfitTotalCents)}
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr className="border-b border-slate-200">
                <th rowSpan={2} className="py-2 px-3 text-left font-semibold align-bottom">
                  Socio
                </th>
                <th rowSpan={2} className="py-2 px-3 text-right font-semibold align-bottom whitespace-nowrap">
                  Acc. x Meses
                </th>
                <th
                  colSpan={3}
                  className="py-1.5 px-3 text-center font-semibold border-l border-slate-200 bg-slate-100/70 text-slate-800"
                >
                  Sin utilidad a retirados (Solo activos)
                  {savedIncludesRetired === false && retiredComparisonRows.length > 0 && (
                    <span className="ml-1.5 text-[10px] font-bold text-emerald-700">· Aplicado</span>
                  )}
                </th>
                <th
                  colSpan={3}
                  className="py-1.5 px-3 text-center font-semibold border-l border-slate-200 bg-emerald-50/50 text-emerald-900"
                >
                  Con utilidad a retirados (Sin mes retiro)
                  {savedIncludesRetired === true && retiredComparisonRows.length > 0 && (
                    <span className="ml-1.5 text-[10px] font-bold text-emerald-700">· Aplicado</span>
                  )}
                </th>
                <th
                  colSpan={2}
                  className="py-1.5 px-3 text-center font-semibold border-l border-slate-200 text-slate-800"
                >
                  Diferencia (Con − Sin)
                </th>
              </tr>
              <tr>
                <th className="py-2 px-3 text-right font-semibold border-l border-slate-200 bg-slate-100/70 whitespace-nowrap">
                  % Part.
                </th>
                <th className="py-2 px-3 text-right font-semibold bg-slate-100/70 whitespace-nowrap">
                  Utilidad
                </th>
                <th className="py-2 px-3 text-right font-semibold bg-slate-100/70 whitespace-nowrap">
                  Liq. Neta
                </th>
                <th className="py-2 px-3 text-right font-semibold border-l border-slate-200 bg-emerald-50/50 whitespace-nowrap">
                  % Part.
                </th>
                <th className="py-2 px-3 text-right font-semibold bg-emerald-50/50 whitespace-nowrap">
                  Utilidad
                </th>
                <th className="py-2 px-3 text-right font-semibold bg-emerald-50/50 whitespace-nowrap">
                  Liq. Neta
                </th>
                <th className="py-2 px-3 text-right font-semibold border-l border-slate-200 whitespace-nowrap">
                  Δ Utilidad
                </th>
                <th className="py-2 px-3 text-right font-semibold whitespace-nowrap">
                  Δ Liq. Neta
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {scenarioWithRetired.rows.map((withRow) => {
                const withoutRow = withoutRowByMember.get(withRow.member_id);
                const pctWithout = withoutRow ? withoutRow.participation_pct : 0;
                const profitWithout = withoutRow ? withoutRow.profit_share_cents : 0;
                const netWithout = withoutRow ? withoutRow.net_payout_cents : 0;

                const diffProfit = withRow.profit_share_cents - profitWithout;
                const diffNet = withRow.net_payout_cents - netWithout;

                return (
                  <tr
                    key={withRow.member_id}
                    className={withRow.is_retired ? 'bg-amber-50/35 hover:bg-amber-50/60' : 'hover:bg-slate-50/70'}
                  >
                    <td className="py-2 px-3 font-medium text-slate-900 whitespace-nowrap">
                      <div>
                        {withRow.member_code} — {withRow.member_last_names}
                      </div>
                      {withRow.is_retired && (
                        <div className="text-[10px] font-normal text-amber-800">
                          Retirado{withRow.withdrawal_date ? ` · ${formatDateES(withRow.withdrawal_date)}` : ''}
                        </div>
                      )}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-700">
                      {withRow.shares_months_score.toFixed(2)}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600 border-l border-slate-200">
                      {withoutRow ? `${pctWithout.toFixed(2)}%` : '—'}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-800">
                      {formatPEN(profitWithout)}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-medium text-slate-900">
                      {formatPEN(netWithout)}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600 border-l border-slate-200">
                      {withRow.participation_pct.toFixed(2)}%
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-emerald-800 font-medium">
                      {formatPEN(withRow.profit_share_cents)}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-medium text-slate-900">
                      {formatPEN(withRow.net_payout_cents)}
                    </td>
                    <td
                      className={`py-2 px-3 text-right font-mono tabular-nums font-semibold border-l border-slate-200 ${
                        diffProfit > 0
                          ? 'text-emerald-700'
                          : diffProfit < 0
                          ? 'text-amber-800'
                          : 'text-slate-400'
                      }`}
                    >
                      {formatSignedPEN(diffProfit)}
                    </td>
                    <td
                      className={`py-2 px-3 text-right font-mono tabular-nums font-semibold ${
                        diffNet > 0
                          ? 'text-emerald-700'
                          : diffNet < 0
                          ? 'text-amber-800'
                          : 'text-slate-400'
                      }`}
                    >
                      {formatSignedPEN(diffNet)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot className="bg-slate-50 border-t-2 border-slate-200 font-semibold text-slate-900">
              <tr>
                <td className="py-2.5 px-3">TOTALES</td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-500">—</td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums border-l border-slate-200">
                  {compTotals.sumPctWithout.toFixed(2)}%
                </td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                  {formatPEN(compTotals.sumProfitWithout)}
                </td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                  {formatPEN(compTotals.sumNetWithout)}
                </td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums border-l border-slate-200">
                  {compTotals.sumPctWith.toFixed(2)}%
                </td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-800">
                  {formatPEN(compTotals.sumProfitWith)}
                </td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                  {formatPEN(compTotals.sumNetWith)}
                </td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums border-l border-slate-200 text-slate-700">
                  {formatSignedPEN(compTotals.diffProfit)}
                </td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                  {formatSignedPEN(compTotals.diffNet)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      {/* Full-Payment Liquidation Modal */}
      {payingLiq && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4">
            <h3 className="text-base font-bold text-slate-900">
              Pago Completo de Liquidación Anual
            </h3>
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs space-y-1">
              <div className="flex justify-between">
                <span>Importe neto obligatorio (no admite pagos parciales):</span>
                <strong className="font-mono text-emerald-800">{formatPEN(payingLiq.net_payout_cents)}</strong>
              </div>
              <div className="flex justify-between text-slate-500">
                <span>Caja disponible actual:</span>
                <span className="font-mono">{formatPEN(state.kpis.available_cash_cents)}</span>
              </div>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                runOp(`/api/liquidations/${payingLiq.id}/pay`, payForm, 'Liquidación pagada en su totalidad.').then(
                  () => setPayingLiq(null)
                );
              }}
              className="space-y-3"
            >
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Medio de pago</label>
                <select
                  value={payForm.payment_method}
                  onChange={(e) => setPayForm({ ...payForm, payment_method: e.target.value as PaymentMethod })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="efectivo">Efectivo</option>
                  <option value="transferencia">Transferencia bancaria</option>
                  <option value="digital">Medio digital equivalente</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Fecha de pago</label>
                  <input
                    type="date"
                    required
                    value={payForm.payment_date}
                    onChange={(e) => setPayForm({ ...payForm, payment_date: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">N° Operación</label>
                  <input
                    type="text"
                    value={payForm.operation_number}
                    onChange={(e) => setPayForm({ ...payForm, operation_number: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Comprobante / Referencia</label>
                <input
                  type="text"
                  value={payForm.voucher_ref}
                  onChange={(e) => setPayForm({ ...payForm, voucher_ref: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPayingLiq(null)}
                  className="px-4 py-2 text-xs font-medium border border-slate-300 rounded-lg"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 text-xs font-semibold text-white bg-emerald-800 hover:bg-emerald-900 rounded-lg"
                >
                  Confirmar pago total
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

