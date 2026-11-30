import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import { normalizeMemberPortalVisibility } from './unicaEngine';
import type {
  DisbursedLoanSchedule,
  FullAppState,
  MemberFinancialSummary,
  MemberPortalAttendance,
  MemberPortalLiquidation,
  MemberPortalLoanPayment,
  MemberPortalLoanRequest,
  MemberPortalSharePurchase,
  MemberPortalSnapshot,
  MemberStatus,
  OpeningInstallmentItem,
} from '../types';

const PORTAL_SALT = 'unica_member_portal_v1:';

interface CachedOrgPortals {
  loaded: boolean;
  hashesByPortalId: Map<string, string>;
}

const portalCacheByUid = new Map<string, CachedOrgPortals>();

function clampStr(val: string | null | undefined, maxLen: number): string {
  const s = String(val ?? '');
  return s.length <= maxLen ? s : s.slice(0, maxLen);
}

function safeNum(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

const VALID_MEMBER_STATUSES = new Set<MemberStatus>([
  'activo',
  'retiro_solicitado',
  'retirado_sin_deuda',
  'retirado_con_deuda',
]);

const REQUIRED_PORTAL_DOC_KEYS = [
  'ownerUid',
  'portal_id',
  'content_hash',
  'member_id',
  'organization_name',
  'organization_logo_url',
  'cycle_year',
  'cycle_status',
  'share_value_cents',
  'monthly_min_shares',
  'monthly_interest_rate',
  'member_code',
  'full_name',
  'status',
  'join_date',
  'withdrawal_date',
  'phone_masked',
  'prior_year_shares',
  'cycle_shares',
  'total_shares',
  'share_capital_cents',
  'shares_months_score',
  'monthly_shares',
  'meets_min_compliance',
  'principal_balance_cents',
  'pending_interest_cents',
  'total_debt_cents',
  'pending_fines_cents',
  'paid_fines_cents',
  'indicative_min_loan_cents',
  'indicative_max_loan_cents',
  'frozen_on_withdrawal',
  'opening_schedule',
  'loan_schedules',
  'share_purchases',
  'loan_requests',
  'loan_payments',
  'attendance',
  'liquidation',
  'synced_at',
  'createdAt',
  'updatedAt',
] as const;

const ALLOWED_PORTAL_DOC_KEYS = new Set<string>([
  ...REQUIRED_PORTAL_DOC_KEYS,
  'portal_visibility',
]);

function isSnapshotSchemaSafe(snapshot: MemberPortalSnapshot): boolean {
  return (
    snapshot.ownerUid.length >= 1 &&
    snapshot.ownerUid.length <= 128 &&
    /^[0-9a-f]{64}$/.test(snapshot.portal_id) &&
    snapshot.content_hash.length >= 1 &&
    snapshot.content_hash.length <= 128 &&
    Number.isFinite(snapshot.member_id) &&
    snapshot.organization_name.length >= 1 &&
    snapshot.organization_name.length <= 120 &&
    snapshot.organization_logo_url.length <= 300 &&
    (snapshot.cycle_status === 'abierto' || snapshot.cycle_status === 'cerrado') &&
    snapshot.member_code.length >= 1 &&
    snapshot.member_code.length <= 30 &&
    snapshot.full_name.length >= 1 &&
    snapshot.full_name.length <= 200 &&
    VALID_MEMBER_STATUSES.has(snapshot.status) &&
    snapshot.join_date.length >= 1 &&
    snapshot.join_date.length <= 20 &&
    (snapshot.withdrawal_date === null || snapshot.withdrawal_date.length <= 20) &&
    snapshot.phone_masked.length >= 1 &&
    snapshot.phone_masked.length <= 30 &&
    Object.keys(snapshot.monthly_shares).length <= 12 &&
    snapshot.opening_schedule.length <= 36 &&
    snapshot.loan_schedules.length <= 50 &&
    snapshot.share_purchases.length <= 100 &&
    snapshot.loan_requests.length <= 100 &&
    snapshot.loan_payments.length <= 200 &&
    snapshot.attendance.length <= 24 &&
    snapshot.synced_at.length >= 1 &&
    snapshot.synced_at.length <= 40
  );
}

/**
 * Normalizes a member phone number for deterministic portal hashing:
 * - Strips all non-digits
 * - Strips Peru country code '51' when 11 digits starting with 51 (e.g. +51 987 654 321 -> 987654321)
 */
export function normalizeMemberPhone(rawPhone: string): string {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('51')) {
    return digits.slice(2);
  }
  return digits;
}

