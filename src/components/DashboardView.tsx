import React, { useMemo, useState } from 'react';
import { RefreshCw, WifiOff } from 'lucide-react';
import type { FullAppState } from '../types';
import { formatPEN } from '../lib/format';

interface DashboardViewProps {
  state: FullAppState;
  offlinePendingCount: number;
  onSyncOffline: () => void;
  onNavigate: (tab: string) => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  state,
  offlinePendingCount,
  onSyncOffline,
  onNavigate,
}) => {
  const { kpis, monthly_cash_ledger } = state;
  const [hoverMonth, setHoverMonth] = useState<number | null>(null);

  const activeMonths = useMemo(() => {
    const heldMax = Math.max(
      1,
      ...state.meetings.map((m) => m.month),
      monthly_cash_ledger.filter((m) => m.total_in_cents > 0 || m.total_out_cents > 0).length
    );
    return monthly_cash_ledger.slice(0, Math.max(heldMax, 10));
  }, [monthly_cash_ledger, state.meetings]);

  const maxChartVal = useMemo(() => {
    let max = 100000;
    for (const m of activeMonths) {
      max = Math.max(max, m.closing_cash_cents, m.total_in_cents, m.disbursements_out_cents);
    }
    return max;
  }, [activeMonths]);

  const totalFinancialIncome = kpis.interest_collected_cents + kpis.fines_collected_cents;
  const totalCapitalAndEquity = kpis.total_share_capital_cents + kpis.opening_cash_cents;

  return (
    <div className="space-y-6">
      {/* Offline sync banner only when pending items exist */}
      {offlinePendingCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-4 p-4 rounded-xl bg-amber-50 border border-amber-200">
          <div className="flex items-center gap-3">
            <WifiOff className="w-5 h-5 text-amber-700 shrink-0" />
            <div>
              <div className="text-sm font-semibold text-amber-950">
                {offlinePendingCount} operación(es) presencial(es) pendientes de sincronización
              </div>
              <div className="text-xs text-amber-800">
                Guardadas localmente en este dispositivo. Sincronice al recuperar conexión a internet.
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onSyncOffline}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-700 hover:bg-amber-800 text-white text-xs font-semibold whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Sincronizar ahora
          </button>
        </div>
      )}

      {/* Prior year liquidation lock alert if applicable */}
      {kpis.prior_cycle_pending_liquidations_count > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-4 p-4 rounded-xl bg-rose-50 border border-rose-200">
          <div>
            <div className="text-sm font-semibold text-rose-950">
              Prioridad de pago: {kpis.prior_cycle_pending_liquidations_count} liquidación(es) del ciclo anterior pendiente(s)
            </div>
            <div className="text-xs text-rose-800">
              Los nuevos desembolsos de préstamos permanecen bloqueados hasta cancelar las liquidaciones pendientes.
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('cierre')}
            className="px-3.5 py-2 rounded-lg bg-rose-700 hover:bg-rose-800 text-white text-xs font-semibold whitespace-nowrap shrink-0"
          >
            Ir a Liquidaciones
          </button>
        </div>
      )}

      {/* Primary Financial Separation Strip (Cash vs Share Capital vs Active Loans vs Net Profit) */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Dinero disponible en caja</div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-emerald-800">
            {formatPEN(kpis.available_cash_cents)}
          </div>
          <div className="mt-2 text-xs text-slate-500">
            Saldo inicial {formatPEN(kpis.opening_cash_cents)} · Liquidez real en efectivo/banco
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Capital total en acciones</div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {formatPEN(kpis.total_share_capital_cents)}
          </div>
          <div className="mt-2 text-xs text-slate-500">
            {kpis.total_shares_count} acciones · {kpis.active_members} socios activos
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Capital pendiente de recuperación</div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {formatPEN(kpis.pending_principal_recovery_cents)}
          </div>
          <div className="mt-2 text-xs text-slate-500">
            Total prestado en el ciclo: {formatPEN(kpis.total_loaned_cycle_cents)}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Ganancia neta del ejercicio</div>
          <div
            className={`mt-2 text-2xl font-bold font-mono tabular-nums ${
              kpis.net_profit_cents >= 0 ? 'text-emerald-700' : 'text-rose-700'
            }`}
          >
            {formatPEN(kpis.net_profit_cents)}
          </div>
          <div className="mt-2 text-xs text-slate-500">
            80% socios: {formatPEN(kpis.distributable_profit_cents)} · No incluye capital
          </div>
        </div>
      </div>

      {/* Complete 15-KPI Grid (no nested card sandwiches) */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Indicadores Financieros y Operativos — Ciclo {kpis.cycle_year}
            </h2>
            <p className="text-xs text-slate-500">
              Separación estricta entre caja, capital social, cartera prestada, cuentas por cobrar y utilidades.
            </p>
          </div>
          <span className="text-xs text-slate-500 font-mono tabular-nums">
            Patrimonio base: {formatPEN(totalCapitalAndEquity)}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-slate-100">
          <div className="p-4">
            <div className="text-xs text-slate-500">Socios activos</div>
            <div className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900">
              {kpis.active_members} <span className="text-xs font-normal text-slate-400">/ {kpis.total_members} reg.</span>
            </div>
          </div>

          <div className="p-4">
            <div className="text-xs text-slate-500">Intereses generados</div>
            <div className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900">
              {formatPEN(kpis.interest_generated_cents)}
            </div>
          </div>

          <div className="p-4">
            <div className="text-xs text-slate-500">Intereses cobrados</div>
            <div className="mt-1 text-lg font-bold font-mono tabular-nums text-emerald-700">
              {formatPEN(kpis.interest_collected_cents)}
            </div>
          </div>

          <div className="p-4">
            <div className="text-xs text-slate-500">Intereses pendientes</div>
            <div className="mt-1 text-lg font-bold font-mono tabular-nums text-amber-700">
              {formatPEN(kpis.interest_pending_cents)}
            </div>
          </div>

          <div className="p-4">
            <div className="text-xs text-slate-500">Multas cobradas</div>
            <div className="mt-1 text-lg font-bold font-mono tabular-nums text-emerald-700">
              {formatPEN(kpis.fines_collected_cents)}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 border-t border-slate-100 divide-y sm:divide-y-0 sm:divide-x divide-slate-100">
          <div className="p-4">
            <div className="text-xs text-slate-500">Multas pendientes</div>
            <div className="mt-1 text-lg font-bold font-mono tabular-nums text-amber-700">
              {formatPEN(kpis.fines_pending_cents)}
            </div>
          </div>

          <div className="p-4">
            <div className="text-xs text-slate-500">Gastos y dietas del período</div>
            <div className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900">
              {formatPEN(kpis.period_expenses_cents)}
            </div>
          </div>

          <div className="p-4">
            <div className="text-xs text-slate-500">Liquidaciones pendientes</div>
            <div className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900">
              {kpis.pending_liquidations_count}{' '}
              <span className="text-xs font-normal text-slate-500">({formatPEN(kpis.pending_liquidations_cents)})</span>
            </div>
          </div>

          <div className="p-4">
            <div className="text-xs text-slate-500">Reuniones realizadas</div>
            <div className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900">
              {kpis.meetings_held_count}{' '}
              <span className="text-xs font-normal text-slate-500">({kpis.closed_meetings_count} cerradas)</span>
            </div>
          </div>

          <div className="p-4">
            <div className="text-xs text-slate-500">Pendientes de sincronización</div>
            <div
              className={`mt-1 text-lg font-bold font-mono tabular-nums ${
                offlinePendingCount > 0 ? 'text-amber-700' : 'text-slate-900'
              }`}
            >
              {offlinePendingCount}
            </div>
          </div>
        </div>
      </div>

      {/* Charts + Financial Breakdown Row */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Monthly Evolution SVG Chart */}
        <div className="xl:col-span-8 bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Evolución Mensual de Caja, Entradas y Desembolsos
              </h3>
              <p className="text-xs text-slate-500">
                Pase el cursor sobre cualquier mes para inspeccionar el detalle exacto en soles.
              </p>
            </div>
            <div className="flex items-center gap-4 text-xs text-slate-600">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-emerald-700 inline-block" /> Saldo en Caja
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-slate-400 inline-block" /> Entradas del Mes
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-amber-600 inline-block" /> Préstamos Entregados
              </span>
            </div>
          </div>

          <div className="relative overflow-x-auto">
            <svg
              viewBox="0 0 760 260"
              className="w-full min-w-[540px] h-64"
              role="img"
              aria-label="Gráfico de evolución mensual de caja, entradas y desembolsos"
            >
              {/* Grid lines */}
              {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
                const y = 210 - ratio * 180;
                const val = Math.round((maxChartVal * ratio) / 100);
                return (
                  <g key={ratio}>
                    <line x1="65" y1={y} x2="740" y2={y} stroke="#e2e8f0" strokeWidth="1" />
                    <text x="58" y={y + 4} textAnchor="end" className="fill-slate-400 text-[10px] font-mono">
                      S/ {val.toLocaleString('es-PE')}
                    </text>
                  </g>
                );
              })}

              {activeMonths.map((m, idx) => {
                const slotW = (740 - 75) / activeMonths.length;
                const xBase = 75 + idx * slotW + slotW * 0.15;
                const barW = Math.max(8, (slotW * 0.7) / 3 - 2);

                const hCash = Math.max(2, (Math.max(0, m.closing_cash_cents) / maxChartVal) * 180);
                const hIn = Math.max(2, (m.total_in_cents / maxChartVal) * 180);
                const hDisb = Math.max(2, (m.disbursements_out_cents / maxChartVal) * 180);
                const isHovered = hoverMonth === m.month;

                return (
                  <g
                    key={m.month}
                    onMouseEnter={() => setHoverMonth(m.month)}
                    onMouseLeave={() => setHoverMonth(null)}
                    className="cursor-pointer"
                  >
                    {isHovered && (
                      <rect
                        x={75 + idx * slotW}
                        y={20}
                        width={slotW}
                        height={190}
                        fill="#f1f5f9"
                        rx="4"
                      />
                    )}
                    <rect
                      x={xBase}
                      y={210 - hCash}
                      width={barW}
                      height={hCash}
                      fill="#047857"
                      rx="2"
                    />
                    <rect
                      x={xBase + barW + 2}
                      y={210 - hIn}
                      width={barW}
                      height={hIn}
                      fill="#94a3b8"
                      rx="2"
                    />
                    <rect
                      x={xBase + (barW + 2) * 2}
                      y={210 - hDisb}
                      width={barW}
                      height={hDisb}
                      fill="#d97706"
                      rx="2"
                    />
                    <text
                      x={75 + idx * slotW + slotW / 2}
                      y="232"
                      textAnchor="middle"
                      className="fill-slate-600 text-[11px] font-medium"
                    >
                      {m.month_name.slice(0, 3)}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>

          {hoverMonth && (
            <div className="mt-3 p-3 rounded-lg bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
              {(() => {
                const m = activeMonths.find((x) => x.month === hoverMonth);
                if (!m) return null;
                return (
                  <>
                    <span className="font-semibold text-slate-900">{m.month_name} {kpis.cycle_year}</span>
                    <span className="font-mono tabular-nums text-emerald-800">
                      Caja cierre: {formatPEN(m.closing_cash_cents)}
                    </span>
                    <span className="font-mono tabular-nums text-slate-700">
                      Entradas: {formatPEN(m.total_in_cents)}
                    </span>
                    <span className="font-mono tabular-nums text-amber-800">
                      Préstamos: {formatPEN(m.disbursements_out_cents)}
                    </span>
                    <span className="font-mono tabular-nums text-slate-600">
                      Gastos/Dietas: {formatPEN(m.dietas_out_cents + m.expenses_out_cents)}
                    </span>
                  </>
                );
              })()}
            </div>
          )}
        </div>

        {/* Profit Composition & Balance Verification Panel */}
        <div className="xl:col-span-4 bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Estructura de Utilidad Anual Proyectada
            </h3>
            <p className="text-xs text-slate-500 mt-1">
              Los gastos operativos y dietas se deducen antes del reparto 10% · 10% · 80%.
            </p>

            <div className="mt-5 space-y-3 text-sm">
              <div className="flex items-center justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-600">Intereses efectivamente cobrados</span>
                <span className="font-mono tabular-nums font-medium text-slate-900">
                  {formatPEN(kpis.interest_collected_cents)}
                </span>
              </div>
              <div className="flex items-center justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-600">Multas efectivamente cobradas</span>
                <span className="font-mono tabular-nums font-medium text-slate-900">
                  {formatPEN(kpis.fines_collected_cents)}
                </span>
              </div>
              <div className="flex items-center justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-600">Ingresos financieros totales</span>
                <span className="font-mono tabular-nums font-semibold text-emerald-700">
                  {formatPEN(totalFinancialIncome)}
                </span>
              </div>
              <div className="flex items-center justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-600">(-) Dietas pagadas a directiva</span>
                <span className="font-mono tabular-nums text-rose-700">
                  -{formatPEN(kpis.period_dietas_cents)}
                </span>
              </div>
              <div className="flex items-center justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-600">(-) Gastos ocasionales aprobados</span>
                <span className="font-mono tabular-nums text-rose-700">
                  -{formatPEN(kpis.period_expenses_cents - kpis.period_dietas_cents)}
                </span>
              </div>
              <div className="flex items-center justify-between pt-2">
                <span className="font-semibold text-slate-900">Ganancia neta actual</span>
                <span className="font-mono tabular-nums font-bold text-slate-900">
                  {formatPEN(kpis.net_profit_cents)}
                </span>
              </div>
            </div>
          </div>

          <div className="mt-6 pt-4 border-t border-slate-200 space-y-2 text-xs">
            <div className="flex justify-between text-slate-600">
              <span>10% Reserva regalos fin de año</span>
              <span className="font-mono tabular-nums font-medium">{formatPEN(kpis.gift_reserve_cents)}</span>
            </div>
            <div className="flex justify-between text-slate-600">
              <span>10% Reserva gastos administrativos</span>
              <span className="font-mono tabular-nums font-medium">{formatPEN(kpis.admin_reserve_cents)}</span>
            </div>
            <div className="flex justify-between text-emerald-800 font-semibold">
              <span>80% Utilidad distribuible a socios</span>
              <span className="font-mono tabular-nums">{formatPEN(kpis.distributable_profit_cents)}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Monthly Evolution Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">
            Tabla de Evolución Mensual de Caja — {kpis.cycle_year}
          </h3>
          <button
            type="button"
            onClick={() => onNavigate('caja')}
            className="text-xs font-semibold text-emerald-800 hover:text-emerald-900 whitespace-nowrap"
          >
            Ir a Caja Mensual
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2.5 px-4 text-left font-semibold">Mes</th>
                <th className="py-2.5 px-4 text-right font-semibold">Saldo Inicial</th>
                <th className="py-2.5 px-4 text-right font-semibold">Acciones</th>
                <th className="py-2.5 px-4 text-right font-semibold">Recup. Capital</th>
                <th className="py-2.5 px-4 text-right font-semibold">Intereses + Multas</th>
                <th className="py-2.5 px-4 text-right font-semibold">Préstamos Entreg.</th>
                <th className="py-2.5 px-4 text-right font-semibold">Gastos y Dietas</th>
                <th className="py-2.5 px-4 text-right font-semibold">Saldo Cierre</th>
                <th className="py-2.5 px-4 text-left font-semibold">Estado de Cierre</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {activeMonths.map((row) => {
                const mt = state.meetings.find((m) => m.month === row.month);
                return (
                <tr key={row.month} className="hover:bg-slate-50/70">
                  <td className="py-2.5 px-4 font-medium text-slate-900">{row.month_name}</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600">
                    {formatPEN(row.opening_cash_cents)}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-800">
                    {formatPEN(row.shares_in_cents)}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-800">
                    {formatPEN(row.principal_in_cents)}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-emerald-700">
                    {formatPEN(row.interest_in_cents + row.fines_in_cents)}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-amber-800">
                    {formatPEN(row.disbursements_out_cents)}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-rose-700">
                    {formatPEN(row.dietas_out_cents + row.expenses_out_cents)}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                    {formatPEN(row.closing_cash_cents)}
                  </td>
                  <td className="py-2.5 px-4 text-left">
                    {mt?.status === 'cerrada' ? (
                      <span className="text-emerald-700 font-medium">Cerrada (Presidente)</span>
                    ) : row.reconciliation_diff_cents !== null && !row.is_reconciled ? (
                      <span className="text-rose-700 font-medium font-mono tabular-nums">
                        Dif. {formatPEN(row.reconciliation_diff_cents)}
                      </span>
                    ) : mt ? (
                      <span className="text-amber-700 font-medium">Abierta</span>
                    ) : (
                      <span className="text-slate-400">Pendiente</span>
                    )}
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
