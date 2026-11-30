import type {
  AnnualLiquidation,
  AttendanceRecord,
  AuditCorrection,
  BoardDieta,
  BoardUser,
  Cycle,
  DashboardKPIs,
  DisbursedLoanSchedule,
  FullAppState,
  InterestAccrual,
  LoanAccount,
  LoanPayment,
  LoanRequest,
  Meeting,
  MeetingAgreement,
  Member,
  MemberFinancialSummary,
  MemberPortalVisibility,
  MergedLoanRef,
  MonthlyCashSummary,
  OccasionalExpense,
  OpeningInstallmentItem,
  OrganizationConfig,
  SharePurchase,
  TreasurerCashCount,
} from '../types';

export interface EarlyWithdrawal {
  id: number;
  member_id: number;
  cycle_year: number;
  month: number;
  withdrawal_date: string;
  share_capital_cents: number;
  pending_interest_deducted_cents: number;
  pending_principal_deducted_cents: number;
  net_payout_cents: number;
  remaining_frozen_debt_cents: number;
  payment_method: 'efectivo' | 'transferencia' | 'digital';
  notes: string;
  created_by_name: string;
  device_label: string;
  created_at: string;
}

export interface UnicaRawCollections {
  organization: OrganizationConfig;
  board_users: BoardUser[];
  cycles: Cycle[];
  members: Member[];
  share_purchases: SharePurchase[];
  loan_accounts: LoanAccount[];
  loan_requests: LoanRequest[];
  loan_payments: LoanPayment[];
  interest_accruals: InterestAccrual[];
  meetings: Meeting[];
  treasurer_counts: TreasurerCashCount[];
  attendance: AttendanceRecord[];
  dietas: BoardDieta[];
  expenses: OccasionalExpense[];
  agreements: MeetingAgreement[];
  liquidations: AnnualLiquidation[];
  early_withdrawals: EarlyWithdrawal[];
  audit_corrections: AuditCorrection[];
}

const MONTH_NAMES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
];

function getMonthFromDateString(dateStr: string | null | undefined, fallback = 1): number {
  if (!dateStr) return fallback;
  const parts = dateStr.split('-');
  if (parts.length < 2) return fallback;
  const m = parseInt(parts[1], 10);
  return Number.isFinite(m) && m >= 1 && m <= 12 ? m : fallback;
}

function getYearFromDateString(dateStr: string | null | undefined): number | null {
  if (!dateStr) return null;
  const parts = dateStr.split('-');
  if (parts.length < 1) return null;
  const y = parseInt(parts[0], 10);
  return Number.isFinite(y) && y >= 1900 && y <= 3000 ? y : null;
}

export interface PreviousMonthCashCloseCheck {
  allowed: boolean;
  prevMonth: number;
  prevMonthName: string | null;
  targetMonth: number;
  targetMonthName: string;
  reason: string | null;
}

export function checkPreviousMonthCashClosed(
  meetings: Meeting[],
  cycleYear: number,
  targetMonth: number
): PreviousMonthCashCloseCheck {
  const safeMonth = Math.min(12, Math.max(1, Math.floor(Number(targetMonth) || 1)));
  const targetMonthName = MONTH_NAMES[safeMonth - 1] || `Mes ${safeMonth}`;

  if (safeMonth <= 1) {
    return {
      allowed: true,
      prevMonth: 0,
      prevMonthName: null,
      targetMonth: safeMonth,
      targetMonthName,
      reason: null,
    };
  }

  const prevMonth = safeMonth - 1;
  const prevMonthName = MONTH_NAMES[prevMonth - 1] || `Mes ${prevMonth}`;
  const prevMeeting = meetings.find(
    (m) => m.cycle_year === cycleYear && m.month === prevMonth
  );

  if (!prevMeeting) {
    return {
      allowed: false,
      prevMonth,
      prevMonthName,
      targetMonth: safeMonth,
      targetMonthName,
      reason: `No se permiten compras de acciones ni préstamos en ${targetMonthName} porque la caja de ${prevMonthName} (${cycleYear}) aún no ha sido abierta, aprobada ni cerrada en Caja Mensual.`,
    };
  }

  if (prevMeeting.status !== 'cerrada' || prevMeeting.president_approved !== 1) {
    return {
      allowed: false,
      prevMonth,
      prevMonthName,
      targetMonth: safeMonth,
      targetMonthName,
      reason: `No se permiten compras de acciones ni préstamos en ${targetMonthName} porque la caja de ${prevMonthName} (${cycleYear}) sigue abierta o pendiente de aprobación del Presidente. Debe aprobar y cerrar ${prevMonthName} en Caja Mensual primero.`,
    };
  }

  if (prevMeeting.needs_review === 1) {
    return {
      allowed: false,
      prevMonth,
      prevMonthName,
      targetMonth: safeMonth,
      targetMonthName,
      reason: `No se permiten compras de acciones ni préstamos en ${targetMonthName} porque la caja de ${prevMonthName} (${cycleYear}) requiere nueva aprobación y cierre tras una corrección posterior. Apruebe y cierre nuevamente ${prevMonthName} en Caja Mensual.`,
    };
  }

  return {
    allowed: true,
    prevMonth,
    prevMonthName,
    targetMonth: safeMonth,
    targetMonthName,
    reason: null,
  };
}

export interface LoanRequestMonthCheck {
  allowed: boolean;
  targetMonth: number;
  targetMonthName: string;
  closedConflictMonthName: string | null;
  prevMonthName: string | null;
  reason: string | null;
  shortLockLabel: string | null;
}

export function checkLoanRequestMonthAllowed(
  meetings: Meeting[],
  cycleYear: number,
  targetMonth: number
): LoanRequestMonthCheck {
  const safeMonth = Math.min(12, Math.max(1, Math.floor(Number(targetMonth) || 1)));
  const targetMonthName = MONTH_NAMES[safeMonth - 1] || `Mes ${safeMonth}`;

  const targetMeeting = meetings.find(
    (m) => m.cycle_year === cycleYear && m.month === safeMonth
  );
  if (targetMeeting && targetMeeting.status === 'cerrada') {
    return {
      allowed: false,
      targetMonth: safeMonth,
      targetMonthName,
      closedConflictMonthName: targetMonthName,
      prevMonthName: null,
      reason: `No se aceptan solicitudes de préstamos en ${targetMonthName} (${cycleYear}) porque la caja de ese mes ya fue cerrada.`,
      shortLockLabel: `Bloqueado (caja de ${targetMonthName} cerrada)`,
    };
  }

  const laterClosed = meetings
    .filter((m) => m.cycle_year === cycleYear && m.month > safeMonth && m.status === 'cerrada')
    .sort((a, b) => b.month - a.month)[0];
  if (laterClosed) {
    const laterName = MONTH_NAMES[laterClosed.month - 1] || `Mes ${laterClosed.month}`;
    return {
      allowed: false,
      targetMonth: safeMonth,
      targetMonthName,
      closedConflictMonthName: laterName,
      prevMonthName: null,
      reason: `No se aceptan solicitudes de préstamos en ${targetMonthName} (${cycleYear}) porque es un mes anterior y la caja de ${laterName} ya fue cerrada.`,
      shortLockLabel: `Bloqueado (mes anterior a caja cerrada de ${laterName})`,
    };
  }

  const prevCheck = checkPreviousMonthCashClosed(meetings, cycleYear, safeMonth);
  if (!prevCheck.allowed) {
    return {
      allowed: false,
      targetMonth: safeMonth,
      targetMonthName,
      closedConflictMonthName: null,
      prevMonthName: prevCheck.prevMonthName,
      reason: prevCheck.reason,
      shortLockLabel: `Bloqueado (falta cerrar ${prevCheck.prevMonthName})`,
    };
  }

  return {
    allowed: true,
    targetMonth: safeMonth,
    targetMonthName,
    closedConflictMonthName: null,
    prevMonthName: prevCheck.prevMonthName,
    reason: null,
    shortLockLabel: null,
  };
}

export interface MemberMonthlyLoanLimitCheck {
  allowed: boolean;
  existingLoan: LoanRequest | null;
  reason: string | null;
  shortLockLabel: string | null;
}