export function maskPhone(rawPhone: string): string {
  const digits = normalizeMemberPhone(rawPhone);
  if (!digits) return '***';
  if (digits.length <= 3) return `***${digits}`;
  return `***${digits.slice(-3)}`;
}

// Pure-TS SHA-256 fallback in case subtle crypto is unavailable on non-HTTPS LAN URLs
function sha256FallbackHex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);

  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }

  return Array.from(H)
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

async function sha256Hex(input: string): Promise<string> {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle) {
    const data = new TextEncoder().encode(input);
    const hashBuffer = await globalThis.crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return sha256FallbackHex(input);
}

export async function computeMemberPortalId(rawPhone: string): Promise<string | null> {
  const digits = normalizeMemberPhone(rawPhone);
  if (digits.length < 6) return null;
  return sha256Hex(`${PORTAL_SALT}${digits}`);
}

function statusPriority(status: MemberStatus): number {
  if (status === 'activo') return 3;
  if (status === 'retiro_solicitado') return 2;
  return 1;
}

function sanitizeInstallment(item: OpeningInstallmentItem): OpeningInstallmentItem {
  return {
    installment_number: Number(item.installment_number || 0),
    month: Number(item.month || 0),
    due_cycle_year: item.due_cycle_year !== undefined ? Number(item.due_cycle_year) : 0,
    month_label: clampStr(item.month_label || '', 40),
    principal_cents: Number(item.principal_cents || 0),
    interest_cents: Number(item.interest_cents || 0),
    prior_interest_cents: Number(item.prior_interest_cents || 0),
    total_due_cents: Number(item.total_due_cents || 0),
    remaining_principal_after_cents: Number(item.remaining_principal_after_cents || 0),
    status: item.status || 'pendiente',
    paid_principal_cents: Number(item.paid_principal_cents || 0),
    paid_interest_cents: Number(item.paid_interest_cents || 0),
  };
}

function sanitizeLoanSchedule(sch: DisbursedLoanSchedule): DisbursedLoanSchedule {
  return {
    loan_request_id: Number(sch.loan_request_id || 0),
    digital_confirmation_code: clampStr(sch.digital_confirmation_code || '', 40),
    disbursement_month: Number(sch.disbursement_month || 0),
    approved_cents: Number(sch.approved_cents || 0),
    total_consolidated_cents:
      sch.total_consolidated_cents !== undefined ? Number(sch.total_consolidated_cents) : Number(sch.approved_cents || 0),
    merged_loans: Array.isArray(sch.merged_loans)
      ? sch.merged_loans.slice(0, 10).map((ml) => ({
          loan_request_id: Number(ml.loan_request_id || 0),
          digital_confirmation_code: clampStr(ml.digital_confirmation_code || '', 40),
          disbursement_month: Number(ml.disbursement_month || 0),
          approved_cents: Number(ml.approved_cents || 0),
        }))
      : [],
    term_months: Number(sch.term_months || 1),
    installments: Array.isArray(sch.installments)
      ? sch.installments.slice(0, 36).map(sanitizeInstallment)
      : [],
  };
}

