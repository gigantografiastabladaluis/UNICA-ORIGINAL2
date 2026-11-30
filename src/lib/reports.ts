import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';
import type {
  BoardRole,
  FullAppState,
  MemberFinancialSummary,
} from '../types';
import {
  formatDateES,
  formatPEN,
  liquidationStatusLabel,
  memberStatusLabel,
  MONTH_NAMES_ES,
  paymentMethodLabel,
  roleLabel,
} from './format';
import {
  buildCarryOver12MonthProjection,
  computeAnnualCloseScenario,
  getLiquidationChristmasBonusCents,
} from './unicaEngine';

export type ReportMode = 'mensual' | 'acumulado';

export interface MemberReportPayload {
  state: FullAppState;
  summary: MemberFinancialSummary;
  selectedMonth: number;
  mode: ReportMode;
}

async function loadLogoAsDataUrl(url: string): Promise<string | null> {
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Logo load failed'));
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || 128;
    canvas.height = img.naturalHeight || 128;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0);
    return canvas.toDataURL('image/jpeg', 0.9);
  } catch {
    return null;
  }
}

export function buildMemberReportData({ state, summary, selectedMonth, mode }: MemberReportPayload) {
  const memberId = summary.member.id;
  const cycleYear = state.cycle.year;

  const filterMonth = (m: number) => (mode === 'mensual' ? m === selectedMonth : m <= selectedMonth);

  const shares = state.share_purchases.filter((s) => s.member_id === memberId && filterMonth(s.month));
  const loans = state.loan_requests.filter(
    (r) => r.member_id === memberId && r.status === 'desembolsado' && filterMonth(r.month)
  );
  const payments = state.loan_payments.filter((p) => p.member_id === memberId && filterMonth(p.month));
  const accruals = state.interest_accruals.filter((a) => a.member_id === memberId && filterMonth(a.month));
  const fines = state.attendance.filter(
    (a) => a.member_id === memberId && (a.fine_cents > 0 || a.status !== 'presente') && filterMonth(a.month)
  );

  const periodSharesQty = shares.reduce((acc, s) => acc + s.quantity, 0);
  const periodSharesCents = shares.reduce((acc, s) => acc + s.total_cents, 0);
  const periodDisbursedCents = loans.reduce((acc, l) => acc + l.approved_cents, 0);
  const periodAmortizedCents = payments.reduce((acc, p) => acc + p.applied_to_principal_cents, 0);
  const periodInterestGeneratedCents = accruals.reduce((acc, a) => acc + a.accrued_cents, 0);
  const periodInterestPaidCents = payments.reduce((acc, p) => acc + p.applied_to_interest_cents, 0);
  const periodFinesCents = fines.reduce((acc, f) => acc + f.fine_cents, 0);
  const periodFinesPaidCents = fines.filter((f) => f.fine_paid === 1).reduce((acc, f) => acc + f.fine_cents, 0);

  const periodTitle =
    mode === 'mensual'
      ? `Reporte Mensual — ${MONTH_NAMES_ES[selectedMonth - 1]} ${cycleYear}`
      : `Estado de Cuenta Acumulado — Enero a ${MONTH_NAMES_ES[selectedMonth - 1]} ${cycleYear}`;

  const memberLiquidation =
    state.liquidations.find((l) => l.member_id === memberId && l.cycle_year === cycleYear) || null;
  const carryOverPrincipalCents = memberLiquidation ? memberLiquidation.carry_over_principal_debt_cents : 0;
  const carryOverInterestCents = memberLiquidation ? memberLiquidation.carry_over_interest_debt_cents : 0;
  const carryOverDebtCents = carryOverPrincipalCents + carryOverInterestCents;
  const openingDebtCents = summary.opening_principal_debt_cents + summary.opening_interest_debt_cents;
  const carryOverSchedule =
    carryOverDebtCents > 0
      ? buildCarryOver12MonthProjection(
          carryOverPrincipalCents,
          carryOverInterestCents,
          state.organization.monthly_interest_rate,
          cycleYear + 1
        )
      : null;

  return {
    cycleYear,
    periodTitle,
    shares,
    loans,
    payments,
    accruals,
    fines,
    periodSharesQty,
    periodSharesCents,
    periodDisbursedCents,
    periodAmortizedCents,
    periodInterestGeneratedCents,
    periodInterestPaidCents,
    periodFinesCents,
    periodFinesPaidCents,
    memberLiquidation,
    carryOverPrincipalCents,
    carryOverInterestCents,
    carryOverDebtCents,
    openingDebtCents,
    carryOverSchedule,
  };
}