export function checkMemberMonthlyLoanLimit(
  loanRequests: LoanRequest[],
  memberId: number,
  cycleYear: number,
  targetMonth: number,
  excludeLoanId?: number
): MemberMonthlyLoanLimitCheck {
  const safeMonth = Math.min(12, Math.max(1, Math.floor(Number(targetMonth) || 1)));
  const monthName = MONTH_NAMES[safeMonth - 1] || `Mes ${safeMonth}`;

  const existing = loanRequests.find(
    (r) =>
      r.id !== excludeLoanId &&
      r.member_id === memberId &&
      r.cycle_year === cycleYear &&
      r.month === safeMonth &&
      r.status !== 'rechazado'
  );

  if (existing) {
    const statusText =
      existing.status === 'desembolsado'
        ? 'desembolsado'
        : existing.status === 'aprobado'
        ? 'aprobado'
        : 'solicitado';
    return {
      allowed: false,
      existingLoan: existing,
      reason: `Solo está permitido un préstamo por socio al mes. Este socio ya registra un préstamo ${statusText} (${existing.digital_confirmation_code}) en ${monthName} (${cycleYear}).`,
      shortLockLabel: `Límite: 1 préstamo en ${monthName}`,
    };
  }

  return {
    allowed: true,
    existingLoan: null,
    reason: null,
    shortLockLabel: null,
  };
}

export interface DietaMonthCheck {
  allowed: boolean;
  targetMonth: number;
  targetMonthName: string;
  closedConflictMonthName: string | null;
  reason: string | null;
  shortLockLabel: string | null;
}

export function checkDietaMonthAllowed(
  meetings: Meeting[],
  cycleYear: number,
  targetMonth: number
): DietaMonthCheck {
  const safeMonth = Math.min(12, Math.max(1, Math.floor(Number(targetMonth) || 1)));
  const targetMonthName = MONTH_NAMES[safeMonth - 1] || `Mes ${safeMonth}`;

  const targetMeeting = meetings.find(
    (m) => m.cycle_year === cycleYear && m.month === safeMonth
  );
  if (targetMeeting && targetMeeting.status === 'cerrada') {
    return {
      allowed: false,
      targetMonth: safeMonth,
      targetMonthName,
      closedConflictMonthName: targetMonthName,
      reason: `No se pueden registrar ni modificar dietas de ${targetMonthName} (${cycleYear}) porque el cierre de caja mensual ya fue aprobado.`,
      shortLockLabel: `Caja de ${targetMonthName} cerrada`,
    };
  }

  const laterClosed = meetings
    .filter((m) => m.cycle_year === cycleYear && m.month > safeMonth && m.status === 'cerrada')
    .sort((a, b) => b.month - a.month)[0];
  if (laterClosed) {
    const laterName = MONTH_NAMES[laterClosed.month - 1] || `Mes ${laterClosed.month}`;
    return {
      allowed: false,
      targetMonth: safeMonth,
      targetMonthName,
      closedConflictMonthName: laterName,
      reason: `No se pueden registrar ni modificar dietas de ${targetMonthName} (${cycleYear}) porque la caja mensual de ${laterName} ya fue aprobada y cerrada.`,
      shortLockLabel: `Anterior a caja cerrada (${laterName})`,
    };
  }

  return {
    allowed: true,
    targetMonth: safeMonth,
    targetMonthName,
    closedConflictMonthName: null,
    reason: null,
    shortLockLabel: null,
  };
}

export function allocateCentsProportional(
  totalCents: number,
  weights: { id: number; weight: number }[]
): Map<number, number> {
  const result = new Map<number, number>();
  const totalWeight = weights.reduce((acc, w) => acc + w.weight, 0);
  if (totalCents <= 0 || totalWeight <= 0) {
    for (const w of weights) result.set(w.id, 0);
    return result;
  }

  const shares = weights.map((w) => {
    const exact = (totalCents * w.weight) / totalWeight;
    const floorVal = Math.floor(exact);
    return {
      id: w.id,
      floorVal,
      remainder: exact - floorVal,
    };
  });

  const allocated = shares.reduce((acc, s) => acc + s.floorVal, 0);
  let remaining = totalCents - allocated;

  const sortedByRemainder = [...shares].sort((a, b) => b.remainder - a.remainder);
  for (let i = 0; i < sortedByRemainder.length && remaining > 0; i++) {
    sortedByRemainder[i].floorVal += 1;
    remaining -= 1;
  }

  for (const s of shares) {
    result.set(s.id, s.floorVal);
  }
  return result;
}

export const CARRY_OVER_DEBT_INSTALLMENTS = 12;

export function parseOpeningInstallments(
  operationNumber: string | null | undefined,
  defaultInstallments = CARRY_OVER_DEBT_INSTALLMENTS
): number {
  if (!operationNumber) return defaultInstallments;
  const m = /CUOTAS:(\d+)/i.exec(operationNumber);
  if (!m) return defaultInstallments;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n < 1) return defaultInstallments;
  return Math.min(12, Math.floor(n));
}

interface ScheduleSlotDef {
  installmentNumber: number;
  month: number;
  dueCycleYear: number;
  monthLabel: string;
}

function buildDynamicTrancheSchedule(
  initialPrincipalCents: number,
  initialPriorInterestCents: number,
  slots: ScheduleSlotDef[],
  cycleYear: number,
  monthlyRate: number,
  prinPaidByMonth: Record<number, number> = {},
  intPaidByMonth: Record<number, number> = {},
  paidEventByMonth: Record<number, boolean> = {},
  addedDisbByMonth: Record<number, number> = {}
): OpeningInstallmentItem[] {
  if (slots.length === 0) return [];
  const totalAddedDisb = Object.values(addedDisbByMonth).reduce((a, b) => a + b, 0);
  if (initialPrincipalCents <= 0 && initialPriorInterestCents <= 0 && totalAddedDisb <= 0) {
    return [];
  }

  let runningPrincipal = initialPrincipalCents;
  let remainingPriorInt = initialPriorInterestCents;

  // Apply any consolidated disbursements or payments/deductions occurring before the first installment slot in this cycle
  const firstCycleMonth = slots[0].dueCycleYear === cycleYear ? slots[0].month : 13;
  for (let m = 1; m < firstCycleMonth; m++) {
    runningPrincipal = Math.max(
      0,
      runningPrincipal + (addedDisbByMonth[m] || 0) - (prinPaidByMonth[m] || 0)
    );
    remainingPriorInt = Math.max(0, remainingPriorInt - (intPaidByMonth[m] || 0));
  }

  let lastPaidSlotIdx = -1;
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (s.dueCycleYear === cycleYear && paidEventByMonth[s.month]) {
      lastPaidSlotIdx = i;
    }
  }

  const schedule: OpeningInstallmentItem[] = [];

  for (let i = 0; i <= lastPaidSlotIdx; i++) {
    const s = slots[i];
    const isCurrentCycle = s.dueCycleYear === cycleYear;
    const paidPrin = isCurrentCycle ? prinPaidByMonth[s.month] || 0 : 0;
    const paidInt = isCurrentCycle ? intPaidByMonth[s.month] || 0 : 0;
    const addedInMonth = isCurrentCycle ? addedDisbByMonth[s.month] || 0 : 0;
    const hadPay = isCurrentCycle && !!paidEventByMonth[s.month];

    runningPrincipal = Math.max(0, runningPrincipal - paidPrin + addedInMonth);
    remainingPriorInt = Math.max(0, remainingPriorInt - paidInt);

    schedule.push({
      installment_number: s.installmentNumber,
      month: s.month,
      due_cycle_year: s.dueCycleYear,
      month_label: s.monthLabel,
      principal_cents: paidPrin,
      interest_cents: paidInt,
      prior_interest_cents: 0,
      total_due_cents: paidPrin + paidInt,
      remaining_principal_after_cents: runningPrincipal,
      status: hadPay ? 'pagada' : 'sin_pago',
      paid_principal_cents: paidPrin,
      paid_interest_cents: paidInt,
    });
  }

  // Roll in any merged loan disbursements occurring after lastPaidSlotIdx (and any payments outside remaining slots)
  const lastPaidMonth = lastPaidSlotIdx >= 0 ? slots[lastPaidSlotIdx].month : firstCycleMonth - 1;
  for (let m = lastPaidMonth + 1; m <= 12; m++) {
    runningPrincipal = Math.max(
      0,
      runningPrincipal + (addedDisbByMonth[m] || 0) - (prinPaidByMonth[m] || 0)
    );
    remainingPriorInt = Math.max(0, remainingPriorInt - (intPaidByMonth[m] || 0));
  }

  const remCount = slots.length - (lastPaidSlotIdx + 1);
  if (remCount > 0) {
    if (runningPrincipal <= 0 && remainingPriorInt <= 0) {
      for (let i = lastPaidSlotIdx + 1; i < slots.length; i++) {
        const s = slots[i];
        schedule.push({
          installment_number: s.installmentNumber,
          month: s.month,
          due_cycle_year: s.dueCycleYear,
          month_label: s.monthLabel,
          principal_cents: 0,
          interest_cents: 0,
          prior_interest_cents: 0,
          total_due_cents: 0,
          remaining_principal_after_cents: 0,
          status: 'cubierta',
          paid_principal_cents: 0,
          paid_interest_cents: 0,
        });
      }
    } else {
      const baseCap = Math.floor(runningPrincipal / remCount);
      const rem = runningPrincipal % remCount;
      for (let k = 0; k < remCount; k++) {
        const s = slots[lastPaidSlotIdx + 1 + k];
        const principalQuota = baseCap + (k < rem ? 1 : 0);
        let unearnedDisbForSlot = 0;
        if (s.dueCycleYear === cycleYear) {
          for (const [mStr, disbCents] of Object.entries(addedDisbByMonth)) {
            if (Number(mStr) >= s.month) {
              unearnedDisbForSlot += disbCents;
            }
          }
        }
        const interestBearing = Math.max(0, runningPrincipal - unearnedDisbForSlot);
        const interestCents = Math.round(interestBearing * monthlyRate);
        const priorIntPart = k === 0 ? remainingPriorInt : 0;
        const remainingAfter = Math.max(0, runningPrincipal - principalQuota);

        schedule.push({
          installment_number: s.installmentNumber,
          month: s.month,
          due_cycle_year: s.dueCycleYear,
          month_label: s.monthLabel,
          principal_cents: principalQuota,
          interest_cents: interestCents,
          prior_interest_cents: priorIntPart,
          total_due_cents: principalQuota + interestCents + priorIntPart,
          remaining_principal_after_cents: remainingAfter,
          status: 'pendiente',
          paid_principal_cents: 0,
          paid_interest_cents: 0,
        });

        runningPrincipal = remainingAfter;
      }
    }
  } else if (runningPrincipal > 0 || remainingPriorInt > 0) {
    const lastSlot = slots[slots.length - 1];
    const nextMonth = lastSlot.month === 12 ? 1 : lastSlot.month + 1;
    const nextYear = lastSlot.month === 12 ? lastSlot.dueCycleYear + 1 : lastSlot.dueCycleYear;
    const nextLabel =
      nextYear > cycleYear ? `${MONTH_NAMES[nextMonth - 1]} ${nextYear}` : MONTH_NAMES[nextMonth - 1];
    let unearnedDisbForOverflow = 0;
    if (nextYear === cycleYear) {
      for (const [mStr, disbCents] of Object.entries(addedDisbByMonth)) {
        if (Number(mStr) >= nextMonth) {
          unearnedDisbForOverflow += disbCents;
        }
      }
    }
    const interestBearing = Math.max(0, runningPrincipal - unearnedDisbForOverflow);
    const interestCents = Math.round(interestBearing * monthlyRate);
    schedule.push({
      installment_number: lastSlot.installmentNumber + 1,
      month: nextMonth,
      due_cycle_year: nextYear,
      month_label: nextLabel,
      principal_cents: runningPrincipal,
      interest_cents: interestCents,
      prior_interest_cents: remainingPriorInt,
      total_due_cents: runningPrincipal + interestCents + remainingPriorInt,
      remaining_principal_after_cents: 0,
      status: 'pendiente',
      paid_principal_cents: 0,
      paid_interest_cents: 0,
    });
  }

  return schedule;
}