export async function buildMemberPortalSnapshot(
  uid: string,
  portalId: string,
  state: FullAppState,
  summary: MemberFinancialSummary
): Promise<MemberPortalSnapshot> {
  const member = summary.member;
  const memberId = member.id;

  const monthlyShares: Record<string, number> = {};
  for (let m = 1; m <= 12; m++) {
    monthlyShares[String(m)] = Number(summary.monthly_shares?.[m] || 0);
  }

  const sharePurchases: MemberPortalSharePurchase[] = state.share_purchases
    .filter((sp) => sp.member_id === memberId)
    .sort((a, b) => b.month - a.month || b.id - a.id)
    .slice(0, 100)
    .map((sp) => ({
      id: sp.id,
      cycle_year: sp.cycle_year,
      month: sp.month,
      quantity: sp.quantity,
      unit_value_cents: sp.unit_value_cents,
      total_cents: sp.total_cents,
      operation_date: clampStr(sp.operation_date || '', 20),
      payment_method: sp.payment_method,
      observations: clampStr(sp.observations || '', 300),
      is_initial_incorporation: Number(sp.is_initial_incorporation || 0),
    }));

  const loanRequests: MemberPortalLoanRequest[] = state.loan_requests
    .filter((lr) => lr.member_id === memberId)
    .sort((a, b) => b.month - a.month || b.id - a.id)
    .slice(0, 100)
    .map((lr) => ({
      id: lr.id,
      cycle_year: lr.cycle_year,
      month: lr.month,
      requested_cents: lr.requested_cents,
      approved_cents: lr.approved_cents,
      term_months: lr.term_months,
      purpose: clampStr(lr.purpose || '', 200),
      status: lr.status,
      digital_confirmation_code: clampStr(lr.digital_confirmation_code || '', 40),
      disbursed_at: lr.disbursed_at ? clampStr(lr.disbursed_at, 40) : null,
      payment_method: lr.payment_method,
      created_at: clampStr(lr.created_at || '', 40),
    }));

  const loanPayments: MemberPortalLoanPayment[] = state.loan_payments
    .filter((lp) => lp.member_id === memberId)
    .sort((a, b) => b.month - a.month || b.id - a.id)
    .slice(0, 200)
    .map((lp) => ({
      id: lp.id,
      cycle_year: lp.cycle_year,
      month: lp.month,
      amount_cents: lp.amount_cents,
      applied_to_interest_cents: lp.applied_to_interest_cents,
      applied_to_principal_cents: lp.applied_to_principal_cents,
      remaining_principal_cents: lp.remaining_principal_cents,
      remaining_interest_cents: lp.remaining_interest_cents,
      payment_date: clampStr(lp.payment_date || '', 20),
      payment_method: lp.payment_method,
      operation_number: clampStr(lp.operation_number || '', 60),
      observations: clampStr(lp.observations || '', 300),
    }));

  const attendance: MemberPortalAttendance[] = state.attendance
    .filter((att) => att.member_id === memberId)
    .sort((a, b) => a.month - b.month || a.id - b.id)
    .slice(0, 24)
    .map((att) => ({
      id: att.id,
      cycle_year: att.cycle_year,
      month: att.month,
      status: att.status,
      fine_cents: att.fine_cents,
      fine_paid: att.fine_paid,
      fine_paid_date: att.fine_paid_date ? clampStr(att.fine_paid_date, 20) : null,
      fine_payment_method: att.fine_payment_method || null,
      justification_reason: clampStr(att.justification_reason || '', 300),
    }));

  const liqRow = state.liquidations.find((l) => l.member_id === memberId && l.cycle_year === state.cycle.year);
  const liquidation: MemberPortalLiquidation | null = liqRow
    ? {
        cycle_year: liqRow.cycle_year,
        total_shares: liqRow.total_shares,
        share_capital_cents: liqRow.share_capital_cents,
        shares_months_score: liqRow.shares_months_score,
        participation_pct: liqRow.participation_pct,
        profit_share_cents: liqRow.profit_share_cents,
        pending_interest_deducted_cents: liqRow.pending_interest_deducted_cents,
        pending_principal_deducted_cents: liqRow.pending_principal_deducted_cents,
        net_payout_cents: liqRow.net_payout_cents,
        carry_over_principal_debt_cents: liqRow.carry_over_principal_debt_cents,
        carry_over_interest_debt_cents: liqRow.carry_over_interest_debt_cents,
        status: liqRow.status,
        payment_method: liqRow.payment_method || null,
        payment_date: liqRow.payment_date ? clampStr(liqRow.payment_date, 20) : null,
        operation_number: liqRow.operation_number ? clampStr(liqRow.operation_number, 60) : null,
        voucher_ref: liqRow.voucher_ref ? clampStr(liqRow.voucher_ref, 60) : null,
      }
    : null;

  const fullName = clampStr(`${member.first_names || ''} ${member.last_names || ''}`.trim() || `Socio #${memberId}`, 200);
  const safeStatus: MemberStatus = VALID_MEMBER_STATUSES.has(member.status) ? member.status : 'activo';
  const safeCycleStatus: 'abierto' | 'cerrado' = state.cycle.status === 'cerrado' ? 'cerrado' : 'abierto';
  const safeJoinDate = clampStr(String(member.join_date || '').trim() || `${safeNum(state.cycle.year, 2026)}-01-01`, 20);
  const safeWithdrawalDate =
    member.withdrawal_date && String(member.withdrawal_date).trim()
      ? clampStr(String(member.withdrawal_date).trim(), 20)
      : null;

  const corePayload = {
    ownerUid: clampStr(uid, 128),
    portal_id: portalId,
    member_id: safeNum(memberId, 0),
    organization_name: clampStr(String(state.organization.name || '').trim() || 'UNICA', 120),
    organization_logo_url: clampStr(state.organization.logo_url || '', 300),
    cycle_year: safeNum(state.cycle.year, 2026),
    cycle_status: safeCycleStatus,
    share_value_cents: safeNum(state.organization.share_value_cents, 1000),
    monthly_min_shares: safeNum(state.organization.monthly_min_shares, 10),
    monthly_interest_rate: safeNum(state.organization.monthly_interest_rate, 0.03),
    member_code: clampStr(String(member.code || '').trim() || `S-${memberId}`, 30),
    full_name: fullName,
    status: safeStatus,
    join_date: safeJoinDate,
    withdrawal_date: safeWithdrawalDate,
    phone_masked: clampStr(maskPhone(member.phone), 30),
    prior_year_shares: safeNum(summary.prior_year_shares, 0),
    cycle_shares: safeNum(summary.cycle_shares, 0),
    total_shares: safeNum(summary.total_shares, 0),
    share_capital_cents: safeNum(summary.share_capital_cents, 0),
    shares_months_score: safeNum(summary.shares_months_score, 0),
    monthly_shares: monthlyShares,
    meets_min_compliance: Boolean(summary.meets_min_compliance),
    principal_balance_cents: safeNum(summary.principal_balance_cents, 0),
    pending_interest_cents: safeNum(summary.pending_interest_cents, 0),
    total_debt_cents: safeNum(summary.total_debt_cents, 0),
    pending_fines_cents: safeNum(summary.pending_fines_cents, 0),
    paid_fines_cents: safeNum(summary.paid_fines_cents, 0),
    indicative_min_loan_cents: safeNum(summary.indicative_min_loan_cents, 0),
    indicative_max_loan_cents: safeNum(summary.indicative_max_loan_cents, 0),
    frozen_on_withdrawal: Boolean(summary.frozen_on_withdrawal),
    opening_schedule: (summary.opening_schedule || []).slice(0, 36).map(sanitizeInstallment),
    loan_schedules: (summary.loan_schedules || []).slice(0, 50).map(sanitizeLoanSchedule),
    share_purchases: sharePurchases,
    loan_requests: loanRequests,
    loan_payments: loanPayments,
    attendance,
    liquidation,
    portal_visibility: normalizeMemberPortalVisibility(state.organization.portal_visibility),
  };

  const contentHash = (await sha256Hex(JSON.stringify(corePayload))).slice(0, 64);

  return {
    ...corePayload,
    content_hash: contentHash,
    synced_at: clampStr(new Date().toISOString(), 40),
  };
}

