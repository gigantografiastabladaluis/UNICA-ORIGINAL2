import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Coins, DollarSign, History, Lock } from 'lucide-react';
import type { FullAppState, MemberFinancialSummary, PaymentMethod } from '../types';
import { formatDateES, formatPEN, MONTH_NAMES_ES, paymentMethodLabel } from '../lib/format';
import { checkPreviousMonthCashClosed } from '../lib/unicaEngine';
import { OpeningBalanceModal } from './OpeningBalanceModal';

interface AccionesPagosViewProps {
  state: FullAppState;
  initialPayMemberId?: number | null;
  onClearInitialPayMember?: () => void;
  onAction: (url: string, method: 'POST', body: Record<string, unknown>, offlineSummary?: string) => Promise<void>;
}

function syncDateToMonth(currentDate: string, cycleYear: number, targetMonth: number): string {
  const parts = currentDate.split('-');
  const rawDay = parts.length === 3 ? parseInt(parts[2], 10) : 15;
  const safeDay = Number.isFinite(rawDay) && rawDay >= 1 ? rawDay : 15;
  const maxDay = new Date(cycleYear, targetMonth, 0).getDate();
  const clampedDay = Math.min(safeDay, maxDay);
  return `${cycleYear}-${String(targetMonth).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

function computeProjectedMonthInterestCents(
  ms: MemberFinancialSummary | undefined,
  state: FullAppState,
  targetMonth: number
): number {
  if (!ms || ms.frozen_on_withdrawal || targetMonth < 2) return 0;
  const alreadyAccrued = state.interest_accruals.some(
    (a) =>
      a.member_id === ms.member.id &&
      a.cycle_year === state.cycle.year &&
      a.month === targetMonth
  );
  if (alreadyAccrued) return 0;

  const disbursedInOrAfterMonth = state.loan_requests
    .filter(
      (r) =>
        r.member_id === ms.member.id &&
        r.cycle_year === state.cycle.year &&
        r.status === 'desembolsado' &&
        r.month >= targetMonth
    )
    .reduce((acc, r) => acc + r.approved_cents, 0);

  const prinPaidInOrAfterMonth = state.loan_payments
    .filter(
      (p) =>
        p.member_id === ms.member.id &&
        p.cycle_year === state.cycle.year &&
        p.month >= targetMonth
    )
    .reduce((acc, p) => acc + p.applied_to_principal_cents, 0);

  const basePrincipal = Math.max(
    0,
    ms.principal_balance_cents - disbursedInOrAfterMonth + prinPaidInOrAfterMonth
  );
  if (basePrincipal <= 0) return 0;
  return Math.round(basePrincipal * state.organization.monthly_interest_rate);
}

function getScheduledPrincipalCentsForMonth(
  ms: MemberFinancialSummary,
  month: number,
  cycleYear: number
): { scheduledCents: number; hasScheduleForMonth: boolean; isAlreadyPaidMonth: boolean } {
  let scheduledCents = 0;
  let hasScheduleForMonth = false;
  let isAlreadyPaidMonth = false;

  const openingMatch = ms.opening_schedule.find(
    (q) => q.month === month && (q.due_cycle_year ?? cycleYear) === cycleYear
  );
  if (openingMatch) {
    if (openingMatch.status === 'pagada' || openingMatch.status === 'cubierta') {
      isAlreadyPaidMonth = true;
    } else {
      scheduledCents += openingMatch.principal_cents;
      hasScheduleForMonth = true;
    }
  }

  for (const ls of ms.loan_schedules) {
    const loanMatch = ls.installments.find(
      (q) => q.month === month && (q.due_cycle_year ?? cycleYear) === cycleYear
    );
    if (loanMatch) {
      if (loanMatch.status === 'pagada' || loanMatch.status === 'cubierta') {
        isAlreadyPaidMonth = true;
      } else {
        scheduledCents += loanMatch.principal_cents;
        hasScheduleForMonth = true;
      }
    }
  }

  return { scheduledCents, hasScheduleForMonth, isAlreadyPaidMonth };
}

function getFirstPendingCycleInstallment(
  ms: MemberFinancialSummary | undefined,
  cycleYear: number
): {
  month: number;
  monthLabel: string;
  principalCents: number;
  interestCents: number;
  totalDueCents: number;
  observation: string;
} | null {
  if (!ms) return null;
  let best: {
    month: number;
    monthLabel: string;
    principalCents: number;
    interestCents: number;
    totalDueCents: number;
    observation: string;
  } | null = null;

  const firstOpening = ms.opening_schedule.find(
    (q) => (q.due_cycle_year ?? cycleYear) === cycleYear && (q.status ?? 'pendiente') === 'pendiente'
  );
  if (firstOpening) {
    best = {
      month: firstOpening.month,
      monthLabel: firstOpening.month_label,
      principalCents: firstOpening.principal_cents,
      interestCents: firstOpening.interest_cents + firstOpening.prior_interest_cents,
      totalDueCents: firstOpening.total_due_cents,
      observation: `Cuota ${firstOpening.installment_number}/${ms.opening_installments} saldo año anterior — ${firstOpening.month_label}`,
    };
  }

  for (const ls of ms.loan_schedules) {
    const firstLoan = ls.installments.find(
      (q) => (q.due_cycle_year ?? cycleYear) === cycleYear && (q.status ?? 'pendiente') === 'pendiente'
    );
    if (firstLoan && (!best || firstLoan.month < best.month)) {
      best = {
        month: firstLoan.month,
        monthLabel: firstLoan.month_label,
        principalCents: firstLoan.principal_cents,
        interestCents: firstLoan.interest_cents,
        totalDueCents: firstLoan.total_due_cents,
        observation: `Cuota ${firstLoan.installment_number}/${ls.term_months} préstamo ${ls.digital_confirmation_code} — ${firstLoan.month_label}`,
      };
    }
  }

  return best;
}

function getFirstCycleLoanInstallment(
  ms: MemberFinancialSummary | undefined,
  cycleYear: number
): {
  loanCode: string;
  termMonths: number;
  disbursementMonth: number;
  installment: MemberFinancialSummary['loan_schedules'][number]['installments'][number];
} | null {
  if (!ms || ms.loan_schedules.length === 0) return null;
  let best: {
    loanCode: string;
    termMonths: number;
    disbursementMonth: number;
    installment: MemberFinancialSummary['loan_schedules'][number]['installments'][number];
  } | null = null;

  for (const ls of ms.loan_schedules) {
    const firstInCycle = ls.installments.find(
      (q) =>
        (q.due_cycle_year ?? cycleYear) === cycleYear &&
        (q.status ?? 'pendiente') === 'pendiente'
    );
    if (firstInCycle && (!best || firstInCycle.month < best.installment.month)) {
      best = {
        loanCode: ls.digital_confirmation_code,
        termMonths: ls.term_months,
        disbursementMonth: ls.disbursement_month,
        installment: firstInCycle,
      };
    }
  }
  return best;
}

function computeDefaultPayBreakdown(
  ms: MemberFinancialSummary | undefined,
  month: number,
  cycleYear: number,
  projectedMonthInterestCents = 0
): { capital_soles: string; interest_soles: string; amount_soles: string } {
  if (!ms) {
    return { capital_soles: '0.00', interest_soles: '0.00', amount_soles: '0.00' };
  }
  const intCents = ms.pending_interest_cents + projectedMonthInterestCents;
  const totalDebtWithProjected = ms.principal_balance_cents + intCents;
  if (totalDebtWithProjected <= 0) {
    return { capital_soles: '0.00', interest_soles: '0.00', amount_soles: '0.00' };
  }

  const { scheduledCents, hasScheduleForMonth } = getScheduledPrincipalCentsForMonth(
    ms,
    month,
    cycleYear
  );
  if (hasScheduleForMonth) {
    const capPart = Math.min(ms.principal_balance_cents, scheduledCents);
    const totalCents = Math.min(totalDebtWithProjected, intCents + capPart);
    const appliedInt = Math.min(intCents, totalCents);
    const appliedCap = Math.max(0, totalCents - appliedInt);
    return {
      capital_soles: (appliedCap / 100).toFixed(2),
      interest_soles: (appliedInt / 100).toFixed(2),
      amount_soles: (totalCents / 100).toFixed(2),
    };
  }

  if (ms.opening_schedule.length > 0 && ms.loan_schedules.length === 0) {
    const nextPending = ms.opening_schedule.find((q) => (q.status ?? 'pendiente') === 'pendiente');
    if (nextPending) {
      const capPart = Math.min(ms.principal_balance_cents, nextPending.principal_cents);
      const totalCents = Math.min(totalDebtWithProjected, intCents + capPart);
      const appliedInt = Math.min(intCents, totalCents);
      const appliedCap = Math.max(0, totalCents - appliedInt);
      return {
        capital_soles: (appliedCap / 100).toFixed(2),
        interest_soles: (appliedInt / 100).toFixed(2),
        amount_soles: (totalCents / 100).toFixed(2),
      };
    }
  }

  const firstPending = getFirstPendingCycleInstallment(ms, cycleYear);
  if (intCents === 0 && firstPending && month < firstPending.month) {
    return { capital_soles: '0.00', interest_soles: '0.00', amount_soles: '0.00' };
  }

  return {
    capital_soles: (ms.principal_balance_cents / 100).toFixed(2),
    interest_soles: (intCents / 100).toFixed(2),
    amount_soles: (totalDebtWithProjected / 100).toFixed(2),
  };
}

function shouldDefaultIncludeLoanPay(
  ms: MemberFinancialSummary | undefined,
  state: FullAppState,
  targetMonth: number
): boolean {
  if (!ms || ms.total_debt_cents <= 0) return false;
  const { hasScheduleForMonth } = getScheduledPrincipalCentsForMonth(ms, targetMonth, state.cycle.year);
  if (hasScheduleForMonth) return true;
  const projected = computeProjectedMonthInterestCents(ms, state, targetMonth);
  const intCents = ms.pending_interest_cents + projected;
  if (intCents > 0) return true;
  const firstPending = getFirstPendingCycleInstallment(ms, state.cycle.year);
  if (firstPending && targetMonth < firstPending.month) {
    return false;
  }
  return true;
}

interface MemberMonthPaymentStatus {
  hasShareInMonth: boolean;
  hasLoanPaymentInMonth: boolean;
  needsLoanPayInMonth: boolean;
  isMonthCompleted: boolean;
}

function getMemberMonthPaymentStatus(
  ms: MemberFinancialSummary | undefined,
  state: FullAppState,
  targetMonth: number
): MemberMonthPaymentStatus {
  if (!ms) {
    return {
      hasShareInMonth: false,
      hasLoanPaymentInMonth: false,
      needsLoanPayInMonth: false,
      isMonthCompleted: false,
    };
  }
  const hasShareInMonth = state.share_purchases.some(
    (sp) =>
      sp.member_id === ms.member.id &&
      sp.cycle_year === state.cycle.year &&
      sp.month === targetMonth
  );
  const hasLoanPaymentInMonth = state.loan_payments.some(
    (p) =>
      p.member_id === ms.member.id &&
      p.cycle_year === state.cycle.year &&
      p.month === targetMonth
  );
  const needsLoanPayInMonth =
    !hasLoanPaymentInMonth && shouldDefaultIncludeLoanPay(ms, state, targetMonth);

  const isActive = ms.member.status === 'activo';
  const sharesSatisfied = !isActive || hasShareInMonth;
  const loanSatisfied = !needsLoanPayInMonth;
  const hasAnyMonthlyActivityOrObligation =
    isActive || hasLoanPaymentInMonth || ms.total_debt_cents > 0;

  const isMonthCompleted =
    hasAnyMonthlyActivityOrObligation
      ? sharesSatisfied && loanSatisfied
      : true;

  return {
    hasShareInMonth,
    hasLoanPaymentInMonth,
    needsLoanPayInMonth,
    isMonthCompleted,
  };
}

export const AccionesPagosView: React.FC<AccionesPagosViewProps> = ({
  state,
  initialPayMemberId,
  onClearInitialPayMember,
  onAction,
}) => {
  const activeMembers = useMemo(
    () => state.member_summaries.filter((ms) => ms.member.status === 'activo'),
    [state.member_summaries]
  );
  const debtors = useMemo(
    () => state.member_summaries.filter((ms) => ms.total_debt_cents > 0),
    [state.member_summaries]
  );

  const currentMonthDefault = Math.min(12, Math.max(1, state.meetings[state.meetings.length - 1]?.month || 1));

  const fallbackMember =
    debtors.find((ms) => !getMemberMonthPaymentStatus(ms, state, currentMonthDefault).isMonthCompleted) ||
    activeMembers.find(
      (ms) => !getMemberMonthPaymentStatus(ms, state, currentMonthDefault).isMonthCompleted
    ) ||
    debtors[0] ||
    activeMembers[0] ||
    state.member_summaries[0];

  const initialMember =
    (initialPayMemberId
      ? state.member_summaries.find((ms) => ms.member.id === initialPayMemberId)
      : undefined) || fallbackMember;

  const initialHasPrior =
    !!initialMember &&
    (initialMember.opening_principal_debt_cents > 0 || initialMember.opening_interest_debt_cents > 0);
  const initialHasJanPayment =
    !!initialMember &&
    state.loan_payments.some(
      (p) => p.member_id === initialMember.member.id && p.cycle_year === state.cycle.year && p.month === 1
    );
  const initialFirstPending = getFirstPendingCycleInstallment(initialMember, state.cycle.year);
  const initialMonth =
    initialHasPrior && !initialHasJanPayment
      ? 1
      : initialPayMemberId &&
          initialFirstPending &&
          currentMonthDefault < initialFirstPending.month
        ? initialFirstPending.month
        : currentMonthDefault;
  const initialMonthStatus = getMemberMonthPaymentStatus(initialMember, state, initialMonth);
  const initialProjectedInt = computeProjectedMonthInterestCents(initialMember, state, initialMonth);
  const initialBreakdown = computeDefaultPayBreakdown(
    initialMember,
    initialMonth,
    state.cycle.year,
    initialProjectedInt
  );

  // --- Unified Form State: Registro de Pagos y Compra de Acciones ---
  const [memberId, setMemberId] = useState<number>(initialMember?.member.id || 0);
  const [month, setMonth] = useState<number>(initialMonth);
  const [operationDate, setOperationDate] = useState<string>(() =>
    syncDateToMonth(new Date().toISOString().slice(0, 10), state.cycle.year, initialMonth)
  );
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('efectivo');
  const [operationNumber, setOperationNumber] = useState<string>('');
  const [observations, setObservations] = useState<string>('');

  // Block 1: Compra de Acciones
  const initialPrevCashClosed = checkPreviousMonthCashClosed(
    state.meetings,
    state.cycle.year,
    initialMonth
  ).allowed;
  const [includeShares, setIncludeShares] = useState<boolean>(
    initialPayMemberId
      ? false
      : initialMember?.member.status === 'activo' &&
          !initialMonthStatus.hasShareInMonth &&
          initialPrevCashClosed
  );
  const [shareQuantity, setShareQuantity] = useState<string>(String(state.organization.monthly_min_shares));

  // Block 2: Pago de Préstamo
  const [includeLoanPay, setIncludeLoanPay] = useState<boolean>(() =>
    !initialMonthStatus.hasLoanPaymentInMonth &&
    shouldDefaultIncludeLoanPay(initialMember, state, initialMonth)
  );
  const [capitalSoles, setCapitalSoles] = useState<string>(initialBreakdown.capital_soles);
  const [interestSoles, setInterestSoles] = useState<string>(initialBreakdown.interest_soles);
  const [amountSoles, setAmountSoles] = useState<string>(initialBreakdown.amount_soles);

  const [busy, setBusy] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);
  const [historyTab, setHistoryTab] = useState<'pagos' | 'acciones'>('pagos');

  const [openingModalOpen, setOpeningModalOpen] = useState(false);
  const [openingTargetMember, setOpeningTargetMember] = useState<MemberFinancialSummary | null>(null);
  const memberSelectRef = useRef<HTMLSelectElement | null>(null);

  const unitCents = state.organization.share_value_cents;
  const parsedShareQuantity = Math.max(0, Math.round(Number(shareQuantity || 0) * 10000) / 10000);

  // Handle shortcut navigation from PrestamosView ("Cobrar")
  useEffect(() => {
    if (!initialPayMemberId) return;
    const targetMs = state.member_summaries.find((ms) => ms.member.id === initialPayMemberId);
    if (!targetMs) return;
    const hasPrior =
      targetMs.opening_principal_debt_cents > 0 || targetMs.opening_interest_debt_cents > 0;
    const hasJanPay = state.loan_payments.some(
      (p) => p.member_id === targetMs.member.id && p.cycle_year === state.cycle.year && p.month === 1
    );
    const firstPendingInst = getFirstPendingCycleInstallment(targetMs, state.cycle.year);
    const targetMonth =
      hasPrior && !hasJanPay
        ? 1
        : firstPendingInst && currentMonthDefault < firstPendingInst.month
          ? firstPendingInst.month
          : currentMonthDefault;
    const targetProjected = computeProjectedMonthInterestCents(targetMs, state, targetMonth);
    const defaultBreakdown = computeDefaultPayBreakdown(
      targetMs,
      targetMonth,
      state.cycle.year,
      targetProjected
    );

    setMemberId(targetMs.member.id);
    setMonth(targetMonth);
    setOperationDate((prev) => syncDateToMonth(prev, state.cycle.year, targetMonth));
    setIncludeLoanPay(shouldDefaultIncludeLoanPay(targetMs, state, targetMonth));
    setIncludeShares(false);
    if (targetMs.total_debt_cents > 0) {
      setCapitalSoles(defaultBreakdown.capital_soles);
      setInterestSoles(defaultBreakdown.interest_soles);
      setAmountSoles(defaultBreakdown.amount_soles);
    }
    if (hasPrior && targetMonth === 1) {
      setObservations(
        targetMs.opening_installments > 1
          ? `Cuota 1/${targetMs.opening_installments} saldo año anterior — 1ª reunión Enero`
          : 'Cancelación saldo año anterior — 1ª reunión Enero'
      );
    } else if (firstPendingInst && targetMonth === firstPendingInst.month) {
      setObservations(firstPendingInst.observation);
    }
    onClearInitialPayMember?.();
  }, [initialPayMemberId, state, currentMonthDefault, onClearInitialPayMember]);

  // Fallback member if current selection disappears
  useEffect(() => {
    const fallbackId =
      debtors[0]?.member.id || activeMembers[0]?.member.id || state.member_summaries[0]?.member.id || 0;
    if (fallbackId > 0 && !state.member_summaries.some((ms) => ms.member.id === memberId)) {
      setMemberId(fallbackId);
    }
  }, [debtors, activeMembers, state.member_summaries, memberId]);

  const selectedMember = useMemo(
    () => state.member_summaries.find((ms) => ms.member.id === memberId),
    [state.member_summaries, memberId]
  );

  const memberStatusesForMonth = useMemo(() => {
    const map = new Map<number, MemberMonthPaymentStatus>();
    for (const ms of state.member_summaries) {
      map.set(ms.member.id, getMemberMonthPaymentStatus(ms, state, month));
    }
    return map;
  }, [state, month]);

  const selectedMonthStatus = useMemo(
    () =>
      memberStatusesForMonth.get(memberId) ||
      getMemberMonthPaymentStatus(selectedMember, state, month),
    [memberStatusesForMonth, memberId, selectedMember, state, month]
  );

  const nextPendingMember = useMemo(() => {
    const currentIdx = state.member_summaries.findIndex((ms) => ms.member.id === memberId);
    const orderedCandidates =
      currentIdx >= 0
        ? [
            ...state.member_summaries.slice(currentIdx + 1),
            ...state.member_summaries.slice(0, currentIdx),
          ]
        : state.member_summaries.filter((ms) => ms.member.id !== memberId);
    return (
      orderedCandidates.find(
        (ms) => !memberStatusesForMonth.get(ms.member.id)?.isMonthCompleted
      ) || null
    );
  }, [state.member_summaries, memberId, memberStatusesForMonth]);

  const monthCounts = useMemo(() => {
    let paid = 0;
    let pending = 0;
    for (const ms of state.member_summaries) {
      if (memberStatusesForMonth.get(ms.member.id)?.isMonthCompleted) {
        paid += 1;
      } else {
        pending += 1;
      }
    }
    return { paid, pending };
  }, [state.member_summaries, memberStatusesForMonth]);

  const prevMonthCashCheck = useMemo(
    () => checkPreviousMonthCashClosed(state.meetings, state.cycle.year, month),
    [state.meetings, state.cycle.year, month]
  );
  const isSharePurchaseBlockedByPrevClose = !prevMonthCashCheck.allowed;

  const isMemberActive = selectedMember?.member.status === 'activo';
  const hasDebt = (selectedMember?.total_debt_cents ?? 0) > 0;
  const canBuySharesThisMonth =
    isMemberActive && !selectedMonthStatus.hasShareInMonth && !isSharePurchaseBlockedByPrevClose;
  const canPayLoanThisMonth = hasDebt && !selectedMonthStatus.hasLoanPaymentInMonth;

  const projectedMonthInterestCents = useMemo(
    () => computeProjectedMonthInterestCents(selectedMember, state, month),
    [selectedMember, state, month]
  );

  const effectivePendingInterestCents =
    (selectedMember?.pending_interest_cents ?? 0) + projectedMonthInterestCents;
  const effectiveTotalDebtCents =
    (selectedMember?.principal_balance_cents ?? 0) + effectivePendingInterestCents;

  const scheduleMatchForMonth = useMemo(() => {
    if (!selectedMember) {
      return { scheduledCents: 0, hasScheduleForMonth: false, isAlreadyPaidMonth: false };
    }
    return getScheduledPrincipalCentsForMonth(selectedMember, month, state.cycle.year);
  }, [selectedMember, month, state.cycle.year]);

  const firstLoanInstallment = useMemo(
    () => getFirstCycleLoanInstallment(selectedMember, state.cycle.year),
    [selectedMember, state.cycle.year]
  );

  const firstPendingInstallment = useMemo(
    () => getFirstPendingCycleInstallment(selectedMember, state.cycle.year),
    [selectedMember, state.cycle.year]
  );

  const activeLoanSchedules = useMemo(() => {
    if (!selectedMember) return [];
    const active = selectedMember.loan_schedules.filter((ls) =>
      ls.installments.some((q) => (q.status ?? 'pendiente') === 'pendiente')
    );
    return active.length > 0 ? [active[active.length - 1]] : [];
  }, [selectedMember]);

  const hasActiveOpeningSchedule = useMemo(() => {
    if (!selectedMember || selectedMember.opening_schedule.length === 0) return false;
    if (activeLoanSchedules.length > 0) return false;
    return (
      selectedMember.opening_remaining_principal_cents > 0 ||
      selectedMember.opening_schedule.some((q) => (q.status ?? 'pendiente') === 'pendiente')
    );
  }, [selectedMember, activeLoanSchedules.length]);

  const suggestedMonthQuotaCents = useMemo(() => {
    if (!selectedMember || effectiveTotalDebtCents <= 0) return 0;
    if (scheduleMatchForMonth.hasScheduleForMonth) {
      const capPart = Math.min(
        selectedMember.principal_balance_cents,
        scheduleMatchForMonth.scheduledCents
      );
      return Math.min(effectiveTotalDebtCents, effectivePendingInterestCents + capPart);
    }
    if (selectedMember.opening_schedule.length > 0 && selectedMember.loan_schedules.length === 0) {
      const nextPending = selectedMember.opening_schedule.find(
        (q) => (q.status ?? 'pendiente') === 'pendiente'
      );
      if (nextPending) {
        const capPart = Math.min(selectedMember.principal_balance_cents, nextPending.principal_cents);
        return Math.min(effectiveTotalDebtCents, effectivePendingInterestCents + capPart);
      }
    }
    if (
      effectivePendingInterestCents === 0 &&
      firstPendingInstallment &&
      month < firstPendingInstallment.month
    ) {
      return 0;
    }
    return effectiveTotalDebtCents;
  }, [
    selectedMember,
    scheduleMatchForMonth,
    effectivePendingInterestCents,
    effectiveTotalDebtCents,
    firstPendingInstallment,
    month,
  ]);

  // Auto-sync loan payment breakdown when member, debt, schedule, or month changes
  useEffect(() => {
    if (!selectedMember) return;
    if (selectedMember.total_debt_cents <= 0) {
      setIncludeLoanPay(false);
      setCapitalSoles('0.00');
      setInterestSoles('0.00');
      setAmountSoles('0.00');
      return;
    }
    const next = computeDefaultPayBreakdown(
      selectedMember,
      month,
      state.cycle.year,
      projectedMonthInterestCents
    );
    setCapitalSoles((prev) => (prev === next.capital_soles ? prev : next.capital_soles));
    setInterestSoles((prev) => (prev === next.interest_soles ? prev : next.interest_soles));
    setAmountSoles((prev) => (prev === next.amount_soles ? prev : next.amount_soles));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selectedMember?.member.id,
    selectedMember?.opening_installments,
    selectedMember?.loan_schedules.length,
    selectedMember?.total_debt_cents,
    selectedMember?.pending_interest_cents,
    selectedMember?.principal_balance_cents,
    scheduleMatchForMonth.scheduledCents,
    scheduleMatchForMonth.hasScheduleForMonth,
    projectedMonthInterestCents,
    state.cycle.year,
    month,
  ]);

  const paymentPreview = useMemo(() => {
    if (!selectedMember) return null;
    const payCents = Math.max(0, Math.round(Number(amountSoles || 0) * 100));
    const toInt = Math.min(effectivePendingInterestCents, payCents);
    const toPrin = Math.min(selectedMember.principal_balance_cents, payCents - toInt);
    const newPrin = Math.max(0, selectedMember.principal_balance_cents - toPrin);
    const nextMonthInt = Math.round(newPrin * state.organization.monthly_interest_rate);
    return { payCents, toInt, toPrin, newPrin, nextMonthInt };
  }, [
    selectedMember,
    amountSoles,
    effectivePendingInterestCents,
    state.organization.monthly_interest_rate,
  ]);

  useEffect(() => {
    if ((selectedMonthStatus.hasShareInMonth || isSharePurchaseBlockedByPrevClose) && includeShares) {
      setIncludeShares(false);
    }
    if (selectedMonthStatus.hasLoanPaymentInMonth && includeLoanPay) {
      setIncludeLoanPay(false);
    }
  }, [
    selectedMonthStatus.hasShareInMonth,
    isSharePurchaseBlockedByPrevClose,
    selectedMonthStatus.hasLoanPaymentInMonth,
    includeShares,
    includeLoanPay,
  ]);

  const willBuyShares = includeShares && canBuySharesThisMonth;
  const willPayLoan = includeLoanPay && canPayLoanThisMonth;

  const sharesTotalCents = willBuyShares ? Math.round(parsedShareQuantity * unitCents) : 0;
  const loanPayCents = willPayLoan ? Math.max(0, Math.round(Number(amountSoles || 0) * 100)) : 0;
  const grandTotalCents = sharesTotalCents + loanPayCents;

  const handleMemberChange = (nextId: number) => {
    const nextMs = state.member_summaries.find((m) => m.member.id === nextId);
    const nextStatus = getMemberMonthPaymentStatus(nextMs, state, month);
    const nextProjected = computeProjectedMonthInterestCents(nextMs, state, month);
    const nextBreakdown = computeDefaultPayBreakdown(
      nextMs,
      month,
      state.cycle.year,
      nextProjected
    );

    setMemberId(nextId);
    setIncludeShares(
      nextMs?.member.status === 'activo' &&
        !nextStatus.hasShareInMonth &&
        !isSharePurchaseBlockedByPrevClose
    );
    setShareQuantity(String(state.organization.monthly_min_shares));
    setIncludeLoanPay(
      !nextStatus.hasLoanPaymentInMonth && shouldDefaultIncludeLoanPay(nextMs, state, month)
    );
    setCapitalSoles(nextBreakdown.capital_soles);
    setInterestSoles(nextBreakdown.interest_soles);
    setAmountSoles(nextBreakdown.amount_soles);
    setFeedback(null);
  };

  const handleMonthChange = (nextMonth: number) => {
    const nextStatus = getMemberMonthPaymentStatus(selectedMember, state, nextMonth);
    const nextPrevAllowed = checkPreviousMonthCashClosed(
      state.meetings,
      state.cycle.year,
      nextMonth
    ).allowed;
    setMonth(nextMonth);
    setOperationDate((prev) => syncDateToMonth(prev, state.cycle.year, nextMonth));
    setIncludeShares(
      selectedMember?.member.status === 'activo' && !nextStatus.hasShareInMonth && nextPrevAllowed
    );
    setShareQuantity(String(state.organization.monthly_min_shares));
    setIncludeLoanPay(
      !nextStatus.hasLoanPaymentInMonth && shouldDefaultIncludeLoanPay(selectedMember, state, nextMonth)
    );
  };

  const handleOperationDateChange = (nextDate: string) => {
    setOperationDate(nextDate);
    const parts = nextDate.split('-');
    if (parts.length >= 2) {
      const parsedM = parseInt(parts[1], 10);
      if (Number.isFinite(parsedM) && parsedM >= 1 && parsedM <= 12 && parsedM !== month) {
        const nextStatus = getMemberMonthPaymentStatus(selectedMember, state, parsedM);
        const nextPrevAllowed = checkPreviousMonthCashClosed(
          state.meetings,
          state.cycle.year,
          parsedM
        ).allowed;
        setMonth(parsedM);
        setIncludeShares(
          selectedMember?.member.status === 'activo' && !nextStatus.hasShareInMonth && nextPrevAllowed
        );
        setShareQuantity(String(state.organization.monthly_min_shares));
        setIncludeLoanPay(
          !nextStatus.hasLoanPaymentInMonth && shouldDefaultIncludeLoanPay(selectedMember, state, parsedM)
        );
      }
    }
  };

  const runUtilityAction = async (
    url: string,
    body: Record<string, unknown>,
    okMsg: string,
    offlineSummary?: string
  ) => {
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

  const handleUnifiedSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    if (!selectedMember) {
      setFeedback({ type: 'err', msg: 'Seleccione un socio válido.' });
      return;
    }

    if (selectedMonthStatus.isMonthCompleted) {
      const nextMonthLabel = month < 12 ? MONTH_NAMES_ES[month] : 'el próximo ciclo';
      setFeedback({
        type: 'err',
        msg: `${selectedMember.member.code} — ${selectedMember.member.first_names} ${selectedMember.member.last_names} ya registró sus pagos de ${MONTH_NAMES_ES[month - 1]} y permanece deshabilitado hasta ${nextMonthLabel}.`,
      });
      return;
    }

    if (includeShares && isSharePurchaseBlockedByPrevClose && !willPayLoan) {
      setFeedback({
        type: 'err',
        msg: prevMonthCashCheck.reason || 'Debe aprobar y cerrar la caja del mes anterior.',
      });
      return;
    }

    if (!willBuyShares && !willPayLoan) {
      setFeedback({
        type: 'err',
        msg: isSharePurchaseBlockedByPrevClose
          ? `${prevMonthCashCheck.reason} Solo puede registrar cobros de préstamos vigentes.`
          : 'Active al menos una operación: Compra de acciones o Pago de préstamo.',
      });
      return;
    }

    if (willBuyShares && (!Number.isFinite(parsedShareQuantity) || parsedShareQuantity < 0)) {
      setFeedback({
        type: 'err',
        msg: 'Ingrese una cantidad de acciones mayor o igual a cero.',
      });
      return;
    }

    if (willPayLoan) {
      if (!Number.isFinite(loanPayCents) || loanPayCents <= 0) {
        setFeedback({
          type: 'err',
          msg: 'Ingrese un importe de pago de préstamo mayor a cero.',
        });
        return;
      }
      if (loanPayCents > effectiveTotalDebtCents) {
        setFeedback({
          type: 'err',
          msg: `El pago (${formatPEN(loanPayCents)}) excede la deuda total del socio (${formatPEN(effectiveTotalDebtCents)}).`,
        });
        return;
      }
    }

    setBusy(true);
    let sharesDone = false;
    try {
      if (willBuyShares) {
        const shareObs =
          observations.trim() ||
          (parsedShareQuantity === 0 ? 'Excepción mensual: sin compra de acciones' : '');
        await onAction(
          '/api/shares',
          'POST',
          {
            member_id: selectedMember.member.id,
            month,
            quantity: parsedShareQuantity,
            payment_method: paymentMethod,
            operation_date: operationDate,
            observations: shareObs,
          },
          parsedShareQuantity === 0
            ? `Excepción 0 acciones (${selectedMember.member.code}) mes ${month}`
            : `Compra ${parsedShareQuantity} acciones (${selectedMember.member.code}) mes ${month}`
        );
        sharesDone = true;
      }

      if (willPayLoan) {
        await onAction(
          '/api/loans/payment',
          'POST',
          {
            member_id: selectedMember.member.id,
            month,
            capital_soles: capitalSoles,
            interest_soles: interestSoles,
            amount_soles: amountSoles,
            payment_date: operationDate,
            payment_method: paymentMethod,
            operation_number: operationNumber,
            observations,
          },
          `Pago préstamo S/ ${amountSoles} (${selectedMember.member.code} — ${selectedMember.member.first_names} ${selectedMember.member.last_names})`
        );
      }

      const parts: string[] = [];
      if (willBuyShares) {
        parts.push(
          parsedShareQuantity === 0
            ? 'sin compra de acciones (0 acc. · Excepción)'
            : `${parsedShareQuantity} acciones (${formatPEN(sharesTotalCents)})`
        );
      }
      if (willPayLoan) {
        parts.push(`pago de préstamo por ${formatPEN(loanPayCents)}`);
      }

      setObservations('');
      setOperationNumber('');
      setShareQuantity(String(state.organization.monthly_min_shares));
      setHistoryTab(willPayLoan ? 'pagos' : 'acciones');

      const sharesSatisfiedAfter =
        !isMemberActive ||
        selectedMonthStatus.hasShareInMonth ||
        willBuyShares ||
        isSharePurchaseBlockedByPrevClose;
      const loanSatisfiedAfter = !selectedMonthStatus.needsLoanPayInMonth || willPayLoan;

      const completedMemberLabel = `${selectedMember.member.code} — ${selectedMember.member.first_names} ${selectedMember.member.last_names}`;
      let nextFocusNote = '';

      if (sharesSatisfiedAfter && loanSatisfiedAfter && nextPendingMember) {
        const nextStatus = getMemberMonthPaymentStatus(nextPendingMember, state, month);
        const nextProjected = computeProjectedMonthInterestCents(nextPendingMember, state, month);
        const nextBreakdown = computeDefaultPayBreakdown(
          nextPendingMember,
          month,
          state.cycle.year,
          nextProjected
        );
        setMemberId(nextPendingMember.member.id);
        setIncludeShares(
          nextPendingMember.member.status === 'activo' &&
            !nextStatus.hasShareInMonth &&
            !isSharePurchaseBlockedByPrevClose
        );
        setIncludeLoanPay(
          !nextStatus.hasLoanPaymentInMonth &&
            shouldDefaultIncludeLoanPay(nextPendingMember, state, month)
        );
        setCapitalSoles(nextBreakdown.capital_soles);
        setInterestSoles(nextBreakdown.interest_soles);
        setAmountSoles(nextBreakdown.amount_soles);
        nextFocusNote = ` Siguiente socio en foco (${MONTH_NAMES_ES[month - 1]}): ${nextPendingMember.member.code} — ${nextPendingMember.member.first_names} ${nextPendingMember.member.last_names}.`;
        requestAnimationFrame(() => {
          memberSelectRef.current?.focus();
          memberSelectRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
      }

      setFeedback({
        type: 'ok',
        msg: `Operación registrada para ${completedMemberLabel}: ${parts.join(' + ')}. Total en caja: ${formatPEN(grandTotalCents)}.${nextFocusNote}`,
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Error al registrar la operación.';
      setFeedback({
        type: 'err',
        msg: sharesDone
          ? `Se registró la compra de acciones, pero falló el pago de préstamo: ${errMsg}`
          : errMsg,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Unified Form: Registro de Pagos y Compra de Acciones */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3 mb-5 pb-4 border-b border-slate-100">
          <div>
            <h2 className="text-base sm:text-lg font-bold text-slate-900">
              Registro de Pagos y Compra de Acciones
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Registre en una sola operación la compra mensual de acciones y/o el pago de capital e intereses del préstamo.
            </p>
          </div>
          <div className="text-right text-xs text-slate-600">
            <div>
              Valor acción:{' '}
              <span className="font-mono font-semibold text-slate-900">{formatPEN(unitCents)}</span>
            </div>
            <div>
              Mínimo mensual: {state.organization.monthly_min_shares} acc. (
              {formatPEN(state.organization.monthly_min_shares * unitCents)})
            </div>
          </div>
        </div>

        <form onSubmit={handleUnifiedSubmit} className="space-y-5">
          {selectedMember && selectedMonthStatus.isMonthCompleted && (
            <div className="p-3.5 rounded-xl bg-slate-100 border border-slate-300 text-xs text-slate-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <Lock className="w-4 h-4 text-slate-600 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold text-slate-900">
                    {selectedMember.member.code} — {selectedMember.member.first_names}{' '}
                    {selectedMember.member.last_names} ya pagó en {MONTH_NAMES_ES[month - 1]}
                  </div>
                  <div className="text-slate-600 mt-0.5">
                    Este socio queda deshabilitado en el mes de {MONTH_NAMES_ES[month - 1]} y volverá a habilitarse en{' '}
                    <strong>{month < 12 ? MONTH_NAMES_ES[month] : `Enero ${state.cycle.year + 1}`}</strong>.
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {nextPendingMember && (
                  <button
                    type="button"
                    onClick={() => handleMemberChange(nextPendingMember.member.id)}
                    className="px-3 py-1.5 bg-emerald-800 hover:bg-emerald-900 text-white font-semibold rounded-lg"
                  >
                    Siguiente pendiente ({nextPendingMember.member.code})
                  </button>
                )}
                {month < 12 && (
                  <button
                    type="button"
                    onClick={() => handleMonthChange(month + 1)}
                    className="px-3 py-1.5 bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 font-semibold rounded-lg"
                  >
                    Ir a {MONTH_NAMES_ES[month]}
                  </button>
                )}
              </div>
            </div>
          )}

          {isSharePurchaseBlockedByPrevClose && (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-950 flex items-start gap-2.5">
              <Lock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-amber-950">
                  Compra de acciones bloqueada para {MONTH_NAMES_ES[month - 1]}
                </div>
                <div className="text-amber-900 mt-0.5">
                  {prevMonthCashCheck.reason}{' '}
                  {hasDebt && !selectedMonthStatus.hasLoanPaymentInMonth
                    ? 'El registro de pago de préstamos vigentes continúa habilitado.'
                    : ''}
                </div>
              </div>
            </div>
          )}

          {/* Two Unified Columns: Col 1 reduced 25% (37.5%: Mes/Fecha/Medio -> Socio -> Compra de Acciones), Col 2 expanded (62.5%: Pago de Préstamo) */}
          <div className="grid grid-cols-1 lg:grid-cols-[3fr_5fr] gap-5 items-start">
            {/* Column 1 */}
            <div className="min-w-0 space-y-4">
              {/* Top of Column 1: Mes del ciclo, Fecha, and Medio de pago at the same height */}
              <div className="grid grid-cols-1 sm:grid-cols-[1.05fr_1.15fr_0.95fr] gap-2 items-end">
                <div className="min-w-0">
                  <label className="block text-[11px] font-medium text-slate-700 mb-1 whitespace-nowrap">
                    Mes del ciclo {state.cycle.year}
                  </label>
                  <select
                    value={month}
                    onChange={(e) => handleMonthChange(Number(e.target.value))}
                    className="w-full px-2 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    {MONTH_NAMES_ES.map((name, idx) => (
                      <option key={name} value={idx + 1}>
                        {idx === 0 ? 'Enero (1ª reunión)' : name} · Peso ×{12 - idx}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="min-w-0">
                  <label className="block text-[11px] font-medium text-slate-700 mb-1">Fecha</label>
                  <input
                    type="date"
                    required
                    disabled={selectedMonthStatus.isMonthCompleted}
                    value={operationDate}
                    onChange={(e) => handleOperationDateChange(e.target.value)}
                    className="w-full px-2 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg disabled:bg-slate-100 disabled:text-slate-400"
                  />
                </div>

                <div className="min-w-0">
                  <label className="block text-[11px] font-medium text-slate-700 mb-1 whitespace-nowrap">
                    Medio de pago
                  </label>
                  <select
                    disabled={selectedMonthStatus.isMonthCompleted}
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                    className="w-full px-2 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg bg-white disabled:bg-slate-100 disabled:text-slate-400"
                  >
                    <option value="efectivo">Efectivo</option>
                    <option value="transferencia">Transferencia</option>
                    <option value="digital">Digital / Billetera</option>
                  </select>
                </div>
              </div>

              {/* Below Mes/Fecha/Medio: Socio */}
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-xs font-medium text-slate-700">
                    Socio
                  </label>
                  <span className="text-[11px] text-slate-500">
                    {monthCounts.pending} pendiente{monthCounts.pending === 1 ? '' : 's'} ·{' '}
                    {monthCounts.paid} pagado{monthCounts.paid === 1 ? '' : 's'} en {MONTH_NAMES_ES[month - 1]}
                  </span>
                </div>
                <select
                  ref={memberSelectRef}
                  value={memberId}
                  onChange={(e) => handleMemberChange(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  required
                >
                  {state.member_summaries.map((ms) => {
                    const mStatus = memberStatusesForMonth.get(ms.member.id);
                    const isDisabledOpt = !!mStatus?.isMonthCompleted;
                    const nextMonthName = month < 12 ? MONTH_NAMES_ES[month] : 'próximo ciclo';
                    return (
                      <option key={ms.member.id} value={ms.member.id} disabled={isDisabledOpt}>
                        {ms.member.code} — {ms.member.first_names} {ms.member.last_names}{' '}
                        {isDisabledOpt
                          ? `(Pagado en ${MONTH_NAMES_ES[month - 1]} · hasta ${nextMonthName})`
                          : `(Deuda: ${formatPEN(ms.total_debt_cents)} · ${ms.total_shares} acc.${
                              ms.member.status !== 'activo' ? ' · Retirado' : ''
                            })`}
                      </option>
                    );
                  })}
                </select>
              </div>

              {/* Below Socio: Block A — Compra Mensual de Acciones */}
              <div
                className={`rounded-xl border p-4 space-y-3.5 transition-colors ${
                  willBuyShares
                    ? 'border-emerald-300 bg-emerald-50/25'
                    : 'border-slate-200 bg-slate-50/50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <label
                    className={`flex items-center gap-2 select-none ${
                      canBuySharesThisMonth ? 'cursor-pointer' : 'cursor-not-allowed opacity-70'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={willBuyShares}
                      disabled={!canBuySharesThisMonth}
                      onChange={(e) => setIncludeShares(e.target.checked)}
                      className="w-4 h-4 rounded border-slate-300 text-emerald-800"
                    />
                    <span className="text-sm font-semibold text-slate-900 inline-flex items-center gap-1.5">
                      <Coins className="w-4 h-4 text-emerald-700" />
                      Compra de Acciones
                    </span>
                  </label>
                  {selectedMember && (
                    <span className="text-[11px] font-mono text-slate-600">
                      Acum.: <strong>{selectedMember.total_shares}</strong> acc.
                      {selectedMember.prior_year_shares > 0
                        ? ` (Ant: ${selectedMember.prior_year_shares})`
                        : ''}
                    </span>
                  )}
                </div>

                {!isMemberActive ? (
                  <div className="p-3 rounded-lg bg-slate-100 border border-slate-200 text-xs text-slate-600">
                    Socio retirado: no puede adquirir nuevas acciones, pero puede cancelar saldos pendientes.
                  </div>
                ) : isSharePurchaseBlockedByPrevClose ? (
                  <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-start gap-2">
                    <Lock className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" />
                    <span>
                      Bloqueado hasta aprobar y cerrar la caja de{' '}
                      <strong>{prevMonthCashCheck.prevMonthName}</strong> en{' '}
                      <strong>Caja Mensual</strong>.
                    </span>
                  </div>
                ) : selectedMonthStatus.hasShareInMonth ? (
                  <div className="p-3 rounded-lg bg-emerald-50/70 border border-emerald-200 text-xs text-emerald-900">
                    {(selectedMember?.monthly_shares[month] || 0) === 0 ? (
                      <>
                        Se registró excepción sin compra de acciones (<strong>0 acc.</strong>) en{' '}
                        <strong>{MONTH_NAMES_ES[month - 1]}</strong> para este socio. Se habilitará nuevamente en{' '}
                        <strong>{month < 12 ? MONTH_NAMES_ES[month] : `Enero ${state.cycle.year + 1}`}</strong>.
                      </>
                    ) : (
                      <>
                        La compra de acciones de <strong>{MONTH_NAMES_ES[month - 1]}</strong> ya fue registrada para este socio. Se habilitará nuevamente en{' '}
                        <strong>{month < 12 ? MONTH_NAMES_ES[month] : `Enero ${state.cycle.year + 1}`}</strong>.
                      </>
                    )}
                  </div>
                ) : (
                  <>
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                        <label className="block text-xs font-medium text-slate-700">
                          Cantidad de acciones
                        </label>
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => {
                              setIncludeShares(true);
                              setShareQuantity(String(state.organization.monthly_min_shares));
                            }}
                            className="text-[11px] font-medium text-emerald-800 hover:underline"
                          >
                            Mínimo ({state.organization.monthly_min_shares} acc.)
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setIncludeShares(true);
                              setShareQuantity('0');
                            }}
                            className={`text-[11px] font-medium hover:underline ${
                              willBuyShares && parsedShareQuantity === 0
                                ? 'text-amber-800 font-semibold underline'
                                : 'text-amber-700'
                            }`}
                          >
                            No comprar (0 acc.)
                          </button>
                        </div>
                      </div>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        disabled={!willBuyShares}
                        required={willBuyShares}
                        value={shareQuantity}
                        onChange={(e) => setShareQuantity(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono bg-white disabled:bg-slate-100 disabled:text-slate-400"
                      />
                    </div>

                    {willBuyShares && parsedShareQuantity === 0 && (
                      <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-900">
                        <strong>Excepción mensual:</strong> el socio no comprará ninguna acción en{' '}
                        <strong>{MONTH_NAMES_ES[month - 1]}</strong> (0 acc. · S/ 0.00).
                      </div>
                    )}

                    <div className="p-3 rounded-lg bg-white border border-slate-200 text-xs space-y-1">
                      <div className="flex justify-between text-slate-600">
                        <span>Mes de aporte:</span>
                        <span className="font-medium text-slate-800">
                          {MONTH_NAMES_ES[month - 1]} (Peso ×{13 - month})
                        </span>
                      </div>
                      <div className="flex justify-between text-slate-600">
                        <span>Valor unitario:</span>
                        <span className="font-mono">{formatPEN(unitCents)}</span>
                      </div>
                      <div className="flex justify-between pt-1 border-t border-slate-100 font-semibold text-emerald-900">
                        <span>Subtotal compra de acciones:</span>
                        <span className="font-mono text-sm">{formatPEN(sharesTotalCents)}</span>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>

            {/* Column 2: Block B — Pago de Préstamo / Saldo Anterior */}
            <div
              className={`min-w-0 rounded-xl border p-4 space-y-3.5 transition-colors ${
                willPayLoan
                  ? 'border-amber-300 bg-amber-50/20'
                  : 'border-slate-200 bg-slate-50/50'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  className={`flex items-center gap-2 select-none ${
                    canPayLoanThisMonth ? 'cursor-pointer' : 'cursor-not-allowed opacity-70'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={willPayLoan}
                    disabled={!canPayLoanThisMonth}
                    onChange={(e) => setIncludeLoanPay(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300 text-emerald-800"
                  />
                  <span className="text-sm font-semibold text-slate-900 inline-flex items-center gap-1.5">
                    <DollarSign className="w-4 h-4 text-amber-700" />
                    Pago de Préstamo
                  </span>
                </label>
                {selectedMember && (
                  <button
                    type="button"
                    onClick={() => {
                      setOpeningTargetMember(selectedMember);
                      setOpeningModalOpen(true);
                    }}
                    className="text-[11px] font-medium text-amber-800 hover:underline inline-flex items-center gap-1"
                  >
                    <History className="w-3 h-3" />
                    {selectedMember.opening_schedule.length > 0
                      ? 'Editar saldo año anterior'
                      : 'Configurar saldo año anterior (1–12 cuotas)'}
                  </button>
                )}
              </div>

              {selectedMember && (
                <div className="p-3 rounded-lg bg-white border border-slate-200 text-xs space-y-1">
                  <div className="flex justify-between">
                    <span className="text-slate-600">Capital pendiente actual:</span>
                    <span className="font-mono font-semibold">
                      {formatPEN(selectedMember.principal_balance_cents)}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-600">
                      Intereses pendientes exigibles
                      {projectedMonthInterestCents > 0
                        ? ` (incluye 3% ${MONTH_NAMES_ES[month - 1]})`
                        : ''}
                      :
                    </span>
                    <span className="font-mono font-semibold text-amber-800 shrink-0">
                      {formatPEN(effectivePendingInterestCents)}
                    </span>
                  </div>
                  <div className="flex justify-between pt-1 border-t border-slate-100 font-semibold">
                    <span>Total exigible / cancelación total:</span>
                    <span className="font-mono">{formatPEN(effectiveTotalDebtCents)}</span>
                  </div>
                </div>
              )}

              {selectedMember &&
                selectedMember.opening_principal_debt_cents > 0 &&
                selectedMember.opening_remaining_principal_cents > 0 &&
                !selectedMember.january_interest_accrued && (
                  <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-300 text-[11px] text-amber-950 flex items-center justify-between gap-2">
                    <span>
                      El saldo anterior aún no tiene devengado el <strong>3% de Enero</strong> (
                      {formatPEN(
                        Math.round(
                          Math.min(
                            selectedMember.opening_principal_debt_cents,
                            selectedMember.opening_remaining_principal_cents
                          ) * state.organization.monthly_interest_rate
                        )
                      )}
                      ).
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        runUtilityAction(
                          '/api/loans/accrue-interest',
                          { month: 1 },
                          'Se devengó el 3% de Enero (1ª reunión) sobre los saldos vigentes.'
                        )
                      }
                      className="px-2 py-1 bg-amber-200 hover:bg-amber-300 text-amber-950 font-semibold rounded shrink-0"
                    >
                      Devengar 3% Enero
                    </button>
                  </div>
                )}

              {selectedMember &&
                scheduleMatchForMonth.isAlreadyPaidMonth &&
                !scheduleMatchForMonth.hasScheduleForMonth &&
                firstPendingInstallment &&
                !(firstLoanInstallment && month < firstLoanInstallment.installment.month) && (
                  <div className="p-2.5 rounded-lg bg-sky-50 border border-sky-200 text-[11px] text-sky-950 flex items-center justify-between gap-2">
                    <span>
                      La cuota de <strong>{MONTH_NAMES_ES[month - 1]}</strong> ya registró pago. Próxima cuota pendiente:{' '}
                      <strong>{firstPendingInstallment.monthLabel}</strong> (Cap.{' '}
                      {formatPEN(firstPendingInstallment.principalCents)} + Int.{' '}
                      {formatPEN(firstPendingInstallment.interestCents)} ={' '}
                      <strong>{formatPEN(firstPendingInstallment.totalDueCents)}</strong>).
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const targetM = firstPendingInstallment.month;
                        const qProjected = computeProjectedMonthInterestCents(
                          selectedMember,
                          state,
                          targetM
                        );
                        const qBreakdown = computeDefaultPayBreakdown(
                          selectedMember,
                          targetM,
                          state.cycle.year,
                          qProjected
                        );
                        const nextStatus = getMemberMonthPaymentStatus(selectedMember, state, targetM);
                        const nextPrevAllowed = checkPreviousMonthCashClosed(
                          state.meetings,
                          state.cycle.year,
                          targetM
                        ).allowed;
                        setMonth(targetM);
                        setOperationDate((prev) => syncDateToMonth(prev, state.cycle.year, targetM));
                        setIncludeShares(
                          selectedMember.member.status === 'activo' &&
                            !nextStatus.hasShareInMonth &&
                            nextPrevAllowed
                        );
                        setIncludeLoanPay(!nextStatus.hasLoanPaymentInMonth);
                        setCapitalSoles(qBreakdown.capital_soles);
                        setInterestSoles(qBreakdown.interest_soles);
                        setAmountSoles(qBreakdown.amount_soles);
                        setObservations(firstPendingInstallment.observation);
                      }}
                      className="px-2.5 py-1 bg-sky-700 hover:bg-sky-800 text-white font-semibold rounded shrink-0"
                    >
                      Ir a {firstPendingInstallment.monthLabel}
                    </button>
                  </div>
                )}

              {selectedMember && hasActiveOpeningSchedule && (() => {
                const mergedOpeningLoans = selectedMember.opening_merged_loans || [];
                const hasMergedOpening = mergedOpeningLoans.length > 0;
                return (
                <div className="p-3 rounded-lg bg-amber-50/60 border border-amber-200 text-xs space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-semibold text-amber-950">
                        {hasMergedOpening ? (
                          'Cronograma Consolidado'
                        ) : (
                          <>
                            Cronograma Saldo Anterior ({selectedMember.opening_installments}{' '}
                            {selectedMember.opening_installments === 1 ? 'cuota' : 'cuotas'})
                          </>
                        )}
                      </span>
                      {!hasMergedOpening && (
                        <div className="text-[11px] text-amber-800">
                          {(() => {
                            if (selectedMember.opening_remaining_principal_cents <= 0) {
                              return 'Saldo anterior cancelado en su totalidad (S/ 0.00)';
                            }
                            const remCount = selectedMember.opening_schedule.filter(
                              (q) => (q.status ?? 'pendiente') === 'pendiente'
                            ).length;
                            return remCount < selectedMember.opening_schedule.length
                              ? `Recalculado según pagos · Saldo anterior restante: ${formatPEN(selectedMember.opening_remaining_principal_cents)} (${remCount} ${remCount === 1 ? 'cuota restante' : 'cuotas restantes'})`
                              : 'Inicio: 1ª reunión Enero · 3% mensual sobre saldo';
                          })()}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <label className="text-[11px] font-medium text-amber-900">Dividir en:</label>
                      <select
                        disabled={busy}
                        value={selectedMember.opening_installments}
                        onChange={(e) => {
                          const nextInstallments = Number(e.target.value);
                          runUtilityAction(
                            '/api/loans/opening-balance',
                            {
                              member_id: selectedMember.member.id,
                              principal_soles: Number(
                                (selectedMember.opening_principal_debt_cents / 100).toFixed(2)
                              ),
                              interest_soles: Number(
                                (selectedMember.opening_interest_debt_cents / 100).toFixed(2)
                              ),
                              installments: nextInstallments,
                              accrue_january_interest: selectedMember.january_interest_accrued,
                              cycle_year: state.cycle.year,
                            },
                            `Saldo anterior dividido en ${nextInstallments} ${
                              nextInstallments === 1 ? 'cuota' : 'cuotas'
                            } desde la 1ª reunión de Enero.`
                          );
                        }}
                        className="px-2 py-1 text-[11px] font-semibold border border-amber-300 rounded bg-white text-amber-950"
                      >
                        {Array.from({ length: 12 }, (_, idx) => idx + 1).map((n) => (
                          <option key={n} value={n}>
                            {n} {n === 1 ? 'cuota' : 'cuotas'}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="max-h-40 overflow-y-auto divide-y divide-amber-200/70">
                    {selectedMember.opening_schedule.map((q) => {
                      const isPaid = q.status === 'pagada';
                      const isCovered = q.status === 'cubierta';
                      const isSkipped = q.status === 'sin_pago';
                      const isDisabled = isPaid || isCovered;
                      const isSelectedRow = !isDisabled && q.month === month;
                      return (
                        <button
                          type="button"
                          key={q.installment_number}
                          disabled={isDisabled}
                          onClick={() => {
                            if (isDisabled) return;
                            const qProjected = computeProjectedMonthInterestCents(
                              selectedMember,
                              state,
                              q.month
                            );
                            const qBreakdown = computeDefaultPayBreakdown(
                              selectedMember,
                              q.month,
                              state.cycle.year,
                              qProjected
                            );

                            const nextStatus = getMemberMonthPaymentStatus(selectedMember, state, q.month);
                            const nextPrevAllowed = checkPreviousMonthCashClosed(
                              state.meetings,
                              state.cycle.year,
                              q.month
                            ).allowed;
                            setMonth(q.month);
                            setOperationDate((prev) => syncDateToMonth(prev, state.cycle.year, q.month));
                            setIncludeShares(
                              selectedMember.member.status === 'activo' &&
                                !nextStatus.hasShareInMonth &&
                                nextPrevAllowed
                            );
                            setIncludeLoanPay(selectedMember.total_debt_cents > 0 && !nextStatus.hasLoanPaymentInMonth);
                            setCapitalSoles(qBreakdown.capital_soles);
                            setInterestSoles(qBreakdown.interest_soles);
                            setAmountSoles(qBreakdown.amount_soles);
                            setObservations(
                              `Cuota ${q.installment_number}/${selectedMember.opening_installments} saldo año anterior — ${q.month_label}`
                            );
                          }}
                          className={`w-full py-1.5 px-1.5 flex items-center justify-between gap-2 text-[11px] text-left rounded transition-colors ${
                            isPaid
                              ? 'bg-emerald-50/70 text-emerald-900 cursor-default'
                              : isCovered
                                ? 'text-slate-400 cursor-not-allowed'
                                : isSelectedRow
                                  ? 'bg-amber-100/80 font-semibold text-amber-950'
                                  : isSkipped
                                    ? 'text-slate-500 hover:bg-amber-100/50'
                                    : 'text-amber-900 hover:bg-amber-100/70'
                          }`}
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <span>
                              C{q.installment_number} · {q.month_label}
                            </span>
                            {isPaid && (
                              <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-emerald-100 text-emerald-800 rounded">
                                Pagada
                              </span>
                            )}
                            {isCovered && (
                              <span className="px-1.5 py-0.5 text-[10px] font-medium bg-slate-100 text-slate-500 rounded">
                                Cancelada
                              </span>
                            )}
                            {isSkipped && (
                              <span className="px-1.5 py-0.5 text-[10px] font-medium bg-amber-100 text-amber-800 rounded">
                                Sin pago
                              </span>
                            )}
                          </span>
                          <span className="font-mono tabular-nums text-right">
                            {isPaid ? (
                              <>
                                Pagado: Cap. {formatPEN(q.principal_cents)} + Int.{' '}
                                {formatPEN(q.interest_cents)} · Saldo:{' '}
                                <strong>{formatPEN(q.remaining_principal_after_cents)}</strong>
                              </>
                            ) : isCovered || isSkipped ? (
                              <span>Saldo: {formatPEN(q.remaining_principal_after_cents)}</span>
                            ) : (
                              <>
                                Cap. {formatPEN(q.principal_cents)} + Int.{' '}
                                {formatPEN(q.interest_cents + q.prior_interest_cents)} ={' '}
                                <strong>{formatPEN(q.total_due_cents)}</strong>
                              </>
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
                );
              })()}

              {selectedMember &&
                selectedMember.loan_schedules.length > 0 &&
                !scheduleMatchForMonth.hasScheduleForMonth &&
                firstLoanInstallment &&
                month < firstLoanInstallment.installment.month && (
                  <div className="p-2.5 rounded-lg bg-sky-50 border border-sky-200 text-[11px] text-sky-950 flex items-center justify-between gap-2">
                    <span>
                      {scheduleMatchForMonth.isAlreadyPaidMonth ? (
                        <>
                          La deuda de <strong>{MONTH_NAMES_ES[month - 1]}</strong> ya fue cancelada.{' '}
                        </>
                      ) : null}
                      Préstamo <strong>{firstLoanInstallment.loanCode}</strong> ({firstLoanInstallment.termMonths} cuotas): desembolsado en{' '}
                      {MONTH_NAMES_ES[firstLoanInstallment.disbursementMonth - 1]} (<strong>0% interés en {MONTH_NAMES_ES[firstLoanInstallment.disbursementMonth - 1]}</strong>); su 1ª cuota vence en{' '}
                      <strong>{firstLoanInstallment.installment.month_label}</strong> (Cap.{' '}
                      {formatPEN(firstLoanInstallment.installment.principal_cents)} + Int.{' '}
                      {formatPEN(firstLoanInstallment.installment.interest_cents)} ={' '}
                      <strong>{formatPEN(firstLoanInstallment.installment.total_due_cents)}</strong>).
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const targetM = firstLoanInstallment.installment.month;
                        const qProjected = computeProjectedMonthInterestCents(
                          selectedMember,
                          state,
                          targetM
                        );
                        const qBreakdown = computeDefaultPayBreakdown(
                          selectedMember,
                          targetM,
                          state.cycle.year,
                          qProjected
                        );
                        const nextStatus = getMemberMonthPaymentStatus(selectedMember, state, targetM);
                        const nextPrevAllowed = checkPreviousMonthCashClosed(
                          state.meetings,
                          state.cycle.year,
                          targetM
                        ).allowed;
                        setMonth(targetM);
                        setOperationDate((prev) => syncDateToMonth(prev, state.cycle.year, targetM));
                        setIncludeShares(
                          selectedMember.member.status === 'activo' &&
                            !nextStatus.hasShareInMonth &&
                            nextPrevAllowed
                        );
                        setIncludeLoanPay(!nextStatus.hasLoanPaymentInMonth);
                        setCapitalSoles(qBreakdown.capital_soles);
                        setInterestSoles(qBreakdown.interest_soles);
                        setAmountSoles(qBreakdown.amount_soles);
                        setObservations(
                          `Cuota ${firstLoanInstallment.installment.installment_number}/${firstLoanInstallment.termMonths} préstamo ${firstLoanInstallment.loanCode} — ${firstLoanInstallment.installment.month_label}`
                        );
                      }}
                      className="px-2.5 py-1 bg-sky-700 hover:bg-sky-800 text-white font-semibold rounded shrink-0"
                    >
                      Ir a cuota ({firstLoanInstallment.installment.month_label})
                    </button>
                  </div>
                )}

              {selectedMember &&
                activeLoanSchedules.map((ls) => {
                  const remLoanCount = ls.installments.filter(
                    (q) => (q.status ?? 'pendiente') === 'pendiente'
                  ).length;
                  const mergedLoans = ls.merged_loans || [];
                  const hasMerged = mergedLoans.length > 0;
                  return (
                    <div
                      key={ls.loan_request_id}
                      className="p-3 rounded-lg bg-emerald-50/50 border border-emerald-200 text-xs space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-semibold text-emerald-950">
                            {hasMerged ? (
                              'Cronograma Consolidado'
                            ) : (
                              <>
                                Cronograma Préstamo {ls.digital_confirmation_code} ({ls.term_months}{' '}
                                {ls.term_months === 1 ? 'cuota' : 'cuotas'})
                              </>
                            )}
                          </span>
                          {!hasMerged && (
                            <div className="text-[11px] text-emerald-800">
                              Desembolsado en {MONTH_NAMES_ES[ls.disbursement_month - 1]} (
                              {formatPEN(ls.approved_cents)}) · 1ª cuota en{' '}
                              {ls.installments[0]?.month_label ||
                                MONTH_NAMES_ES[ls.disbursement_month % 12]}{' '}
                              ·{' '}
                              {remLoanCount < ls.installments.length
                                ? `Recalculado (${remLoanCount} ${
                                    remLoanCount === 1 ? 'cuota restante' : 'cuotas restantes'
                                  })`
                                : '3% mensual sobre saldo'}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <label className="text-[11px] font-medium text-emerald-900">Dividir en:</label>
                          <select
                            disabled={busy}
                            value={ls.term_months}
                            onChange={(e) => {
                              const nextTerm = Number(e.target.value);
                              runUtilityAction(
                                `/api/loans/${ls.loan_request_id}/term`,
                                { term_months: nextTerm },
                                `Préstamo ${ls.digital_confirmation_code} dividido en ${nextTerm} ${
                                  nextTerm === 1 ? 'cuota' : 'cuotas'
                                }.`
                              );
                            }}
                            className="px-2 py-1 text-[11px] font-semibold border border-emerald-300 rounded bg-white text-emerald-950"
                          >
                            {Array.from({ length: 12 }, (_, idx) => idx + 1).map((n) => (
                              <option key={n} value={n}>
                                {n} {n === 1 ? 'cuota' : 'cuotas'}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                      <div className="max-h-40 overflow-y-auto divide-y divide-emerald-200/70">
                        {ls.installments.map((q) => {
                          const isNextCycle =
                            (q.due_cycle_year ?? state.cycle.year) > state.cycle.year;
                          const isPaid = q.status === 'pagada';
                          const isCovered = q.status === 'cubierta';
                          const isSkipped = q.status === 'sin_pago';
                          const isDisabled = isNextCycle || isPaid || isCovered;
                          const isSelectedRow = !isDisabled && q.month === month;
                          return (
                            <button
                              type="button"
                              key={`${ls.loan_request_id}-${q.installment_number}`}
                              disabled={isDisabled}
                              onClick={() => {
                                if (isDisabled) return;
                                const qProjected = computeProjectedMonthInterestCents(
                                  selectedMember,
                                  state,
                                  q.month
                                );
                                const qBreakdown = computeDefaultPayBreakdown(
                                  selectedMember,
                                  q.month,
                                  state.cycle.year,
                                  qProjected
                                );
                                const nextStatus = getMemberMonthPaymentStatus(selectedMember, state, q.month);
                                const nextPrevAllowed = checkPreviousMonthCashClosed(
                                  state.meetings,
                                  state.cycle.year,
                                  q.month
                                ).allowed;
                                setMonth(q.month);
                                setOperationDate((prev) =>
                                  syncDateToMonth(prev, state.cycle.year, q.month)
                                );
                                setIncludeShares(
                                  selectedMember.member.status === 'activo' &&
                                    !nextStatus.hasShareInMonth &&
                                    nextPrevAllowed
                                );
                                setIncludeLoanPay(selectedMember.total_debt_cents > 0 && !nextStatus.hasLoanPaymentInMonth);
                                setCapitalSoles(qBreakdown.capital_soles);
                                setInterestSoles(qBreakdown.interest_soles);
                                setAmountSoles(qBreakdown.amount_soles);
                                setObservations(
                                  `Cuota ${q.installment_number}/${ls.term_months} préstamo ${ls.digital_confirmation_code} — ${q.month_label}`
                                );
                              }}
                              className={`w-full py-1.5 px-1.5 flex items-center justify-between gap-2 text-[11px] text-left rounded transition-colors ${
                                isPaid
                                  ? 'bg-emerald-100/50 text-emerald-950 cursor-default'
                                  : isNextCycle || isCovered
                                    ? 'text-slate-400 cursor-not-allowed'
                                    : isSelectedRow
                                      ? 'bg-emerald-100 font-semibold text-emerald-950'
                                      : isSkipped
                                        ? 'text-slate-500 hover:bg-emerald-100/50'
                                        : 'text-emerald-900 hover:bg-emerald-100/70'
                              }`}
                            >
                              <span className="inline-flex items-center gap-1.5">
                                <span>
                                  C{q.installment_number}/{ls.term_months} · {q.month_label}
                                  {isNextCycle ? ' (Próx. ciclo)' : ''}
                                </span>
                                {isPaid && (
                                  <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-emerald-200 text-emerald-900 rounded">
                                    Pagada
                                  </span>
                                )}
                                {isCovered && (
                                  <span className="px-1.5 py-0.5 text-[10px] font-medium bg-slate-100 text-slate-500 rounded">
                                    Cancelada
                                  </span>
                                )}
                                {isSkipped && (
                                  <span className="px-1.5 py-0.5 text-[10px] font-medium bg-amber-100 text-amber-800 rounded">
                                    Sin pago
                                  </span>
                                )}
                              </span>
                              <span className="font-mono tabular-nums text-right">
                                {isPaid ? (
                                  <>
                                    Pagado: Cap. {formatPEN(q.principal_cents)} + Int.{' '}
                                    {formatPEN(q.interest_cents)} · Saldo:{' '}
                                    <strong>{formatPEN(q.remaining_principal_after_cents)}</strong>
                                  </>
                                ) : isCovered || isSkipped ? (
                                  <span>Saldo: {formatPEN(q.remaining_principal_after_cents)}</span>
                                ) : (
                                  <>
                                    Cap. {formatPEN(q.principal_cents)} + Int.{' '}
                                    {formatPEN(q.interest_cents)} ={' '}
                                    <strong>{formatPEN(q.total_due_cents)}</strong>
                                  </>
                                )}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}

              {selectedMonthStatus.hasLoanPaymentInMonth ? (
                <div className="p-3 rounded-lg bg-emerald-50/70 border border-emerald-200 text-xs text-emerald-900">
                  El pago de préstamo de <strong>{MONTH_NAMES_ES[month - 1]}</strong> ya fue registrado para este socio. Se habilitará nuevamente en{' '}
                  <strong>{month < 12 ? MONTH_NAMES_ES[month] : `Enero ${state.cycle.year + 1}`}</strong>.
                </div>
              ) : hasDebt ? (
                <>
                  <div>
                    <div className="flex items-center justify-between mb-1.5 gap-1">
                      <label className="block text-xs font-medium text-slate-700">
                        Importe pagado del préstamo (S/)
                      </label>
                      {selectedMember && (
                        <div className="flex flex-wrap items-center justify-end gap-2">
                          {(selectedMember.opening_schedule.length > 0 ||
                            selectedMember.loan_schedules.length > 0) &&
                            scheduleMatchForMonth.hasScheduleForMonth &&
                            suggestedMonthQuotaCents > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  const next = computeDefaultPayBreakdown(
                                    selectedMember,
                                    month,
                                    state.cycle.year,
                                    projectedMonthInterestCents
                                  );
                                  setIncludeLoanPay(true);
                                  setCapitalSoles(next.capital_soles);
                                  setInterestSoles(next.interest_soles);
                                  setAmountSoles(next.amount_soles);
                                }}
                                className="text-[11px] font-semibold text-amber-900 hover:underline"
                              >
                                Cuota {MONTH_NAMES_ES[month - 1].slice(0, 3)}
                              </button>
                            )}
                          {effectivePendingInterestCents > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                const intStr = (effectivePendingInterestCents / 100).toFixed(2);
                                setIncludeLoanPay(true);
                                setCapitalSoles('0.00');
                                setInterestSoles(intStr);
                                setAmountSoles(intStr);
                              }}
                              className="text-[11px] font-medium text-amber-800 hover:underline"
                            >
                              Solo interés
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setIncludeLoanPay(true);
                              setCapitalSoles(
                                (selectedMember.principal_balance_cents / 100).toFixed(2)
                              );
                              setInterestSoles((effectivePendingInterestCents / 100).toFixed(2));
                              setAmountSoles((effectiveTotalDebtCents / 100).toFixed(2));
                            }}
                            className="text-[11px] font-semibold text-emerald-800 hover:underline"
                          >
                            Pagar todo
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-3 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-medium text-slate-600 mb-1">
                          Capital (S/)
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          disabled={!willPayLoan}
                          required={willPayLoan}
                          value={capitalSoles}
                          onChange={(e) => {
                            const capVal = e.target.value;
                            const capCents = Math.max(0, Math.round(Number(capVal || 0) * 100));
                            const intCents = Math.max(
                              0,
                              Math.round(Number(interestSoles || 0) * 100)
                            );
                            setCapitalSoles(capVal);
                            setAmountSoles(((capCents + intCents) / 100).toFixed(2));
                          }}
                          className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-lg font-mono bg-white disabled:bg-slate-100 disabled:text-slate-400"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-amber-800 mb-1">
                          Interés (S/)
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          disabled={!willPayLoan}
                          required={willPayLoan}
                          value={interestSoles}
                          onChange={(e) => {
                            const intVal = e.target.value;
                            const intCents = Math.max(0, Math.round(Number(intVal || 0) * 100));
                            const capCents = Math.max(
                              0,
                              Math.round(Number(capitalSoles || 0) * 100)
                            );
                            setInterestSoles(intVal);
                            setAmountSoles(((capCents + intCents) / 100).toFixed(2));
                          }}
                          className="w-full px-2.5 py-2 text-sm border border-amber-300 bg-amber-50/30 rounded-lg font-mono disabled:bg-slate-100 disabled:text-slate-400"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-emerald-900 mb-1">
                          Total (S/)
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          min="0.01"
                          disabled={!willPayLoan}
                          required={willPayLoan}
                          value={amountSoles}
                          onChange={(e) => {
                            const totalVal = e.target.value;
                            const totalCents = Math.max(
                              0,
                              Math.round(Number(totalVal || 0) * 100)
                            );
                            const maxPrin = selectedMember?.principal_balance_cents ?? totalCents;
                            const toInt = Math.min(effectivePendingInterestCents, totalCents);
                            const toCap = Math.min(maxPrin, Math.max(0, totalCents - toInt));
                            setAmountSoles(totalVal);
                            setInterestSoles((toInt / 100).toFixed(2));
                            setCapitalSoles((toCap / 100).toFixed(2));
                          }}
                          className="w-full px-2.5 py-2 text-sm border border-emerald-400 bg-emerald-50/40 rounded-lg font-mono font-bold text-emerald-950 disabled:bg-slate-100 disabled:text-slate-400"
                        />
                      </div>
                    </div>
                  </div>

                  {willPayLoan && paymentPreview && (
                    <div className="p-3 rounded-lg bg-emerald-50/70 border border-emerald-200 text-xs space-y-1">
                      <div className="font-semibold text-emerald-950">
                        Distribución automática del pago (interés primero, excedente a capital):
                      </div>
                      <div className="flex justify-between text-emerald-900">
                        <span>1. Aplicado a intereses · 2. Amortizado a capital:</span>
                        <span className="font-mono font-semibold">
                          {formatPEN(paymentPreview.toInt)} + {formatPEN(paymentPreview.toPrin)}
                        </span>
                      </div>
                      <div className="flex justify-between text-emerald-950 pt-1 border-t border-emerald-200">
                        <span>Nuevo saldo de capital (sig. 3%: {formatPEN(paymentPreview.nextMonthInt)}):</span>
                        <span className="font-mono font-bold">{formatPEN(paymentPreview.newPrin)}</span>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="p-3 rounded-lg bg-slate-100 border border-slate-200 text-xs text-slate-600">
                  Este socio no registra deuda vigente de préstamo en el ciclo {state.cycle.year}.
                </div>
              )}
            </div>
          </div>

          {/* Shared Bottom Row: Receipt + Observations + Grand Total + Submit */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3.5 items-end">
            <div className="md:col-span-3">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                N° Operación / Recibo
              </label>
              <input
                type="text"
                disabled={selectedMonthStatus.isMonthCompleted}
                value={operationNumber}
                onChange={(e) => setOperationNumber(e.target.value)}
                placeholder="Ej. REC-0012"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono disabled:bg-slate-100 disabled:text-slate-400"
              />
            </div>
            <div className="md:col-span-9">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Observaciones de la operación
              </label>
              <input
                type="text"
                disabled={selectedMonthStatus.isMonthCompleted}
                value={observations}
                onChange={(e) => setObservations(e.target.value)}
                placeholder="Ej. Aporte ordinario y pago de cuota en reunión mensual"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg disabled:bg-slate-100 disabled:text-slate-400"
              />
            </div>
          </div>

          {/* Unified Cashbox Total Summary */}
          <div className="p-4 rounded-xl bg-slate-900 text-white flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-xs text-slate-300">
              <div>
                Compra de acciones:{' '}
                <span className="font-mono font-semibold text-white">
                  {willBuyShares
                    ? parsedShareQuantity === 0
                      ? '0 acc. (Excepción · S/ 0.00)'
                      : `${parsedShareQuantity} acc. (${formatPEN(sharesTotalCents)})`
                    : 'No incluida'}
                </span>
              </div>
              <div>
                Pago de préstamo:{' '}
                <span className="font-mono font-semibold text-white">
                  {willPayLoan ? formatPEN(loanPayCents) : 'No incluido'}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-3 ml-auto">
              <span className="text-xs uppercase tracking-wide text-slate-300 font-semibold">
                Total general a cobrar en caja:
              </span>
              <span className="text-lg font-bold font-mono tabular-nums text-emerald-300">
                {formatPEN(grandTotalCents)}
              </span>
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

          <button
            type="submit"
            disabled={busy || selectedMonthStatus.isMonthCompleted || (!willBuyShares && !willPayLoan)}
            className="w-full flex items-center justify-center gap-2 py-3 px-5 bg-emerald-800 hover:bg-emerald-900 disabled:opacity-50 text-white text-sm font-semibold rounded-lg transition-colors"
          >
            <CheckCircle2 className="w-4 h-4" />
            {busy
              ? 'Registrando operación...'
              : selectedMonthStatus.isMonthCompleted
              ? `Pagado en ${MONTH_NAMES_ES[month - 1]} · Deshabilitado hasta ${month < 12 ? MONTH_NAMES_ES[month] : 'el próximo ciclo'}`
              : willBuyShares && willPayLoan
              ? parsedShareQuantity === 0
                ? 'Registrar pago de préstamo (sin compra de acciones)'
                : 'Registrar pago y compra de acciones'
              : willPayLoan
              ? 'Registrar pago de préstamo'
              : parsedShareQuantity === 0
              ? 'Registrar excepción sin compra de acciones (0 acc.)'
              : 'Registrar compra de acciones'}
          </button>
        </form>
      </div>

      {/* Unified History Section */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-slate-900">
            Historial de Operaciones — Ciclo {state.cycle.year}
          </h3>
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setHistoryTab('pagos')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                historyTab === 'pagos' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Pagos y Amortizaciones ({state.loan_payments.length})
            </button>
            <button
              type="button"
              onClick={() => setHistoryTab('acciones')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                historyTab === 'acciones' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Compras de Acciones ({state.share_purchases.length})
            </button>
          </div>
        </div>

        {historyTab === 'pagos' ? (
          <div className="overflow-x-auto max-h-96">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
                <tr>
                  <th className="py-2.5 px-4 text-left font-semibold">Fecha / Mes</th>
                  <th className="py-2.5 px-4 text-left font-semibold">Socio</th>
                  <th className="py-2.5 px-4 text-right font-semibold">Pagado</th>
                  <th className="py-2.5 px-4 text-right font-semibold">A Interés</th>
                  <th className="py-2.5 px-4 text-right font-semibold">A Capital</th>
                  <th className="py-2.5 px-4 text-right font-semibold">Saldo Cap.</th>
                  <th className="py-2.5 px-4 text-left font-semibold">Medio</th>
                  <th className="py-2.5 px-4 text-left font-semibold">Responsable</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {state.loan_payments.map((p) => {
                  const mem = state.members.find((m) => m.id === p.member_id);
                  return (
                    <tr key={p.id} className="hover:bg-slate-50/70">
                      <td className="py-2 px-4 whitespace-nowrap">
                        <div className="font-mono text-slate-700">{formatDateES(p.payment_date)}</div>
                        <div className="text-[11px] text-slate-400">{MONTH_NAMES_ES[p.month - 1]}</div>
                      </td>
                      <td className="py-2 px-4 font-medium text-slate-900">
                        {mem ? `${mem.code} — ${mem.first_names} ${mem.last_names}` : `#${p.member_id}`}
                      </td>
                      <td className="py-2 px-4 text-right font-mono tabular-nums font-bold text-slate-900">
                        {formatPEN(p.amount_cents)}
                      </td>
                      <td className="py-2 px-4 text-right font-mono tabular-nums text-emerald-700">
                        {formatPEN(p.applied_to_interest_cents)}
                      </td>
                      <td className="py-2 px-4 text-right font-mono tabular-nums text-slate-800">
                        {formatPEN(p.applied_to_principal_cents)}
                      </td>
                      <td className="py-2 px-4 text-right font-mono tabular-nums text-slate-600">
                        {formatPEN(p.remaining_principal_cents)}
                      </td>
                      <td className="py-2 px-4 text-slate-600">{paymentMethodLabel(p.payment_method)}</td>
                      <td className="py-2 px-4 text-slate-500">
                        <div>{p.created_by_name}</div>
                        <div className="text-[10px] text-slate-400">{p.device_label}</div>
                      </td>
                    </tr>
                  );
                })}
                {state.loan_payments.length === 0 && (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-xs text-slate-500">
                      Aún no se han registrado pagos de préstamos en este ciclo.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto max-h-96">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
                <tr>
                  <th className="py-2.5 px-4 text-left font-semibold">Fecha</th>
                  <th className="py-2.5 px-4 text-left font-semibold">Mes</th>
                  <th className="py-2.5 px-4 text-left font-semibold">Socio</th>
                  <th className="py-2.5 px-4 text-right font-semibold">Cantidad</th>
                  <th className="py-2.5 px-4 text-right font-semibold">Valor Unit.</th>
                  <th className="py-2.5 px-4 text-right font-semibold">Importe</th>
                  <th className="py-2.5 px-4 text-left font-semibold">Medio</th>
                  <th className="py-2.5 px-4 text-left font-semibold">Responsable y Dispositivo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {[...state.share_purchases].reverse().map((sp) => {
                  const mem = state.members.find((m) => m.id === sp.member_id);
                  return (
                    <tr key={sp.id} className="hover:bg-slate-50/70">
                      <td className="py-2 px-4 font-mono text-slate-600 whitespace-nowrap">
                        {formatDateES(sp.operation_date)}
                      </td>
                      <td className="py-2 px-4 text-slate-800">{MONTH_NAMES_ES[sp.month - 1]}</td>
                      <td className="py-2 px-4 font-medium text-slate-900">
                        {mem ? `${mem.code} — ${mem.first_names} ${mem.last_names}` : `#${sp.member_id}`}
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
                        {sp.created_by_name} · {sp.device_label}
                      </td>
                    </tr>
                  );
                })}
                {state.share_purchases.length === 0 && (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-xs text-slate-500">
                      Aún no se han registrado compras de acciones en el ciclo {state.cycle.year}.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <OpeningBalanceModal
        open={openingModalOpen}
        state={state}
        initialMember={openingTargetMember}
        busy={busy}
        onClose={() => setOpeningModalOpen(false)}
        onSave={async (payload, okMsg) => {
          await runUtilityAction('/api/loans/opening-balance', payload, okMsg);
        }}
      />
    </div>
  );
};