export async function generateMemberPDF(payload: MemberReportPayload, returnBlob = false): Promise<Blob | void> {
  const { state, summary } = payload;
  const data = buildMemberReportData(payload);

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const logoData = await loadLogoAsDataUrl(state.organization.logo_url);

  if (logoData) {
    doc.addImage(logoData, 'JPEG', 14, 12, 18, 18);
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(6, 95, 70);
  doc.text(state.organization.name, logoData ? 36 : 14, 18);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text(`${state.organization.location} · Registro ${state.organization.ruc_or_code}`, logoData ? 36 : 14, 23);
  doc.text(data.periodTitle, logoData ? 36 : 14, 28);

  doc.setDrawColor(226, 232, 240);
  doc.line(14, 34, 196, 34);

  // Member Box (strictly private for this member only)
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text(`${summary.member.code} — ${summary.member.last_names}, ${summary.member.first_names}`, 14, 41);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(51, 65, 85);
  doc.text(`DNI: ${summary.member.dni}   |   Teléfono: ${summary.member.phone || '—'}   |   Estado: ${memberStatusLabel(summary.member.status)}`, 14, 46);
  doc.text(`Incorporación: ${formatDateES(summary.member.join_date)}   |   Emisión: ${formatDateES(new Date().toISOString())}`, 14, 51);

  // Financial Summary Table
  const summaryBody: [string, string][] = [
    ['Acciones compradas en el período', `${data.periodSharesQty} acciones (${formatPEN(data.periodSharesCents)})`],
    ['Total de acciones acumuladas', `${summary.total_shares} acciones`],
    ['Capital acumulado en acciones', formatPEN(summary.share_capital_cents)],
    ['Préstamos recibidos en el período', formatPEN(data.periodDisbursedCents)],
    ['Amortizaciones de capital en el período', formatPEN(data.periodAmortizedCents)],
    ['Intereses generados (3% mensual)', formatPEN(data.periodInterestGeneratedCents)],
    ['Intereses pagados en el período', formatPEN(data.periodInterestPaidCents)],
    ['Capital de préstamo pendiente actual', formatPEN(summary.principal_balance_cents)],
    ['Intereses pendientes actuales', formatPEN(summary.pending_interest_cents)],
    ['Multas por inasistencia (pendientes)', formatPEN(summary.pending_fines_cents)],
    ['DEUDA TOTAL ACTUAL (Capital + Intereses + Multas)', formatPEN(summary.total_debt_cents + summary.pending_fines_cents)],
  ];
  if (data.openingDebtCents > 0) {
    summaryBody.push([
      `Saldo de deuda trasladada del ciclo ${data.cycleYear - 1}`,
      `${formatPEN(data.openingDebtCents)} (Cap: ${formatPEN(summary.opening_principal_debt_cents)} · Int: ${formatPEN(summary.opening_interest_debt_cents)})`,
    ]);
  }
  if (data.memberLiquidation) {
    summaryBody.push([
      `Deuda trasladada para el ciclo ${data.cycleYear + 1}`,
      data.carryOverDebtCents > 0
        ? `${formatPEN(data.carryOverDebtCents)} (Cap: ${formatPEN(data.carryOverPrincipalCents)} · Int: ${formatPEN(data.carryOverInterestCents)} · Plazo: 12 cuotas)`
        : formatPEN(0),
    ]);
  }

  autoTable(doc, {
    startY: 56,
    head: [['Indicador del Socio (Ciclo Vigente)', 'Valor / Importe']],
    body: summaryBody,
    theme: 'grid',
    headStyles: { fillColor: [6, 95, 70], textColor: 255, fontSize: 9 },
    styles: { fontSize: 8.5, cellPadding: 2.5 },
    columnStyles: { 1: { halign: 'right', fontStyle: 'bold' } },
  });

  let nextY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY || 130;

  if (data.shares.length > 0) {
    autoTable(doc, {
      startY: nextY + 6,
      head: [['Mes', 'Fecha', 'Acciones', 'Valor Unit.', 'Importe', 'Medio']],
      body: data.shares.map((s) => [
        MONTH_NAMES_ES[s.month - 1],
        formatDateES(s.operation_date),
        String(s.quantity),
        formatPEN(s.unit_value_cents),
        formatPEN(s.total_cents),
        paymentMethodLabel(s.payment_method),
      ]),
      theme: 'striped',
      headStyles: { fillColor: [30, 41, 59], fontSize: 8.5 },
      styles: { fontSize: 8 },
    });
    nextY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY || nextY + 25;
  }

  if (data.payments.length > 0) {
    autoTable(doc, {
      startY: nextY + 6,
      head: [['Mes', 'Fecha Pago', 'Monto Pagado', 'A Intereses', 'A Capital', 'Saldo Cap.']],
      body: data.payments.map((p) => [
        MONTH_NAMES_ES[p.month - 1],
        formatDateES(p.payment_date),
        formatPEN(p.amount_cents),
        formatPEN(p.applied_to_interest_cents),
        formatPEN(p.applied_to_principal_cents),
        formatPEN(p.remaining_principal_cents),
      ]),
      theme: 'striped',
      headStyles: { fillColor: [30, 41, 59], fontSize: 8.5 },
      styles: { fontSize: 8 },
    });
    nextY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY || nextY + 25;
  }

  if (data.carryOverSchedule && data.carryOverSchedule.installments.length > 0) {
    const proj = data.carryOverSchedule;
    autoTable(doc, {
      startY: nextY + 6,
      head: [
        [
          `Proyección Deuda Trasladada ${proj.targetCycleYear} (12 cuotas)`,
          'Mes',
          'Capital',
          'Interés (3% + ant.)',
          'Total Cuota',
          'Saldo Tras Cuota',
        ],
      ],
      body: [
        ...proj.installments.map((q) => [
          `Cuota ${q.installment_number}/12`,
          `${q.month_label} ${proj.targetCycleYear}`,
          formatPEN(q.principal_cents),
          formatPEN(q.interest_cents + q.prior_interest_cents),
          formatPEN(q.total_due_cents),
          formatPEN(q.remaining_principal_after_cents),
        ]),
        [
          'TOTAL PROYECTADO 12 CUOTAS',
          'Ene – Dic ' + proj.targetCycleYear,
          formatPEN(proj.totalPrincipalCents),
          formatPEN(proj.totalInterestCents),
          formatPEN(proj.totalDueCents),
          formatPEN(0),
        ],
      ],
      theme: 'striped',
      headStyles: { fillColor: [180, 83, 9], fontSize: 8 },
      styles: { fontSize: 7.5 },
      columnStyles: {
        2: { halign: 'right' },
        3: { halign: 'right' },
        4: { halign: 'right', fontStyle: 'bold' },
        5: { halign: 'right' },
      },
    });
  }

  const pageHeight = doc.internal.pageSize.getHeight();
  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  doc.text(
    'Documento individual confidencial emitido por la Directiva UNICA. No incluye información de otros socios.',
    14,
    pageHeight - 10
  );

  if (returnBlob) {
    return doc.output('blob');
  }
  const fileName = `UNICA_${summary.member.code}_${payload.mode}_${MONTH_NAMES_ES[payload.selectedMonth - 1]}_${data.cycleYear}.pdf`;
  doc.save(fileName);
}

export function exportMemberExcel(payload: MemberReportPayload) {
  const { state, summary } = payload;
  const data = buildMemberReportData(payload);

  const wb = XLSX.utils.book_new();

  const summaryRows = [
    ['ORGANIZACIÓN', state.organization.name],
    ['PERÍODO', data.periodTitle],
    ['SOCIO', `${summary.member.code} - ${summary.member.last_names}, ${summary.member.first_names}`],
    ['DNI', summary.member.dni],
    ['ESTADO', memberStatusLabel(summary.member.status)],
    [],
    ['RESUMEN FINANCIERO', 'IMPORTE / CANTIDAD'],
    ['Acciones compradas en período', data.periodSharesQty],
    ['Aporte en período (S/)', data.periodSharesCents / 100],
    ['Total acciones acumuladas', summary.total_shares],
    ['Capital acumulado en acciones (S/)', summary.share_capital_cents / 100],
    ['Préstamos desembolsados en período (S/)', data.periodDisbursedCents / 100],
    ['Amortizaciones de capital en período (S/)', data.periodAmortizedCents / 100],
    ['Intereses generados en período (S/)', data.periodInterestGeneratedCents / 100],
    ['Intereses pagados en período (S/)', data.periodInterestPaidCents / 100],
    ['Capital préstamo pendiente (S/)', summary.principal_balance_cents / 100],
    ['Intereses pendientes (S/)', summary.pending_interest_cents / 100],
    ['Multas pendientes (S/)', summary.pending_fines_cents / 100],
    ['Deuda total actual (S/)', (summary.total_debt_cents + summary.pending_fines_cents) / 100],
    ...(data.openingDebtCents > 0
      ? [
          [`Deuda trasladada del ciclo ${data.cycleYear - 1} (S/)`, data.openingDebtCents / 100],
        ]
      : []),
    ...(data.memberLiquidation
      ? [
          [`Deuda trasladada para el ciclo ${data.cycleYear + 1} (S/)`, data.carryOverDebtCents / 100],
          [`  - Capital trasladado ${data.cycleYear + 1} (S/)`, data.carryOverPrincipalCents / 100],
          [`  - Interés trasladado ${data.cycleYear + 1} (S/)`, data.carryOverInterestCents / 100],
          ...(data.carryOverSchedule
            ? [
                [`  - Plazo proyectado ${data.cycleYear + 1}`, `12 cuotas (Ene - Dic ${data.cycleYear + 1})`],
                [`  - Total proyectado 12 cuotas (S/)`, data.carryOverSchedule.totalDueCents / 100],
              ]
            : []),
        ]
      : []),
  ];

  const wsResumen = XLSX.utils.aoa_to_sheet(summaryRows);
  XLSX.utils.book_append_sheet(wb, wsResumen, 'Resumen Socio');

  const sharesSheet = [
    ['Mes', 'Fecha Operación', 'Cantidad Acciones', 'Valor Unitario (S/)', 'Importe (S/)', 'Medio de Pago', 'Observaciones'],
    ...data.shares.map((s) => [
      MONTH_NAMES_ES[s.month - 1],
      formatDateES(s.operation_date),
      s.quantity,
      s.unit_value_cents / 100,
      s.total_cents / 100,
      paymentMethodLabel(s.payment_method),
      s.observations,
    ]),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sharesSheet), 'Acciones');

  const paymentsSheet = [
    ['Mes', 'Fecha Pago', 'Monto Pagado (S/)', 'Aplicado Interés (S/)', 'Aplicado Capital (S/)', 'Saldo Capital (S/)', 'Medio', 'Nro Operación'],
    ...data.payments.map((p) => [
      MONTH_NAMES_ES[p.month - 1],
      formatDateES(p.payment_date),
      p.amount_cents / 100,
      p.applied_to_interest_cents / 100,
      p.applied_to_principal_cents / 100,
      p.remaining_principal_cents / 100,
      paymentMethodLabel(p.payment_method),
      p.operation_number,
    ]),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(paymentsSheet), 'Pagos y Préstamos');

  if (data.carryOverSchedule && data.carryOverSchedule.installments.length > 0) {
    const proj = data.carryOverSchedule;
    const projSheet: (string | number)[][] = [
      [`PROYECCIÓN DE DEUDA TRASLADADA A 12 CUOTAS — CICLO ${proj.targetCycleYear}`],
      [],
      ['Cuota', 'Mes', 'Capital (S/)', 'Interés 3% (S/)', 'Int. Ant. (S/)', 'Total Cuota (S/)', 'Saldo Tras Cuota (S/)'],
      ...proj.installments.map((q) => [
        `Cuota ${q.installment_number}/12`,
        `${q.month_label} ${proj.targetCycleYear}`,
        Number((q.principal_cents / 100).toFixed(2)),
        Number((q.interest_cents / 100).toFixed(2)),
        Number((q.prior_interest_cents / 100).toFixed(2)),
        Number((q.total_due_cents / 100).toFixed(2)),
        Number((q.remaining_principal_after_cents / 100).toFixed(2)),
      ]),
      [
        'TOTALES',
        `12 cuotas (${proj.targetCycleYear})`,
        Number((proj.totalPrincipalCents / 100).toFixed(2)),
        Number((proj.installments.reduce((s, q) => s + q.interest_cents, 0) / 100).toFixed(2)),
        Number((proj.installments.reduce((s, q) => s + q.prior_interest_cents, 0) / 100).toFixed(2)),
        Number((proj.totalDueCents / 100).toFixed(2)),
        0,
      ],
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(projSheet), `Proyección ${proj.targetCycleYear}`);
  }

  const fileName = `UNICA_${summary.member.code}_${payload.mode}_${MONTH_NAMES_ES[payload.selectedMonth - 1]}_${data.cycleYear}.xlsx`;
  XLSX.writeFile(wb, fileName);
}

