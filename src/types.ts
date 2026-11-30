export type BoardRole = 'presidente' | 'tesorero' | 'secretario';

export type MemberStatus =
  | 'activo'
  | 'retiro_solicitado'
  | 'retirado_sin_deuda'
  | 'retirado_con_deuda';

export type PaymentMethod = 'efectivo' | 'transferencia' | 'digital';

export type AttendanceStatus =
  | 'presente'
  | 'ausente_injustificado'
  | 'ausente_justificacion_pendiente'
  | 'ausente_justificado';

export type LoanRequestStatus =
  | 'solicitado'
  | 'aprobado'
  | 'rechazado'
  | 'desembolsado';

export type ExpenseStatus = 'pendiente' | 'aprobado' | 'rechazado';

export type LiquidationStatus =
  | 'calculada'
  | 'aprobada'
  | 'pendiente'
  | 'pagada';

export interface BoardUser {
  id: number;
  username: string;
  full_name: string;
  role: BoardRole;
  dni: string;
  phone: string;
  active: number;
}

export interface AuthSession {
  token: string;
  user: BoardUser;
  device_id: string;
  device_label: string;
}

export interface MemberPortalVisibility {
  show_kpi_shares: boolean;
  show_kpi_share_capital: boolean;
  show_kpi_loan_debt: boolean;
  show_kpi_fines: boolean;
  show_kpi_final_debt: boolean;
  show_section_resumen: boolean;
  show_section_acciones: boolean;
  show_section_prestamos: boolean;
  show_section_pagos: boolean;
  show_section_asistencia: boolean;
}

export interface OrganizationConfig {
  id: number;
  name: string;
  ruc_or_code: string;
  location: string;
  share_value_cents: number;
  monthly_min_shares: number;
  initial_min_shares: number;
  monthly_interest_rate: number; // 0.03
  absence_fine_cents: number; // 500 = S/ 5.00
  default_dieta_cents: number; // 1000 = S/ 10.00
  current_cycle_year: number;
  logo_url: string;
  portal_visibility?: MemberPortalVisibility;
}

export interface Cycle {
  id: number;
  year: number;
  opening_cash_cents: number;
  status: 'abierto' | 'cerrado';
  carry_over_from_cycle_id: number | null;
  president_approved: number;
  treasurer_approved: number;
  secretary_approved: number;
  offline_agreement_note: string | null;
  closed_at: string | null;
  net_profit_cents: number;
  gift_reserve_cents: number;
  admin_reserve_cents: number;
  distributable_profit_cents: number;
}

export interface Member {
  id: number;
  code: string;
  first_names: string;
  last_names: string;
  dni: string;
  phone: string;
  address: string;
  request_date: string;
  approval_date: string;
  approved_by: string;
  join_date: string;
  status: MemberStatus;
  withdrawal_date: string | null;
  observations: string;
  created_by_name: string;
  device_label: string;
}

export interface SharePurchase {
  id: number;
  member_id: number;
  cycle_year: number;
  month: number; // 1..12
  quantity: number;
  unit_value_cents: number;
  total_cents: number;
  operation_date: string;
  payment_method: PaymentMethod;
  observations: string;
  is_initial_incorporation: number;
  created_by_user_id: number;
  created_by_name: string;
  created_by_role: BoardRole;
  device_id: string;
  device_label: string;
  created_at: string;
}

export interface LoanAccount {
  id: number;
  member_id: number;
  principal_balance_cents: number;
  interest_bearing_principal_cents: number;
  pending_disbursement_principal_cents: number; // Disbursed in current meeting, starts 3% next meeting
  pending_interest_cents: number;
  total_disbursed_cycle_cents: number;
  total_principal_paid_cycle_cents: number;
  total_interest_accrued_cycle_cents: number;
  total_interest_paid_cycle_cents: number;
  frozen_on_withdrawal: number;
  frozen_date: string | null;
  last_interest_month_key: string | null; // e.g. "2026-10"
  updated_at: string;
}

