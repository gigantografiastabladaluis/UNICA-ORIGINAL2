import type { MemberPortalSnapshot } from '../types';
import { MONTH_NAMES_ES } from './format';
import { buildCarryOver12MonthProjection } from './unicaEngine';

export interface ProjectedMonthItem {
  ym: number;
  year: number;
  month: number;
  monthLabel: string;
  alreadyBoughtShares: number;
  projectedSharesQty: number;
  sharePaymentCents: number;
  shareStatusNote: string;
  loanPrincipalCents: number;
  loanInterestCents: number;
  loanTotalCents: number;
  loanDetails: string[];
  totalMonthCents: number;
}

export interface MemberThreeMonthProjection {
  defaultStartYm: number;
  selectedStartYm: number;
  startOptions: { ym: number; label: string }[];
  months: ProjectedMonthItem[];
  totalSharesQty: number;
  totalSharesCents: number;
  totalLoanPrincipalCents: number;
  totalLoanInterestCents: number;
  totalLoansCents: number;
  totalGrandCents: number;
  earlierPendingLoanCents: number;
  laterPendingLoanCents: number;
}

interface PendingLoanInstallmentEntry {
  ym: number;
  label: string;
  principalCents: number;
  interestCents: number;
  totalCents: number;
}

export function ymToIndex(year: number, month: number): number {
  return year * 12 + (month - 1);
}

export function indexToYm(ym: number): { year: number; month: number } {
  const year = Math.floor(ym / 12);
  const month = (ym % 12) + 1;
  return { year, month };
}

export function formatYearMonthES(year: number, month: number): string {
  const name = MONTH_NAMES_ES[month - 1] || `Mes ${month}`;
  return `${name} ${year}`;
}

export function formatSharesQty(qty: number): string {
  const rounded = Math.round(qty * 10000) / 10000;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
}

