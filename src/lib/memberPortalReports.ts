import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';
import type { MemberPortalSnapshot } from '../types';
import {
  formatDateES,
  formatPEN,
  memberStatusLabel,
  MONTH_NAMES_ES,
  paymentMethodLabel,
} from './format';
import { buildCarryOver12MonthProjection } from './unicaEngine';

export type PortalReportMode = 'mensual' | 'acumulado';

export interface PortalMonthlyRow {
  month: number;
  accumulatedBalanceCents: number;
  loanPaidPrincipalCents: number;
  interestToPayCents: number;
  sharesQty: number;
  sharesCents: number;
  loanPaidTotalCents: number;
  loanPaidInterestCents: number;
  totalPaymentCents: number;
  loansDisbursedCents: number;
  newBalanceAfterPaymentsCents: number;
  remainingInterestAfterMonthCents: number;
}

export interface PortalMemberReportData {
  cycleYear: number;
  periodTitle: string;
  shares: MemberPortalSnapshot['share_purchases'];
  loans: MemberPortalSnapshot['loan_requests'];
  payments: MemberPortalSnapshot['loan_payments'];
  fines: MemberPortalSnapshot['attendance'];
  periodSharesQty: number;
  periodSharesCents: number;
  periodDisbursedCents: number;
  periodAmortizedCents: number;
  periodInterestGeneratedCents: number;
  periodInterestPaidCents: number;
  periodFinesCents: number;
  periodFinesPaidCents: number;
  openingDebtCents: number;
  openingPrincipalCents: number;
  openingInterestCents: number;
  memberLiquidation: MemberPortalSnapshot['liquidation'];
  carryOverPrincipalCents: number;
  carryOverInterestCents: number;
  carryOverDebtCents: number;
  carryOverSchedule: ReturnType<typeof buildCarryOver12MonthProjection> | null;
}

function getMonthFromIso(dateStr: string | null | undefined): number | null {
  if (!dateStr) return null;
  const parts = dateStr.split('-');
  if (parts.length < 2) return null;
  const m = parseInt(parts[1], 10);
  return Number.isFinite(m) && m >= 1 && m <= 12 ? m : null;
}