export function buildWhatsAppMessage(payload: MemberReportPayload): string {
  const { state, summary } = payload;
  const data = buildMemberReportData(payload);

  return [
    `*${state.organization.name}*`,
    `_${data.periodTitle}_`,
    `Socio: *${summary.member.first_names} ${summary.member.last_names}* (${summary.member.code})`,
    `--------------------------------`,
    `• Acciones en período: *${data.periodSharesQty}* (${formatPEN(data.periodSharesCents)})`,
    `• Total acciones acumuladas: *${summary.total_shares}*`,
    `• Capital en acciones: *${formatPEN(summary.share_capital_cents)}*`,
    `• Préstamos recibidos: ${formatPEN(data.periodDisbursedCents)}`,
    `• Capital amortizado: ${formatPEN(data.periodAmortizedCents)}`,
    `• Intereses generados / pagados: ${formatPEN(data.periodInterestGeneratedCents)} / ${formatPEN(data.periodInterestPaidCents)}`,
    `• Saldo capital préstamo: *${formatPEN(summary.principal_balance_cents)}*`,
    `• Intereses pendientes: *${formatPEN(summary.pending_interest_cents)}*`,
    `• Multas pendientes: ${formatPEN(summary.pending_fines_cents)}`,
    `• *Deuda total actual:* ${formatPEN(summary.total_debt_cents + summary.pending_fines_cents)}`,
    ...(data.openingDebtCents > 0
      ? [`• *Deuda trasladada del ciclo ${data.cycleYear - 1}:* ${formatPEN(data.openingDebtCents)}`]
      : []),
    ...(data.memberLiquidation
      ? [
          `• *Deuda trasladada (${data.cycleYear + 1}):* ${formatPEN(data.carryOverDebtCents)}${
            data.carryOverDebtCents > 0
              ? ` (Cap: ${formatPEN(data.carryOverPrincipalCents)} · Int: ${formatPEN(data.carryOverInterestCents)})`
              : ''
          }`,
          ...(data.carryOverSchedule
            ? [
                `• *Proyección 12 cuotas (${data.cycleYear + 1}):* Cuota 1 ${formatPEN(data.carryOverSchedule.firstQuotaCents)} · Cuota 12 ${formatPEN(data.carryOverSchedule.lastQuotaCents)} · Total 12m ${formatPEN(data.carryOverSchedule.totalDueCents)}`,
              ]
            : []),
        ]
      : []),
    `--------------------------------`,
    `Reporte individual confidencial emitido por Directiva UNICA.`,
  ].join('\n');
}