function buildOpeningSlots(installments: number, cycleYear: number): ScheduleSlotDef[] {
  const n = Math.min(12, Math.max(1, Math.floor(installments || 1)));
  const slots: ScheduleSlotDef[] = [];
  for (let i = 0; i < n; i++) {
    const month = i + 1;
    slots.push({
      installmentNumber: i + 1,
      month,
      dueCycleYear: cycleYear,
      monthLabel: i === 0 ? 'Enero (1ª reunión)' : MONTH_NAMES[month - 1],
    });
  }
  return slots;
}

function buildDisbursedLoanSlots(
  termMonths: number,
  disbursementMonth: number,
  cycleYear: number
): ScheduleSlotDef[] {
  const n = Math.min(24, Math.max(1, Math.floor(termMonths || 1)));
  const slots: ScheduleSlotDef[] = [];
  for (let i = 0; i < n; i++) {
    const absMonth = disbursementMonth + i + 1;
    const yearOffset = Math.floor((absMonth - 1) / 12);
    const dueMonth = ((absMonth - 1) % 12) + 1;
    const dueCycleYear = cycleYear + yearOffset;
    const monthLabel =
      yearOffset > 0 ? `${MONTH_NAMES[dueMonth - 1]} ${dueCycleYear}` : MONTH_NAMES[dueMonth - 1];
    slots.push({
      installmentNumber: i + 1,
      month: dueMonth,
      dueCycleYear,
      monthLabel,
    });
  }
  return slots;
}

export function buildOpeningDebtSchedule(
  principalCents: number,
  priorInterestCents: number,
  installments: number,
  monthlyRate: number,
  targetCycleYear = 0
): OpeningInstallmentItem[] {
  return buildDynamicTrancheSchedule(
    principalCents,
    priorInterestCents,
    buildOpeningSlots(installments, targetCycleYear),
    targetCycleYear,
    monthlyRate
  );
}

export interface CarryOverProjectionSummary {
  installmentsCount: number;
  targetCycleYear: number;
  installments: OpeningInstallmentItem[];
  totalPrincipalCents: number;
  totalInterestCents: number;
  totalDueCents: number;
  firstQuotaCents: number;
  lastQuotaCents: number;
}

export function buildCarryOver12MonthProjection(
  principalCents: number,
  priorInterestCents: number,
  monthlyRate: number,
  targetCycleYear: number
): CarryOverProjectionSummary {
  const safePrin = Math.max(0, Math.round(principalCents || 0));
  const safeInt = Math.max(0, Math.round(priorInterestCents || 0));
  if (safePrin <= 0 && safeInt <= 0) {
    return {
      installmentsCount: CARRY_OVER_DEBT_INSTALLMENTS,
      targetCycleYear,
      installments: [],
      totalPrincipalCents: 0,
      totalInterestCents: 0,
      totalDueCents: 0,
      firstQuotaCents: 0,
      lastQuotaCents: 0,
    };
  }
  const installments = buildOpeningDebtSchedule(
    safePrin,
    safeInt,
    CARRY_OVER_DEBT_INSTALLMENTS,
    monthlyRate,
    targetCycleYear
  );
  const totalPrincipalCents = installments.reduce((acc, q) => acc + q.principal_cents, 0);
  const totalInterestCents = installments.reduce(
    (acc, q) => acc + q.interest_cents + q.prior_interest_cents,
    0
  );
  const totalDueCents = installments.reduce((acc, q) => acc + q.total_due_cents, 0);
  const firstQuotaCents = installments[0]?.total_due_cents ?? 0;
  const lastQuotaCents = installments[installments.length - 1]?.total_due_cents ?? 0;

  return {
    installmentsCount: CARRY_OVER_DEBT_INSTALLMENTS,
    targetCycleYear,
    installments,
    totalPrincipalCents,
    totalInterestCents,
    totalDueCents,
    firstQuotaCents,
    lastQuotaCents,
  };
}

export function buildDisbursedLoanSchedule(
  approvedCents: number,
  termMonths: number,
  disbursementMonth: number,
  cycleYear: number,
  monthlyRate: number
): OpeningInstallmentItem[] {
  return buildDynamicTrancheSchedule(
    approvedCents,
    0,
    buildDisbursedLoanSlots(termMonths, disbursementMonth, cycleYear),
    cycleYear,
    monthlyRate
  );
}

interface ConsolidatedLoanGroup {
  kind: 'opening' | 'loan';
  anchorLoan?: LoanRequest;
  initialPrincipalCents: number;
  initialPriorIntCents: number;
  remainingPrincipal: number;
  remainingPriorInt: number;
  slots: ScheduleSlotDef[];
  prinPaidByMonth: Record<number, number>;
  intPaidByMonth: Record<number, number>;
  paidEventByMonth: Record<number, boolean>;
  addedDisbByMonth: Record<number, number>;
  mergedLoans: MergedLoanRef[];
}

