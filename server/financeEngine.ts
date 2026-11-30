import { db } from './db.ts';
import type {
  AnnualLiquidation,
  AttendanceRecord,
  AuditCorrection,
  BoardDieta,
  BoardUser,
  Cycle,
  DashboardKPIs,
  FullAppState,
  InterestAccrual,
  LoanAccount,
  LoanPayment,
  LoanRequest,
  Meeting,
  MeetingAgreement,
  Member,
  MemberFinancialSummary,
  MonthlyCashSummary,
  OccasionalExpense,
  OrganizationConfig,
  SharePurchase,
  TreasurerCashCount,
} from '../src/types.ts';

const MONTH_NAMES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
];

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

  let allocated = shares.reduce((acc, s) => acc + s.floorVal, 0);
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

export function recalculateLoanAccountForMember(memberId: number) {
  const member = db.prepare('SELECT * FROM members WHERE id = ?').get(memberId) as Member | undefined;
  if (!member) return;

  const org = db.prepare('SELECT current_cycle_year FROM organization_config WHERE id = 1').get() as {
    current_cycle_year: number;
  };
  const cycleYear = org.current_cycle_year;

  // Chronological replay of disbursements, accruals, and payments for this member
  // Note: preserves carried-over debt if any from previous closed cycles
  const priorLiq = db
    .prepare(
      `SELECT carry_over_principal_debt_cents, carry_over_interest_debt_cents
       FROM annual_liquidations
       WHERE member_id = ? AND cycle_year < ?
       ORDER BY cycle_year DESC LIMIT 1`
    )
    .get(memberId, cycleYear) as
    | { carry_over_principal_debt_cents: number; carry_over_interest_debt_cents: number }
    | undefined;

  let bearingPrincipal = priorLiq ? priorLiq.carry_over_principal_debt_cents : 0;
  let pendingDisb = 0;
  let pendingInterest = priorLiq ? priorLiq.carry_over_interest_debt_cents : 0;

  let totalDisbCycle = 0;
  let totalPrinPaidCycle = 0;
  let totalIntAccruedCycle = 0;
  let totalIntPaidCycle = 0;
  let lastMonthKey: string | null = null;

  const requests = db
    .prepare(
      `SELECT * FROM loan_requests
       WHERE member_id = ? AND cycle_year = ? AND status = 'desembolsado'
       ORDER BY month ASC, id ASC`
    )
    .all(memberId, cycleYear) as LoanRequest[];

  const accruals = db
    .prepare(
      `SELECT * FROM interest_accruals
       WHERE member_id = ? AND cycle_year = ?
       ORDER BY month ASC, id ASC`
    )
    .all(memberId, cycleYear) as InterestAccrual[];

  const payments = db
    .prepare(
      `SELECT * FROM loan_payments
       WHERE member_id = ? AND cycle_year = ?
       ORDER BY month ASC, id ASC`
    )
    .all(memberId, cycleYear) as LoanPayment[];

  for (let m = 1; m <= 12; m++) {
    // 1. At meeting m, first promote previous month's pendingDisb (tracked in accrual) & apply accruals
    const monthAccruals = accruals.filter((a) => a.month === m);
    for (const acc of monthAccruals) {
      if (acc.promoted_disbursement_cents > 0) {
        const promo = Math.min(pendingDisb, acc.promoted_disbursement_cents);
        bearingPrincipal += promo;
        pendingDisb -= promo;
      } else if (pendingDisb > 0) {
        bearingPrincipal += pendingDisb;
        pendingDisb = 0;
      }
      pendingInterest += acc.accrued_cents;
      totalIntAccruedCycle += acc.accrued_cents;
      lastMonthKey = `${cycleYear}-${String(m).padStart(2, '0')}`;
    }

    // 2. Apply payments in month m (always interest first, then principal)
    const monthPayments = payments.filter((p) => p.month === m);
    for (const pay of monthPayments) {
      const toInt = Math.min(pendingInterest, pay.amount_cents);
      pendingInterest -= toInt;
      totalIntPaidCycle += toInt;

      let rem = pay.amount_cents - toInt;
      const toBearing = Math.min(bearingPrincipal, rem);
      bearingPrincipal -= toBearing;
      rem -= toBearing;

      const toPendingDisb = Math.min(pendingDisb, rem);
      pendingDisb -= toPendingDisb;

      const totalPrinPaid = toBearing + toPendingDisb;
      totalPrinPaidCycle += totalPrinPaid;

      // Update payment breakdown row to stay consistent if a correction shifted balances
      db.prepare(
        `UPDATE loan_payments
         SET applied_to_interest_cents = ?,
             applied_to_principal_cents = ?,
             remaining_principal_cents = ?,
             remaining_interest_cents = ?
         WHERE id = ?`
      ).run(toInt, totalPrinPaid, bearingPrincipal + pendingDisb, pendingInterest, pay.id);
    }

    // 3. New disbursements delivered during meeting m do NOT earn interest until meeting m+1
    const monthDisbs = requests.filter((r) => r.month === m);
    for (const r of monthDisbs) {
      pendingDisb += r.approved_cents;
      totalDisbCycle += r.approved_cents;
    }
  }

  // Account for any early withdrawal deduction if member withdrew
  const withdrawal = db
    .prepare('SELECT * FROM early_withdrawals WHERE member_id = ? AND cycle_year = ?')
    .get(memberId, cycleYear) as
    | {
        withdrawal_date: string;
        pending_interest_deducted_cents: number;
        pending_principal_deducted_cents: number;
      }
    | undefined;

  let frozen = 0;
  let frozenDate: string | null = null;
  if (withdrawal) {
    pendingInterest = Math.max(0, pendingInterest - withdrawal.pending_interest_deducted_cents);
    let prinDed = withdrawal.pending_principal_deducted_cents;
    const fromBearing = Math.min(bearingPrincipal, prinDed);
    bearingPrincipal -= fromBearing;
    prinDed -= fromBearing;
    pendingDisb = Math.max(0, pendingDisb - prinDed);
    frozen = 1;
    frozenDate = withdrawal.withdrawal_date;
  }

  const totalPrin = bearingPrincipal + pendingDisb;
  const now = new Date().toISOString();

  const existing = db.prepare('SELECT id FROM loan_accounts WHERE member_id = ?').get(memberId);
  if (existing) {
    db.prepare(
      `UPDATE loan_accounts SET
        principal_balance_cents = ?,
        interest_bearing_principal_cents = ?,
        pending_disbursement_principal_cents = ?,
        pending_interest_cents = ?,
        total_disbursed_cycle_cents = ?,
        total_principal_paid_cycle_cents = ?,
        total_interest_accrued_cycle_cents = ?,
        total_interest_paid_cycle_cents = ?,
        frozen_on_withdrawal = ?,
        frozen_date = ?,
        last_interest_month_key = ?,
        updated_at = ?
       WHERE member_id = ?`
    ).run(
      totalPrin,
      bearingPrincipal,
      pendingDisb,
      pendingInterest,
      totalDisbCycle,
      totalPrinPaidCycle,
      totalIntAccruedCycle,
      totalIntPaidCycle,
      frozen,
      frozenDate,
      lastMonthKey,
      now,
      memberId
    );
  } else {
    db.prepare(
      `INSERT INTO loan_accounts (
        member_id, principal_balance_cents, interest_bearing_principal_cents,
        pending_disbursement_principal_cents, pending_interest_cents,
        total_disbursed_cycle_cents, total_principal_paid_cycle_cents,
        total_interest_accrued_cycle_cents, total_interest_paid_cycle_cents,
        frozen_on_withdrawal, frozen_date, last_interest_month_key, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      memberId,
      totalPrin,
      bearingPrincipal,
      pendingDisb,
      pendingInterest,
      totalDisbCycle,
      totalPrinPaidCycle,
      totalIntAccruedCycle,
      totalIntPaidCycle,
      frozen,
      frozenDate,
      lastMonthKey,
      now
    );
  }
}

function getMonthFromDateString(dateStr: string | null | undefined, fallbackMonth: number): number {
  if (!dateStr) return fallbackMonth;
  const parts = dateStr.split('-');
  if (parts.length >= 2) {
    const m = parseInt(parts[1], 10);
    if (m >= 1 && m <= 12) return m;
  }
  return fallbackMonth;
}

export function buildFullAppState(requestedCycleYear?: number): FullAppState {
  const organization = db.prepare('SELECT * FROM organization_config WHERE id = 1').get() as OrganizationConfig;
  const cycleYear = requestedCycleYear || organization.current_cycle_year;

  const all_cycles = db.prepare('SELECT * FROM cycles ORDER BY year DESC').all() as Cycle[];
  const cycle =
    (db.prepare('SELECT * FROM cycles WHERE year = ?').get(cycleYear) as Cycle | undefined) || all_cycles[0];

  const board_users = db
    .prepare('SELECT id, username, full_name, role, dni, phone, active FROM board_users ORDER BY id ASC')
    .all() as BoardUser[];

  const members = db.prepare('SELECT * FROM members ORDER BY code ASC').all() as Member[];
  const share_purchases = db
    .prepare('SELECT * FROM share_purchases WHERE cycle_year = ? ORDER BY month ASC, id ASC')
    .all(cycleYear) as SharePurchase[];

  const loan_accounts = db.prepare('SELECT * FROM loan_accounts ORDER BY member_id ASC').all() as LoanAccount[];
  const loan_requests = db
    .prepare('SELECT * FROM loan_requests WHERE cycle_year = ? ORDER BY month DESC, id DESC')
    .all(cycleYear) as LoanRequest[];
  const loan_payments = db
    .prepare('SELECT * FROM loan_payments WHERE cycle_year = ? ORDER BY month DESC, id DESC')
    .all(cycleYear) as LoanPayment[];
  const interest_accruals = db
    .prepare('SELECT * FROM interest_accruals WHERE cycle_year = ? ORDER BY month DESC, id DESC')
    .all(cycleYear) as InterestAccrual[];
  const meetings = db
    .prepare('SELECT * FROM meetings WHERE cycle_year = ? ORDER BY month ASC')
    .all(cycleYear) as Meeting[];
  const treasurer_counts = db
    .prepare('SELECT * FROM treasurer_cash_counts WHERE cycle_year = ? ORDER BY month ASC')
    .all(cycleYear) as TreasurerCashCount[];
  const attendance = db
    .prepare('SELECT * FROM attendance_records WHERE cycle_year = ? ORDER BY month ASC, member_id ASC')
    .all(cycleYear) as AttendanceRecord[];
  const dietas = db
    .prepare('SELECT * FROM board_dietas WHERE cycle_year = ? ORDER BY month ASC, id ASC')
    .all(cycleYear) as BoardDieta[];
  const expenses = db
    .prepare('SELECT * FROM occasional_expenses WHERE cycle_year = ? ORDER BY month DESC, id DESC')
    .all(cycleYear) as OccasionalExpense[];
  const agreements = db
    .prepare('SELECT * FROM meeting_agreements WHERE cycle_year = ? ORDER BY month DESC, id DESC')
    .all(cycleYear) as MeetingAgreement[];
  const liquidations = db
    .prepare('SELECT * FROM annual_liquidations WHERE cycle_year = ? ORDER BY member_id ASC')
    .all(cycleYear) as AnnualLiquidation[];
  const audit_corrections = db
    .prepare('SELECT * FROM audit_corrections ORDER BY id DESC LIMIT 200')
    .all() as AuditCorrection[];

  const withdrawals = db
    .prepare('SELECT * FROM early_withdrawals WHERE cycle_year = ?')
    .all(cycleYear) as {
    member_id: number;
    month: number;
    net_payout_cents: number;
    share_capital_cents: number;
    pending_interest_deducted_cents: number;
  }[];

  const priorYearLiqsPaidThisCycle = db
    .prepare(
      `SELECT net_payout_cents, payment_date
       FROM annual_liquidations
       WHERE cycle_year < ? AND status = 'pagada' AND payment_date LIKE ?`
    )
    .all(cycleYear, `${cycleYear}-%`) as { net_payout_cents: number; payment_date: string }[];

  const currentYearLiqsPaid = liquidations
    .filter((l) => l.status === 'pagada' && l.payment_date)
    .map((l) => ({ net_payout_cents: l.net_payout_cents, payment_date: l.payment_date! }));

  // Build Monthly Cash Ledger (Months 1..12)
  const monthly_cash_ledger: MonthlyCashSummary[] = [];
  let runningCash = cycle.opening_cash_cents;

  const heldMonthsSet = new Set(meetings.map((mt) => mt.month));

  for (let m = 1; m <= 12; m++) {
    const opening = runningCash;
    const sharesIn = share_purchases
      .filter((s) => s.month === m)
      .reduce((acc, s) => acc + s.total_cents, 0);
    const principalIn = loan_payments
      .filter((p) => p.month === m)
      .reduce((acc, p) => acc + p.applied_to_principal_cents, 0);
    const interestIn = loan_payments
      .filter((p) => p.month === m)
      .reduce((acc, p) => acc + p.applied_to_interest_cents, 0);
    const finesIn = attendance
      .filter((a) => a.fine_paid === 1 && getMonthFromDateString(a.fine_paid_date, a.month) === m)
      .reduce((acc, a) => acc + a.fine_cents, 0);

    const disbursementsOut = loan_requests
      .filter((r) => r.status === 'desembolsado' && r.month === m)
      .reduce((acc, r) => acc + r.approved_cents, 0);
    const dietasOut = dietas
      .filter((d) => d.month === m)
      .reduce((acc, d) => acc + d.amount_cents, 0);
    const expensesOut = expenses
      .filter((e) => e.status === 'aprobado' && e.month === m)
      .reduce((acc, e) => acc + e.amount_cents, 0);
    const withdrawalsOut = withdrawals
      .filter((w) => w.month === m)
      .reduce((acc, w) => acc + w.net_payout_cents, 0);
    const liquidationsOut = [...priorYearLiqsPaidThisCycle, ...currentYearLiqsPaid]
      .filter((l) => getMonthFromDateString(l.payment_date, 12) === m)
      .reduce((acc, l) => acc + l.net_payout_cents, 0);

    const totalIn = sharesIn + principalIn + interestIn + finesIn;
    const totalOut = disbursementsOut + dietasOut + expensesOut + withdrawalsOut + liquidationsOut;
    const closing = opening + totalIn - totalOut;
    runningCash = closing;

    const tc = treasurer_counts.find((c) => c.month === m);
    let reconciliationDiff: number | null = null;
    let isReconciled = false;
    if (tc) {
      const secNetMonth = totalIn - (disbursementsOut + dietasOut + expensesOut);
      const treasNetMonth =
        tc.shares_in_cents +
        tc.principal_in_cents +
        tc.interest_in_cents +
        tc.fines_in_cents -
        tc.disbursements_out_cents -
        tc.expenses_dietas_out_cents;
      const itemDiff =
        Math.abs(sharesIn - tc.shares_in_cents) +
        Math.abs(principalIn - tc.principal_in_cents) +
        Math.abs(interestIn - tc.interest_in_cents) +
        Math.abs(finesIn - tc.fines_in_cents) +
        Math.abs(disbursementsOut - tc.disbursements_out_cents) +
        Math.abs(dietasOut + expensesOut - tc.expenses_dietas_out_cents);
      reconciliationDiff = treasNetMonth - secNetMonth;
      isReconciled = itemDiff === 0 && reconciliationDiff === 0;
    }

    monthly_cash_ledger.push({
      month: m,
      month_name: MONTH_NAMES[m - 1],
      opening_cash_cents: opening,
      shares_in_cents: sharesIn,
      principal_in_cents: principalIn,
      interest_in_cents: interestIn,
      fines_in_cents: finesIn,
      total_in_cents: totalIn,
      disbursements_out_cents: disbursementsOut,
      dietas_out_cents: dietasOut,
      expenses_out_cents: expensesOut,
      liquidations_out_cents: liquidationsOut,
      withdrawals_out_cents: withdrawalsOut,
      total_out_cents: totalOut,
      closing_cash_cents: closing,
      reconciliation_diff_cents: reconciliationDiff,
      is_reconciled: isReconciled,
    });
  }

  // Also calculate cumulative shares up to this cycle per member (active members carry over continuity)
  const allSharesUpToCycle = db
    .prepare('SELECT member_id, cycle_year, month, quantity, total_cents FROM share_purchases WHERE cycle_year <= ?')
    .all(cycleYear) as {
    member_id: number;
    cycle_year: number;
    month: number;
    quantity: number;
    total_cents: number;
  }[];

  const maxHeldMonth = Math.max(0, ...Array.from(heldMonthsSet));

  const member_summaries: MemberFinancialSummary[] = members.map((member) => {
    const memberCycleShares = share_purchases.filter((s) => s.member_id === member.id);
    const monthly_shares: Record<number, number> = {};
    for (let m = 1; m <= 12; m++) monthly_shares[m] = 0;

    let cycle_shares = 0;
    let shares_months_score = 0;
    let first_month_in_cycle: number | null = null;

    for (const sp of memberCycleShares) {
      monthly_shares[sp.month] = Math.round(((monthly_shares[sp.month] || 0) + sp.quantity) * 10000) / 10000;
      cycle_shares = Math.round((cycle_shares + sp.quantity) * 10000) / 10000;
      const weight = 13 - sp.month; // Jan=12 .. Dec=1
      shares_months_score = Math.round((shares_months_score + sp.quantity * weight) * 10000) / 10000;
      if (first_month_in_cycle === null || sp.month < first_month_in_cycle) {
        first_month_in_cycle = sp.month;
      }
    }

    // Capital acumulado (in current cycle, since annual liquidation returns shares at end of closed cycles;
    // if a cycle is rolled over, active members start fresh or retain unliquidated shares?
    // Section 14: "Al terminar el ejercicio se devuelve: Capital de acciones + Utilidad anual - Deudas pendientes."
    // Section 17: "Sus nuevas compras de acciones comienzan con un mínimo de 10 acciones en enero."
    // Therefore capital in the active cycle equals the shares purchased in the current cycle!)
    const cycleShareCapitalCents = memberCycleShares.reduce((acc, s) => acc + s.total_cents, 0);

    // Check minimum compliance for held closed meetings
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

    const priorLiqRow = db
      .prepare(
        `SELECT carry_over_principal_debt_cents, carry_over_interest_debt_cents, operation_number
         FROM annual_liquidations
         WHERE member_id = ? AND cycle_year < ?
         ORDER BY cycle_year DESC LIMIT 1`
      )
      .get(member.id, cycleYear) as
      | {
          carry_over_principal_debt_cents: number;
          carry_over_interest_debt_cents: number;
          operation_number: string | null;
        }
      | undefined;

    const opening_principal_debt_cents = priorLiqRow ? priorLiqRow.carry_over_principal_debt_cents : 0;
    const opening_interest_debt_cents = priorLiqRow ? priorLiqRow.carry_over_interest_debt_cents : 0;
    const opening_installments = 1;
    const opening_schedule = [] as MemberFinancialSummary['opening_schedule'];
    const loan_schedules = [] as MemberFinancialSummary['loan_schedules'];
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

    // Unused variable check suppression by referencing cumulative shares count for info
    void allSharesUpToCycle;
    void maxHeldMonth;

    return {
      member,
      prior_year_shares: 0,
      prior_year_share_capital_cents: 0,
      cycle_shares,
      total_shares: cycle_shares,
      share_capital_cents: cycleShareCapitalCents,
      shares_months_score,
      monthly_shares,
      first_month_in_cycle,
      meets_min_compliance,
      principal_balance_cents,
      interest_bearing_principal_cents,
      pending_disbursement_principal_cents,
      pending_interest_cents,
      opening_principal_debt_cents,
      opening_remaining_principal_cents: opening_principal_debt_cents,
      opening_interest_debt_cents,
      opening_installments,
      opening_schedule,
      loan_schedules,
      january_interest_accrued,
      total_debt_cents: principal_balance_cents + pending_interest_cents,
      pending_fines_cents,
      paid_fines_cents,
      indicative_min_loan_cents: cycleShareCapitalCents * 2,
      indicative_max_loan_cents: cycleShareCapitalCents * 3,
      frozen_on_withdrawal: loanAcct ? loanAcct.frozen_on_withdrawal === 1 : false,
    };
  });

  // Calculate Dashboard KPIs from real ledger & accounts
  const activeMembersList = member_summaries.filter((ms) => ms.member.status === 'activo');
  const total_shares_count =
    Math.round(
      member_summaries
        .filter((ms) => ms.member.status === 'activo' || ms.member.status === 'retiro_solicitado')
        .reduce((acc, ms) => acc + ms.cycle_shares, 0) * 10000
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
  const interest_pending_cents = loan_accounts.reduce(
    (acc, la) => acc + la.pending_interest_cents,
    0
  );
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

  // Net Profit = Collected Financial Income (Interest + Fines) - Operating Expenses (Dietas + Occasional Expenses)
  const rawNetProfit =
    interest_collected_cents + fines_collected_cents - (period_dietas_cents + period_expenses_cents);
  const net_profit_cents = rawNetProfit;
  const gift_reserve_cents = rawNetProfit > 0 ? Math.round(rawNetProfit * 0.1) : 0;
  const admin_reserve_cents = rawNetProfit > 0 ? Math.round(rawNetProfit * 0.1) : 0;
  const distributable_profit_cents =
    rawNetProfit > 0 ? rawNetProfit - gift_reserve_cents - admin_reserve_cents : 0;

  const pendingLiqsAll = db
    .prepare(
      `SELECT cycle_year, net_payout_cents FROM annual_liquidations WHERE status IN ('calculada', 'aprobada', 'pendiente')`
    )
    .all() as { cycle_year: number; net_payout_cents: number }[];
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
    prior_year_share_purchases: [],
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