async function ensurePortalCacheLoaded(uid: string): Promise<CachedOrgPortals> {
  const existing = portalCacheByUid.get(uid);
  if (existing?.loaded) return existing;

  const hashesByPortalId = new Map<string, string>();
  try {
    const q = query(collection(db, 'member_portals'), where('ownerUid', '==', uid));
    const snap = await getDocs(q);
    for (const d of snap.docs) {
      const data = d.data() as { content_hash?: string };
      hashesByPortalId.set(d.id, String(data.content_hash || ''));
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'member_portals');
  }

  const cache: CachedOrgPortals = { loaded: true, hashesByPortalId };
  portalCacheByUid.set(uid, cache);
  return cache;
}

export interface PortalSyncResult {
  syncedCount: number;
  failedCount: number;
}

/**
 * Synchronizes individual read-only member portal documents in /member_portals/{portalId}
 * for the active cycle. Uses content_hash diffing so unchanged snapshots cause 0 writes.
 */
export async function syncMemberPortalsToFirestore(
  uid: string,
  state: FullAppState
): Promise<PortalSyncResult> {
  const cache = await ensurePortalCacheLoaded(uid);
  let syncedCount = 0;
  let failedCount = 0;

  // Deduplicate by normalized phone, prioritizing active members over retired records
  const chosenByPortalId = new Map<string, MemberFinancialSummary>();
  for (const summary of state.member_summaries) {
    const portalId = await computeMemberPortalId(summary.member.phone);
    if (!portalId) continue;

    const current = chosenByPortalId.get(portalId);
    if (!current || statusPriority(summary.member.status) > statusPriority(current.member.status)) {
      chosenByPortalId.set(portalId, summary);
    }
  }

  const desiredSnapshots = new Map<string, MemberPortalSnapshot>();
  for (const [portalId, summary] of chosenByPortalId.entries()) {
    const snap = await buildMemberPortalSnapshot(uid, portalId, state, summary);
    desiredSnapshots.set(portalId, snap);
  }

  // Delete obsolete portals (member deleted or phone changed/removed)
  for (const existingPortalId of Array.from(cache.hashesByPortalId.keys())) {
    if (!desiredSnapshots.has(existingPortalId)) {
      try {
        await deleteDoc(doc(db, 'member_portals', existingPortalId));
        cache.hashesByPortalId.delete(existingPortalId);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('Missing or insufficient permissions') || msg.includes('permission-denied')) {
          console.warn(`No se pudo eliminar portal obsoleto ${existingPortalId}:`, msg);
          cache.hashesByPortalId.delete(existingPortalId);
        } else {
          handleFirestoreError(err, OperationType.DELETE, `member_portals/${existingPortalId}`);
        }
      }
    }
  }

  // Create new or update changed portals
  for (const [portalId, snapshot] of desiredSnapshots.entries()) {
    const prevHash = cache.hashesByPortalId.get(portalId);
    if (prevHash === snapshot.content_hash) continue;

    const docRef = doc(db, 'member_portals', portalId);
    const { ownerUid: _o, portal_id: _p, ...updatableFields } = snapshot;
    void _o;
    void _p;

    const writeFresh = async () => {
      await setDoc(docRef, {
        ...snapshot,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      cache.hashesByPortalId.set(portalId, snapshot.content_hash);
      syncedCount += 1;
    };

    const writeUpdate = async () => {
      await updateDoc(docRef, {
        ...updatableFields,
        updatedAt: serverTimestamp(),
      });
      cache.hashesByPortalId.set(portalId, snapshot.content_hash);
      syncedCount += 1;
    };

    const isPermissionError = (e: unknown): boolean => {
      const msg = e instanceof Error ? e.message : String(e);
      return msg.includes('Missing or insufficient permissions') || msg.includes('permission-denied');
    };

    const recoverOrThrow = async (err: unknown, op: OperationType) => {
      let existingSnap;
      try {
        existingSnap = await getDocFromServer(docRef);
      } catch (readErr) {
        if (isPermissionError(err) || isPermissionError(readErr)) {
          console.warn(`No se pudo verificar member_portals/${portalId}:`, readErr);
          failedCount += 1;
          return;
        }
        handleFirestoreError(err, op, `member_portals/${portalId}`);
      }

      if (!existingSnap.exists()) {
        if (op === OperationType.UPDATE) {
          try {
            await writeFresh();
            return;
          } catch (retryErr) {
            if (isPermissionError(retryErr)) {
              console.warn(`No se pudo recrear member_portals/${portalId}:`, retryErr);
              failedCount += 1;
              return;
            }
            handleFirestoreError(retryErr, OperationType.CREATE, `member_portals/${portalId}`);
          }
        }
        if (isPermissionError(err)) {
          console.warn(`No se pudo crear member_portals/${portalId}:`, err);
          failedCount += 1;
          return;
        }
        handleFirestoreError(err, op, `member_portals/${portalId}`);
      }

      const existingData = existingSnap.data() as Record<string, unknown> | undefined;
      const existingOwnerUid = typeof existingData?.ownerUid === 'string' ? existingData.ownerUid : undefined;
      if (existingOwnerUid === uid) {
        const existingKeys = Object.keys(existingData || {});
        const hasUnexpectedKeys = existingKeys.some((k) => !ALLOWED_PORTAL_DOC_KEYS.has(k));
        const missingRequiredKey = REQUIRED_PORTAL_DOC_KEYS.some((k) => !(k in (existingData || {})));
        const portalIdMismatch = existingData?.portal_id !== portalId;
        const missingCreatedAt = existingData?.createdAt == null;
        const needsCleanRecreate =
          hasUnexpectedKeys || missingRequiredKey || portalIdMismatch || missingCreatedAt;

        if (op === OperationType.CREATE && !needsCleanRecreate) {
          try {
            await writeUpdate();
            return;
          } catch (updateErr) {
            if (isPermissionError(updateErr)) {
              console.warn(`No se pudo actualizar member_portals/${portalId}:`, updateErr);
              failedCount += 1;
              return;
            }
            handleFirestoreError(updateErr, OperationType.UPDATE, `member_portals/${portalId}`);
          }
        } else if (!needsCleanRecreate) {
          if (isPermissionError(err)) {
            console.warn(`No se pudo actualizar member_portals/${portalId}:`, err);
            failedCount += 1;
            return;
          }
          handleFirestoreError(err, op, `member_portals/${portalId}`);
        }

        // Existing doc owned by uid has obsolete/unexpected keys (e.g. prior schema) or missing metadata:
        // recreate cleanly only after verifying replacement snapshot matches Firestore rules.
        if (isSnapshotSchemaSafe(snapshot)) {
          try {
            await deleteDoc(docRef);
            await writeFresh();
            return;
          } catch (reclaimErr) {
            if (isPermissionError(reclaimErr)) {
              console.warn(`No se pudo recrear portal heredado member_portals/${portalId}:`, reclaimErr);
              failedCount += 1;
              return;
            }
            handleFirestoreError(reclaimErr, op, `member_portals/${portalId}`);
          }
        }
        failedCount += 1;
        return;
      }

      console.warn(
        `Omitiendo sincronización de member_portals/${portalId}: el documento pertenece a otra organización (${existingOwnerUid || 'desconocido'}).`
      );
      failedCount += 1;
    };

    if (prevHash === undefined) {
      try {
        await writeFresh();
      } catch (err) {
        await recoverOrThrow(err, OperationType.CREATE);
      }
    } else {
      try {
        await writeUpdate();
      } catch (err) {
        await recoverOrThrow(err, OperationType.UPDATE);
      }
    }
  }

  return { syncedCount, failedCount };
}

export async function clearAllMemberPortalsForOrg(uid: string): Promise<void> {
  try {
    const q = query(collection(db, 'member_portals'), where('ownerUid', '==', uid));
    const snap = await getDocs(q);
    for (const d of snap.docs) {
      await deleteDoc(d.ref);
    }
    portalCacheByUid.set(uid, { loaded: true, hashesByPortalId: new Map() });
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, 'member_portals');
  }
}