export function buildDynamicMemberSchedules(params: {
  openingPrincipalCents: number;
  openingInterestCents: number;
  openingInstallments: number;
  disbursedLoans: LoanRequest[];
  memberPayments: LoanPayment[];
  memberWithdrawals: EarlyWithdrawal[];
  cycleYear: number;
  monthlyRate: number;
}): {
  opening_schedule: OpeningInstallmentItem[];
  loan_schedules: DisbursedLoanSchedule[];
  opening_remaining_principal_cents: number;
  opening_merged_loans: MergedLoanRef[];
  opening_total_consolidated_cents: number;
} {
  const {
    openingPrincipalCents,
    openingInterestCents,
    openingInstallments,
    disbursedLoans,
    memberPayments,
    memberWithdrawals,
    cycleYear,
    monthlyRate,
  } = params;

  const sortedLoans = [...disbursedLoans].sort((a, b) => a.month - b.month || a.id - b.id);

  const openingGroup: ConsolidatedLoanGroup | null =
    openingPrincipalCents > 0 || openingInterestCents > 0
      ? {
          kind: 'opening',
          initialPrincipalCents: openingPrincipalCents,
          initialPriorIntCents: openingInterestCents,
          remainingPrincipal: openingPrincipalCents,
          remainingPriorInt: openingInterestCents,
          slots: buildOpeningSlots(openingInstallments, cycleYear),
          prinPaidByMonth: {},
          intPaidByMonth: {},
          paidEventByMonth: {},
          addedDisbByMonth: {},
          mergedLoans: [],
        }
      : null;

  const loanGroups: ConsolidatedLoanGroup[] = [];
  let activeGroup: ConsolidatedLoanGroup | null = openingGroup;

  for (let m = 1; m <= 12; m++) {
    const monthPayments = memberPayments.filter((p) => p.month === m);
    const monthWithdrawals = memberWithdrawals.filter((w) => w.month === m);
    let monthPrin =
      monthPayments.reduce((acc, p) => acc + p.applied_to_principal_cents, 0) +
      monthWithdrawals.reduce((acc, w) => acc + w.pending_principal_deducted_cents, 0);
    let monthInt =
      monthPayments.reduce((acc, p) => acc + p.applied_to_interest_cents, 0) +
      monthWithdrawals.reduce((acc, w) => acc + w.pending_interest_deducted_cents, 0);
    const hadPayment = monthPayments.length > 0;

    // 1. Apply month m payments to existing active loan BEFORE new disbursements in month m
    //    so a loan paid off to S/ 0.00 in month m allows a subsequent loan in m to start fresh.
    if (activeGroup) {
      const hadBalanceBefore =
        activeGroup.remainingPrincipal > 0 || activeGroup.remainingPriorInt > 0;
      let toPrin = 0;
      if (activeGroup.remainingPrincipal > 0 && monthPrin > 0) {
        toPrin = Math.min(activeGroup.remainingPrincipal, monthPrin);
        activeGroup.remainingPrincipal -= toPrin;
        monthPrin -= toPrin;
        activeGroup.prinPaidByMonth[m] = (activeGroup.prinPaidByMonth[m] || 0) + toPrin;
      }
      if (activeGroup.remainingPriorInt > 0 && monthInt > 0) {
        activeGroup.remainingPriorInt = Math.max(0, activeGroup.remainingPriorInt - monthInt);
      }
      if ((hadBalanceBefore && hadPayment) || toPrin > 0) {
        activeGroup.paidEventByMonth[m] = true;
        activeGroup.intPaidByMonth[m] = (activeGroup.intPaidByMonth[m] || 0) + monthInt;
        monthInt = 0;
      }
      if (activeGroup.remainingPrincipal <= 0 && activeGroup.remainingPriorInt <= 0) {
        activeGroup = null;
      }
    }

    // 2. Process disbursements in month m: merge into active unpaid loan if any, otherwise start new group
    const loansInM = sortedLoans.filter((r) => r.month === m);
    for (const r of loansInM) {
      if (activeGroup) {
        activeGroup.addedDisbByMonth[m] = (activeGroup.addedDisbByMonth[m] || 0) + r.approved_cents;
        activeGroup.remainingPrincipal += r.approved_cents;
        activeGroup.mergedLoans.push({
          loan_request_id: r.id,
          digital_confirmation_code: r.digital_confirmation_code,
          disbursement_month: r.month,
          approved_cents: r.approved_cents,
        });
      } else {
        const newGroup: ConsolidatedLoanGroup = {
          kind: 'loan',
          anchorLoan: r,
          initialPrincipalCents: r.approved_cents,
          initialPriorIntCents: 0,
          remainingPrincipal: r.approved_cents,
          remainingPriorInt: 0,
          slots: buildDisbursedLoanSlots(r.term_months, r.month, cycleYear),
          prinPaidByMonth: {},
          intPaidByMonth: {},
          paidEventByMonth: {},
          addedDisbByMonth: {},
          mergedLoans: [],
        };
        loanGroups.push(newGroup);
        activeGroup = newGroup;
      }
    }

    // 3. Apply any leftover payment amount in month m to the active group
    if (activeGroup && (monthPrin > 0 || monthInt > 0)) {
      const hadBalanceNow =
        activeGroup.remainingPrincipal > 0 || activeGroup.remainingPriorInt > 0;
      let extraPrin = 0;
      if (activeGroup.remainingPrincipal > 0 && monthPrin > 0) {
        extraPrin = Math.min(activeGroup.remainingPrincipal, monthPrin);
        activeGroup.remainingPrincipal -= extraPrin;
        monthPrin -= extraPrin;
        activeGroup.prinPaidByMonth[m] = (activeGroup.prinPaidByMonth[m] || 0) + extraPrin;
      }
      if (extraPrin > 0 || (hadBalanceNow && hadPayment && monthInt > 0)) {
        activeGroup.paidEventByMonth[m] = true;
        activeGroup.intPaidByMonth[m] = (activeGroup.intPaidByMonth[m] || 0) + monthInt;
        monthInt = 0;
      }
      if (activeGroup.remainingPrincipal <= 0 && activeGroup.remainingPriorInt <= 0) {
        activeGroup = null;
      }
    }
  }

  const opening_schedule = openingGroup
    ? buildDynamicTrancheSchedule(
        openingGroup.initialPrincipalCents,
        openingGroup.initialPriorIntCents,
        openingGroup.slots,
        cycleYear,
        monthlyRate,
        openingGroup.prinPaidByMonth,
        openingGroup.intPaidByMonth,
        openingGroup.paidEventByMonth,
        openingGroup.addedDisbByMonth
      )
    : [];

  const loan_schedules: DisbursedLoanSchedule[] = loanGroups.map((g) => {
    const r = g.anchorLoan!;
    const mergedSum = g.mergedLoans.reduce((acc, ml) => acc + ml.approved_cents, 0);
    return {
      loan_request_id: r.id,
      digital_confirmation_code: r.digital_confirmation_code,
      disbursement_month: r.month,
      approved_cents: r.approved_cents,
      total_consolidated_cents: r.approved_cents + mergedSum,
      merged_loans: g.mergedLoans,
      term_months: r.term_months,
      installments: buildDynamicTrancheSchedule(
        g.initialPrincipalCents,
        0,
        g.slots,
        cycleYear,
        monthlyRate,
        g.prinPaidByMonth,
        g.intPaidByMonth,
        g.paidEventByMonth,
        g.addedDisbByMonth
      ),
    };
  });

  const openingMergedSum = openingGroup
    ? openingGroup.mergedLoans.reduce((acc, ml) => acc + ml.approved_cents, 0)
    : 0;

  return {
    opening_schedule,
    loan_schedules,
    opening_remaining_principal_cents: openingGroup ? openingGroup.remainingPrincipal : 0,
    opening_merged_loans: openingGroup ? openingGroup.mergedLoans : [],
    opening_total_consolidated_cents: openingPrincipalCents + openingMergedSum,
  };
}