async function loadLogoAsDataUrl(url: string): Promise<string | null> {
  if (!url) return null;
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

function inferOpeningBalancesFromPortal(portal: MemberPortalSnapshot): {
  openingPrincipalCents: number;
  openingInterestCents: number;
} {
  const cycleYear = portal.cycle_year;
  const totalDisbursed = (portal.loan_requests || [])
    .filter((r) => r.cycle_year === cycleYear && r.status === 'desembolsado')
    .reduce((acc, r) => acc + r.approved_cents, 0);
  const totalPrincipalPaid = (portal.loan_payments || [])
    .filter((p) => p.cycle_year === cycleYear)
    .reduce((acc, p) => acc + p.applied_to_principal_cents, 0);

  let openingPrincipalCents = 0;
  if (!portal.frozen_on_withdrawal) {
    openingPrincipalCents = Math.max(
      0,
      portal.principal_balance_cents - totalDisbursed + totalPrincipalPaid
    );
  } else if (portal.opening_schedule && portal.opening_schedule.length > 0) {
    const first = portal.opening_schedule[0];
    openingPrincipalCents =
      first.remaining_principal_after_cents +
      (first.status === 'pagada'
        ? (first.paid_principal_cents ?? first.principal_cents)
        : first.principal_cents);
  }

  let openingInterestCents = 0;
  const janPayments = (portal.loan_payments || [])
    .filter((p) => p.cycle_year === cycleYear && p.month === 1)
    .sort((a, b) => a.id - b.id);
  if (janPayments.length > 0) {
    const janPaidInt = janPayments.reduce((acc, p) => acc + p.applied_to_interest_cents, 0);
    const lastJan = janPayments[janPayments.length - 1];
    openingInterestCents = Math.max(0, janPaidInt + lastJan.remaining_interest_cents);
  } else if (portal.opening_schedule && portal.opening_schedule.length > 0) {
    openingInterestCents = portal.opening_schedule.reduce(
      (acc, item) => acc + (item.prior_interest_cents || 0),
      0
    );
  }

  return { openingPrincipalCents, openingInterestCents };
}

export function buildPortalMonthlyRows(portal: MemberPortalSnapshot): {
  rows: PortalMonthlyRow[];
  interestAccruedByMonth: Record<number, number>;
  openingPrincipalCents: number;
  openingInterestCents: number;
} {
  const cycleYear = portal.cycle_year;
  const monthlyRate = portal.monthly_interest_rate || 0;
  const { openingPrincipalCents, openingInterestCents } = inferOpeningBalancesFromPortal(portal);

  let runningPrincipal = openingPrincipalCents;
  let runningInterest = openingInterestCents;
  const withdrawalMonth =
    portal.frozen_on_withdrawal && portal.withdrawal_date
      ? getMonthFromIso(portal.withdrawal_date)
      : null;

  const rows: PortalMonthlyRow[] = [];
  const interestAccruedByMonth: Record<number, number> = {};

  for (let m = 1; m <= 12; m++) {
    const monthStartPrincipal = runningPrincipal;
    const monthStartInterest = runningInterest;

    const disbursedInM = (portal.loan_requests || [])
      .filter((r) => r.cycle_year === cycleYear && r.status === 'desembolsado' && r.month === m)
      .reduce((acc, r) => acc + r.approved_cents, 0);

    const paymentsInM = (portal.loan_payments || [])
      .filter((p) => p.cycle_year === cycleYear && p.month === m)
      .sort((a, b) => a.id - b.id);

    const paidTotalInM = paymentsInM.reduce((acc, p) => acc + p.amount_cents, 0);
    const paidIntInM = paymentsInM.reduce((acc, p) => acc + p.applied_to_interest_cents, 0);
    const paidPrinInM = paymentsInM.reduce((acc, p) => acc + p.applied_to_principal_cents, 0);

    const isFrozenMonth = withdrawalMonth !== null && m >= withdrawalMonth;
    const projectedMonthInt =
      m >= 2 && monthStartPrincipal > 0 && !isFrozenMonth
        ? Math.round(monthStartPrincipal * monthlyRate)
        : 0;

    let monthInterestToPay = monthStartInterest + projectedMonthInt;
    let accruedInM = projectedMonthInt;

    if (paymentsInM.length > 0) {
      const lastPay = paymentsInM[paymentsInM.length - 1];
      const groundTruthTotalInt = paidIntInM + lastPay.remaining_interest_cents;
      if (groundTruthTotalInt >= monthStartInterest) {
        monthInterestToPay = groundTruthTotalInt;
        accruedInM = Math.max(0, groundTruthTotalInt - monthStartInterest);
      }
      runningInterest = lastPay.remaining_interest_cents;
    } else {
      runningInterest = Math.max(0, monthInterestToPay - paidIntInM);
    }

    interestAccruedByMonth[m] = accruedInM;

    runningPrincipal = Math.max(0, runningPrincipal + disbursedInM - paidPrinInM);
    if (isFrozenMonth) {
      runningPrincipal = portal.principal_balance_cents;
      runningInterest = portal.pending_interest_cents;
    }

    const sharesInM = (portal.share_purchases || []).filter(
      (s) => s.cycle_year === cycleYear && s.month === m
    );
    const sharesQty =
      Math.round(sharesInM.reduce((acc, s) => acc + s.quantity, 0) * 10000) / 10000;
    const sharesCents = sharesInM.reduce((acc, s) => acc + s.total_cents, 0);
    const totalPaymentCents = sharesCents + paidTotalInM;
    const remainingInterestAfterMonthCents = Math.max(0, monthInterestToPay - paidIntInM);

    rows.push({
      month: m,
      accumulatedBalanceCents: monthStartPrincipal,
      loanPaidPrincipalCents: paidPrinInM,
      interestToPayCents: monthInterestToPay,
      sharesQty,
      sharesCents,
      loanPaidTotalCents: paidTotalInM,
      loanPaidInterestCents: paidIntInM,
      totalPaymentCents,
      loansDisbursedCents: disbursedInM,
      newBalanceAfterPaymentsCents: runningPrincipal,
      remainingInterestAfterMonthCents,
    });
  }

  return { rows, interestAccruedByMonth, openingPrincipalCents, openingInterestCents };
}

export function buildPortalMemberReportData(
  portal: MemberPortalSnapshot,
  selectedMonth: number,
  mode: PortalReportMode
): PortalMemberReportData {
  const cycleYear = portal.cycle_year;
  const filterMonth = (m: number) => (mode === 'mensual' ? m === selectedMonth : m <= selectedMonth);

  const shares = (portal.share_purchases || []).filter(
    (s) => s.cycle_year === cycleYear && filterMonth(s.month)
  );
  const loans = (portal.loan_requests || []).filter(
    (r) => r.cycle_year === cycleYear && r.status === 'desembolsado' && filterMonth(r.month)
  );
  const payments = (portal.loan_payments || []).filter(
    (p) => p.cycle_year === cycleYear && filterMonth(p.month)
  );
  const fines = (portal.attendance || []).filter(
    (a) => a.cycle_year === cycleYear && (a.fine_cents > 0 || a.status !== 'presente') && filterMonth(a.month)
  );

  const { interestAccruedByMonth, openingPrincipalCents, openingInterestCents } =
    buildPortalMonthlyRows(portal);

  let periodInterestGeneratedCents = 0;
  for (let m = 1; m <= 12; m++) {
    if (filterMonth(m)) {
      periodInterestGeneratedCents += interestAccruedByMonth[m] || 0;
    }
  }

  const periodSharesQty =
    Math.round(shares.reduce((acc, s) => acc + s.quantity, 0) * 10000) / 10000;
  const periodSharesCents = shares.reduce((acc, s) => acc + s.total_cents, 0);
  const periodDisbursedCents = loans.reduce((acc, l) => acc + l.approved_cents, 0);
  const periodAmortizedCents = payments.reduce((acc, p) => acc + p.applied_to_principal_cents, 0);
  const periodInterestPaidCents = payments.reduce((acc, p) => acc + p.applied_to_interest_cents, 0);
  const periodFinesCents = fines.reduce((acc, f) => acc + f.fine_cents, 0);
  const periodFinesPaidCents = fines
    .filter((f) => f.fine_paid === 1)
    .reduce((acc, f) => acc + f.fine_cents, 0);

  const periodTitle =
    mode === 'mensual'
      ? `Reporte Mensual — ${MONTH_NAMES_ES[selectedMonth - 1]} ${cycleYear}`
      : `Estado de Cuenta Acumulado — Enero a ${MONTH_NAMES_ES[selectedMonth - 1]} ${cycleYear}`;

  const memberLiquidation = portal.liquidation;
  const carryOverPrincipalCents = memberLiquidation
    ? memberLiquidation.carry_over_principal_debt_cents
    : 0;
  const carryOverInterestCents = memberLiquidation
    ? memberLiquidation.carry_over_interest_debt_cents
    : 0;
  const carryOverDebtCents = carryOverPrincipalCents + carryOverInterestCents;
  const openingDebtCents = openingPrincipalCents + openingInterestCents;
  const carryOverSchedule =
    carryOverDebtCents > 0
      ? buildCarryOver12MonthProjection(
          carryOverPrincipalCents,
          carryOverInterestCents,
          portal.monthly_interest_rate,
          cycleYear + 1
        )
      : null;

  return {
    cycleYear,
    periodTitle,
    shares,
    loans,
    payments,
    fines,
    periodSharesQty,
    periodSharesCents,
    periodDisbursedCents,
    periodAmortizedCents,
    periodInterestGeneratedCents,
    periodInterestPaidCents,
    periodFinesCents,
    periodFinesPaidCents,
    openingDebtCents,
    openingPrincipalCents,
    openingInterestCents,
    memberLiquidation,
    carryOverPrincipalCents,
    carryOverInterestCents,
    carryOverDebtCents,
    carryOverSchedule,
  };
}

export async function generatePortalMemberPDF(
  portal: MemberPortalSnapshot,
  selectedMonth: number,
  mode: PortalReportMode
): Promise<void> {
  const data = buildPortalMemberReportData(portal, selectedMonth, mode);
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const logoData = await loadLogoAsDataUrl(portal.organization_logo_url);

  if (logoData) {
    doc.addImage(logoData, 'JPEG', 14, 12, 18, 18);
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(6, 95, 70);
  doc.text(portal.organization_name, logoData ? 36 : 14, 18);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text(`Ciclo ${portal.cycle_year} (${portal.cycle_status})`, logoData ? 36 : 14, 23);
  doc.text(data.periodTitle, logoData ? 36 : 14, 28);

  doc.setDrawColor(226, 232, 240);
  doc.line(14, 34, 196, 34);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text(`${portal.member_code} — ${portal.full_name}`, 14, 41);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(51, 65, 85);
  doc.text(
    `Teléfono: ${portal.phone_masked}   |   Estado: ${memberStatusLabel(portal.status)}`,
    14,
    46
  );
  doc.text(
    `Incorporación: ${formatDateES(portal.join_date)}   |   Emisión: ${formatDateES(new Date().toISOString())}`,
    14,
    51
  );

  const summaryBody: [string, string][] = [
    ['Acciones compradas en el período', `${data.periodSharesQty} acciones (${formatPEN(data.periodSharesCents)})`],
    ['Total de acciones acumuladas', `${portal.total_shares} acciones`],
    ['Capital acumulado en acciones', formatPEN(portal.share_capital_cents)],
    ['Préstamos recibidos en el período', formatPEN(data.periodDisbursedCents)],
    ['Amortizaciones de capital en el período', formatPEN(data.periodAmortizedCents)],
    [
      `Intereses generados (${(portal.monthly_interest_rate * 100).toFixed(1)}% mensual)`,
      formatPEN(data.periodInterestGeneratedCents),
    ],
    ['Intereses pagados en el período', formatPEN(data.periodInterestPaidCents)],
    ['Capital de préstamo pendiente actual', formatPEN(portal.principal_balance_cents)],
    ['Intereses pendientes actuales', formatPEN(portal.pending_interest_cents)],
    ['Multas por inasistencia (pendientes)', formatPEN(portal.pending_fines_cents)],
    [
      'DEUDA TOTAL ACTUAL (Capital + Intereses + Multas)',
      formatPEN(portal.total_debt_cents + portal.pending_fines_cents),
    ],
  ];
  if (data.openingDebtCents > 0) {
    summaryBody.push([
      `Saldo de deuda trasladada del ciclo ${data.cycleYear - 1}`,
      `${formatPEN(data.openingDebtCents)} (Cap: ${formatPEN(data.openingPrincipalCents)} · Int: ${formatPEN(data.openingInterestCents)})`,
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
    'Documento individual confidencial del socio. No incluye información de otros socios.',
    14,
    pageHeight - 10
  );

  doc.save(`UNICA_${portal.member_code}_${mode}_${MONTH_NAMES_ES[selectedMonth - 1]}_${data.cycleYear}.pdf`);
}

export function exportPortalMemberExcel(
  portal: MemberPortalSnapshot,
  selectedMonth: number,
  mode: PortalReportMode
): void {
  const data = buildPortalMemberReportData(portal, selectedMonth, mode);
  const wb = XLSX.utils.book_new();

  const summaryRows = [
    ['ORGANIZACIÓN', portal.organization_name],
    ['PERÍODO', data.periodTitle],
    ['SOCIO', `${portal.member_code} - ${portal.full_name}`],
    ['ESTADO', memberStatusLabel(portal.status)],
    [],
    ['RESUMEN FINANCIERO', 'IMPORTE / CANTIDAD'],
    ['Acciones compradas en período', data.periodSharesQty],
    ['Aporte en período (S/)', data.periodSharesCents / 100],
    ['Total acciones acumuladas', portal.total_shares],
    ['Capital acumulado en acciones (S/)', portal.share_capital_cents / 100],
    ['Préstamos desembolsados en período (S/)', data.periodDisbursedCents / 100],
    ['Amortizaciones de capital en período (S/)', data.periodAmortizedCents / 100],
    ['Intereses generados en período (S/)', data.periodInterestGeneratedCents / 100],
    ['Intereses pagados en período (S/)', data.periodInterestPaidCents / 100],
    ['Capital préstamo pendiente (S/)', portal.principal_balance_cents / 100],
    ['Intereses pendientes (S/)', portal.pending_interest_cents / 100],
    ['Multas pendientes (S/)', portal.pending_fines_cents / 100],
    ['Deuda total actual (S/)', (portal.total_debt_cents + portal.pending_fines_cents) / 100],
    ...(data.openingDebtCents > 0
      ? [[`Deuda trasladada del ciclo ${data.cycleYear - 1} (S/)`, data.openingDebtCents / 100]]
      : []),
    ...(data.memberLiquidation
      ? [
          [`Deuda trasladada para el ciclo ${data.cycleYear + 1} (S/)`, data.carryOverDebtCents / 100],
          [`  - Capital trasladado ${data.cycleYear + 1} (S/)`, data.carryOverPrincipalCents / 100],
          [`  - Interés trasladado ${data.cycleYear + 1} (S/)`, data.carryOverInterestCents / 100],
        ]
      : []),
  ];

  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summaryRows), 'Resumen Socio');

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

  XLSX.writeFile(
    wb,
    `UNICA_${portal.member_code}_${mode}_${MONTH_NAMES_ES[selectedMonth - 1]}_${data.cycleYear}.xlsx`
  );
}

export async function generatePortalMonthlyTablePDF(
  portal: MemberPortalSnapshot,
  selectedMonth: number,
  row: PortalMonthlyRow
): Promise<void> {
  const monthName = MONTH_NAMES_ES[selectedMonth - 1];
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const logoData = await loadLogoAsDataUrl(portal.organization_logo_url);

  if (logoData) {
    doc.addImage(logoData, 'JPEG', 14, 10, 16, 16);
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(6, 95, 70);
  doc.text(portal.organization_name, logoData ? 34 : 14, 16);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `Cuadro Mensual Individual — ${monthName} ${portal.cycle_year} · Emitido: ${formatDateES(new Date().toISOString())}`,
    logoData ? 34 : 14,
    22
  );

  autoTable(doc, {
    startY: 30,
    head: [
      ['Socio', 'Saldo', 'Capital pagado', 'Intereses', 'Acciones', 'Total pago', 'Préstamos', 'Nuevo Saldo'],
    ],
    body: [
      [
        `${portal.member_code} — ${portal.full_name}`,
        formatPEN(row.accumulatedBalanceCents),
        formatPEN(row.loanPaidPrincipalCents),
        formatPEN(row.interestToPayCents),
        formatPEN(row.sharesCents),
        formatPEN(row.totalPaymentCents),
        formatPEN(row.loansDisbursedCents),
        formatPEN(row.newBalanceAfterPaymentsCents),
      ],
    ],
    theme: 'grid',
    headStyles: { fillColor: [6, 95, 70], textColor: 255, fontSize: 8.5 },
    styles: { fontSize: 8.5, cellPadding: 3 },
    columnStyles: {
      1: { halign: 'right' },
      2: { halign: 'right' },
      3: { halign: 'right' },
      4: { halign: 'right' },
      5: { halign: 'right', fontStyle: 'bold' },
      6: { halign: 'right' },
      7: { halign: 'right', fontStyle: 'bold' },
    },
  });

  doc.save(`UNICA_${portal.member_code}_Cuadro_${monthName}_${portal.cycle_year}.pdf`);
}

export function exportPortalMonthlyTableExcel(
  portal: MemberPortalSnapshot,
  selectedMonth: number,
  row: PortalMonthlyRow
): void {
  const monthName = MONTH_NAMES_ES[selectedMonth - 1];
  const sheetRows: (string | number)[][] = [
    ['ORGANIZACIÓN', portal.organization_name],
    ['REPORTE MENSUAL INDIVIDUAL', `${monthName} ${portal.cycle_year}`],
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
      'Préstamos (S/)',
      'Nuevo Saldo (S/)',
    ],
    [
      `${portal.member_code} — ${portal.full_name}`,
      Number((row.accumulatedBalanceCents / 100).toFixed(2)),
      Number((row.loanPaidPrincipalCents / 100).toFixed(2)),
      Number((row.interestToPayCents / 100).toFixed(2)),
      row.sharesQty,
      Number((row.sharesCents / 100).toFixed(2)),
      Number((row.totalPaymentCents / 100).toFixed(2)),
      Number((row.loansDisbursedCents / 100).toFixed(2)),
      Number((row.newBalanceAfterPaymentsCents / 100).toFixed(2)),
    ],
  ];

  const ws = XLSX.utils.aoa_to_sheet(sheetRows);
  ws['!cols'] = [
    { wch: 36 },
    { wch: 16 },
    { wch: 18 },
    { wch: 16 },
    { wch: 16 },
    { wch: 16 },
    { wch: 16 },
    { wch: 16 },
    { wch: 18 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, `Reporte ${monthName}`);
  XLSX.writeFile(wb, `UNICA_${portal.member_code}_Cuadro_${monthName}_${portal.cycle_year}.xlsx`);
}