export interface MonthlyConsolidatedRow {
  memberId: number;
  code: string;
  fullName: string;
  status: MemberFinancialSummary['member']['status'];
  accumulatedBalanceCents: number;
  interestToPayCents: number;
  sharesQty: number;
  sharesCents: number;
  loanPaidTotalCents: number;
  loanPaidPrincipalCents: number;
  loanPaidInterestCents: number;
  totalPaymentCents: number;
  loansDisbursedCents: number;
  newBalanceAfterPaymentsCents: number;
  remainingInterestAfterMonthCents: number;
}

export interface MonthlyConsolidatedDietaRow {
  id: number;
  role: BoardRole;
  roleName: string;
  beneficiaryName: string;
  amountCents: number;
}

export interface MonthlyConsolidatedTotals {
  accumulatedBalanceCents: number;
  interestToPayCents: number;
  sharesQty: number;
  sharesCents: number;
  loanPaidTotalCents: number;
  loanPaidPrincipalCents: number;
  loanPaidInterestCents: number;
  totalPaymentCents: number;
  loansDisbursedCents: number;
  dietasTotalCents: number;
  loansAndDietasTotalCents: number;
  newBalanceAfterPaymentsCents: number;
}

function getMonthFromIso(dateStr: string | null | undefined): number | null {
  if (!dateStr) return null;
  const parts = dateStr.split('-');
  if (parts.length < 2) return null;
  const m = parseInt(parts[1], 10);
  return Number.isFinite(m) && m >= 1 && m <= 12 ? m : null;
}

export function buildMonthlyConsolidatedReport(
  state: FullAppState,
  selectedMonth: number
): {
  rows: MonthlyConsolidatedRow[];
  dietas: MonthlyConsolidatedDietaRow[];
  totals: MonthlyConsolidatedTotals;
} {
  const cycleYear = state.cycle.year;
  const monthlyRate = state.organization.monthly_interest_rate;

  const rows: MonthlyConsolidatedRow[] = state.member_summaries.map((ms) => {
    const memberId = ms.member.id;
    let runningPrincipal = ms.opening_principal_debt_cents;
    let runningInterest = ms.opening_interest_debt_cents;
    const withdrawalMonth =
      ms.frozen_on_withdrawal && ms.member.withdrawal_date
        ? getMonthFromIso(ms.member.withdrawal_date)
        : null;

    let monthStartPrincipal = runningPrincipal;
    let monthInterestToPay = 0;
    let monthDisbursed = 0;
    let monthLoanPaidTotal = 0;
    let monthLoanPaidPrin = 0;
    let monthLoanPaidInt = 0;

    for (let m = 1; m <= selectedMonth; m++) {
      monthStartPrincipal = runningPrincipal;
      const monthStartInterest = runningInterest;

      const accrualsInM = state.interest_accruals
        .filter((a) => a.member_id === memberId && a.cycle_year === cycleYear && a.month === m)
        .reduce((acc, a) => acc + a.accrued_cents, 0);

      const disbursedInM = state.loan_requests
        .filter(
          (r) =>
            r.member_id === memberId &&
            r.cycle_year === cycleYear &&
            r.status === 'desembolsado' &&
            r.month === m
        )
        .reduce((acc, r) => acc + r.approved_cents, 0);

      const paymentsInM = state.loan_payments.filter(
        (p) => p.member_id === memberId && p.cycle_year === cycleYear && p.month === m
      );
      const paidTotalInM = paymentsInM.reduce((acc, p) => acc + p.amount_cents, 0);
      const paidIntInM = paymentsInM.reduce((acc, p) => acc + p.applied_to_interest_cents, 0);
      const paidPrinInM = paymentsInM.reduce((acc, p) => acc + p.applied_to_principal_cents, 0);

      if (m === selectedMonth) {
        const projectedMonthInt =
          accrualsInM === 0 &&
          m >= 2 &&
          monthStartPrincipal > 0 &&
          !(withdrawalMonth !== null && m >= withdrawalMonth)
            ? Math.round(monthStartPrincipal * monthlyRate)
            : 0;
        monthInterestToPay = monthStartInterest + accrualsInM + projectedMonthInt;
        monthDisbursed = disbursedInM;
        monthLoanPaidTotal = paidTotalInM;
        monthLoanPaidPrin = paidPrinInM;
        monthLoanPaidInt = paidIntInM;
      }

      runningInterest = Math.max(0, runningInterest + accrualsInM - paidIntInM);
      runningPrincipal = Math.max(0, runningPrincipal + disbursedInM - paidPrinInM);

      if (withdrawalMonth !== null && m >= withdrawalMonth) {
        runningPrincipal = ms.principal_balance_cents;
        runningInterest = ms.pending_interest_cents;
      }
    }

    const sharesInM = state.share_purchases.filter(
      (s) => s.member_id === memberId && s.cycle_year === cycleYear && s.month === selectedMonth
    );
    const sharesQty =
      Math.round(sharesInM.reduce((acc, s) => acc + s.quantity, 0) * 10000) / 10000;
    const sharesCents = sharesInM.reduce((acc, s) => acc + s.total_cents, 0);
    const totalPaymentCents = sharesCents + monthLoanPaidTotal;
    const remainingInterestAfterMonthCents = Math.max(0, monthInterestToPay - monthLoanPaidInt);

    return {
      memberId,
      code: ms.member.code,
      fullName: `${ms.member.last_names}, ${ms.member.first_names}`,
      status: ms.member.status,
      accumulatedBalanceCents: monthStartPrincipal,
      interestToPayCents: monthInterestToPay,
      sharesQty,
      sharesCents,
      loanPaidTotalCents: monthLoanPaidTotal,
      loanPaidPrincipalCents: monthLoanPaidPrin,
      loanPaidInterestCents: monthLoanPaidInt,
      totalPaymentCents,
      loansDisbursedCents: monthDisbursed,
      newBalanceAfterPaymentsCents: runningPrincipal,
      remainingInterestAfterMonthCents,
    };
  });

  const roleOrder: Record<BoardRole, number> = {
    presidente: 1,
    tesorero: 2,
    secretario: 3,
  };
  const dietas: MonthlyConsolidatedDietaRow[] = state.dietas
    .filter((d) => d.cycle_year === cycleYear && d.month === selectedMonth && d.amount_cents > 0)
    .sort((a, b) => (roleOrder[a.role] ?? 99) - (roleOrder[b.role] ?? 99) || a.id - b.id)
    .map((d) => {
      const officer = state.board_users.find((u) => u.role === d.role);
      return {
        id: d.id,
        role: d.role,
        roleName: roleLabel(d.role),
        beneficiaryName: d.beneficiary_name || officer?.full_name || roleLabel(d.role),
        amountCents: d.amount_cents,
      };
    });
  const dietasTotalCents = dietas.reduce((acc, d) => acc + d.amountCents, 0);

  const baseTotals = rows.reduce(
    (acc, r) => ({
      accumulatedBalanceCents: acc.accumulatedBalanceCents + r.accumulatedBalanceCents,
      interestToPayCents: acc.interestToPayCents + r.interestToPayCents,
      sharesQty: Math.round((acc.sharesQty + r.sharesQty) * 10000) / 10000,
      sharesCents: acc.sharesCents + r.sharesCents,
      loanPaidTotalCents: acc.loanPaidTotalCents + r.loanPaidTotalCents,
      loanPaidPrincipalCents: acc.loanPaidPrincipalCents + r.loanPaidPrincipalCents,
      loanPaidInterestCents: acc.loanPaidInterestCents + r.loanPaidInterestCents,
      totalPaymentCents: acc.totalPaymentCents + r.totalPaymentCents,
      loansDisbursedCents: acc.loansDisbursedCents + r.loansDisbursedCents,
      newBalanceAfterPaymentsCents: acc.newBalanceAfterPaymentsCents + r.newBalanceAfterPaymentsCents,
    }),
    {
      accumulatedBalanceCents: 0,
      interestToPayCents: 0,
      sharesQty: 0,
      sharesCents: 0,
      loanPaidTotalCents: 0,
      loanPaidPrincipalCents: 0,
      loanPaidInterestCents: 0,
      totalPaymentCents: 0,
      loansDisbursedCents: 0,
      newBalanceAfterPaymentsCents: 0,
    }
  );

  const totals: MonthlyConsolidatedTotals = {
    ...baseTotals,
    dietasTotalCents,
    loansAndDietasTotalCents: baseTotals.loansDisbursedCents + dietasTotalCents,
  };

  return { rows, dietas, totals };
}

