import React, { useMemo, useState } from 'react';
import {
  Award,
  Coins,
  FileText,
  Landmark,
  LogOut,
  Menu,
  Receipt,
  RefreshCw,
  ShieldCheck,
  Table2,
  X,
} from 'lucide-react';
import type { MemberPortalSnapshot } from '../types';
import {
  attendanceStatusLabel,
  formatDateES,
  formatDateTimeES,
  formatPEN,
  liquidationStatusLabel,
  loanStatusLabel,
  memberStatusLabel,
  MONTH_NAMES_ES,
  paymentMethodLabel,
} from '../lib/format';
import {
  buildMemberThreeMonthProjection,
  formatSharesQty,
} from '../lib/memberProjection';
import {
  buildPortalMonthlyRows,
} from '../lib/memberPortalReports';
import {
  buildCarryOver12MonthProjection,
  getLiquidationChristmasBonusCents,
  normalizeMemberPortalVisibility,
} from '../lib/unicaEngine';

interface MemberPortalViewProps {
  portal: MemberPortalSnapshot;
  refreshing: boolean;
  refreshError: string | null;
  onRefresh: () => void;
  onLogout: () => void;
}

type PortalTab = 'resumen' | 'acciones' | 'prestamos' | 'pagos' | 'asistencia';

const PORTAL_SECTIONS: {
  id: PortalTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 'resumen', label: 'Resúmenes', icon: FileText },
  { id: 'acciones', label: 'Acciones', icon: Coins },
  { id: 'prestamos', label: 'Préstamos', icon: Landmark },
  { id: 'pagos', label: 'Pagos', icon: Receipt },
  { id: 'asistencia', label: 'Asistencia y Liquidación', icon: Award },
];

const MONTH_SHORT_ES = [
  'Ene',
  'Feb',
  'Mar',
  'Abr',
  'May',
  'Jun',
  'Jul',
  'Ago',
  'Sep',
  'Oct',
  'Nov',
  'Dic',
];

function memberStatusColor(status: MemberPortalSnapshot['status']): string {
  switch (status) {
    case 'activo':
      return 'text-emerald-700';
    case 'retiro_solicitado':
      return 'text-amber-700';
    case 'retirado_sin_deuda':
      return 'text-slate-600';
    case 'retirado_con_deuda':
      return 'text-rose-700';
  }
}