export function computeLoanAccountStateForMember(
  memberId: number,
  raw: UnicaRawCollections,
  cycleYear: number
): Omit<LoanAccount, 'id'> {
  const member = raw.members.find((m) => m.id === memberId);
  const now = new Date().toISOString();

  const priorLiq = raw.liquidations
    .filter((l) => l.member_id === memberId && l.cycle_year < cycleYear)
    .sort((a, b) => b.cycle_year - a.cycle_year)[0];

  let bearingPrincipal = priorLiq ? priorLiq.carry_over_principal_debt_cents : 0;
  let pendingDisb = 0;
  let pendingInterest = priorLiq ? priorLiq.carry_over_interest_debt_cents : 0;
  let totalDisbursedCycle = 0;
  let totalPrincipalPaidCycle = 0;
  let totalInterestAccruedCycle = 0;
  let totalInterestPaidCycle = 0;
  let lastMonthKey: string | null = null;

  type LedgerEv =
    | { type: 'disbursement'; month: number; seq: number; amount: number }
    | { type: 'accrual'; month: number; seq: number; interest: number }
    | { type: 'payment'; month: number; seq: number; amount: number }
    | { type: 'withdrawal'; month: number; seq: number; intDed: number; prinDed: number };

  const events: LedgerEv[] = [];

  for (const r of raw.loan_requests) {
    if (r.member_id === memberId && r.cycle_year === cycleYear && r.status === 'desembolsado') {
      events.push({ type: 'disbursement', month: r.month, seq: r.id, amount: r.approved_cents });
    }
  }
  for (const a of raw.interest_accruals) {
    if (a.member_id === memberId && a.cycle_year === cycleYear) {
      events.push({ type: 'accrual', month: a.month, seq: a.id, interest: a.accrued_cents });
    }
  }
  for (const p of raw.loan_payments) {
    if (p.member_id === memberId && p.cycle_year === cycleYear) {
      events.push({ type: 'payment', month: p.month, seq: p.id, amount: p.amount_cents });
    }
  }
  for (const w of raw.early_withdrawals) {
    if (w.member_id === memberId && w.cycle_year === cycleYear) {
      events.push({
        type: 'withdrawal',
        month: w.month,
        seq: w.id,
        intDed: w.pending_interest_deducted_cents,
        prinDed: w.pending_principal_deducted_cents,
      });
    }
  }

  const orderMap: Record<LedgerEv['type'], number> = {
    accrual: 1,
    disbursement: 2,
    payment: 3,
    withdrawal: 4,
  };
  events.sort((a, b) => {
    if (a.month !== b.month) return a.month - b.month;
    if (orderMap[a.type] !== orderMap[b.type]) return orderMap[a.type] - orderMap[b.type];
    return a.seq - b.seq;
  });

  const paymentUpdates: { id: number; toInt: number; toPrin: number; remPrin: number; remInt: number }[] = [];

  for (const ev of events) {
    if (ev.type === 'accrual') {
      pendingInterest += ev.interest;
      totalInterestAccruedCycle += ev.interest;
      if (pendingDisb > 0) {
        bearingPrincipal += pendingDisb;
        pendingDisb = 0;
      }
      lastMonthKey = `${cycleYear}-${String(ev.month).padStart(2, '0')}`;
    } else if (ev.type === 'disbursement') {
      pendingDisb += ev.amount;
      totalDisbursedCycle += ev.amount;
    } else if (ev.type === 'payment') {
      const toInt = Math.min(pendingInterest, ev.amount);
      pendingInterest -= toInt;
      const remAfterInt = ev.amount - toInt;
      const toBear = Math.min(bearingPrincipal, remAfterInt);
      bearingPrincipal -= toBear;
      const remAfterBear = remAfterInt - toBear;
      const toPend = Math.min(pendingDisb, remAfterBear);
      pendingDisb -= toPend;
      const totalToPrin = toBear + toPend;

      totalInterestPaidCycle += toInt;
      totalPrincipalPaidCycle += totalToPrin;

      paymentUpdates.push({
        id: ev.seq,
        toInt,
        toPrin: totalToPrin,
        remPrin: bearingPrincipal + pendingDisb,
        remInt: pendingInterest,
      });
    } else if (ev.type === 'withdrawal') {
      pendingInterest = Math.max(0, pendingInterest - ev.intDed);
      let pRem = ev.prinDed;
      const dBear = Math.min(bearingPrincipal, pRem);
      bearingPrincipal -= dBear;
      pRem -= dBear;
      const dPend = Math.min(pendingDisb, pRem);
      pendingDisb -= dPend;
    }
  }

  for (const upd of paymentUpdates) {
    const payRow = raw.loan_payments.find((p) => p.id === upd.id);
    if (payRow) {
      payRow.applied_to_interest_cents = upd.toInt;
      payRow.applied_to_principal_cents = upd.toPrin;
      payRow.remaining_principal_cents = upd.remPrin;
      payRow.remaining_interest_cents = upd.remInt;
    }
  }

  const principalBalance = bearingPrincipal + pendingDisb;
  const frozen =
    member && (member.status === 'retirado_con_deuda' || member.status === 'retirado_sin_deuda')
      ? 1
      : 0;
  const frozenDate = frozen ? member?.withdrawal_date || null : null;

  return {
    member_id: memberId,
    principal_balance_cents: principalBalance,
    interest_bearing_principal_cents: bearingPrincipal,
    pending_disbursement_principal_cents: pendingDisb,
    pending_interest_cents: pendingInterest,
    total_disbursed_cycle_cents: totalDisbursedCycle,
    total_principal_paid_cycle_cents: totalPrincipalPaidCycle,
    total_interest_accrued_cycle_cents: totalInterestAccruedCycle,
    total_interest_paid_cycle_cents: totalInterestPaidCycle,
    frozen_on_withdrawal: frozen,
    frozen_date: frozenDate,
    last_interest_month_key: lastMonthKey,
    updated_at: now,
  };
}

export function computePrincipalAtStartOfMonth(
  memberId: number,
  raw: UnicaRawCollections,
  cycleYear: number,
  targetMonth: number
): { totalPrincipalCents: number; pendingDisbursementCents: number; frozen: boolean } {
  const member = raw.members.find((m) => m.id === memberId);
  const frozen =
    !!member && (member.status === 'retirado_con_deuda' || member.status === 'retirado_sin_deuda');
  if (frozen) {
    return { totalPrincipalCents: 0, pendingDisbursementCents: 0, frozen: true };
  }

  const priorLiq = raw.liquidations
    .filter((l) => l.member_id === memberId && l.cycle_year < cycleYear)
    .sort((a, b) => b.cycle_year - a.cycle_year)[0];

  let bearingPrincipal = priorLiq ? priorLiq.carry_over_principal_debt_cents : 0;
  let pendingDisb = 0;
  let pendingInterest = priorLiq ? priorLiq.carry_over_interest_debt_cents : 0;

  type LedgerEv =
    | { type: 'disbursement'; month: number; seq: number; amount: number }
    | { type: 'accrual'; month: number; seq: number; interest: number }
    | { type: 'payment'; month: number; seq: number; amount: number }
    | { type: 'withdrawal'; month: number; seq: number; intDed: number; prinDed: number };

  const events: LedgerEv[] = [];
  for (const r of raw.loan_requests) {
    if (
      r.member_id === memberId &&
      r.cycle_year === cycleYear &&
      r.status === 'desembolsado' &&
      r.month < targetMonth
    ) {
      events.push({ type: 'disbursement', month: r.month, seq: r.id, amount: r.approved_cents });
    }
  }
  for (const a of raw.interest_accruals) {
    if (a.member_id === memberId && a.cycle_year === cycleYear && a.month < targetMonth) {
      events.push({ type: 'accrual', month: a.month, seq: a.id, interest: a.accrued_cents });
    }
  }
  for (const p of raw.loan_payments) {
    if (p.member_id === memberId && p.cycle_year === cycleYear && p.month < targetMonth) {
      events.push({ type: 'payment', month: p.month, seq: p.id, amount: p.amount_cents });
    }
  }
  for (const w of raw.early_withdrawals) {
    if (w.member_id === memberId && w.cycle_year === cycleYear && w.month < targetMonth) {
      events.push({
        type: 'withdrawal',
        month: w.month,
        seq: w.id,
        intDed: w.pending_interest_deducted_cents,
        prinDed: w.pending_principal_deducted_cents,
      });
    }
  }

  const orderMap: Record<LedgerEv['type'], number> = {
    accrual: 1,
    disbursement: 2,
    payment: 3,
    withdrawal: 4,
  };
  events.sort((a, b) => {
    if (a.month !== b.month) return a.month - b.month;
    if (orderMap[a.type] !== orderMap[b.type]) return orderMap[a.type] - orderMap[b.type];
    return a.seq - b.seq;
  });

  for (const ev of events) {
    if (ev.type === 'accrual') {
      pendingInterest += ev.interest;
      if (pendingDisb > 0) {
        bearingPrincipal += pendingDisb;
        pendingDisb = 0;
      }
    } else if (ev.type === 'disbursement') {
      pendingDisb += ev.amount;
    } else if (ev.type === 'payment') {
      const toInt = Math.min(pendingInterest, ev.amount);
      pendingInterest -= toInt;
      const remAfterInt = ev.amount - toInt;
      const toBear = Math.min(bearingPrincipal, remAfterInt);
      bearingPrincipal -= toBear;
      const remAfterBear = remAfterInt - toBear;
      const toPend = Math.min(pendingDisb, remAfterBear);
      pendingDisb -= toPend;
    } else if (ev.type === 'withdrawal') {
      pendingInterest = Math.max(0, pendingInterest - ev.intDed);
      let pRem = ev.prinDed;
      const dBear = Math.min(bearingPrincipal, pRem);
      bearingPrincipal -= dBear;
      pRem -= dBear;
      const dPend = Math.min(pendingDisb, pRem);
      pendingDisb -= dPend;
    }
  }

  return {
    totalPrincipalCents: Math.max(0, bearingPrincipal + pendingDisb),
    pendingDisbursementCents: Math.max(0, pendingDisb),
    frozen: false,
  };
}