export interface LoanRequest {
  id: number;
  member_id: number;
  cycle_year: number;
  month: number;
  requested_cents: number;
  approved_cents: number;
  term_months: number;
  purpose: string;
  credit_evaluation_note: string;
  indicative_capacity_cents: number;
  vote_presidente: number | null; // 1 = favor, 0 = contra, null = pendiente
  vote_tesorero: number | null;
  vote_secretario: number | null;
  status: LoanRequestStatus;
  digital_confirmation_code: string;
  disbursed_at: string | null;
  disbursed_by_name: string | null;
  payment_method: PaymentMethod;
  created_by_name: string;
  device_label: string;
  created_at: string;
}

export interface LoanPayment {
  id: number;
  member_id: number;
  cycle_year: number;
  month: number;
  amount_cents: number;
  applied_to_interest_cents: number;
  applied_to_principal_cents: number;
  remaining_principal_cents: number;
  remaining_interest_cents: number;
  payment_date: string;
  payment_method: PaymentMethod;
  operation_number: string;
  observations: string;
  created_by_name: string;
  device_label: string;
  created_at: string;
}

export interface InterestAccrual {
  id: number;
  member_id: number;
  cycle_year: number;
  month: number;
  base_principal_cents: number;
  accrued_cents: number;
  promoted_disbursement_cents: number;
  created_by_name: string;
  device_label: string;
  created_at: string;
}

export interface Meeting {
  id: number;
  cycle_year: number;
  month: number;
  meeting_date: string;
  status: 'abierta' | 'cerrada';
  agenda_notes: string;
  president_approved: number;
  treasurer_approved: number;
  secretary_approved: number;
  closed_at: string | null;
  needs_review: number;
  offline_recorded: number;
  created_by_name: string;
  device_label: string;
}

export interface TreasurerCashCount {
  id: number;
  meeting_id: number;
  cycle_year: number;
  month: number;
  shares_in_cents: number;
  principal_in_cents: number;
  interest_in_cents: number;
  fines_in_cents: number;
  disbursements_out_cents: number;
  expenses_dietas_out_cents: number;
  physical_cash_counted_cents: number;
  digital_bank_balance_cents: number;
  notes: string;
  recorded_by_name: string;
  device_label: string;
  updated_at: string;
}

export interface AttendanceRecord {
  id: number;
  meeting_id: number;
  member_id: number;
  cycle_year: number;
  month: number;
  status: AttendanceStatus;
  fine_cents: number;
  fine_paid: number;
  fine_paid_date: string | null;
  fine_payment_method: PaymentMethod | null;
  justification_reason: string;
  vote_presidente: number | null;
  vote_tesorero: number | null;
  vote_secretario: number | null;
  updated_by_name: string;
  device_label: string;
}

export interface BoardDieta {
  id: number;
  meeting_id: number;
  cycle_year: number;
  month: number;
  role: BoardRole;
  beneficiary_name: string;
  amount_cents: number;
  payment_method: PaymentMethod;
  paid_date: string;
  created_by_name: string;
  device_label: string;
}

export interface OccasionalExpense {
  id: number;
  cycle_year: number;
  month: number;
  concept: string;
  category: string;
  amount_cents: number;
  expense_date: string;
  payment_method: PaymentMethod;
  voucher_number: string;
  vote_presidente: number | null;
  vote_tesorero: number | null;
  vote_secretario: number | null;
  status: ExpenseStatus;
  created_by_name: string;
  device_label: string;
  created_at: string;
}

export interface MeetingAgreement {
  id: number;
  meeting_id: number;
  cycle_year: number;
  month: number;
  title: string;
  description: string;
  recorded_offline: number;
  created_by_name: string;
  device_label: string;
  created_at: string;
}

export interface AnnualLiquidation {
  id: number;
  cycle_year: number;
  member_id: number;
  total_shares: number;
  share_capital_cents: number;
  shares_months_score: number;
  participation_pct: number;
  profit_share_cents: number;
  pending_interest_deducted_cents: number;
  pending_principal_deducted_cents: number;
  net_payout_cents: number;
  carry_over_principal_debt_cents: number;
  carry_over_interest_debt_cents: number;
  status: LiquidationStatus;
  payment_method: PaymentMethod | null;
  payment_date: string | null;
  operation_number: string | null;
  voucher_ref: string | null;
  paid_by_name: string | null;
}