export const MemberPortalView: React.FC<MemberPortalViewProps> = ({
  portal,
  refreshing,
  refreshError,
  onRefresh,
  onLogout,
}) => {
  const [activeTab, setActiveTab] = useState<PortalTab>('resumen');
  const [menuOpen, setMenuOpen] = useState(false);
  const [logoError, setLogoError] = useState(false);
  const [customStartYm, setCustomStartYm] = useState<number | null>(null);
  const [customReportMonth, setCustomReportMonth] = useState<number | null>(null);

  const visibility = useMemo(
    () => normalizeMemberPortalVisibility(portal.portal_visibility),
    [portal.portal_visibility]
  );

  const visibleSections = useMemo(
    () =>
      PORTAL_SECTIONS.filter((section) => {
        if (section.id === 'resumen') return visibility.show_section_resumen;
        if (section.id === 'acciones') return visibility.show_section_acciones;
        if (section.id === 'prestamos') return visibility.show_section_prestamos;
        if (section.id === 'pagos') return visibility.show_section_pagos;
        return visibility.show_section_asistencia;
      }),
    [visibility]
  );

  const effectiveTab: PortalTab | null =
    visibleSections.find((s) => s.id === activeTab)?.id ?? visibleSections[0]?.id ?? null;
  const activeSection =
    visibleSections.find((section) => section.id === effectiveTab) ?? null;
  const ActiveSectionIcon = activeSection?.icon ?? FileText;

  const visibleKpiCount = [
    visibility.show_kpi_shares,
    visibility.show_kpi_share_capital,
    visibility.show_kpi_loan_debt,
    visibility.show_kpi_fines,
    visibility.show_kpi_final_debt,
  ].filter(Boolean).length;

  const kpiGridClass =
    visibleKpiCount <= 1
      ? 'grid-cols-1'
      : visibleKpiCount === 2
      ? 'grid-cols-1 sm:grid-cols-2'
      : visibleKpiCount === 3
      ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
      : visibleKpiCount === 4
      ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4'
      : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-5';

  const projection = useMemo(
    () => buildMemberThreeMonthProjection(portal, customStartYm),
    [portal, customStartYm]
  );

  const monthlyTableBundle = useMemo(() => buildPortalMonthlyRows(portal), [portal]);

  const defaultReportMonth = useMemo(() => {
    let lastActive = 0;
    for (const row of monthlyTableBundle.rows) {
      if (
        row.loanPaidPrincipalCents > 0 ||
        row.sharesCents > 0 ||
        row.loansDisbursedCents > 0
      ) {
        lastActive = row.month;
      }
    }
    if (lastActive > 0) return lastActive;
    const now = new Date();
    if (now.getFullYear() === portal.cycle_year) {
      return now.getMonth() + 1;
    }
    return 12;
  }, [monthlyTableBundle.rows, portal.cycle_year]);

  const selectedReportMonth = customReportMonth ?? defaultReportMonth;
  const selectedMonthlyRow =
    monthlyTableBundle.rows.find((r) => r.month === selectedReportMonth) ??
    monthlyTableBundle.rows[0];

  const liq = portal.liquidation;
  const liqNavidadCents = liq ? getLiquidationChristmasBonusCents(liq) : 0;
  const liqAccUtilNavCents = liq
    ? liq.share_capital_cents + liq.profit_share_cents + liqNavidadCents
    : 0;
  const liqTotalDebtCents = liq
    ? liq.pending_interest_deducted_cents +
      liq.pending_principal_deducted_cents +
      liq.carry_over_interest_debt_cents +
      liq.carry_over_principal_debt_cents
    : 0;
  const liqCarryOverCents = liq
    ? liq.carry_over_principal_debt_cents + liq.carry_over_interest_debt_cents
    : 0;
  const carryOverProjection = useMemo(() => {
    if (!liq || liqCarryOverCents <= 0) return null;
    return buildCarryOver12MonthProjection(
      liq.carry_over_principal_debt_cents,
      liq.carry_over_interest_debt_cents,
      portal.monthly_interest_rate,
      portal.cycle_year + 1
    );
  }, [liq, liqCarryOverCents, portal.monthly_interest_rate, portal.cycle_year]);

  const loanPaymentsSummary = useMemo(() => {
    return portal.loan_payments.reduce(
      (acc, lp) => ({
        totalPaidCents: acc.totalPaidCents + lp.amount_cents,
        totalPrincipalCents: acc.totalPrincipalCents + lp.applied_to_principal_cents,
        totalInterestCents: acc.totalInterestCents + lp.applied_to_interest_cents,
      }),
      { totalPaidCents: 0, totalPrincipalCents: 0, totalInterestCents: 0 }
    );
  }, [portal.loan_payments]);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Hamburger Menu Drawer */}
      {menuOpen && (
        <div className="fixed inset-0 z-40 flex">
          <div
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px]"
            onClick={() => setMenuOpen(false)}
          />
          <aside
            aria-label="Menú de estado de cuenta"
            className="relative w-72 max-w-[85vw] bg-white border-r border-slate-200 flex flex-col justify-between z-50 shadow-xl"
          >
            <div>
              <div className="px-4 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  {!logoError ? (
                    <img
                      src={portal.organization_logo_url || '/src/assets/images/unica_emblem_1795116724626.jpg'}
                      alt={`Logo ${portal.organization_name}`}
                      referrerPolicy="no-referrer"
                      onError={() => setLogoError(true)}
                      className="w-8 h-8 rounded-lg object-cover border border-slate-200 shrink-0"
                    />
                  ) : (
                    <div className="w-8 h-8 rounded-lg bg-emerald-900 text-white flex items-center justify-center shrink-0">
                      <ShieldCheck className="w-4 h-4" />
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900 truncate">
                      {portal.organization_name}
                    </div>
                    <div className="text-[11px] text-slate-500 truncate">
                      Menú del socio
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setMenuOpen(false)}
                  className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                  aria-label="Cerrar menú"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <nav className="p-3 space-y-1">
                {visibleSections.length === 0 ? (
                  <div className="px-3 py-4 text-xs text-slate-500 text-center">
                    No hay módulos habilitados para consulta por la directiva.
                  </div>
                ) : (
                  visibleSections.map((section) => {
                    const Icon = section.icon;
                    const isActive = effectiveTab === section.id;
                    return (
                      <button
                        key={section.id}
                        type="button"
                        onClick={() => {
                          setActiveTab(section.id);
                          setMenuOpen(false);
                        }}
                        className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors text-left ${
                          isActive
                            ? 'bg-emerald-900 text-white font-semibold'
                            : 'text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" />
                        <span>{section.label}</span>
                      </button>
                    );
                  })
                )}
              </nav>
            </div>

            <div className="p-4 border-t border-slate-200 space-y-2 text-xs">
              <div className="font-semibold text-slate-900 truncate">{portal.full_name}</div>
              <div className="text-slate-500 font-mono">Código {portal.member_code}</div>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onLogout();
                }}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 border border-slate-300 rounded-lg font-medium text-slate-700 hover:bg-slate-50 transition-colors"
              >
                <LogOut className="w-3.5 h-3.5" /> Salir
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* 3-Zone Top Bar */}
      <header className="sticky top-0 z-20 bg-white/95 backdrop-blur border-b border-slate-200">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMenuOpen(true)}
              className="p-2 -ml-2 rounded-lg text-slate-700 hover:text-slate-900 hover:bg-slate-100 transition-colors shrink-0"
              aria-label="Abrir menú"
              aria-expanded={menuOpen}
            >
              <Menu className="w-5 h-5" />
            </button>
            {!logoError ? (
              <img
                src={portal.organization_logo_url || '/src/assets/images/unica_emblem_1795116724626.jpg'}
                alt={`Logo ${portal.organization_name}`}
                referrerPolicy="no-referrer"
                onError={() => setLogoError(true)}
                className="w-10 h-10 rounded-lg object-cover border border-slate-200 shrink-0"
              />
            ) : (
              <div className="w-10 h-10 rounded-lg bg-emerald-900 text-white flex items-center justify-center shrink-0">
                <ShieldCheck className="w-5 h-5" />
              </div>
            )}
            <div className="min-w-0">
              <div className="text-sm font-bold text-slate-900 truncate">
                {portal.organization_name}
              </div>
              <div className="text-xs text-slate-500 truncate">
                Ciclo {portal.cycle_year} ({portal.cycle_status === 'abierto' ? 'Abierto' : 'Cerrado'}) · Consulta individual
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0 disabled:opacity-60 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>{refreshing ? 'Actualizando...' : 'Actualizar'}</span>
            </button>
            <button
              type="button"
              onClick={onLogout}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-900 hover:bg-emerald-950 text-xs font-semibold text-white whitespace-nowrap shrink-0 transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Salir</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        {refreshError && (
          <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800">
            {refreshError}
          </div>
        )}

        {/* Member Identity Header */}
        <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-emerald-800">
              Estado de cuenta personal (solo lectura)
            </p>
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight mt-0.5">
              {portal.full_name}
            </h1>
            <p className="text-xs text-slate-600 mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-mono font-semibold text-slate-800">Código {portal.member_code}</span>
              <span>·</span>
              <span className={`font-semibold ${memberStatusColor(portal.status)}`}>
                {memberStatusLabel(portal.status)}
              </span>
              <span>·</span>
              <span>Tel. {portal.phone_masked}</span>
              <span>·</span>
              <span>Ingreso {formatDateES(portal.join_date)}</span>
              {portal.withdrawal_date && (
                <>
                  <span>·</span>
                  <span>Retiro {formatDateES(portal.withdrawal_date)}</span>
                </>
              )}
            </p>
          </div>
          <div className="text-xs text-slate-500">
            Última actualización: <span className="font-mono text-slate-700">{formatDateTimeES(portal.synced_at)}</span>
          </div>
        </section>

        {/* KPI Strip */}
        {visibleKpiCount > 0 && (
          <section className={`grid ${kpiGridClass} gap-4`}>
            {visibility.show_kpi_shares && (
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <div className="text-xs font-medium text-slate-500">Acciones acumuladas</div>
                <div className="text-[1.05rem] leading-snug font-bold font-mono tabular-nums text-slate-900 mt-1">
                  {portal.total_shares}
                </div>
              </div>
            )}

            {visibility.show_kpi_share_capital && (
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <div className="text-xs font-medium text-slate-500">Capital en acciones</div>
                <div className="text-[1.05rem] leading-snug font-bold font-mono tabular-nums text-emerald-800 mt-1">
                  {formatPEN(portal.share_capital_cents)}
                </div>
              </div>
            )}

            {visibility.show_kpi_loan_debt && (
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <div className="text-xs font-medium text-slate-500">Deuda de préstamos</div>
                <div
                  className={`text-[1.05rem] leading-snug font-bold font-mono tabular-nums mt-1 ${
                    portal.total_debt_cents > 0 ? 'text-rose-700' : 'text-slate-900'
                  }`}
                >
                  {formatPEN(portal.total_debt_cents)}
                </div>
              </div>
            )}

            {visibility.show_kpi_fines && (
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <div className="text-xs font-medium text-slate-500">Multas pendientes</div>
                <div
                  className={`text-[1.05rem] leading-snug font-bold font-mono tabular-nums mt-1 ${
                    portal.pending_fines_cents > 0 ? 'text-amber-700' : 'text-slate-900'
                  }`}
                >
                  {formatPEN(portal.pending_fines_cents)}
                </div>
              </div>
            )}

            {visibility.show_kpi_final_debt && (
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <div className="text-xs font-medium text-slate-500">Deuda Final</div>
                <div
                  className={`text-[1.05rem] leading-snug font-bold font-mono tabular-nums mt-1 ${
                    liqCarryOverCents > 0 ? 'text-rose-700' : 'text-slate-900'
                  }`}
                >
                  {formatPEN(liqCarryOverCents)}
                </div>
              </div>
            )}
          </section>
        )}

        {/* Active Section Header + Hamburger Menu Trigger */}
        {activeSection ? (
          <div className="flex items-center justify-between gap-3 border-b border-slate-200 pb-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-emerald-900 text-white flex items-center justify-center shrink-0">
                <ActiveSectionIcon className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold">
                  Sección actual
                </div>
                <div className="text-sm font-bold text-slate-900 truncate">
                  {activeSection.label}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setMenuOpen(true)}
              className="flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 whitespace-nowrap shrink-0 transition-colors"
              aria-label="Abrir menú de secciones"
              aria-expanded={menuOpen}
            >
              <Menu className="w-4 h-4" />
              <span>Menú</span>
            </button>
          </div>
        ) : (
          <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-xs text-slate-500">
            La directiva ha deshabilitado temporalmente la visualización detallada de secciones en el portal de socios.
          </div>
        )}

        {/* TAB 1: RESUMEN */}
        {effectiveTab === 'resumen' && (
          <div className="space-y-6">
            {/* Personal Reports (mirrors Modulo Reportes strictly for this member) */}
            <div className="space-y-4">
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">
                      Reportes del Socio — Ciclo Vigente {portal.cycle_year}
                    </h2>
                  </div>

                  <div className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-slate-100 text-slate-900 whitespace-nowrap">
                    <Table2 className="w-3.5 h-3.5" />
                    Cuadro Mensual (Tabla)
                  </div>
                </div>

                <div className="flex flex-wrap items-end justify-between gap-4">
                  <div className="w-full sm:w-64">
                    <label
                      htmlFor="portal-report-month"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      Mes del reporte
                    </label>
                    <select
                      id="portal-report-month"
                      value={selectedReportMonth}
                      onChange={(e) => setCustomReportMonth(Number(e.target.value))}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                    >
                      {MONTH_NAMES_ES.map((mName, idx) => (
                        <option key={mName} value={idx + 1}>
                          {mName} {portal.cycle_year}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm">
                  <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">
                        Reporte Mensual — {MONTH_NAMES_ES[selectedReportMonth - 1]} {portal.cycle_year}
                      </h3>
                    </div>
                    <div className="text-xs text-slate-500">
                      Emisión: {formatDateES(new Date().toISOString())}
                    </div>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-700">
                        <tr>
                          <th className="py-3 px-4 text-left font-semibold whitespace-nowrap">Socio</th>
                          <th className="py-3 px-4 text-right font-semibold whitespace-nowrap">Saldo</th>
                          <th className="py-3 px-4 text-right font-semibold whitespace-nowrap">Capital pagado</th>
                          <th className="py-3 px-4 text-right font-semibold whitespace-nowrap">Intereses</th>
                          <th className="py-3 px-4 text-right font-semibold whitespace-nowrap">Acciones</th>
                          <th className="py-3 px-4 text-right font-semibold whitespace-nowrap">Total pago</th>
                          <th className="py-3 px-4 text-right font-semibold whitespace-nowrap">Préstamos</th>
                          <th className="py-3 px-4 text-right font-semibold whitespace-nowrap">Nuevo Saldo</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        <tr className="hover:bg-slate-50/70">
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="font-semibold text-slate-900">
                              <span className="font-mono text-emerald-900">{portal.member_code}</span> —{' '}
                              {portal.full_name}
                            </div>
                            {portal.status !== 'activo' && (
                              <div className="text-[11px] text-rose-700">
                                {memberStatusLabel(portal.status)}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">
                            {formatPEN(selectedMonthlyRow.accumulatedBalanceCents)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                            <span
                              className={
                                selectedMonthlyRow.loanPaidPrincipalCents > 0
                                  ? 'font-semibold text-slate-800'
                                  : 'text-slate-400'
                              }
                            >
                              {formatPEN(selectedMonthlyRow.loanPaidPrincipalCents)}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                            <span
                              className={
                                selectedMonthlyRow.interestToPayCents > 0
                                  ? 'font-semibold text-amber-800'
                                  : 'text-slate-400'
                              }
                            >
                              {formatPEN(selectedMonthlyRow.interestToPayCents)}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                            <span
                              className={
                                selectedMonthlyRow.sharesCents > 0
                                  ? 'font-semibold text-emerald-800'
                                  : 'text-slate-400'
                              }
                            >
                              {formatPEN(selectedMonthlyRow.sharesCents)}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                            <span
                              className={
                                selectedMonthlyRow.totalPaymentCents > 0
                                  ? 'font-bold text-slate-900'
                                  : 'text-slate-400'
                              }
                            >
                              {formatPEN(selectedMonthlyRow.totalPaymentCents)}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                            <span
                              className={
                                selectedMonthlyRow.loansDisbursedCents > 0
                                  ? 'font-semibold text-sky-800'
                                  : 'text-slate-400'
                              }
                            >
                              {formatPEN(selectedMonthlyRow.loansDisbursedCents)}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                            <div
                              className={
                                selectedMonthlyRow.newBalanceAfterPaymentsCents > 0
                                  ? 'font-bold text-slate-900'
                                  : 'text-slate-500'
                              }
                            >
                              {formatPEN(selectedMonthlyRow.newBalanceAfterPaymentsCents)}
                            </div>
                            {selectedMonthlyRow.remainingInterestAfterMonthCents > 0 && (
                              <div className="text-[10px] text-amber-700">
                                + Int. pend. {formatPEN(selectedMonthlyRow.remainingInterestAfterMonthCents)}
                              </div>
                            )}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
            </div>

            {/* 3-Month Payment Projection (Shares + Loans) */}
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-bold text-slate-900">
                    Proyección de pagos — Próximos 3 meses
                  </h2>
                </div>
                <label className="flex items-center gap-2 text-xs text-slate-600 shrink-0">
                  <span className="font-medium whitespace-nowrap">Inicio:</span>
                  <select
                    value={projection.selectedStartYm}
                    onChange={(e) => setCustomStartYm(Number(e.target.value))}
                    className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-slate-50 font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700"
                    aria-label="Mes de inicio de proyección"
                  >
                    {projection.startOptions.map((opt) => (
                      <option key={opt.ym} value={opt.ym}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-2.5 font-semibold">Mes</th>
                      <th className="px-4 py-2.5 font-semibold">Acciones</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Pago acciones</th>
                      <th className="px-4 py-2.5 font-semibold">Detalle préstamo</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Capital</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Interés</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Pago préstamo</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Total del mes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {projection.months.map((row) => (
                      <tr key={row.ym} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 font-semibold text-slate-900 whitespace-nowrap">
                          {row.monthLabel}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-slate-600">
                          <span className="font-mono tabular-nums font-semibold text-slate-800">
                            {formatSharesQty(row.projectedSharesQty)} acc.
                          </span>
                          <span className="text-slate-400 mx-1.5">·</span>
                          <span>{row.shareStatusNote}</span>
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums font-medium text-slate-800 whitespace-nowrap">
                          {formatPEN(row.sharePaymentCents)}
                        </td>
                        <td className="px-4 py-3 text-slate-600 max-w-xs">
                          {row.loanDetails.length > 0 ? (
                            <span className="block truncate" title={row.loanDetails.join(' + ')}>
                              {row.loanDetails.join(' + ')}
                            </span>
                          ) : (
                            <span className="text-slate-400">Sin cuotas programadas</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {formatPEN(row.loanPrincipalCents)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {formatPEN(row.loanInterestCents)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums font-medium text-slate-800 whitespace-nowrap">
                          {formatPEN(row.loanTotalCents)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums font-bold text-emerald-900 whitespace-nowrap">
                          {formatPEN(row.totalMonthCents)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="px-5 py-3 border-t border-slate-200 bg-slate-50/40 text-xs text-slate-600 space-y-1">
                {projection.earlierPendingLoanCents > 0 && (
                  <p className="text-rose-700 font-medium">
                    Tiene cuotas de préstamo pendientes de meses anteriores por{' '}
                    <span className="font-mono tabular-nums">
                      {formatPEN(projection.earlierPendingLoanCents)}
                    </span>{' '}
                    (no incluidas en estos 3 meses).
                  </p>
                )}
                {portal.pending_fines_cents > 0 && (
                  <p className="text-amber-800 font-medium">
                    Además registra{' '}
                    <span className="font-mono tabular-nums">
                      {formatPEN(portal.pending_fines_cents)}
                    </span>{' '}
                    en multas de asistencia pendientes de pago.
                  </p>
                )}
                <p className="text-slate-500">
                  Proyección referencial calculada con el aporte mínimo mensual vigente y el
                  cronograma de préstamos al {(portal.monthly_interest_rate * 100).toFixed(1)}%
                  mensual simple sobre saldo de capital.
                  {projection.laterPendingLoanCents > 0
                    ? ` Saldo en cuotas posteriores a este trimestre: ${formatPEN(projection.laterPendingLoanCents)}.`
                    : ''}
                </p>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: ACCIONES */}
        {effectiveTab === 'acciones' && (
          <div className="space-y-6">
            {/* Monthly Breakdown */}
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
                <h2 className="text-sm font-bold text-slate-900">
                  Aporte mensual de acciones — Ciclo {portal.cycle_year}
                </h2>
                <span className="text-xs text-slate-500 font-mono tabular-nums">
                  Arrastre año anterior: {portal.prior_year_shares} acc.
                </span>
              </div>
              <div className="grid grid-cols-3 sm:grid-cols-6 lg:grid-cols-12 gap-2">
                {MONTH_SHORT_ES.map((label, idx) => {
                  const monthNum = idx + 1;
                  const qty = Number(portal.monthly_shares?.[String(monthNum)] || 0);
                  return (
                    <div
                      key={monthNum}
                      className={`p-2.5 rounded-lg border text-center ${
                        qty > 0
                          ? 'border-emerald-200 bg-emerald-50/50'
                          : 'border-slate-200 bg-slate-50/60'
                      }`}
                    >
                      <div className="text-[11px] font-medium text-slate-500">{label}</div>
                      <div
                        className={`text-sm font-bold font-mono tabular-nums mt-0.5 ${
                          qty > 0 ? 'text-emerald-900' : 'text-slate-400'
                        }`}
                      >
                        {qty}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Share Purchases History */}
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900">Historial de compra de acciones</h2>
                <span className="text-xs text-slate-500 font-mono tabular-nums">
                  {portal.share_purchases.length} registro(s)
                </span>
              </div>
              {portal.share_purchases.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  No tiene compras de acciones registradas en el ciclo {portal.cycle_year}.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-2.5 font-semibold">Fecha</th>
                        <th className="px-4 py-2.5 font-semibold">Mes</th>
                        <th className="px-4 py-2.5 font-semibold">Tipo</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Cantidad</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Total</th>
                        <th className="px-4 py-2.5 font-semibold">Medio de pago</th>
                        <th className="px-4 py-2.5 font-semibold">Observaciones</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {portal.share_purchases.map((sp) => (
                        <tr key={sp.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-2.5 font-mono tabular-nums whitespace-nowrap">
                            {formatDateES(sp.operation_date)}
                          </td>
                          <td className="px-4 py-2.5 whitespace-nowrap">
                            {MONTH_NAMES_ES[sp.month - 1] || `Mes ${sp.month}`}
                          </td>
                          <td className="px-4 py-2.5 whitespace-nowrap text-slate-700">
                            {sp.is_initial_incorporation === 1 ? 'Incorporación' : 'Aporte mensual'}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold">
                            {sp.quantity}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold text-emerald-800">
                            {formatPEN(sp.total_cents)}
                          </td>
                          <td className="px-4 py-2.5 whitespace-nowrap text-slate-600">
                            {paymentMethodLabel(sp.payment_method)}
                          </td>
                          <td className="px-4 py-2.5 text-slate-500 max-w-xs truncate">
                            {sp.observations || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 3: PRÉSTAMOS */}
        {effectiveTab === 'prestamos' && (
          <div className="space-y-6">
            {/* Current Debt Summary Strip */}
            <div
              className={`bg-white border border-slate-200 rounded-xl grid grid-cols-1 ${
                liq ? 'sm:grid-cols-4' : 'sm:grid-cols-3'
              } divide-y sm:divide-y-0 sm:divide-x divide-slate-200`}
            >
              <div className="px-5 py-3.5">
                <div className="text-[11px] font-medium text-slate-500">
                  Saldo restante de capital
                </div>
                <div
                  className={`text-lg font-bold font-mono tabular-nums mt-0.5 ${
                    portal.principal_balance_cents > 0 ? 'text-slate-900' : 'text-emerald-800'
                  }`}
                >
                  {formatPEN(portal.principal_balance_cents)}
                </div>
              </div>
              <div className="px-5 py-3.5">
                <div className="text-[11px] font-medium text-slate-500">
                  Interés pendiente acumulado
                </div>
                <div className="text-lg font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                  {formatPEN(portal.pending_interest_cents)}
                </div>
              </div>
              <div className="px-5 py-3.5 bg-slate-50/60">
                <div className="text-[11px] font-medium text-slate-500">
                  Deuda total de préstamos
                </div>
                <div
                  className={`text-lg font-bold font-mono tabular-nums mt-0.5 ${
                    portal.total_debt_cents > 0 ? 'text-rose-700' : 'text-emerald-800'
                  }`}
                >
                  {formatPEN(portal.total_debt_cents)}
                </div>
              </div>
              {liq && (
                <div className="px-5 py-3.5 bg-amber-50/50">
                  <div className="text-[11px] font-medium text-slate-600">
                    Deuda trasladada ({portal.cycle_year + 1})
                  </div>
                  <div
                    className={`text-lg font-bold font-mono tabular-nums mt-0.5 ${
                      liqCarryOverCents > 0 ? 'text-amber-800' : 'text-slate-700'
                    }`}
                  >
                    {formatPEN(liqCarryOverCents)}
                  </div>
                  <div className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5">
                    Cap.: {formatPEN(liq.carry_over_principal_debt_cents)} · Int.:{' '}
                    {formatPEN(liq.carry_over_interest_debt_cents)}
                    {liqCarryOverCents > 0 ? ' · 12 cuotas' : ''}
                  </div>
                </div>
              )}
            </div>

            {/* 12-Month Carry-Over Projection for Next Cycle */}
            {carryOverProjection && carryOverProjection.installments.length > 0 && (
              <div className="bg-white border border-amber-200 rounded-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-amber-200 bg-amber-50/60 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">
                      Proyección de deuda trasladada a 12 cuotas — Ciclo {carryOverProjection.targetCycleYear}
                    </h2>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Plan proyectado de Enero a Diciembre {carryOverProjection.targetCycleYear} (12 cuotas) · Tasa {(portal.monthly_interest_rate * 100).toFixed(1)}% mensual sobre saldo
                    </p>
                  </div>
                  <div className="text-right">
                    <div className="text-[11px] text-slate-500">Total proyectado (12 cuotas)</div>
                    <div className="text-sm font-bold font-mono tabular-nums text-amber-900">
                      {formatPEN(carryOverProjection.totalDueCents)}
                    </div>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-2.5 font-semibold">Cuota</th>
                        <th className="px-4 py-2.5 font-semibold">Mes</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Saldo inicial</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Capital</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Interés (3% + ant.)</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Total cuota</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Saldo tras cuota</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {carryOverProjection.installments.map((inst) => (
                        <tr key={inst.installment_number} className="hover:bg-slate-50/70">
                          <td className="px-4 py-2 font-mono tabular-nums">
                            #{inst.installment_number}/12
                          </td>
                          <td className="px-4 py-2 whitespace-nowrap">
                            {inst.month_label} {carryOverProjection.targetCycleYear}
                          </td>
                          <td className="px-4 py-2 text-right font-mono tabular-nums font-medium text-slate-800">
                            {formatPEN(inst.remaining_principal_after_cents + inst.principal_cents)}
                          </td>
                          <td className="px-4 py-2 text-right font-mono tabular-nums">
                            {formatPEN(inst.principal_cents)}
                          </td>
                          <td className="px-4 py-2 text-right font-mono tabular-nums">
                            {formatPEN(inst.interest_cents + inst.prior_interest_cents)}
                          </td>
                          <td className="px-4 py-2 text-right font-mono tabular-nums font-semibold text-slate-900">
                            {formatPEN(inst.total_due_cents)}
                          </td>
                          <td className="px-4 py-2 text-right font-mono tabular-nums text-slate-600">
                            {formatPEN(inst.remaining_principal_after_cents)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="bg-slate-50 border-t-2 border-slate-200 font-semibold text-slate-900">
                      <tr>
                        <td className="px-4 py-2.5" colSpan={3}>
                          TOTAL PROYECTADO (12 CUOTAS)
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                          {formatPEN(carryOverProjection.totalPrincipalCents)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                          {formatPEN(carryOverProjection.totalInterestCents)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums text-amber-900">
                          {formatPEN(carryOverProjection.totalDueCents)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                          S/ 0.00
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            )}

            {/* Loan Requests */}
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900">Solicitudes de préstamo</h2>
                <span className="text-xs text-slate-500 font-mono tabular-nums">
                  {portal.loan_requests.length} solicitud(es)
                </span>
              </div>
              {portal.loan_requests.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  No tiene solicitudes de préstamo en el ciclo {portal.cycle_year}.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-2.5 font-semibold">Mes</th>
                        <th className="px-4 py-2.5 font-semibold">Código</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Solicitado</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Aprobado</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Plazo</th>
                        <th className="px-4 py-2.5 font-semibold">Propósito</th>
                        <th className="px-4 py-2.5 font-semibold">Estado</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {portal.loan_requests.map((lr) => (
                        <tr key={lr.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-2.5 whitespace-nowrap">
                            {MONTH_NAMES_ES[lr.month - 1] || `Mes ${lr.month}`}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-slate-700 whitespace-nowrap">
                            {lr.digital_confirmation_code || `#${lr.id}`}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                            {formatPEN(lr.requested_cents)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold">
                            {lr.approved_cents > 0 ? formatPEN(lr.approved_cents) : '—'}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                            {lr.term_months} m.
                          </td>
                          <td className="px-4 py-2.5 text-slate-600 max-w-xs truncate">
                            {lr.purpose || '—'}
                          </td>
                          <td className="px-4 py-2.5 whitespace-nowrap font-medium text-slate-800">
                            {loanStatusLabel(lr.status)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 4: PAGOS */}
        {effectiveTab === 'pagos' && (
          <div className="space-y-6">
            {/* Payments Summary Strip */}
            <div className="bg-white border border-slate-200 rounded-xl grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
              <div className="px-5 py-3.5">
                <div className="text-[11px] font-medium text-slate-500">
                  Total pagado en el ciclo
                </div>
                <div className="text-lg font-bold font-mono tabular-nums text-emerald-800 mt-0.5">
                  {formatPEN(loanPaymentsSummary.totalPaidCents)}
                </div>
              </div>
              <div className="px-5 py-3.5">
                <div className="text-[11px] font-medium text-slate-500">
                  Aplicado a capital
                </div>
                <div className="text-lg font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                  {formatPEN(loanPaymentsSummary.totalPrincipalCents)}
                </div>
              </div>
              <div className="px-5 py-3.5 bg-slate-50/60">
                <div className="text-[11px] font-medium text-slate-500">
                  Aplicado a interés
                </div>
                <div className="text-lg font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                  {formatPEN(loanPaymentsSummary.totalInterestCents)}
                </div>
              </div>
            </div>

            {/* Loan Payments */}
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900">Pagos de préstamo realizados</h2>
                <span className="text-xs text-slate-500 font-mono tabular-nums">
                  {portal.loan_payments.length} pago(s)
                </span>
              </div>
              {portal.loan_payments.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  No tiene pagos de préstamo registrados en el ciclo {portal.cycle_year}.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-2.5 font-semibold">Fecha</th>
                        <th className="px-4 py-2.5 font-semibold">Mes</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Total pagado</th>
                        <th className="px-4 py-2.5 font-semibold text-right">A interés</th>
                        <th className="px-4 py-2.5 font-semibold text-right">A capital</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Saldo capital</th>
                        <th className="px-4 py-2.5 font-semibold">Medio / Op.</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {portal.loan_payments.map((lp) => (
                        <tr key={lp.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-2.5 font-mono tabular-nums whitespace-nowrap">
                            {formatDateES(lp.payment_date)}
                          </td>
                          <td className="px-4 py-2.5 whitespace-nowrap">
                            {MONTH_NAMES_ES[lp.month - 1] || `Mes ${lp.month}`}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold text-emerald-800">
                            {formatPEN(lp.amount_cents)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                            {formatPEN(lp.applied_to_interest_cents)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                            {formatPEN(lp.applied_to_principal_cents)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-600">
                            {formatPEN(lp.remaining_principal_cents)}
                          </td>
                          <td className="px-4 py-2.5 whitespace-nowrap text-slate-600">
                            {paymentMethodLabel(lp.payment_method)}
                            {lp.operation_number ? ` · Op. ${lp.operation_number}` : ''}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 5: ASISTENCIA Y LIQUIDACIÓN */}
        {effectiveTab === 'asistencia' && (
          <div className="space-y-6">
            {/* Annual Liquidation */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-slate-900">
                    Liquidación anual individual — Ciclo {portal.cycle_year}
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Resumen personal de participación, utilidades y compensación de deuda.
                  </p>
                </div>
                {liq && (
                  <span className="text-xs font-semibold text-emerald-800">
                    Estado: {liquidationStatusLabel(liq.status)}
                  </span>
                )}
              </div>

              {!liq ? (
                <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600">
                  La directiva aún no ha generado el cálculo de liquidación anual para el ciclo {portal.cycle_year}.
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-4 gap-3">
                    <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                      <div className="text-[11px] text-slate-500">Acc. Tot.</div>
                      <div className="text-sm font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                        {formatPEN(liq.share_capital_cents)}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                        {liq.total_shares} acc.
                      </div>
                    </div>

                    <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                      <div className="text-[11px] text-slate-500">Valor Acción x Meses</div>
                      <div className="text-sm font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                        {liq.shares_months_score.toFixed(2)}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                        Part.: {liq.participation_pct.toFixed(2)}%
                      </div>
                    </div>

                    <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                      <div className="text-[11px] text-slate-500">Utilidad</div>
                      <div className="text-sm font-bold font-mono tabular-nums text-emerald-800 mt-0.5">
                        {formatPEN(liq.profit_share_cents)}
                      </div>
                    </div>

                    <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                      <div className="text-[11px] text-slate-500">Navidad</div>
                      <div className="text-sm font-bold font-mono tabular-nums text-emerald-800 mt-0.5">
                        {formatPEN(liqNavidadCents)}
                      </div>
                    </div>

                    <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                      <div className="text-[11px] text-slate-500">Acc+Util+Nav</div>
                      <div className="text-sm font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                        {formatPEN(liqAccUtilNavCents)}
                      </div>
                    </div>

                    <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                      <div className="text-[11px] text-slate-500">Deuda</div>
                      <div
                        className={`text-sm font-bold font-mono tabular-nums mt-0.5 ${
                          liqTotalDebtCents > 0 ? 'text-rose-700' : 'text-slate-900'
                        }`}
                      >
                        {formatPEN(liqTotalDebtCents)}
                      </div>
                    </div>

                    <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200">
                      <div className="text-[11px] text-emerald-800 font-medium">Neto a cobrar</div>
                      <div className="text-sm font-bold font-mono tabular-nums text-emerald-950 mt-0.5">
                        {formatPEN(liq.net_payout_cents)}
                      </div>
                    </div>

                    <div
                      className={`p-3 rounded-lg border ${
                        liqCarryOverCents > 0
                          ? 'bg-amber-50 border-amber-200'
                          : 'bg-slate-50 border-slate-200'
                      }`}
                    >
                      <div className="text-[11px] text-slate-600 font-medium">
                        Deuda trasladada ({portal.cycle_year + 1})
                      </div>
                      <div
                        className={`text-sm font-bold font-mono tabular-nums mt-0.5 ${
                          liqCarryOverCents > 0 ? 'text-amber-900' : 'text-slate-700'
                        }`}
                      >
                        {formatPEN(liqCarryOverCents)}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                        Cap.: {formatPEN(liq.carry_over_principal_debt_cents)} · Int.:{' '}
                        {formatPEN(liq.carry_over_interest_debt_cents)}
                      </div>
                      {liqCarryOverCents > 0 && (
                        <div className="text-[10px] text-amber-800 font-medium mt-0.5">
                          Proyección: 12 cuotas
                        </div>
                      )}
                    </div>
                  </div>

                  {carryOverProjection && carryOverProjection.installments.length > 0 && (
                    <div className="p-3.5 rounded-lg bg-amber-50/60 border border-amber-200 text-xs flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-semibold text-amber-950">
                          Plan de pago proyectado ({carryOverProjection.targetCycleYear}): 12 cuotas (Enero a Diciembre)
                        </span>
                        <span className="text-slate-600 ml-2 font-mono">
                          Cuota 1: {formatPEN(carryOverProjection.firstQuotaCents)} · Cuota 12:{' '}
                          {formatPEN(carryOverProjection.lastQuotaCents)} · Total 12m:{' '}
                          {formatPEN(carryOverProjection.totalDueCents)}
                        </span>
                      </div>
                      {visibility.show_section_prestamos && (
                        <button
                          type="button"
                          onClick={() => setActiveTab('prestamos')}
                          className="px-2.5 py-1 bg-white border border-amber-300 hover:bg-amber-100 text-amber-900 rounded font-semibold text-[11px]"
                        >
                          Ver cronograma 12 cuotas
                        </button>
                      )}
                    </div>
                  )}

                  {liq.status === 'pagada' && (
                    <div className="text-xs text-slate-600 pt-1">
                      Pagada el <span className="font-mono">{formatDateES(liq.payment_date)}</span>
                      {liq.payment_method ? ` · ${paymentMethodLabel(liq.payment_method)}` : ''}
                      {liq.operation_number ? ` · Op. ${liq.operation_number}` : ''}
                      {liq.voucher_ref ? ` · Comp. ${liq.voucher_ref}` : ''}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Attendance & Fines */}
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900">Asistencia a reuniones y multas</h2>
                <span className="text-xs text-slate-500 font-mono tabular-nums">
                  {portal.attendance.length} registro(s)
                </span>
              </div>
              {portal.attendance.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  No tiene registros de asistencia en el ciclo {portal.cycle_year}.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-2.5 font-semibold">Mes</th>
                        <th className="px-4 py-2.5 font-semibold">Asistencia</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Multa</th>
                        <th className="px-4 py-2.5 font-semibold">Estado multa</th>
                        <th className="px-4 py-2.5 font-semibold">Detalle / Justificación</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {portal.attendance.map((att) => (
                        <tr key={att.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-2.5 whitespace-nowrap">
                            {MONTH_NAMES_ES[att.month - 1] || `Mes ${att.month}`}
                          </td>
                          <td className="px-4 py-2.5 whitespace-nowrap font-medium">
                            {attendanceStatusLabel(att.status)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                            {att.fine_cents > 0 ? formatPEN(att.fine_cents) : '—'}
                          </td>
                          <td className="px-4 py-2.5 whitespace-nowrap">
                            {att.fine_cents <= 0 ? (
                              <span className="text-slate-400">Sin multa</span>
                            ) : att.fine_paid === 1 ? (
                              <span className="text-emerald-700 font-medium">
                                Pagada {att.fine_paid_date ? `(${formatDateES(att.fine_paid_date)})` : ''}
                              </span>
                            ) : (
                              <span className="text-amber-700 font-medium">Pendiente</span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-slate-500 max-w-xs truncate">
                            {att.justification_reason || paymentMethodLabel(att.fine_payment_method)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
};