export function computeFullAppState(raw: UnicaRawCollections, targetCycleYear?: number): FullAppState {
  const organization = raw.organization;
  const cycleYear = targetCycleYear || organization.current_cycle_year;
  const all_cycles = [...raw.cycles].sort((a, b) => b.year - a.year);
  let cycle = all_cycles.find((c) => c.year === cycleYear);
  if (!cycle) {
    cycle = {
      id: 1,
      year: cycleYear,
      opening_cash_cents: 0,
      status: 'abierto',
      carry_over_from_cycle_id: null,
      president_approved: 0,
      treasurer_approved: 0,
      secretary_approved: 0,
      offline_agreement_note: null,
      closed_at: null,
      net_profit_cents: 0,
      gift_reserve_cents: 0,
      admin_reserve_cents: 0,
      distributable_profit_cents: 0,
    };
  }

  const board_users = [...raw.board_users].sort((a, b) => a.id - b.id);
  const members = [...raw.members].sort(
    (a, b) => a.code.localeCompare(b.code, 'es', { numeric: true }) || a.id - b.id
  );
  const priorYear = cycleYear - 1;
  const closedCycleYears = new Set(raw.cycles.filter((c) => c.status === 'cerrado').map((c) => c.year));
  const share_purchases = raw.share_purchases
    .filter((s) => s.cycle_year === cycleYear)
    .sort((a, b) => a.month - b.month || a.id - b.id);
  const prior_year_share_purchases = !closedCycleYears.has(priorYear)
    ? raw.share_purchases
        .filter((s) => s.cycle_year === priorYear)
        .sort((a, b) => a.member_id - b.member_id || a.id - b.id)
    : [];
  const loan_accounts = [...raw.loan_accounts].sort((a, b) => a.member_id - b.member_id);
  const loan_requests = raw.loan_requests
    .filter((r) => r.cycle_year === cycleYear)
    .sort((a, b) => b.id - a.id);
  const loan_payments = raw.loan_payments
    .filter((p) => p.cycle_year === cycleYear)
    .sort((a, b) => b.id - a.id);
  const interest_accruals = raw.interest_accruals
    .filter((a) => a.cycle_year === cycleYear)
    .sort((a, b) => a.month - b.month || a.id - b.id);
  const meetings = raw.meetings
    .filter((m) => m.cycle_year === cycleYear)
    .sort((a, b) => a.month - b.month);
  const treasurer_counts = raw.treasurer_counts
    .filter((t) => t.cycle_year === cycleYear)
    .sort((a, b) => a.month - b.month);
  const attendance = raw.attendance
    .filter((a) => a.cycle_year === cycleYear)
    .sort((a, b) => a.month - b.month || a.member_id - b.member_id);
  const dietas = raw.dietas
    .filter((d) => d.cycle_year === cycleYear)
    .sort((a, b) => a.month - b.month || a.id - b.id);
  const expenses = raw.expenses
    .filter((e) => e.cycle_year === cycleYear)
    .sort((a, b) => a.month - b.month || a.id - b.id);
  const agreements = raw.agreements
    .filter((ag) => ag.cycle_year === cycleYear)
    .sort((a, b) => a.month - b.month || a.id - b.id);
  const liquidations = raw.liquidations
    .filter((l) => l.cycle_year === cycleYear)
    .sort((a, b) => a.member_id - b.member_id);
  const withdrawals = raw.early_withdrawals
    .filter((w) => w.cycle_year === cycleYear)
    .sort((a, b) => a.month - b.month || a.id - b.id);
  const audit_corrections = [...raw.audit_corrections]
    .sort((a, b) => b.id - a.id)
    .slice(0, 100);

  // Build monthly cash ledger
  const monthly_cash_ledger: MonthlyCashSummary[] = [];
  let runningCash = cycle.opening_cash_cents;

  for (let m = 1; m <= 12; m++) {
    const sharesIn = share_purchases.filter((s) => s.month === m).reduce((acc, s) => acc + s.total_cents, 0);
    const monthPayments = loan_payments.filter((p) => p.month === m);
    const principalIn = monthPayments.reduce((acc, p) => acc + p.applied_to_principal_cents, 0);
    const interestIn = monthPayments.reduce((acc, p) => acc + p.applied_to_interest_cents, 0);
    const finesIn = attendance
      .filter((a) => a.fine_paid === 1 && getMonthFromDateString(a.fine_paid_date, a.month) === m)
      .reduce((acc, a) => acc + a.fine_cents, 0);

    const totalIn = sharesIn + principalIn + interestIn + finesIn;

    const disbOut = loan_requests
      .filter((r) => r.status === 'desembolsado' && r.month === m)
      .reduce((acc, r) => acc + r.approved_cents, 0);
    const dietasOut = dietas.filter((d) => d.month === m).reduce((acc, d) => acc + d.amount_cents, 0);
    const expOut = expenses
      .filter((e) => e.status === 'aprobado' && e.month === m)
      .reduce((acc, e) => acc + e.amount_cents, 0);
    const liqOut = liquidations
      .filter((l) => l.status === 'pagada' && getMonthFromDateString(l.payment_date, 12) === m)
      .reduce((acc, l) => acc + l.net_payout_cents, 0);
    const wOut = withdrawals.filter((w) => w.month === m).reduce((acc, w) => acc + w.net_payout_cents, 0);

    const totalOut = disbOut + dietasOut + expOut + liqOut + wOut;
    const closingCash = runningCash + totalIn - totalOut;

    const tCount = treasurer_counts.find((tc) => tc.month === m);
    let reconciliationDiff: number | null = null;
    let isReconciled = false;
    if (tCount) {
      const tNet =
        tCount.shares_in_cents +
        tCount.principal_in_cents +
        tCount.interest_in_cents +
        tCount.fines_in_cents -
        (tCount.disbursements_out_cents + tCount.expenses_dietas_out_cents);
      const secNet = totalIn - (disbOut + dietasOut + expOut);
      reconciliationDiff = tNet - secNet;
      isReconciled = reconciliationDiff === 0;
    }

    monthly_cash_ledger.push({
      month: m,
      month_name: MONTH_NAMES[m - 1],
      opening_cash_cents: runningCash,
      shares_in_cents: sharesIn,
      principal_in_cents: principalIn,
      interest_in_cents: interestIn,
      fines_in_cents: finesIn,
      total_in_cents: totalIn,
      disbursements_out_cents: disbOut,
      dietas_out_cents: dietasOut,
      expenses_out_cents: expOut,
      liquidations_out_cents: liqOut,
      withdrawals_out_cents: wOut,
      total_out_cents: totalOut,
      closing_cash_cents: closingCash,
      reconciliation_diff_cents: reconciliationDiff,
      is_reconciled: isReconciled,
    });

    runningCash = closingCash;
  }

  const member_summaries: MemberFinancialSummary[] = members.map((member) => {
    const memberPriorShares = prior_year_share_purchases.filter((s) => s.member_id === member.id);
    const prior_year_shares =
      Math.round(memberPriorShares.reduce((acc, s) => acc + s.quantity, 0) * 10000) / 10000;
    const prior_year_share_capital_cents = memberPriorShares.reduce((acc, s) => acc + s.total_cents, 0);

    const memberCycleShares = share_purchases.filter((s) => s.member_id === member.id);
    const monthly_shares: Record<number, number> = {};
    for (let m = 1; m <= 12; m++) monthly_shares[m] = 0;

    const cycleWithdrawal = withdrawals.find((w) => w.member_id === member.id);
    const isRetiredMember = member.status !== 'activo' && member.status !== 'retiro_solicitado';
    let sharesCutoffMonth = 13; // 13 = active all 12 months
    if (cycleWithdrawal) {
      sharesCutoffMonth = Math.min(12, Math.max(1, cycleWithdrawal.month));
    } else if (isRetiredMember) {
      const wYear = getYearFromDateString(member.withdrawal_date);
      if (wYear !== null && wYear === cycleYear) {
        sharesCutoffMonth = getMonthFromDateString(member.withdrawal_date, 1);
      } else if (wYear !== null && wYear > cycleYear) {
        sharesCutoffMonth = 13;
      } else {
        sharesCutoffMonth = 1;
      }
    }

    const priorWeight = Math.max(0, sharesCutoffMonth - 1);
    let cycle_shares = 0;
    let shares_months_score = Math.round(prior_year_shares * priorWeight * 10000) / 10000;
    let first_month_in_cycle: number | null = null;

    for (const sp of memberCycleShares) {
      monthly_shares[sp.month] = Math.round(((monthly_shares[sp.month] || 0) + sp.quantity) * 10000) / 10000;
      cycle_shares = Math.round((cycle_shares + sp.quantity) * 10000) / 10000;
      const weight = Math.max(0, sharesCutoffMonth - sp.month);
      shares_months_score = Math.round((shares_months_score + sp.quantity * weight) * 10000) / 10000;
      if (sp.quantity > 0 && (first_month_in_cycle === null || sp.month < first_month_in_cycle)) {
        first_month_in_cycle = sp.month;
      }
    }

    const total_shares = Math.round((prior_year_shares + cycle_shares) * 10000) / 10000;
    const cycleShareCapitalCents = memberCycleShares.reduce((acc, s) => acc + s.total_cents, 0);
    const totalShareCapitalCents = prior_year_share_capital_cents + cycleShareCapitalCents;

    const joinDateObj = new Date(member.join_date);
    const joinYear = joinDateObj.getUTCFullYear();
    const joinMonth = joinDateObj.getUTCMonth() + 1;
    let meets_min_compliance = true;
    const closedMonths = meetings.filter((mt) => mt.status === 'cerrada').map((mt) => mt.month);

    for (const m of closedMonths) {
      if (member.status !== 'activo' && member.withdrawal_date) {
        const wMonth = getMonthFromDateString(member.withdrawal_date, 13);
        if (m >= wMonth) continue;
      }
      if (joinYear === cycleYear && m < joinMonth) continue;
      const minRequired =
        joinYear === cycleYear && m === joinMonth
          ? organization.initial_min_shares
          : organization.monthly_min_shares;
      if ((monthly_shares[m] || 0) < minRequired) {
        meets_min_compliance = false;
      }
    }

    const priorLiq = raw.liquidations
      .filter((l) => l.member_id === member.id && l.cycle_year < cycleYear)
      .sort((a, b) => b.cycle_year - a.cycle_year)[0];
    const opening_principal_debt_cents = priorLiq ? priorLiq.carry_over_principal_debt_cents : 0;
    const opening_interest_debt_cents = priorLiq ? priorLiq.carry_over_interest_debt_cents : 0;
    const opening_installments = priorLiq ? parseOpeningInstallments(priorLiq.operation_number) : 1;
    const {
      opening_schedule,
      loan_schedules,
      opening_remaining_principal_cents,
      opening_merged_loans,
      opening_total_consolidated_cents,
    } = buildDynamicMemberSchedules({
      openingPrincipalCents: opening_principal_debt_cents,
      openingInterestCents: opening_interest_debt_cents,
      openingInstallments: opening_installments,
      disbursedLoans: loan_requests.filter(
        (r) => r.member_id === member.id && r.status === 'desembolsado'
      ),
      memberPayments: loan_payments.filter((p) => p.member_id === member.id),
      memberWithdrawals: withdrawals.filter((w) => w.member_id === member.id),
      cycleYear,
      monthlyRate: organization.monthly_interest_rate,
    });
    const january_interest_accrued = interest_accruals.some(
      (a) => a.member_id === member.id && a.month === 1
    );

    const loanAcct = loan_accounts.find((la) => la.member_id === member.id);
    const principal_balance_cents = loanAcct ? loanAcct.principal_balance_cents : 0;
    const interest_bearing_principal_cents = loanAcct ? loanAcct.interest_bearing_principal_cents : 0;
    const pending_disbursement_principal_cents = loanAcct ? loanAcct.pending_disbursement_principal_cents : 0;
    const pending_interest_cents = loanAcct ? loanAcct.pending_interest_cents : 0;

    const memberAttendance = attendance.filter((a) => a.member_id === member.id);
    const pending_fines_cents = memberAttendance
      .filter((a) => a.fine_cents > 0 && a.fine_paid === 0)
      .reduce((acc, a) => acc + a.fine_cents, 0);
    const paid_fines_cents = memberAttendance
      .filter((a) => a.fine_paid === 1)
      .reduce((acc, a) => acc + a.fine_cents, 0);

    return {
      member,
      prior_year_shares,
      prior_year_share_capital_cents,
      cycle_shares,
      total_shares,
      share_capital_cents: totalShareCapitalCents,
      shares_months_score,
      monthly_shares,
      first_month_in_cycle,
      meets_min_compliance,
      principal_balance_cents,
      interest_bearing_principal_cents,
      pending_disbursement_principal_cents,
      pending_interest_cents,
      opening_principal_debt_cents,
      opening_remaining_principal_cents,
      opening_interest_debt_cents,
      opening_installments,
      opening_merged_loans,
      opening_total_consolidated_cents,
      opening_schedule,
      loan_schedules,
      january_interest_accrued,
      total_debt_cents: principal_balance_cents + pending_interest_cents,
      pending_fines_cents,
      paid_fines_cents,
      indicative_min_loan_cents: totalShareCapitalCents * 2,
      indicative_max_loan_cents: totalShareCapitalCents * 3,
      frozen_on_withdrawal: loanAcct ? loanAcct.frozen_on_withdrawal === 1 : false,
    };
  });

  const activeMembersList = member_summaries.filter((ms) => ms.member.status === 'activo');
  const total_shares_count =
    Math.round(
      member_summaries
        .filter((ms) => ms.member.status === 'activo' || ms.member.status === 'retiro_solicitado')
        .reduce((acc, ms) => acc + ms.total_shares, 0) * 10000
    ) / 10000;
  const total_share_capital_cents = member_summaries
    .filter((ms) => ms.member.status === 'activo' || ms.member.status === 'retiro_solicitado')
    .reduce((acc, ms) => acc + ms.share_capital_cents, 0);

  const available_cash_cents = monthly_cash_ledger[11]?.closing_cash_cents ?? cycle.opening_cash_cents;
  const total_loaned_cycle_cents = loan_requests
    .filter((r) => r.status === 'desembolsado')
    .reduce((acc, r) => acc + r.approved_cents, 0);
  const pending_principal_recovery_cents = loan_accounts.reduce(
    (acc, la) => acc + la.principal_balance_cents,
    0
  );
  const interest_generated_cents = interest_accruals.reduce((acc, a) => acc + a.accrued_cents, 0);
  const interest_collected_cents =
    loan_payments.reduce((acc, p) => acc + p.applied_to_interest_cents, 0) +
    withdrawals.reduce((acc, w) => acc + w.pending_interest_deducted_cents, 0);
  const interest_pending_cents = loan_accounts.reduce((acc, la) => acc + la.pending_interest_cents, 0);
  const fines_collected_cents = attendance
    .filter((a) => a.fine_paid === 1)
    .reduce((acc, a) => acc + a.fine_cents, 0);
  const fines_pending_cents = attendance
    .filter((a) => a.fine_cents > 0 && a.fine_paid === 0)
    .reduce((acc, a) => acc + a.fine_cents, 0);
  const period_dietas_cents = dietas.reduce((acc, d) => acc + d.amount_cents, 0);
  const period_expenses_cents = expenses
    .filter((e) => e.status === 'aprobado')
    .reduce((acc, e) => acc + e.amount_cents, 0);

  const rawNetProfit =
    interest_collected_cents + fines_collected_cents - (period_dietas_cents + period_expenses_cents);
  const net_profit_cents = rawNetProfit;
  const gift_reserve_cents = rawNetProfit > 0 ? Math.round(rawNetProfit * 0.1) : 0;
  const admin_reserve_cents = rawNetProfit > 0 ? Math.round(rawNetProfit * 0.1) : 0;
  const distributable_profit_cents =
    rawNetProfit > 0 ? rawNetProfit - gift_reserve_cents - admin_reserve_cents : 0;

  const pendingLiqsAll = raw.liquidations.filter(
    (l) => l.status === 'calculada' || l.status === 'aprobada' || l.status === 'pendiente'
  );
  const pending_liquidations_count = pendingLiqsAll.length;
  const pending_liquidations_cents = pendingLiqsAll.reduce((acc, l) => acc + l.net_payout_cents, 0);
  const prior_cycle_pending_liquidations_count = pendingLiqsAll.filter(
    (l) => l.cycle_year < cycleYear
  ).length;

  const kpis: DashboardKPIs = {
    cycle_year: cycleYear,
    active_members: activeMembersList.length,
    total_members: members.length,
    total_shares_count,
    total_share_capital_cents,
    available_cash_cents,
    opening_cash_cents: cycle.opening_cash_cents,
    total_loaned_cycle_cents,
    pending_principal_recovery_cents,
    interest_generated_cents,
    interest_collected_cents,
    interest_pending_cents,
    fines_collected_cents,
    fines_pending_cents,
    period_expenses_cents: period_expenses_cents + period_dietas_cents,
    period_dietas_cents,
    net_profit_cents,
    gift_reserve_cents,
    admin_reserve_cents,
    distributable_profit_cents,
    pending_liquidations_count,
    pending_liquidations_cents,
    prior_cycle_pending_liquidations_count,
    meetings_held_count: meetings.length,
    closed_meetings_count: meetings.filter((m) => m.status === 'cerrada').length,
  };

  return {
    organization,
    cycle,
    all_cycles,
    board_users,
    members,
    member_summaries,
    share_purchases,
    prior_year_share_purchases,
    loan_accounts,
    loan_requests,
    loan_payments,
    interest_accruals,
    meetings,
    treasurer_counts,
    attendance,
    dietas,
    expenses,
    agreements,
    liquidations,
    audit_corrections,
    monthly_cash_ledger,
    kpis,
  };
}