export function exportMonthlyConsolidatedExcel(
  state: FullAppState,
  selectedMonth: number
): void {
  const { rows, dietas, totals } = buildMonthlyConsolidatedReport(state, selectedMonth);
  const monthName = MONTH_NAMES_ES[selectedMonth - 1];
  const cycleYear = state.cycle.year;

  const sheetRows: (string | number)[][] = [
    ['ORGANIZACIÓN', state.organization.name],
    ['REPORTE MENSUAL CONSOLIDADO POR SOCIO', `${monthName} ${cycleYear}`],
    ['FECHA DE EMISIÓN', formatDateES(new Date().toISOString())],
    [],
    [
      'Socio',
      'Saldo (S/)',
      'Capital pagado (S/)',
      'Intereses (S/)',
      'Acciones (Cant.)',
      'Acciones (S/)',
      'Total pago (S/)',
      'Préstamos/Dietas (S/)',
      'Nuevo Saldo (S/)',
    ],
    ...rows.map((r) => [
      `${r.code} — ${r.fullName}`,
      Number((r.accumulatedBalanceCents / 100).toFixed(2)),
      Number((r.loanPaidPrincipalCents / 100).toFixed(2)),
      Number((r.interestToPayCents / 100).toFixed(2)),
      r.sharesQty,
      Number((r.sharesCents / 100).toFixed(2)),
      Number((r.totalPaymentCents / 100).toFixed(2)),
      Number((r.loansDisbursedCents / 100).toFixed(2)),
      Number((r.newBalanceAfterPaymentsCents / 100).toFixed(2)),
    ]),
    ...dietas.map((d) => [
      `Dieta ${d.roleName} — ${d.beneficiaryName}`,
      '',
      '',
      '',
      '',
      '',
      '',
      Number((d.amountCents / 100).toFixed(2)),
      '',
    ]),
    [
      'TOTALES',
      Number((totals.accumulatedBalanceCents / 100).toFixed(2)),
      Number((totals.loanPaidPrincipalCents / 100).toFixed(2)),
      Number((totals.interestToPayCents / 100).toFixed(2)),
      totals.sharesQty,
      Number((totals.sharesCents / 100).toFixed(2)),
      Number((totals.totalPaymentCents / 100).toFixed(2)),
      Number((totals.loansAndDietasTotalCents / 100).toFixed(2)),
      Number((totals.newBalanceAfterPaymentsCents / 100).toFixed(2)),
    ],
  ];

  const ws = XLSX.utils.aoa_to_sheet(sheetRows);
  ws['!cols'] = [
    { wch: 38 },
    { wch: 18 },
    { wch: 20 },
    { wch: 18 },
    { wch: 16 },
    { wch: 18 },
    { wch: 18 },
    { wch: 22 },
    { wch: 20 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, `Reporte ${monthName}`);
  XLSX.writeFile(wb, `UNICA_Reporte_Mensual_${monthName}_${cycleYear}.xlsx`);
}

export async function generateMonthlyConsolidatedPDF(
  state: FullAppState,
  selectedMonth: number
): Promise<void> {
  const { rows, dietas, totals } = buildMonthlyConsolidatedReport(state, selectedMonth);
  const monthName = MONTH_NAMES_ES[selectedMonth - 1];
  const cycleYear = state.cycle.year;

  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const logoData = await loadLogoAsDataUrl(state.organization.logo_url);

  if (logoData) {
    doc.addImage(logoData, 'JPEG', 14, 10, 16, 16);
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(6, 95, 70);
  doc.text(state.organization.name, logoData ? 34 : 14, 16);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `Cuadro Consolidado Mensual — ${monthName} ${cycleYear} · Emitido: ${formatDateES(new Date().toISOString())}`,
    logoData ? 34 : 14,
    22
  );

  autoTable(doc, {
    startY: 30,
    head: [
      [
        'Socio',
        'Saldo',
        'Capital pagado',
        'Intereses',
        'Acciones',
        'Total pago',
        'Préstamos/Dietas',
        'Nuevo Saldo',
      ],
    ],
    body: [
      ...rows.map((r) => [
        `${r.code} — ${r.fullName}`,
        formatPEN(r.accumulatedBalanceCents),
        formatPEN(r.loanPaidPrincipalCents),
        formatPEN(r.interestToPayCents),
        formatPEN(r.sharesCents),
        formatPEN(r.totalPaymentCents),
        formatPEN(r.loansDisbursedCents),
        formatPEN(r.newBalanceAfterPaymentsCents),
      ]),
      ...dietas.map((d) => [
        `Dieta ${d.roleName} — ${d.beneficiaryName}`,
        '—',
        '—',
        '—',
        '—',
        '—',
        formatPEN(d.amountCents),
        '—',
      ]),
      [
        'TOTALES',
        formatPEN(totals.accumulatedBalanceCents),
        formatPEN(totals.loanPaidPrincipalCents),
        formatPEN(totals.interestToPayCents),
        formatPEN(totals.sharesCents),
        formatPEN(totals.totalPaymentCents),
        formatPEN(totals.loansAndDietasTotalCents),
        formatPEN(totals.newBalanceAfterPaymentsCents),
      ],
    ],
    theme: 'grid',
    headStyles: { fillColor: [6, 95, 70], textColor: 255, fontSize: 8 },
    styles: { fontSize: 8, cellPadding: 2.2 },
    columnStyles: {
      0: { cellWidth: 56 },
      1: { halign: 'right' },
      2: { halign: 'right' },
      3: { halign: 'right' },
      4: { halign: 'right' },
      5: { halign: 'right', fontStyle: 'bold' },
      6: { halign: 'right' },
      7: { halign: 'right', fontStyle: 'bold' },
    },
    didParseCell: (hookData) => {
      if (hookData.section === 'body') {
        if (
          hookData.row.index >= rows.length &&
          hookData.row.index < rows.length + dietas.length
        ) {
          hookData.cell.styles.fillColor = [248, 250, 252];
          if (hookData.column.index === 6) {
            hookData.cell.styles.fontStyle = 'bold';
          }
        } else if (hookData.row.index === rows.length + dietas.length) {
          hookData.cell.styles.fontStyle = 'bold';
          hookData.cell.styles.fillColor = [241, 245, 249];
        }
      }
    },
  });

  doc.save(`UNICA_Cuadro_Mensual_${monthName}_${cycleYear}.pdf`);
}

export function exportAnnualCloseExcel(state: FullAppState): void {
  const cycleYear = state.cycle.year;
  const sumShares =
    Math.round(state.liquidations.reduce((acc, l) => acc + l.total_shares, 0) * 10000) / 10000;
  const sumSharesMonths =
    Math.round(state.liquidations.reduce((acc, l) => acc + l.shares_months_score, 0) * 10000) /
    10000;
  const sumParticipation = state.liquidations.reduce((acc, l) => acc + l.participation_pct, 0);
  const sumShareCapCents = state.liquidations.reduce((acc, l) => acc + l.share_capital_cents, 0);
  const sumProfitCents = state.liquidations.reduce((acc, l) => acc + l.profit_share_cents, 0);
  const sumNavidadCents = state.liquidations.reduce(
    (acc, l) => acc + getLiquidationChristmasBonusCents(l),
    0
  );
  const sumAccUtilNavCents = sumShareCapCents + sumProfitCents + sumNavidadCents;
  const sumIntDedCents = state.liquidations.reduce(
    (acc, l) => acc + l.pending_interest_deducted_cents,
    0
  );
  const sumPrinDedCents = state.liquidations.reduce(
    (acc, l) => acc + l.pending_principal_deducted_cents,
    0
  );
  const sumNetPayoutCents = state.liquidations.reduce((acc, l) => acc + l.net_payout_cents, 0);
  const sumCarryOverCents = state.liquidations.reduce(
    (acc, l) => acc + l.carry_over_principal_debt_cents + l.carry_over_interest_debt_cents,
    0
  );
  const sumDebtCents = sumIntDedCents + sumPrinDedCents + sumCarryOverCents;

  const closeRows: (string | number)[][] = [
    ['ORGANIZACIÓN', state.organization.name],
    ['REPORTE', `CIERRE ANUAL Y LIQUIDACIÓN DE UTILIDADES — CICLO ${cycleYear}`],
    ['ESTADO DEL CICLO', state.cycle.status === 'cerrado' ? 'Cerrado' : 'Abierto'],
    ['FECHA DE EMISIÓN', formatDateES(new Date().toISOString())],
    [],
    ['RESUMEN DEL EJERCICIO', 'IMPORTE (S/)'],
    ['Ganancia neta del ejercicio', Number((state.kpis.net_profit_cents / 100).toFixed(2))],
    ['10% Regalos fin de año', Number((state.kpis.gift_reserve_cents / 100).toFixed(2))],
    ['10% Gastos administrativos', Number((state.kpis.admin_reserve_cents / 100).toFixed(2))],
    ['80% Utilidad distribuible a socios', Number((state.kpis.distributable_profit_cents / 100).toFixed(2))],
    ['Capital acumulado en acciones', Number((state.kpis.total_share_capital_cents / 100).toFixed(2))],
    ['Caja disponible actual', Number((state.kpis.available_cash_cents / 100).toFixed(2))],
    [
      'Aprobación cierre anual',
      `Presidente: ${state.cycle.president_approved ? 'Aprobado' : 'Pendiente (Req.)'} | Tesorero: ${
        state.cycle.treasurer_approved ? 'Visto bueno' : 'Opcional'
      } | Secretario: ${state.cycle.secretary_approved ? 'Visto bueno' : 'Opcional'}`,
    ],
    [],
    ['CUADRO DE LIQUIDACIÓN INDIVIDUAL Y COMPENSACIÓN DE DEUDAS'],
    [
      'Socio',
      'Total Acciones',
      'Valor Acción x Meses',
      '% Part.',
      'Acc. Tot. (S/)',
      'Utilidad (S/)',
      'Navidad (S/)',
      'Acc+Util+Nav (S/)',
      'Deuda (S/)',
      'Liquidación Neta (S/)',
      'Deuda Trasladada (S/)',
      'Plazo Proyectado',
      'Estado',
      'Fecha Pago',
      'Medio Pago',
      'N° Operación',
    ],
  ];

  if (state.liquidations.length === 0) {
    closeRows.push([
      'Liquidaciones aún no calculadas. Presione "Calcular utilidades y liquidaciones" en Cierre Anual.',
    ]);
  } else {
    for (const liq of state.liquidations) {
      const mem = state.members.find((m) => m.id === liq.member_id);
      const carryOverCents =
        liq.carry_over_principal_debt_cents + liq.carry_over_interest_debt_cents;
      const navidadCents = getLiquidationChristmasBonusCents(liq);
      const accUtilNavCents = liq.share_capital_cents + liq.profit_share_cents + navidadCents;
      const totalDebtCents =
        liq.pending_interest_deducted_cents +
        liq.pending_principal_deducted_cents +
        carryOverCents;
      const isRetired = mem && mem.status !== 'activo' && mem.status !== 'retiro_solicitado';
      closeRows.push([
        mem
          ? `${mem.code} — ${mem.last_names}, ${mem.first_names}${isRetired ? ' (Retirado)' : ''}`
          : `Socio #${liq.member_id}`,
        liq.total_shares,
        Number(liq.shares_months_score.toFixed(2)),
        Number(liq.participation_pct.toFixed(2)),
        Number((liq.share_capital_cents / 100).toFixed(2)),
        Number((liq.profit_share_cents / 100).toFixed(2)),
        Number((navidadCents / 100).toFixed(2)),
        Number((accUtilNavCents / 100).toFixed(2)),
        Number((totalDebtCents / 100).toFixed(2)),
        Number((liq.net_payout_cents / 100).toFixed(2)),
        Number((carryOverCents / 100).toFixed(2)),
        carryOverCents > 0 ? `12 cuotas (Ene–Dic ${cycleYear + 1})` : '—',
        liquidationStatusLabel(liq.status),
        liq.payment_date ? formatDateES(liq.payment_date) : '—',
        paymentMethodLabel(liq.payment_method),
        liq.operation_number || '—',
      ]);
    }
    closeRows.push([
      'TOTALES',
      sumShares,
      Number(sumSharesMonths.toFixed(2)),
      Number(sumParticipation.toFixed(2)),
      Number((sumShareCapCents / 100).toFixed(2)),
      Number((sumProfitCents / 100).toFixed(2)),
      Number((sumNavidadCents / 100).toFixed(2)),
      Number((sumAccUtilNavCents / 100).toFixed(2)),
      Number((sumDebtCents / 100).toFixed(2)),
      Number((sumNetPayoutCents / 100).toFixed(2)),
      Number((sumCarryOverCents / 100).toFixed(2)),
      '',
      '',
      '',
      '',
      '',
    ]);
  }

  const wsClose = XLSX.utils.aoa_to_sheet(closeRows);
  if (state.liquidations.length > 0) {
    const firstDataRow = 17; // 1-based row after header row 16
    const lastDataRow = firstDataRow + state.liquidations.length; // includes TOTALES row
    for (let r = firstDataRow; r <= lastDataRow; r++) {
      const cellRef = `C${r}`;
      if (wsClose[cellRef] && typeof wsClose[cellRef].v === 'number') {
        wsClose[cellRef].z = '0.00';
      }
    }
  }
  wsClose['!cols'] = [
    { wch: 36 },
    { wch: 14 },
    { wch: 22 },
    { wch: 10 },
    { wch: 14 },
    { wch: 18 },
    { wch: 14 },
    { wch: 18 },
    { wch: 16 },
    { wch: 20 },
    { wch: 20 },
    { wch: 16 },
    { wch: 14 },
    { wch: 18 },
    { wch: 16 },
  ];

  const cashRows: (string | number)[][] = [
    ['RESUMEN DE CAJA MENSUAL — CICLO ' + cycleYear],
    [],
    [
      'Mes',
      'Saldo Inicial (S/)',
      'Acciones (S/)',
      'Capital Pagado (S/)',
      'Intereses Pagados (S/)',
      'Multas (S/)',
      'Total Ingresos (S/)',
      'Préstamos Desemb. (S/)',
      'Dietas (S/)',
      'Gastos (S/)',
      'Liquidaciones (S/)',
      'Retiros (S/)',
      'Total Egresos (S/)',
      'Saldo Final (S/)',
    ],
    ...state.monthly_cash_ledger.map((row) => [
      row.month_name,
      Number((row.opening_cash_cents / 100).toFixed(2)),
      Number((row.shares_in_cents / 100).toFixed(2)),
      Number((row.principal_in_cents / 100).toFixed(2)),
      Number((row.interest_in_cents / 100).toFixed(2)),
      Number((row.fines_in_cents / 100).toFixed(2)),
      Number((row.total_in_cents / 100).toFixed(2)),
      Number((row.disbursements_out_cents / 100).toFixed(2)),
      Number((row.dietas_out_cents / 100).toFixed(2)),
      Number((row.expenses_out_cents / 100).toFixed(2)),
      Number((row.liquidations_out_cents / 100).toFixed(2)),
      Number((row.withdrawals_out_cents / 100).toFixed(2)),
      Number((row.total_out_cents / 100).toFixed(2)),
      Number((row.closing_cash_cents / 100).toFixed(2)),
    ]),
  ];
  const wsCash = XLSX.utils.aoa_to_sheet(cashRows);
  wsCash['!cols'] = Array.from({ length: 14 }, (_, idx) => ({ wch: idx === 0 ? 14 : 18 }));

  const scenarioWithout = computeAnnualCloseScenario(state, false);
  const scenarioWith = computeAnnualCloseScenario(state, true);
  const withoutByMember = new Map(scenarioWithout.rows.map((r) => [r.member_id, r]));

  const compRows: (string | number)[][] = [
    ['ORGANIZACIÓN', state.organization.name],
    ['REPORTE', `COMPARATIVO UTILIDADES: SIN VS. CON SOCIOS RETIRADOS — CICLO ${cycleYear}`],
    ['80% UTILIDAD DISTRIBUIBLE (S/)', Number((scenarioWith.distributable_profit_cents / 100).toFixed(2))],
    [],
    [
      'Socio',
      'Condición',
      'Valor Acción x Meses',
      'Sin Retirados: % Part.',
      'Sin Retirados: Utilidad (S/)',
      'Sin Retirados: Liq. Neta (S/)',
      'Con Retirados: % Part.',
      'Con Retirados: Utilidad (S/)',
      'Con Retirados: Liq. Neta (S/)',
      'Diferencia Utilidad (Con - Sin) (S/)',
      'Diferencia Liq. Neta (Con - Sin) (S/)',
    ],
  ];

  let sumPctWithout = 0;
  let sumProfitWithoutCents = 0;
  let sumNetWithoutCents = 0;
  let sumPctWith = 0;
  let sumProfitWithCents = 0;
  let sumNetWithCents = 0;

  for (const withRow of scenarioWith.rows) {
    const withoutRow = withoutByMember.get(withRow.member_id);
    const pctWithout = withoutRow ? withoutRow.participation_pct : 0;
    const profitWithout = withoutRow ? withoutRow.profit_share_cents : 0;
    const netWithout = withoutRow ? withoutRow.net_payout_cents : 0;

    sumPctWithout += pctWithout;
    sumProfitWithoutCents += profitWithout;
    sumNetWithoutCents += netWithout;
    sumPctWith += withRow.participation_pct;
    sumProfitWithCents += withRow.profit_share_cents;
    sumNetWithCents += withRow.net_payout_cents;

    compRows.push([
      `${withRow.member_code} — ${withRow.member_name}`,
      withRow.is_retired ? 'Retirado' : 'Activo',
      Number(withRow.shares_months_score.toFixed(2)),
      Number(pctWithout.toFixed(2)),
      Number((profitWithout / 100).toFixed(2)),
      Number((netWithout / 100).toFixed(2)),
      Number(withRow.participation_pct.toFixed(2)),
      Number((withRow.profit_share_cents / 100).toFixed(2)),
      Number((withRow.net_payout_cents / 100).toFixed(2)),
      Number(((withRow.profit_share_cents - profitWithout) / 100).toFixed(2)),
      Number(((withRow.net_payout_cents - netWithout) / 100).toFixed(2)),
    ]);
  }

  compRows.push([
    'TOTALES',
    '',
    '',
    Number(sumPctWithout.toFixed(2)),
    Number((sumProfitWithoutCents / 100).toFixed(2)),
    Number((sumNetWithoutCents / 100).toFixed(2)),
    Number(sumPctWith.toFixed(2)),
    Number((sumProfitWithCents / 100).toFixed(2)),
    Number((sumNetWithCents / 100).toFixed(2)),
    Number(((sumProfitWithCents - sumProfitWithoutCents) / 100).toFixed(2)),
    Number(((sumNetWithCents - sumNetWithoutCents) / 100).toFixed(2)),
  ]);

  const wsComp = XLSX.utils.aoa_to_sheet(compRows);
  wsComp['!cols'] = [
    { wch: 34 },
    { wch: 12 },
    { wch: 20 },
    { wch: 18 },
    { wch: 22 },
    { wch: 22 },
    { wch: 18 },
    { wch: 22 },
    { wch: 22 },
    { wch: 28 },
    { wch: 28 },
  ];

  const nextCycleYear = cycleYear + 1;
  const carryOverRows: (string | number)[][] = [
    ['ORGANIZACIÓN', state.organization.name],
    ['REPORTE', `PROYECCIÓN DE DEUDAS TRASLADADAS A 12 CUOTAS — CICLO ${nextCycleYear}`],
    ['TASA MENSUAL', `${(state.organization.monthly_interest_rate * 100).toFixed(1)}% mensual sobre saldo`],
    [],
    [
      'Socio',
      'Capital Trasladado (S/)',
      'Interés Ant. Trasladado (S/)',
      'Deuda Trasladada (S/)',
      'Plazo (Cuotas)',
      `Cuota 1 Ene ${nextCycleYear} (S/)`,
      `Cuota 12 Dic ${nextCycleYear} (S/)`,
      'Total Intereses 12m (S/)',
      'Total Proyectado 12m (S/)',
    ],
  ];

  const indebtedLiquidations = state.liquidations.filter(
    (l) => l.carry_over_principal_debt_cents > 0 || l.carry_over_interest_debt_cents > 0
  );
  const detailProjRows: (string | number)[][] = [];

  let sumProjCap = 0;
  let sumProjPriorInt = 0;
  let sumProjInt12 = 0;
  let sumProjTotal12 = 0;

  for (const liq of indebtedLiquidations) {
    const mem = state.members.find((m) => m.id === liq.member_id);
    const label = mem ? `${mem.code} — ${mem.last_names}, ${mem.first_names}` : `Socio #${liq.member_id}`;
    const proj = buildCarryOver12MonthProjection(
      liq.carry_over_principal_debt_cents,
      liq.carry_over_interest_debt_cents,
      state.organization.monthly_interest_rate,
      nextCycleYear
    );
    sumProjCap += liq.carry_over_principal_debt_cents;
    sumProjPriorInt += liq.carry_over_interest_debt_cents;
    sumProjInt12 += proj.totalInterestCents;
    sumProjTotal12 += proj.totalDueCents;

    carryOverRows.push([
      label,
      Number((liq.carry_over_principal_debt_cents / 100).toFixed(2)),
      Number((liq.carry_over_interest_debt_cents / 100).toFixed(2)),
      Number(((liq.carry_over_principal_debt_cents + liq.carry_over_interest_debt_cents) / 100).toFixed(2)),
      12,
      Number((proj.firstQuotaCents / 100).toFixed(2)),
      Number((proj.lastQuotaCents / 100).toFixed(2)),
      Number((proj.totalInterestCents / 100).toFixed(2)),
      Number((proj.totalDueCents / 100).toFixed(2)),
    ]);

    for (const q of proj.installments) {
      detailProjRows.push([
        label,
        `Cuota ${q.installment_number}/12`,
        `${q.month_label} ${nextCycleYear}`,
        Number((q.principal_cents / 100).toFixed(2)),
        Number((q.interest_cents / 100).toFixed(2)),
        Number((q.prior_interest_cents / 100).toFixed(2)),
        Number((q.total_due_cents / 100).toFixed(2)),
        Number((q.remaining_principal_after_cents / 100).toFixed(2)),
      ]);
    }
  }

  if (indebtedLiquidations.length > 0) {
    carryOverRows.push([
      'TOTALES',
      Number((sumProjCap / 100).toFixed(2)),
      Number((sumProjPriorInt / 100).toFixed(2)),
      Number(((sumProjCap + sumProjPriorInt) / 100).toFixed(2)),
      '',
      '',
      '',
      Number((sumProjInt12 / 100).toFixed(2)),
      Number((sumProjTotal12 / 100).toFixed(2)),
    ]);
    carryOverRows.push([]);
    carryOverRows.push([`DETALLE MENSUAL DE 12 CUOTAS POR SOCIO (${nextCycleYear})`]);
    carryOverRows.push([
      'Socio',
      'Cuota',
      'Mes',
      'Capital (S/)',
      'Interés 3% (S/)',
      'Interés Ant. (S/)',
      'Total Cuota (S/)',
      'Saldo Tras Cuota (S/)',
    ]);
    carryOverRows.push(...detailProjRows);
  } else {
    carryOverRows.push(['No existen deudas trasladadas pendientes para el siguiente ciclo.']);
  }

  const wsCarryProj = XLSX.utils.aoa_to_sheet(carryOverRows);
  wsCarryProj['!cols'] = [
    { wch: 36 },
    { wch: 20 },
    { wch: 22 },
    { wch: 20 },
    { wch: 16 },
    { wch: 22 },
    { wch: 22 },
    { wch: 22 },
    { wch: 24 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, wsClose, `Cierre ${cycleYear}`);
  XLSX.utils.book_append_sheet(wb, wsCarryProj, `Proyección 12M ${nextCycleYear}`);
  XLSX.utils.book_append_sheet(wb, wsComp, `Comparativo ${cycleYear}`);
  XLSX.utils.book_append_sheet(wb, wsCash, `Caja ${cycleYear}`);
  XLSX.writeFile(wb, `UNICA_Cierre_Anual_${cycleYear}.xlsx`);
}