export function buildMemberThreeMonthProjection(
  portal: MemberPortalSnapshot,
  customStartYm?: number | null,
  referenceDate: Date = new Date()
): MemberThreeMonthProjection {
  const pendingInstallments: PendingLoanInstallmentEntry[] = [];
  const hasLiquidationCarryOver =
    !!portal.liquidation &&
    (portal.liquidation.carry_over_principal_debt_cents > 0 ||
      portal.liquidation.carry_over_interest_debt_cents > 0);
  const replaceNextYearWithLiquidation = !!portal.liquidation;

  for (const inst of portal.opening_schedule || []) {
    if ((inst.status ?? 'pendiente') !== 'pendiente' || inst.total_due_cents <= 0) continue;
    const dueYear =
      inst.due_cycle_year && inst.due_cycle_year > 0 ? inst.due_cycle_year : portal.cycle_year;
    if (replaceNextYearWithLiquidation && dueYear > portal.cycle_year) continue;
    pendingInstallments.push({
      ym: ymToIndex(dueYear, inst.month),
      label: `Saldo inicial #${inst.installment_number}`,
      principalCents: inst.principal_cents,
      interestCents: inst.interest_cents + inst.prior_interest_cents,
      totalCents: inst.total_due_cents,
    });
  }

  for (const sch of portal.loan_schedules || []) {
    const code = sch.digital_confirmation_code || `#${sch.loan_request_id}`;
    for (const inst of sch.installments || []) {
      if ((inst.status ?? 'pendiente') !== 'pendiente' || inst.total_due_cents <= 0) continue;
      const dueYear =
        inst.due_cycle_year && inst.due_cycle_year > 0 ? inst.due_cycle_year : portal.cycle_year;
      if (replaceNextYearWithLiquidation && dueYear > portal.cycle_year) continue;
      pendingInstallments.push({
        ym: ymToIndex(dueYear, inst.month),
        label: `Préstamo ${code} (${inst.installment_number}/${sch.term_months})`,
        principalCents: inst.principal_cents,
        interestCents: inst.interest_cents + inst.prior_interest_cents,
        totalCents: inst.total_due_cents,
      });
    }
  }

  if (hasLiquidationCarryOver && portal.liquidation) {
    const nextYear = portal.cycle_year + 1;
    const carryProj = buildCarryOver12MonthProjection(
      portal.liquidation.carry_over_principal_debt_cents,
      portal.liquidation.carry_over_interest_debt_cents,
      portal.monthly_interest_rate,
      nextYear
    );
    for (const inst of carryProj.installments) {
      if (inst.total_due_cents <= 0) continue;
      pendingInstallments.push({
        ym: ymToIndex(nextYear, inst.month),
        label: `Deuda trasladada (${inst.installment_number}/${carryProj.installmentsCount})`,
        principalCents: inst.principal_cents,
        interestCents: inst.interest_cents + inst.prior_interest_cents,
        totalCents: inst.total_due_cents,
      });
    }
  }

  let maxActivityMonth = 0;
  for (let m = 1; m <= 12; m++) {
    if (Number(portal.monthly_shares?.[String(m)] || 0) > 0) {
      maxActivityMonth = Math.max(maxActivityMonth, m);
    }
  }
  for (const sp of portal.share_purchases || []) {
    if (sp.cycle_year === portal.cycle_year) maxActivityMonth = Math.max(maxActivityMonth, sp.month);
  }
  for (const lp of portal.loan_payments || []) {
    if (lp.cycle_year === portal.cycle_year) maxActivityMonth = Math.max(maxActivityMonth, lp.month);
  }
  for (const lr of portal.loan_requests || []) {
    if (lr.cycle_year === portal.cycle_year) maxActivityMonth = Math.max(maxActivityMonth, lr.month);
  }
  for (const att of portal.attendance || []) {
    if (att.cycle_year === portal.cycle_year) maxActivityMonth = Math.max(maxActivityMonth, att.month);
  }

  const earliestPendingYm =
    pendingInstallments.length > 0
      ? pendingInstallments.reduce((min, item) => Math.min(min, item.ym), pendingInstallments[0].ym)
      : null;

  const nowYear = referenceDate.getFullYear();
  const nowMonth = referenceDate.getMonth() + 1;
  const nowYm = ymToIndex(nowYear, nowMonth);

  let defaultStartYm: number;
  if (portal.cycle_status === 'cerrado') {
    defaultStartYm = ymToIndex(portal.cycle_year + 1, 1);
  } else if (nowYear < portal.cycle_year) {
    defaultStartYm = ymToIndex(portal.cycle_year, 1);
  } else if (nowYear > portal.cycle_year) {
    defaultStartYm = earliestPendingYm ?? ymToIndex(portal.cycle_year, 12);
  } else if (
    maxActivityMonth > 0 &&
    maxActivityMonth < nowMonth - 1 &&
    earliestPendingYm !== null &&
    earliestPendingYm < nowYm
  ) {
    defaultStartYm = Math.min(earliestPendingYm, ymToIndex(portal.cycle_year, maxActivityMonth + 1));
  } else {
    const boughtNow = Number(portal.monthly_shares?.[String(nowMonth)] || 0);
    const sharesSettledNow =
      portal.status !== 'activo' ||
      portal.frozen_on_withdrawal ||
      boughtNow >= portal.monthly_min_shares;
    const loanPendingNow = pendingInstallments.some((p) => p.ym === nowYm);
    defaultStartYm = sharesSettledNow && !loanPendingNow ? nowYm + 1 : nowYm;
  }

  const minOptionYm = ymToIndex(portal.cycle_year, 1);
  const maxOptionYm = ymToIndex(portal.cycle_year + 1, 1);
  const startOptions: { ym: number; label: string }[] = [];
  for (let ym = minOptionYm; ym <= maxOptionYm; ym++) {
    const { year, month } = indexToYm(ym);
    startOptions.push({ ym, label: formatYearMonthES(year, month) });
  }
  if (!startOptions.some((o) => o.ym === defaultStartYm)) {
    const { year, month } = indexToYm(defaultStartYm);
    startOptions.push({ ym: defaultStartYm, label: formatYearMonthES(year, month) });
    startOptions.sort((a, b) => a.ym - b.ym);
  }

  const selectedStartYm =
    customStartYm !== undefined && customStartYm !== null ? customStartYm : defaultStartYm;

  const months: ProjectedMonthItem[] = [];
  const isActiveContributor = portal.status === 'activo' && !portal.frozen_on_withdrawal;

  for (let offset = 0; offset < 3; offset++) {
    const ym = selectedStartYm + offset;
    const { year, month } = indexToYm(ym);
    const monthLabel = formatYearMonthES(year, month);

    let alreadyBoughtShares = 0;
    let projectedSharesQty = 0;
    let sharePaymentCents = 0;
    let shareStatusNote = '';

    if (!isActiveContributor) {
      shareStatusNote = 'Sin aporte por retiro';
    } else if (year < portal.cycle_year || (year === portal.cycle_year && portal.cycle_status === 'cerrado')) {
      alreadyBoughtShares = year === portal.cycle_year ? Number(portal.monthly_shares?.[String(month)] || 0) : 0;
      shareStatusNote = 'Ciclo cerrado';
    } else if (year === portal.cycle_year) {
      alreadyBoughtShares = Number(portal.monthly_shares?.[String(month)] || 0);
      projectedSharesQty = Math.max(
        0,
        Math.round((portal.monthly_min_shares - alreadyBoughtShares) * 10000) / 10000
      );
      sharePaymentCents = Math.round(projectedSharesQty * portal.share_value_cents);
      if (projectedSharesQty === 0) {
        shareStatusNote = 'Mínimo cubierto';
      } else if (alreadyBoughtShares > 0) {
        shareStatusNote = `Faltan ${formatSharesQty(projectedSharesQty)} de ${formatSharesQty(portal.monthly_min_shares)} acc.`;
      } else {
        shareStatusNote = `Mínimo (${formatSharesQty(portal.monthly_min_shares)} acc.)`;
      }
    } else {
      projectedSharesQty = portal.monthly_min_shares;
      sharePaymentCents = Math.round(projectedSharesQty * portal.share_value_cents);
      shareStatusNote = `Mínimo ciclo ${year}`;
    }

    let loanPrincipalCents = 0;
    let loanInterestCents = 0;
    let loanTotalCents = 0;
    const loanDetails: string[] = [];

    if (!portal.frozen_on_withdrawal) {
      for (const inst of pendingInstallments) {
        if (inst.ym === ym) {
          loanPrincipalCents += inst.principalCents;
          loanInterestCents += inst.interestCents;
          loanTotalCents += inst.totalCents;
          loanDetails.push(inst.label);
        }
      }
    }

    months.push({
      ym,
      year,
      month,
      monthLabel,
      alreadyBoughtShares,
      projectedSharesQty,
      sharePaymentCents,
      shareStatusNote,
      loanPrincipalCents,
      loanInterestCents,
      loanTotalCents,
      loanDetails,
      totalMonthCents: sharePaymentCents + loanTotalCents,
    });
  }

  const totalSharesQty =
    Math.round(months.reduce((acc, m) => acc + m.projectedSharesQty, 0) * 10000) / 10000;
  const totalSharesCents = months.reduce((acc, m) => acc + m.sharePaymentCents, 0);
  const totalLoanPrincipalCents = months.reduce((acc, m) => acc + m.loanPrincipalCents, 0);
  const totalLoanInterestCents = months.reduce((acc, m) => acc + m.loanInterestCents, 0);
  const totalLoansCents = months.reduce((acc, m) => acc + m.loanTotalCents, 0);
  const totalGrandCents = months.reduce((acc, m) => acc + m.totalMonthCents, 0);

  let earlierPendingLoanCents = 0;
  let laterPendingLoanCents = 0;
  if (!portal.frozen_on_withdrawal) {
    for (const inst of pendingInstallments) {
      if (inst.ym < selectedStartYm) {
        earlierPendingLoanCents += inst.totalCents;
      } else if (inst.ym > selectedStartYm + 2) {
        laterPendingLoanCents += inst.totalCents;
      }
    }
  }

  return {
    defaultStartYm,
    selectedStartYm,
    startOptions,
    months,
    totalSharesQty,
    totalSharesCents,
    totalLoanPrincipalCents,
    totalLoanInterestCents,
    totalLoansCents,
    totalGrandCents,
    earlierPendingLoanCents,
    laterPendingLoanCents,
  };
}