export const CHRISTMAS_BONUS_CENTS = 10000;

export function getLiquidationChristmasBonusCents(liq: {
  share_capital_cents: number;
  profit_share_cents: number;
  pending_interest_deducted_cents: number;
  pending_principal_deducted_cents: number;
  net_payout_cents: number;
}): number {
  return Math.max(
    0,
    liq.pending_interest_deducted_cents +
      liq.pending_principal_deducted_cents +
      liq.net_payout_cents -
      (liq.share_capital_cents + liq.profit_share_cents)
  );
}

export interface AnnualCloseScenarioRow {
  member_id: number;
  member_code: string;
  member_name: string;
  member_last_names: string;
  is_retired: boolean;
  withdrawal_date: string | null;
  total_shares: number;
  share_capital_cents: number;
  shares_months_score: number;
  participation_pct: number;
  profit_share_cents: number;
  christmas_bonus_cents: number;
  pending_interest_deducted_cents: number;
  pending_principal_deducted_cents: number;
  net_payout_cents: number;
  carry_over_principal_debt_cents: number;
  carry_over_interest_debt_cents: number;
}

export interface AnnualCloseScenarioResult {
  include_retired_profit: boolean;
  total_shares_months: number;
  net_profit_cents: number;
  gift_reserve_cents: number;
  admin_reserve_cents: number;
  distributable_profit_cents: number;
  rows: AnnualCloseScenarioRow[];
}