export interface AuditCorrection {
  id: number;
  operation_type: string;
  operation_id: number;
  cycle_year: number;
  month: number;
  previous_value: string;
  new_value: string;
  reason: string;
  affected_balances_summary: string;
  user_id: number;
  user_name: string;
  user_role: BoardRole;
  device_id: string;
  device_label: string;
  created_at: string;
}

export interface MonthlyCashSummary {
  month: number;
  month_name: string;
  opening_cash_cents: number;
  shares_in_cents: number;
  principal_in_cents: number;
  interest_in_cents: number;
  fines_in_cents: number;
  total_in_cents: number;
  disbursements_out_cents: number;
  dietas_out_cents: number;
  expenses_out_cents: number;
  liquidations_out_cents: number;
  withdrawals_out_cents: number;
  total_out_cents: number;
  closing_cash_cents: number;
  reconciliation_diff_cents: number | null;
  is_reconciled: boolean;
}

export interface OpeningInstallmentItem {
  installment_number: number;
  month: number;
  due_cycle_year?: number;
  month_label: string;
  principal_cents: number;
  interest_cents: number;
  prior_interest_cents: number;
  total_due_cents: number;
  remaining_principal_after_cents: number;
  status?: 'pagada' | 'pendiente' | 'sin_pago' | 'cubierta';
  paid_principal_cents?: number;
  paid_interest_cents?: number;
}

export interface MergedLoanRef {
  loan_request_id: number;
  digital_confirmation_code: string;
  disbursement_month: number;
  approved_cents: number;
}

export interface DisbursedLoanSchedule {
  loan_request_id: number;
  digital_confirmation_code: string;
  disbursement_month: number;
  approved_cents: number;
  total_consolidated_cents?: number;
  merged_loans?: MergedLoanRef[];
  term_months: number;
  installments: OpeningInstallmentItem[];
}

export interface MemberFinancialSummary {
  member: Member;
  prior_year_shares: number;
  prior_year_share_capital_cents: number;
  cycle_shares: number;
  total_shares: number;
  share_capital_cents: number;
  shares_months_score: number;
  monthly_shares: Record<number, number>;
  first_month_in_cycle: number | null;
  meets_min_compliance: boolean;
  principal_balance_cents: number;
  interest_bearing_principal_cents: number;
  pending_disbursement_principal_cents: number;
  pending_interest_cents: number;
  opening_principal_debt_cents: number;
  opening_remaining_principal_cents: number;
  opening_interest_debt_cents: number;
  opening_installments: number;
  opening_merged_loans?: MergedLoanRef[];
  opening_total_consolidated_cents?: number;
  opening_schedule: OpeningInstallmentItem[];
  loan_schedules: DisbursedLoanSchedule[];
  january_interest_accrued: boolean;
  total_debt_cents: number;
  pending_fines_cents: number;
  paid_fines_cents: number;
  indicative_min_loan_cents: number;
  indicative_max_loan_cents: number;
  frozen_on_withdrawal: boolean;
}

export interface DashboardKPIs {
  cycle_year: number;
  active_members: number;
  total_members: number;
  total_shares_count: number;
  total_share_capital_cents: number;
  available_cash_cents: number;
  opening_cash_cents: number;
  total_loaned_cycle_cents: number;
  pending_principal_recovery_cents: number;
  interest_generated_cents: number;
  interest_collected_cents: number;
  interest_pending_cents: number;
  fines_collected_cents: number;
  fines_pending_cents: number;
  period_expenses_cents: number;
  period_dietas_cents: number;
  net_profit_cents: number;
  gift_reserve_cents: number;
  admin_reserve_cents: number;
  distributable_profit_cents: number;
  pending_liquidations_count: number;
  pending_liquidations_cents: number;
  prior_cycle_pending_liquidations_count: number;
  meetings_held_count: number;
  closed_meetings_count: number;
}