export async function fetchMemberPortalById(portalId: string): Promise<MemberPortalSnapshot> {
  try {
    const docRef = doc(db, 'member_portals', portalId);
    let snap;
    try {
      snap = await getDocFromServer(docRef);
    } catch {
      snap = await getDoc(docRef);
    }
    if (!snap.exists()) {
      throw new Error(
        'No se encontró un socio registrado con ese teléfono, o la directiva aún no ha sincronizado el padrón.'
      );
    }
    return snap.data() as MemberPortalSnapshot;
  } catch (err) {
    if (err instanceof Error && err.message.includes('No se encontró un socio registrado')) {
      throw err;
    }
    handleFirestoreError(err, OperationType.GET, `member_portals/${portalId}`);
  }
}

export async function fetchMemberPortalByPhone(
  rawPhone: string
): Promise<{ portal: MemberPortalSnapshot; portalId: string }> {
  const digits = normalizeMemberPhone(rawPhone);
  if (digits.length < 6) {
    throw new Error('Ingrese un número de teléfono válido (mínimo 6 dígitos).');
  }
  const portalId = await computeMemberPortalId(digits);
  if (!portalId) {
    throw new Error('Ingrese un número de teléfono válido.');
  }
  const portal = await fetchMemberPortalById(portalId);
  return { portal, portalId };
}