export function computeAnnualCloseScenario(
  state: FullAppState,
  includeRetiredProfit: boolean,
  withdrawnMemberIds?: Set<number>
): AnnualCloseScenarioResult {
  const netProfit = state.kpis.net_profit_cents;
  const giftReserve = netProfit > 0 ? Math.round(netProfit * 0.1) : 0;
  const adminReserve = netProfit > 0 ? Math.round(netProfit * 0.1) : 0;
  const distributableProfit = netProfit > 0 ? netProfit - giftReserve - adminReserve : 0;

  const isMemberRetired = (ms: MemberFinancialSummary) =>
    (withdrawnMemberIds?.has(ms.member.id) ?? false) ||
    (ms.member.status !== 'activo' && ms.member.status !== 'retiro_solicitado');

  const eligibleMembers = state.member_summaries.filter((ms) => {
    const retired = isMemberRetired(ms);
    if (!retired) return true;
    return includeRetiredProfit && ms.shares_months_score > 0;
  });

  const totalSharesMonths = eligibleMembers.reduce((acc, ms) => acc + ms.shares_months_score, 0);
  const profitMap = allocateCentsProportional(
    distributableProfit,
    eligibleMembers.map((ms) => ({ id: ms.member.id, weight: ms.shares_months_score }))
  );

  const rows: AnnualCloseScenarioRow[] = eligibleMembers.map((ms) => {
    const retired = isMemberRetired(ms);
    const liquidationTotalShares = retired ? 0 : ms.total_shares;
    const liquidationShareCapitalCents = retired ? 0 : ms.share_capital_cents;
    const christmasBonusCents = retired ? 0 : CHRISTMAS_BONUS_CENTS;

    const profitShare = profitMap.get(ms.member.id) || 0;
    const pct = totalSharesMonths > 0 ? (ms.shares_months_score / totalSharesMonths) * 100 : 0;

    let favor = liquidationShareCapitalCents + profitShare + christmasBonusCents;
    const intDeducted = Math.min(favor, ms.pending_interest_cents);
    favor -= intDeducted;
    const prinDeducted = Math.min(favor, ms.principal_balance_cents);
    favor -= prinDeducted;
    const netPayout = favor;
    const carryOverInt = ms.pending_interest_cents - intDeducted;
    const carryOverPrin = ms.principal_balance_cents - prinDeducted;

    return {
      member_id: ms.member.id,
      member_code: ms.member.code,
      member_name: `${ms.member.last_names}, ${ms.member.first_names}`,
      member_last_names: ms.member.last_names,
      is_retired: retired,
      withdrawal_date: ms.member.withdrawal_date,
      total_shares: liquidationTotalShares,
      share_capital_cents: liquidationShareCapitalCents,
      shares_months_score: ms.shares_months_score,
      participation_pct: Number(pct.toFixed(4)),
      profit_share_cents: profitShare,
      christmas_bonus_cents: christmasBonusCents,
      pending_interest_deducted_cents: intDeducted,
      pending_principal_deducted_cents: prinDeducted,
      net_payout_cents: netPayout,
      carry_over_principal_debt_cents: carryOverPrin,
      carry_over_interest_debt_cents: carryOverInt,
    };
  });

  return {
    include_retired_profit: includeRetiredProfit,
    total_shares_months: totalSharesMonths,
    net_profit_cents: netProfit,
    gift_reserve_cents: giftReserve,
    admin_reserve_cents: adminReserve,
    distributable_profit_cents: distributableProfit,
    rows,
  };
}

export const DEFAULT_MEMBER_PORTAL_VISIBILITY: MemberPortalVisibility = {
  show_kpi_shares: true,
  show_kpi_share_capital: true,
  show_kpi_loan_debt: true,
  show_kpi_fines: true,
  show_kpi_final_debt: true,
  show_section_resumen: true,
  show_section_acciones: true,
  show_section_prestamos: true,
  show_section_pagos: true,
  show_section_asistencia: true,
};

export function normalizeMemberPortalVisibility(
  raw?: Partial<MemberPortalVisibility> | null
): MemberPortalVisibility {
  const b = (v: unknown) => Boolean(v ?? true);
  return {
    show_kpi_shares: b(raw?.show_kpi_shares),
    show_kpi_share_capital: b(raw?.show_kpi_share_capital),
    show_kpi_loan_debt: b(raw?.show_kpi_loan_debt),
    show_kpi_fines: b(raw?.show_kpi_fines),
    show_kpi_final_debt: b(raw?.show_kpi_final_debt),
    show_section_resumen: b(raw?.show_section_resumen),
    show_section_acciones: b(raw?.show_section_acciones),
    show_section_prestamos: b(raw?.show_section_prestamos),
    show_section_pagos: b(raw?.show_section_pagos),
    show_section_asistencia: b(raw?.show_section_asistencia),
  };
}