export interface FullAppState {
  organization: OrganizationConfig;
  cycle: Cycle;
  all_cycles: Cycle[];
  board_users: BoardUser[];
  members: Member[];
  member_summaries: MemberFinancialSummary[];
  share_purchases: SharePurchase[];
  prior_year_share_purchases: SharePurchase[];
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
  audit_corrections: AuditCorrection[];
  monthly_cash_ledger: MonthlyCashSummary[];
  kpis: DashboardKPIs;
}

export interface OfflineQueuedOp {
  local_id: string;
  endpoint: string;
  method: 'POST' | 'PUT' | 'PATCH';
  payload: Record<string, unknown>;
  summary: string;
  queued_at: string;
  user_name: string;
  device_id: string;
  device_label: string;
}

export interface MemberPortalSharePurchase {
  id: number;
  cycle_year: number;
  month: number;
  quantity: number;
  unit_value_cents: number;
  total_cents: number;
  operation_date: string;
  payment_method: PaymentMethod;
  observations: string;
  is_initial_incorporation: number;
}

export interface MemberPortalLoanRequest {
  id: number;
  cycle_year: number;
  month: number;
  requested_cents: number;
  approved_cents: number;
  term_months: number;
  purpose: string;
  status: LoanRequestStatus;
  digital_confirmation_code: string;
  disbursed_at: string | null;
  payment_method: PaymentMethod;
  created_at: string;
}

export interface MemberPortalLoanPayment {
  id: number;
  cycle_year: number;
  month: number;
  amount_cents: number;
  applied_to_interest_cents: number;
  applied_to_principal_cents: number;
  remaining_principal_cents: number;
  remaining_interest_cents: number;
  payment_date: string;
  payment_method: PaymentMethod;
  operation_number: string;
  observations: string;
}

export interface MemberPortalAttendance {
  id: number;
  cycle_year: number;
  month: number;
  status: AttendanceStatus;
  fine_cents: number;
  fine_paid: number;
  fine_paid_date: string | null;
  fine_payment_method: PaymentMethod | null;
  justification_reason: string;
}

export interface MemberPortalLiquidation {
  cycle_year: number;
  total_shares: number;
  share_capital_cents: number;
  shares_months_score: number;
  participation_pct: number;
  profit_share_cents: number;
  pending_interest_deducted_cents: number;
  pending_principal_deducted_cents: number;
  net_payout_cents: number;
  carry_over_principal_debt_cents: number;
  carry_over_interest_debt_cents: number;
  status: LiquidationStatus;
  payment_method: PaymentMethod | null;
  payment_date: string | null;
  operation_number: string | null;
  voucher_ref: string | null;
}

export interface MemberPortalSnapshot {
  ownerUid: string;
  portal_id: string;
  content_hash: string;
  member_id: number;
  organization_name: string;
  organization_logo_url: string;
  cycle_year: number;
  cycle_status: 'abierto' | 'cerrado';
  share_value_cents: number;
  monthly_min_shares: number;
  monthly_interest_rate: number;
  member_code: string;
  full_name: string;
  status: MemberStatus;
  join_date: string;
  withdrawal_date: string | null;
  phone_masked: string;
  prior_year_shares: number;
  cycle_shares: number;
  total_shares: number;
  share_capital_cents: number;
  shares_months_score: number;
  monthly_shares: Record<string, number>;
  meets_min_compliance: boolean;
  principal_balance_cents: number;
  pending_interest_cents: number;
  total_debt_cents: number;
  pending_fines_cents: number;
  paid_fines_cents: number;
  indicative_min_loan_cents: number;
  indicative_max_loan_cents: number;
  frozen_on_withdrawal: boolean;
  opening_schedule: OpeningInstallmentItem[];
  loan_schedules: DisbursedLoanSchedule[];
  share_purchases: MemberPortalSharePurchase[];
  loan_requests: MemberPortalLoanRequest[];
  loan_payments: MemberPortalLoanPayment[];
  attendance: MemberPortalAttendance[];
  liquidation: MemberPortalLiquidation | null;
  portal_visibility?: MemberPortalVisibility;
  synced_at: string;
}

