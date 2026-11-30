import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import type {
  AnnualLiquidation,
  AttendanceRecord,
  AttendanceStatus,
  AuditCorrection,
  AuthSession,
  BoardDieta,
  BoardRole,
  BoardUser,
  Cycle,
  FullAppState,
  InterestAccrual,
  LoanAccount,
  LoanPayment,
  LoanRequest,
  Meeting,
  MeetingAgreement,
  Member,
  OccasionalExpense,
  OrganizationConfig,
  PaymentMethod,
  SharePurchase,
  TreasurerCashCount,
} from '../types';
import {
  CARRY_OVER_DEBT_INSTALLMENTS,
  checkDietaMonthAllowed,
  checkLoanRequestMonthAllowed,
  checkMemberMonthlyLoanLimit,
  checkPreviousMonthCashClosed,
  computeAnnualCloseScenario,
  computeFullAppState,
  computeLoanAccountStateForMember,
  computePrincipalAtStartOfMonth,
  DEFAULT_MEMBER_PORTAL_VISIBILITY,
  normalizeMemberPortalVisibility,
  type EarlyWithdrawal,
  type UnicaRawCollections,
} from './unicaEngine';
import {
  clearAllMemberPortalsForOrg,
  syncMemberPortalsToFirestore,
} from './memberPortal';

interface StoredBoardUser extends BoardUser {
  password_hash: string;
}

interface StoredSession {
  ownerUid: string;
  user_id: number;
  full_name: string;
  role: BoardRole;
  username: string;
  device_id: string;
  device_label: string;
  created_at_iso: string;
  last_seen_at_iso: string;
}

const DEFAULT_LOGO_URL = '/src/assets/images/unica_emblem_1795116724626.jpg';

function clamp(val: unknown, maxLen: number): string {
  return String(val ?? '').slice(0, maxLen);
}

function getUidOrThrow(): string {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Debe iniciar sesión con Google para acceder a los datos persistentes.');
  }
  return user.uid;
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function hashBoardPassword(password: string): Promise<string> {
  const saltBytes = new Uint8Array(12);
  crypto.getRandomValues(saltBytes);
  const salt = Array.from(saltBytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  const hash = await sha256Hex(`${salt}:${password}`);
  return `${salt}:${hash}`;
}

async function verifyBoardPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, original] = parts;
  const computed = await sha256Hex(`${salt}:${password}`);
  return computed === original;
}

function nextId(items: { id: number }[]): number {
  let max = 0;
  for (const item of items) {
    if (typeof item.id === 'number' && item.id > max) max = item.id;
  }
  return max + 1;
}

function formatMemberCode(seq: number): string {
  const safeSeq = Math.max(1, Math.floor(seq));
  return `S${String(safeSeq).padStart(2, '0')}`;
}

function parseMemberCodeNumber(code: string): number | null {
  const trimmed = String(code || '').trim();
  const socMatch = trimmed.match(/^S[O0]C-?0*(\d+)$/i);
  if (socMatch) return parseInt(socMatch[1], 10);
  const sMatch = trimmed.match(/^S0*(\d+)$/i);
  if (sMatch) return parseInt(sMatch[1], 10);
  return null;
}

function nextAvailableMemberCode(members: { code: string }[]): string {
  const used = new Set(members.map((m) => m.code.trim().toLowerCase()).filter(Boolean));
  let maxNum = 0;
  for (const m of members) {
    const parsed = parseMemberCodeNumber(m.code);
    if (parsed !== null && parsed > maxNum) {
      maxNum = parsed;
    }
  }
  let candidate = maxNum + 1;
  while (used.has(formatMemberCode(candidate).toLowerCase())) {
    candidate += 1;
  }
  return formatMemberCode(candidate);
}

async function normalizeLegacyMemberCodes(uid: string, members: Member[]): Promise<void> {
  if (members.length === 0) return;

  const sorted = [...members].sort((a, b) => a.id - b.id);
  const usedCodes = new Set<string>();
  const pending: { member: Member; desiredSeq: number | null }[] = [];

  for (const m of sorted) {
    const trimmed = String(m.code || '').trim();
    const legacyMatch = trimmed.match(/^S[O0]C-?0*(\d+)$/i);
    const shortSMatch = trimmed.match(/^S0*(\d+)$/i);

    if (legacyMatch) {
      pending.push({ member: m, desiredSeq: Math.max(1, parseInt(legacyMatch[1], 10)) });
    } else if (shortSMatch) {
      const normalized = formatMemberCode(parseInt(shortSMatch[1], 10));
      if (normalized !== trimmed) {
        pending.push({ member: m, desiredSeq: Math.max(1, parseInt(shortSMatch[1], 10)) });
      } else {
        usedCodes.add(trimmed.toLowerCase());
      }
    } else if (!trimmed) {
      pending.push({ member: m, desiredSeq: null });
    } else {
      usedCodes.add(trimmed.toLowerCase());
    }
  }

  if (pending.length === 0) return;

  const updates: { member: Member; nextCode: string }[] = [];
  let fallbackSeq = 1;
  for (const item of pending) {
    let seq = item.desiredSeq ?? fallbackSeq;
    while (usedCodes.has(formatMemberCode(seq).toLowerCase())) {
      seq += 1;
    }
    const nextCode = formatMemberCode(seq);
    usedCodes.add(nextCode.toLowerCase());
    if (seq >= fallbackSeq) fallbackSeq = seq + 1;
    item.member.code = nextCode;
    updates.push({ member: item.member, nextCode });
  }

  try {
    for (let i = 0; i < updates.length; i += 400) {
      const batch = writeBatch(db);
      for (const u of updates.slice(i, i + 400)) {
        batch.update(doc(db, 'organizations', uid, 'members', String(u.member.id)), {
          code: u.nextCode,
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `organizations/${uid}/members`);
  }
}

function stripFirestoreMeta<T>(data: DocumentData): T {
  const copy = { ...data };
  delete copy.ownerUid;
  delete copy.createdAt;
  delete copy.updatedAt;
  return copy as T;
}

async function listSubcollection<T>(uid: string, sub: string): Promise<T[]> {
  const path = `organizations/${uid}/${sub}`;
  try {
    const q = query(collection(db, 'organizations', uid, sub), where('ownerUid', '==', uid));
    const snap = await getDocs(q);
    return snap.docs.map((d) => stripFirestoreMeta<T>(d.data()));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

const DEFAULT_BOARD_USERS: {
  id: number;
  username: string;
  password: string;
  full_name: string;
  role: BoardRole;
  dni: string;
  phone: string;
}[] = [
  {
    id: 1,
    username: 'presidente',
    password: 'Presidente2026!',
    full_name: 'Elena Huamán Quispe',
    role: 'presidente',
    dni: '40123456',
    phone: '987654321',
  },
  {
    id: 2,
    username: 'tesorero',
    password: 'Tesorero2026!',
    full_name: 'Marco Antonio Silva Ramos',
    role: 'tesorero',
    dni: '41234567',
    phone: '987112233',
  },
  {
    id: 3,
    username: 'secretario',
    password: 'Secretario2026!',
    full_name: 'Lucía Flores Mendoza',
    role: 'secretario',
    dni: '42345678',
    phone: '987445566',
  },
];

async function seedDefaultBoardUsers(uid: string): Promise<void> {
  const batch = writeBatch(db);
  for (const u of DEFAULT_BOARD_USERS) {
    const password_hash = await hashBoardPassword(u.password);
    batch.set(doc(db, 'organizations', uid, 'board_users', String(u.id)), {
      ownerUid: uid,
      id: u.id,
      username: u.username,
      password_hash,
      full_name: u.full_name,
      role: u.role,
      dni: u.dni,
      phone: u.phone,
      active: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }
  await batch.commit();
}

export async function ensureOrgInitialized(uid: string): Promise<void> {
  const orgPath = `organizations/${uid}`;
  const orgRef = doc(db, 'organizations', uid);
  let orgSnap;
  try {
    orgSnap = await getDoc(orgRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, orgPath);
  }

  try {
    if (!orgSnap.exists()) {
      await setDoc(orgRef, {
        ownerUid: uid,
        id: 1,
        name: 'UNICA',
        ruc_or_code: 'UNICA-2026',
        location: 'Perú',
        share_value_cents: 1000,
        monthly_min_shares: 10,
        initial_min_shares: 50,
        monthly_interest_rate: 0.03,
        absence_fine_cents: 500,
        default_dieta_cents: 1000,
        current_cycle_year: 2026,
        logo_url: DEFAULT_LOGO_URL,
        portal_visibility: { ...DEFAULT_MEMBER_PORTAL_VISIBILITY },
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    const existingBoard = await listSubcollection<StoredBoardUser>(uid, 'board_users');
    if (existingBoard.length === 0) {
      await seedDefaultBoardUsers(uid);
    }

    const existingCycles = await listSubcollection<Cycle>(uid, 'cycles');
    if (existingCycles.length === 0) {
      await setDoc(doc(db, 'organizations', uid, 'cycles', '1'), {
        ownerUid: uid,
        id: 1,
        year: 2026,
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
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, orgPath);
  }
}

async function loadRawCollections(uid: string): Promise<UnicaRawCollections & { stored_board_users: StoredBoardUser[] }> {
  await ensureOrgInitialized(uid);

  const orgRef = doc(db, 'organizations', uid);
  let orgSnap;
  try {
    orgSnap = await getDoc(orgRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `organizations/${uid}`);
  }
  const organization = stripFirestoreMeta<OrganizationConfig>(orgSnap.data()!);
  organization.portal_visibility = normalizeMemberPortalVisibility(organization.portal_visibility);

  const [
    stored_board_users,
    cycles,
    members,
    share_purchases,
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
    early_withdrawals,
    audit_corrections,
  ] = await Promise.all([
    listSubcollection<StoredBoardUser>(uid, 'board_users'),
    listSubcollection<Cycle>(uid, 'cycles'),
    listSubcollection<Member>(uid, 'members'),
    listSubcollection<SharePurchase>(uid, 'share_purchases'),
    listSubcollection<LoanAccount>(uid, 'loan_accounts'),
    listSubcollection<LoanRequest>(uid, 'loan_requests'),
    listSubcollection<LoanPayment>(uid, 'loan_payments'),
    listSubcollection<InterestAccrual>(uid, 'interest_accruals'),
    listSubcollection<Meeting>(uid, 'meetings'),
    listSubcollection<TreasurerCashCount>(uid, 'treasurer_counts'),
    listSubcollection<AttendanceRecord>(uid, 'attendance'),
    listSubcollection<BoardDieta>(uid, 'dietas'),
    listSubcollection<OccasionalExpense>(uid, 'expenses'),
    listSubcollection<MeetingAgreement>(uid, 'agreements'),
    listSubcollection<AnnualLiquidation>(uid, 'liquidations'),
    listSubcollection<EarlyWithdrawal>(uid, 'early_withdrawals'),
    listSubcollection<AuditCorrection>(uid, 'audit_corrections'),
  ]);

  await normalizeLegacyMemberCodes(uid, members);

  const board_users: BoardUser[] = stored_board_users.map((u) => ({
    id: u.id,
    username: u.username,
    full_name: u.full_name,
    role: u.role,
    dni: u.dni,
    phone: u.phone,
    active: u.active,
  }));

  return {
    organization,
    board_users,
    stored_board_users,
    cycles,
    members,
    share_purchases,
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
    early_withdrawals,
    audit_corrections,
  };
}

async function syncLoanAccountToFirestore(
  uid: string,
  memberId: number,
  raw: UnicaRawCollections,
  cycleYear: number
) {
  const computed = computeLoanAccountStateForMember(memberId, raw, cycleYear);
  const existing = raw.loan_accounts.find((la) => la.member_id === memberId);

  if (existing) {
    const path = `organizations/${uid}/loan_accounts/${existing.id}`;
    try {
      await updateDoc(doc(db, 'organizations', uid, 'loan_accounts', String(existing.id)), {
        principal_balance_cents: computed.principal_balance_cents,
        interest_bearing_principal_cents: computed.interest_bearing_principal_cents,
        pending_disbursement_principal_cents: computed.pending_disbursement_principal_cents,
        pending_interest_cents: computed.pending_interest_cents,
        total_disbursed_cycle_cents: computed.total_disbursed_cycle_cents,
        total_principal_paid_cycle_cents: computed.total_principal_paid_cycle_cents,
        total_interest_accrued_cycle_cents: computed.total_interest_accrued_cycle_cents,
        total_interest_paid_cycle_cents: computed.total_interest_paid_cycle_cents,
        frozen_on_withdrawal: computed.frozen_on_withdrawal,
        frozen_date: computed.frozen_date,
        last_interest_month_key: computed.last_interest_month_key,
        updated_at: computed.updated_at,
        updatedAt: serverTimestamp(),
      });
      Object.assign(existing, computed);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  } else {
    const newId = nextId(raw.loan_accounts);
    const path = `organizations/${uid}/loan_accounts/${newId}`;
    const newAcct: LoanAccount = { id: newId, ...computed };
    try {
      await setDoc(doc(db, 'organizations', uid, 'loan_accounts', String(newId)), {
        ownerUid: uid,
        ...newAcct,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      raw.loan_accounts.push(newAcct);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  // Persist updated payment splits for this member in this cycle
  for (const pay of raw.loan_payments.filter((p) => p.member_id === memberId && p.cycle_year === cycleYear)) {
    const pPath = `organizations/${uid}/loan_payments/${pay.id}`;
    try {
      await updateDoc(doc(db, 'organizations', uid, 'loan_payments', String(pay.id)), {
        applied_to_interest_cents: pay.applied_to_interest_cents,
        applied_to_principal_cents: pay.applied_to_principal_cents,
        remaining_principal_cents: pay.remaining_principal_cents,
        remaining_interest_cents: pay.remaining_interest_cents,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, pPath);
    }
  }
}

async function ensureMeetingInFirestore(
  uid: string,
  raw: UnicaRawCollections,
  cycleYear: number,
  month: number,
  createdByName: string,
  deviceLabel: string,
  offlineRecorded = 0
): Promise<Meeting> {
  const existing = raw.meetings.find((m) => m.cycle_year === cycleYear && m.month === month);
  if (existing) return existing;

  const newId = nextId(raw.meetings);
  const meetingDate = `${cycleYear}-${String(month).padStart(2, '0')}-15`;
  const meeting: Meeting = {
    id: newId,
    cycle_year: cycleYear,
    month,
    meeting_date: meetingDate,
    status: 'abierta',
    agenda_notes: 'Reunión ordinaria mensual',
    president_approved: 0,
    treasurer_approved: 0,
    secretary_approved: 0,
    closed_at: null,
    needs_review: 0,
    offline_recorded: offlineRecorded,
    created_by_name: clamp(createdByName, 120),
    device_label: clamp(deviceLabel, 80),
  };

  const path = `organizations/${uid}/meetings/${newId}`;
  try {
    await setDoc(doc(db, 'organizations', uid, 'meetings', String(newId)), {
      ownerUid: uid,
      ...meeting,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    raw.meetings.push(meeting);
    return meeting;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

async function executeUnicaAction(
  uid: string,
  actionType: string,
  payload: Record<string, unknown>,
  user: BoardUser,
  deviceId: string,
  deviceLabel: string,
  raw: UnicaRawCollections
): Promise<Record<string, unknown>> {
  const org = raw.organization;
  const cycleYear = Number(payload.cycle_year || org.current_cycle_year);
  const now = new Date().toISOString();

  switch (actionType) {
    case 'create_member': {
      const first_names = clamp(String(payload.first_names || '').trim(), 100);
      const last_names = clamp(String(payload.last_names || '').trim(), 100);
      const dni = clamp(String(payload.dni || '').trim(), 20);
      const phone = clamp(String(payload.phone || '').trim(), 30);
      const address = clamp(String(payload.address || '').trim(), 200);
      const request_date = clamp(String(payload.request_date || now.slice(0, 10)), 20);
      const approval_date = clamp(String(payload.approval_date || now.slice(0, 10)), 20);
      const approved_by = clamp(String(payload.approved_by || 'Directiva (2/3 votos)'), 120);
      const join_date = clamp(String(payload.join_date || now.slice(0, 10)), 20);
      const observations = clamp(String(payload.observations || ''), 500);
      const initial_shares =
        payload.initial_shares !== undefined && payload.initial_shares !== null && payload.initial_shares !== ''
          ? Math.round(Number(payload.initial_shares) * 10000) / 10000
          : org.initial_min_shares;
      const payment_method = (String(payload.payment_method || 'efectivo') as PaymentMethod);

      if (!first_names || !last_names || !dni) {
        throw new Error('Nombres, apellidos y DNI son obligatorios.');
      }
      if (!Number.isFinite(initial_shares) || initial_shares < 0) {
        throw new Error('La cantidad de acciones iniciales no puede ser negativa.');
      }

      const memberId = nextId(raw.members);
      const rawCodeInput = clamp(String(payload.code || '').trim(), 30);
      const code = rawCodeInput || nextAvailableMemberCode(raw.members);
      const joinMonth = Math.min(12, Math.max(1, parseInt(join_date.split('-')[1] || '1', 10)));
      const joinYear = parseInt(join_date.split('-')[0] || String(cycleYear), 10);

      const newMember: Member = {
        id: memberId,
        code,
        first_names,
        last_names,
        dni,
        phone,
        address,
        request_date,
        approval_date,
        approved_by,
        join_date,
        status: 'activo',
        withdrawal_date: null,
        observations,
        created_by_name: clamp(user.full_name, 120),
        device_label: clamp(deviceLabel, 80),
      };

      const acctId = nextId(raw.loan_accounts);
      const newAcct: LoanAccount = {
        id: acctId,
        member_id: memberId,
        principal_balance_cents: 0,
        interest_bearing_principal_cents: 0,
        pending_disbursement_principal_cents: 0,
        pending_interest_cents: 0,
        total_disbursed_cycle_cents: 0,
        total_principal_paid_cycle_cents: 0,
        total_interest_accrued_cycle_cents: 0,
        total_interest_paid_cycle_cents: 0,
        frozen_on_withdrawal: 0,
        frozen_date: null,
        last_interest_month_key: null,
        updated_at: now,
      };

      try {
        await setDoc(doc(db, 'organizations', uid, 'members', String(memberId)), {
          ownerUid: uid,
          ...newMember,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        raw.members.push(newMember);

        await setDoc(doc(db, 'organizations', uid, 'loan_accounts', String(acctId)), {
          ownerUid: uid,
          ...newAcct,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        raw.loan_accounts.push(newAcct);

        if (initial_shares > 0) {
          const spId = nextId(raw.share_purchases);
          const totalCents = Math.round(initial_shares * org.share_value_cents);
          const initialNote = clamp(
            initial_shares < org.initial_min_shares
              ? `Compra inicial de incorporación (${initial_shares} acc., menor al mínimo referencial de ${org.initial_min_shares})`
              : 'Compra inicial obligatoria (incluye compra mínima del primer mes)',
            400
          );
          const newSp: SharePurchase = {
            id: spId,
            member_id: memberId,
            cycle_year: joinYear,
            month: joinMonth,
            quantity: initial_shares,
            unit_value_cents: org.share_value_cents,
            total_cents: totalCents,
            operation_date: join_date,
            payment_method,
            observations: initialNote,
            is_initial_incorporation: 1,
            created_by_user_id: user.id,
            created_by_name: clamp(user.full_name, 120),
            created_by_role: user.role,
            device_id: clamp(deviceId, 80),
            device_label: clamp(deviceLabel, 80),
            created_at: now,
          };
          await setDoc(doc(db, 'organizations', uid, 'share_purchases', String(spId)), {
            ownerUid: uid,
            ...newSp,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          raw.share_purchases.push(newSp);
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `organizations/${uid}/members/${memberId}`);
      }

      return { memberId, code };
    }

    case 'import_members': {
      const entries = Array.isArray(payload.members) ? (payload.members as Record<string, unknown>[]) : [];
      const skipDuplicates = payload.skip_duplicates !== false;
      if (entries.length === 0) {
        throw new Error('No se recibieron socios para importar.');
      }

      const existingDnis = new Set(raw.members.map((m) => m.dni.trim().toLowerCase()).filter(Boolean));
      const existingCodes = new Set(raw.members.map((m) => m.code.trim().toLowerCase()).filter(Boolean));
      let importedCount = 0;
      let skippedCount = 0;
      let nextCodeSeq = 1;
      for (const m of raw.members) {
        const parsed = parseMemberCodeNumber(m.code);
        if (parsed !== null && parsed >= nextCodeSeq) {
          nextCodeSeq = parsed + 1;
        }
      }

      for (const entry of entries) {
        const first_names = clamp(String(entry.first_names || '').trim(), 100);
        const last_names = clamp(String(entry.last_names || '').trim(), 100);
        const dni = clamp(String(entry.dni || '').trim(), 20);
        if (!first_names || !last_names || !dni) {
          throw new Error('Cada socio a importar debe tener Nombres, Apellidos y DNI.');
        }

        const normDni = dni.toLowerCase();
        const rawCode = clamp(String(entry.code || '').trim(), 30);
        const normRawCode = rawCode.toLowerCase();
        if (existingDnis.has(normDni) || (normRawCode && existingCodes.has(normRawCode))) {
          if (skipDuplicates) {
            skippedCount += 1;
            continue;
          }
          throw new Error(`El socio ${first_names} ${last_names} (DNI ${dni}) ya existe.`);
        }

        const phone = clamp(String(entry.phone || '').trim(), 30);
        const address = clamp(String(entry.address || '').trim(), 200);
        const join_date = clamp(String(entry.join_date || '').trim() || now.slice(0, 10), 20);
        const request_date = clamp(String(entry.request_date || '').trim() || join_date, 20);
        const approval_date = clamp(String(entry.approval_date || '').trim() || join_date, 20);
        const approved_by = clamp(String(entry.approved_by || '').trim() || 'Directiva (3/3 votos)', 120);
        const observations = clamp(String(entry.observations || '').trim(), 500);
        const initial_shares =
          entry.initial_shares !== undefined && entry.initial_shares !== null && entry.initial_shares !== ''
            ? Math.max(0, Math.round(Number(entry.initial_shares) * 10000) / 10000)
            : 0;
        if (!Number.isFinite(initial_shares) || initial_shares < 0) {
          throw new Error(`Cantidad de acciones inválida para ${first_names} ${last_names}.`);
        }

        const rawMethod = String(entry.payment_method || 'efectivo');
        const payment_method: PaymentMethod =
          rawMethod === 'transferencia' || rawMethod === 'digital' ? rawMethod : 'efectivo';

        const memberId = nextId(raw.members);
        let code = rawCode;
        if (!code) {
          while (existingCodes.has(formatMemberCode(nextCodeSeq).toLowerCase())) {
            nextCodeSeq += 1;
          }
          code = formatMemberCode(nextCodeSeq);
          nextCodeSeq += 1;
        }
        existingDnis.add(normDni);
        existingCodes.add(code.toLowerCase());

        const joinMonth = Math.min(12, Math.max(1, parseInt(join_date.split('-')[1] || '1', 10) || 1));
        const joinYear = parseInt(join_date.split('-')[0] || String(cycleYear), 10) || cycleYear;

        const newMember: Member = {
          id: memberId,
          code,
          first_names,
          last_names,
          dni,
          phone,
          address,
          request_date,
          approval_date,
          approved_by,
          join_date,
          status: 'activo',
          withdrawal_date: null,
          observations,
          created_by_name: clamp(user.full_name, 120),
          device_label: clamp(deviceLabel, 80),
        };

        const acctId = nextId(raw.loan_accounts);
        const newAcct: LoanAccount = {
          id: acctId,
          member_id: memberId,
          principal_balance_cents: 0,
          interest_bearing_principal_cents: 0,
          pending_disbursement_principal_cents: 0,
          pending_interest_cents: 0,
          total_disbursed_cycle_cents: 0,
          total_principal_paid_cycle_cents: 0,
          total_interest_accrued_cycle_cents: 0,
          total_interest_paid_cycle_cents: 0,
          frozen_on_withdrawal: 0,
          frozen_date: null,
          last_interest_month_key: null,
          updated_at: now,
        };

        try {
          await setDoc(doc(db, 'organizations', uid, 'members', String(memberId)), {
            ownerUid: uid,
            ...newMember,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          raw.members.push(newMember);

          await setDoc(doc(db, 'organizations', uid, 'loan_accounts', String(acctId)), {
            ownerUid: uid,
            ...newAcct,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          raw.loan_accounts.push(newAcct);

          if (initial_shares > 0) {
            const spId = nextId(raw.share_purchases);
            const totalCents = Math.round(initial_shares * org.share_value_cents);
            const initialNote = clamp(
              initial_shares < org.initial_min_shares
                ? `Compra inicial importada (${initial_shares} acc., menor al mínimo referencial de ${org.initial_min_shares})`
                : 'Compra inicial obligatoria (importación Excel)',
              400
            );
            const newSp: SharePurchase = {
              id: spId,
              member_id: memberId,
              cycle_year: joinYear,
              month: joinMonth,
              quantity: initial_shares,
              unit_value_cents: org.share_value_cents,
              total_cents: totalCents,
              operation_date: join_date,
              payment_method,
              observations: initialNote,
              is_initial_incorporation: 1,
              created_by_user_id: user.id,
              created_by_name: clamp(user.full_name, 120),
              created_by_role: user.role,
              device_id: clamp(deviceId, 80),
              device_label: clamp(deviceLabel, 80),
              created_at: now,
            };
            await setDoc(doc(db, 'organizations', uid, 'share_purchases', String(spId)), {
              ownerUid: uid,
              ...newSp,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            raw.share_purchases.push(newSp);
          }
          importedCount += 1;
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, `organizations/${uid}/members/${memberId}`);
        }
      }

      return { ok: true, imported_count: importedCount, skipped_count: skippedCount };
    }

    case 'buy_shares': {
      const memberId = Number(payload.member_id);
      const month = Number(payload.month);
      const quantity = Math.round(Number(payload.quantity) * 10000) / 10000;
      const payment_method = String(payload.payment_method || 'efectivo') as PaymentMethod;
      const operation_date = clamp(String(payload.operation_date || now.slice(0, 10)), 20);
      const rawObservations = String(payload.observations || '').trim();
      const observations = clamp(
        rawObservations || (quantity === 0 ? 'Excepción mensual: sin compra de acciones' : ''),
        400
      );

      const member = raw.members.find((m) => m.id === memberId);
      if (!member) throw new Error('Socio no encontrado.');
      if (member.status !== 'activo') {
        throw new Error('Solo los socios activos pueden comprar acciones.');
      }
      if (!Number.isInteger(month) || month < 1 || month > 12) {
        throw new Error('Mes de operación inválido.');
      }
      const prevCashCheck = checkPreviousMonthCashClosed(raw.meetings, cycleYear, month);
      if (!prevCashCheck.allowed) {
        throw new Error(prevCashCheck.reason!);
      }
      if (!Number.isFinite(quantity) || quantity < 0) {
        throw new Error('La cantidad de acciones debe ser un número mayor o igual a cero.');
      }

      const unitValue = org.share_value_cents;
      const totalCents = Math.round(quantity * unitValue);
      const spId = nextId(raw.share_purchases);
      const newSp: SharePurchase = {
        id: spId,
        member_id: memberId,
        cycle_year: cycleYear,
        month,
        quantity,
        unit_value_cents: unitValue,
        total_cents: totalCents,
        operation_date,
        payment_method,
        observations,
        is_initial_incorporation: 0,
        created_by_user_id: user.id,
        created_by_name: clamp(user.full_name, 120),
        created_by_role: user.role,
        device_id: clamp(deviceId, 80),
        device_label: clamp(deviceLabel, 80),
        created_at: now,
      };

      try {
        await setDoc(doc(db, 'organizations', uid, 'share_purchases', String(spId)), {
          ownerUid: uid,
          ...newSp,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        raw.share_purchases.push(newSp);
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `organizations/${uid}/share_purchases/${spId}`);
      }

      return { ok: true, total_cents: totalCents };
    }

    case 'set_prior_year_shares': {
      const priorYear = cycleYear - 1;
      const closedPriorCycle = raw.cycles.find((c) => c.year === priorYear && c.status === 'cerrado');
      if (closedPriorCycle) {
        throw new Error(
          `El ciclo ${priorYear} ya fue cerrado y liquidado formalmente; no se pueden modificar sus acciones.`
        );
      }

      const rawEntries = Array.isArray(payload.entries)
        ? (payload.entries as Record<string, unknown>[])
        : [payload];

      if (rawEntries.length === 0) {
        throw new Error('No se recibieron registros de acciones para guardar.');
      }

      let savedCount = 0;
      let totalCentsAll = 0;

      for (const entry of rawEntries) {
        const memberId = Number(entry.member_id);
        const member = raw.members.find((m) => m.id === memberId);
        if (!member) throw new Error(`Socio #${memberId} no encontrado.`);

        const quantity = Math.round(Number(entry.quantity || 0) * 10000) / 10000;
        if (!Number.isFinite(quantity) || quantity < 0) {
          throw new Error(`Cantidad de acciones inválida para ${member.first_names} ${member.last_names}.`);
        }

        const unitValueCents =
          entry.unit_value_soles !== undefined && entry.unit_value_soles !== null && entry.unit_value_soles !== ''
            ? Math.max(0, Math.round(Number(entry.unit_value_soles) * 100))
            : org.share_value_cents;
        if (!Number.isFinite(unitValueCents) || unitValueCents < 0) {
          throw new Error(`Valor unitario inválido para ${member.first_names} ${member.last_names}.`);
        }

        const observations = clamp(
          String(entry.observations || `Acciones acumuladas del año anterior (${priorYear})`).trim() ||
            `Acciones acumuladas del año anterior (${priorYear})`,
          400
        );

        const existingPrior = raw.share_purchases.filter(
          (s) => s.member_id === memberId && s.cycle_year === priorYear
        );

        try {
          for (const oldSp of existingPrior) {
            await deleteDoc(doc(db, 'organizations', uid, 'share_purchases', String(oldSp.id)));
          }
          raw.share_purchases = raw.share_purchases.filter(
            (s) => !(s.member_id === memberId && s.cycle_year === priorYear)
          );

          if (quantity > 0) {
            const totalCents = Math.round(quantity * unitValueCents);
            const spId = nextId(raw.share_purchases);
            const newSp: SharePurchase = {
              id: spId,
              member_id: memberId,
              cycle_year: priorYear,
              month: 12,
              quantity,
              unit_value_cents: unitValueCents,
              total_cents: totalCents,
              operation_date: `${priorYear}-12-31`,
              payment_method: 'efectivo',
              observations,
              is_initial_incorporation: 2,
              created_by_user_id: user.id,
              created_by_name: clamp(user.full_name, 120),
              created_by_role: user.role,
              device_id: clamp(deviceId, 80),
              device_label: clamp(deviceLabel, 80),
              created_at: now,
            };
            await setDoc(doc(db, 'organizations', uid, 'share_purchases', String(spId)), {
              ownerUid: uid,
              ...newSp,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            raw.share_purchases.push(newSp);
            totalCentsAll += totalCents;
          }
          savedCount += 1;
        } catch (err) {
          handleFirestoreError(err, OperationType.WRITE, `organizations/${uid}/share_purchases`);
        }
      }

      return { ok: true, saved_count: savedCount, total_cents: totalCentsAll };
    }

    case 'create_loan_request': {
      const memberId = Number(payload.member_id);
      const month = Number(payload.month);
      const requested_cents = Math.round(Number(payload.requested_soles) * 100);
      const term_months = Math.max(1, Number(payload.term_months || 6));
      const purpose = clamp(String(payload.purpose || '').trim(), 300);
      const credit_evaluation_note = clamp(String(payload.credit_evaluation_note || '').trim(), 400);

      const member = raw.members.find((m) => m.id === memberId);
      if (!member || member.status !== 'activo') {
        throw new Error('Solo los socios activos y autorizados pueden solicitar préstamos.');
      }
      if (!Number.isInteger(month) || month < 1 || month > 12) {
        throw new Error('Mes de solicitud inválido.');
      }
      const loanMonthCheck = checkLoanRequestMonthAllowed(raw.meetings, cycleYear, month);
      if (!loanMonthCheck.allowed) {
        throw new Error(loanMonthCheck.reason!);
      }
      const monthlyLimitCheck = checkMemberMonthlyLoanLimit(raw.loan_requests, memberId, cycleYear, month);
      if (!monthlyLimitCheck.allowed) {
        throw new Error(monthlyLimitCheck.reason!);
      }
      if (requested_cents <= 0) {
        throw new Error('El monto solicitado debe ser mayor a cero.');
      }

      const memberSummary = computeFullAppState(raw, cycleYear).member_summaries.find(
        (ms) => ms.member.id === memberId
      );
      const indicativeCapacity = memberSummary ? memberSummary.indicative_max_loan_cents : 0;
      const reqId = nextId(raw.loan_requests);
      const code = `SOL-${cycleYear}-${String(month).padStart(2, '0')}${Math.floor(100 + Math.random() * 900)}`;

      const votePres = user.role === 'presidente' && payload.auto_vote ? 1 : null;
      const voteTeso = user.role === 'tesorero' && payload.auto_vote ? 1 : null;
      const voteSec = user.role === 'secretario' && payload.auto_vote ? 1 : null;

      const newReq: LoanRequest = {
        id: reqId,
        member_id: memberId,
        cycle_year: cycleYear,
        month,
        requested_cents,
        approved_cents: requested_cents,
        term_months,
        purpose,
        credit_evaluation_note,
        indicative_capacity_cents: indicativeCapacity,
        vote_presidente: votePres,
        vote_tesorero: voteTeso,
        vote_secretario: voteSec,
        status: votePres === 1 ? 'aprobado' : 'solicitado',
        digital_confirmation_code: code,
        disbursed_at: null,
        disbursed_by_name: null,
        payment_method: 'efectivo',
        created_by_name: clamp(user.full_name, 120),
        device_label: clamp(deviceLabel, 80),
        created_at: now,
      };

      try {
        await setDoc(doc(db, 'organizations', uid, 'loan_requests', String(reqId)), {
          ownerUid: uid,
          ...newReq,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        raw.loan_requests.push(newReq);
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `organizations/${uid}/loan_requests/${reqId}`);
      }

      return { id: reqId, code };
    }

    case 'vote_loan_request': {
      const requestId = Number(payload.request_id);
      const approve = payload.vote ? 1 : 0;
      const approved_cents = payload.approved_soles
        ? Math.round(Number(payload.approved_soles) * 100)
        : undefined;
      const voteRole = String(payload.as_role || user.role) as BoardRole;

      if (voteRole !== 'presidente') {
        throw new Error('Solo el Presidente puede aprobar o rechazar solicitudes de préstamo.');
      }

      const reqRow = raw.loan_requests.find((r) => r.id === requestId);
      if (!reqRow) throw new Error('Solicitud de préstamo no encontrada.');
      if (reqRow.status === 'desembolsado') {
        throw new Error('Este préstamo ya fue desembolsado.');
      }

      const nextStatus: LoanRequest['status'] = approve === 1 ? 'aprobado' : 'rechazado';
      const finalApprovedCents = approved_cents !== undefined ? approved_cents : reqRow.approved_cents;

      const autoDisburse = approve === 1;
      let payment_method = reqRow.payment_method || ('efectivo' as PaymentMethod);
      let disbursed_at: string | null = reqRow.disbursed_at;
      let disbursed_by_name: string | null = reqRow.disbursed_by_name;
      let confCode = reqRow.digital_confirmation_code;
      let finalStatus: LoanRequest['status'] = nextStatus;

      if (autoDisburse) {
        const loanMonthCheck = checkLoanRequestMonthAllowed(
          raw.meetings,
          reqRow.cycle_year,
          reqRow.month
        );
        if (!loanMonthCheck.allowed) {
          throw new Error(loanMonthCheck.reason!);
        }
        const monthlyLimitCheck = checkMemberMonthlyLoanLimit(
          raw.loan_requests,
          reqRow.member_id,
          reqRow.cycle_year,
          reqRow.month,
          reqRow.id
        );
        if (!monthlyLimitCheck.allowed) {
          throw new Error(monthlyLimitCheck.reason!);
        }

        const pendingPriorCount = raw.liquidations.filter(
          (l) =>
            l.cycle_year < cycleYear &&
            (l.status === 'calculada' || l.status === 'aprobada' || l.status === 'pendiente')
        ).length;
        if (pendingPriorCount > 0) {
          throw new Error(
            `Bloqueo obligatorio: existen ${pendingPriorCount} liquidación(es) pendiente(s) de pago del ciclo anterior. Deben cancelarse antes de otorgar nuevos préstamos.`
          );
        }

        const state = computeFullAppState(raw, cycleYear);
        if (state.kpis.available_cash_cents < finalApprovedCents) {
          throw new Error(
            `Liquidez insuficiente en caja (disponible S/ ${(state.kpis.available_cash_cents / 100).toFixed(2)}) para aprobar y desembolsar S/ ${(finalApprovedCents / 100).toFixed(2)}.`
          );
        }

        finalStatus = 'desembolsado';
        payment_method = String(payload.payment_method || reqRow.payment_method || 'efectivo') as PaymentMethod;
        disbursed_at = clamp(String(payload.disbursed_at || now.slice(0, 10)), 30);
        disbursed_by_name = clamp(user.full_name, 120);
        confCode = `DES-${cycleYear}-${String(requestId).padStart(4, '0')}`;
      }

      try {
        const updateData: Record<string, unknown> = {
          vote_presidente: approve,
          approved_cents: finalApprovedCents,
          status: finalStatus,
          updatedAt: serverTimestamp(),
        };
        if (autoDisburse) {
          updateData.disbursed_at = disbursed_at;
          updateData.disbursed_by_name = disbursed_by_name;
          updateData.payment_method = payment_method;
          updateData.digital_confirmation_code = confCode;
        }
        await updateDoc(doc(db, 'organizations', uid, 'loan_requests', String(requestId)), updateData);
        reqRow.vote_presidente = approve;
        reqRow.approved_cents = finalApprovedCents;
        reqRow.status = finalStatus;
        if (autoDisburse) {
          reqRow.disbursed_at = disbursed_at;
          reqRow.disbursed_by_name = disbursed_by_name;
          reqRow.payment_method = payment_method;
          reqRow.digital_confirmation_code = confCode;
          await syncLoanAccountToFirestore(uid, reqRow.member_id, raw, cycleYear);
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `organizations/${uid}/loan_requests/${requestId}`);
      }

      return { ok: true, status: finalStatus, autoDisbursed: autoDisburse };
    }

    case 'disburse_loan': {
      const requestId = Number(payload.request_id);
      const payment_method = String(payload.payment_method || 'efectivo') as PaymentMethod;
      const disbursed_at = clamp(String(payload.disbursed_at || now.slice(0, 10)), 30);

      const pendingPriorCount = raw.liquidations.filter(
        (l) =>
          l.cycle_year < cycleYear &&
          (l.status === 'calculada' || l.status === 'aprobada' || l.status === 'pendiente')
      ).length;
      if (pendingPriorCount > 0) {
        throw new Error(
          `Bloqueo obligatorio: existen ${pendingPriorCount} liquidación(es) pendiente(s) de pago del ciclo anterior. Deben cancelarse antes de otorgar nuevos préstamos.`
        );
      }

      const reqRow = raw.loan_requests.find((r) => r.id === requestId);
      if (!reqRow) throw new Error('Solicitud no encontrada.');
      if (reqRow.status !== 'aprobado') {
        throw new Error('El préstamo debe contar con la aprobación del Presidente antes del desembolso.');
      }
      const loanMonthCheck = checkLoanRequestMonthAllowed(
        raw.meetings,
        reqRow.cycle_year,
        reqRow.month
      );
      if (!loanMonthCheck.allowed) {
        throw new Error(loanMonthCheck.reason!);
      }
      const monthlyLimitCheck = checkMemberMonthlyLoanLimit(
        raw.loan_requests,
        reqRow.member_id,
        reqRow.cycle_year,
        reqRow.month,
        reqRow.id
      );
      if (!monthlyLimitCheck.allowed) {
        throw new Error(monthlyLimitCheck.reason!);
      }

      const state = computeFullAppState(raw, cycleYear);
      if (state.kpis.available_cash_cents < reqRow.approved_cents) {
        throw new Error(
          `Liquidez insuficiente en caja (disponible S/ ${(state.kpis.available_cash_cents / 100).toFixed(2)}) para desembolsar S/ ${(reqRow.approved_cents / 100).toFixed(2)}.`
        );
      }

      const confCode = `DES-${cycleYear}-${String(requestId).padStart(4, '0')}`;
      try {
        await updateDoc(doc(db, 'organizations', uid, 'loan_requests', String(requestId)), {
          status: 'desembolsado',
          disbursed_at,
          disbursed_by_name: clamp(user.full_name, 120),
          payment_method,
          digital_confirmation_code: confCode,
          updatedAt: serverTimestamp(),
        });
        reqRow.status = 'desembolsado';
        reqRow.disbursed_at = disbursed_at;
        reqRow.disbursed_by_name = clamp(user.full_name, 120);
        reqRow.payment_method = payment_method;
        reqRow.digital_confirmation_code = confCode;

        await syncLoanAccountToFirestore(uid, reqRow.member_id, raw, cycleYear);
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `organizations/${uid}/loan_requests/${requestId}`);
      }

      return { ok: true };
    }

    case 'update_loan_term': {
      const requestId = Number(payload.request_id);
      const rawTerm = Number(payload.term_months);
      const term_months = Math.min(12, Math.max(1, Math.floor(Number.isFinite(rawTerm) ? rawTerm : 1)));

      const reqRow = raw.loan_requests.find((r) => r.id === requestId);
      if (!reqRow) throw new Error('Solicitud de préstamo no encontrada.');

      try {
        await updateDoc(doc(db, 'organizations', uid, 'loan_requests', String(requestId)), {
          term_months,
          updatedAt: serverTimestamp(),
        });
        reqRow.term_months = term_months;
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `organizations/${uid}/loan_requests/${requestId}`);
      }

      return { ok: true, term_months };
    }

    case 'accrue_monthly_interest': {
      const month = Number(payload.month);
      if (month < 1 || month > 12) throw new Error('Mes inválido.');
      const targetMemberId = payload.member_id ? Number(payload.member_id) : null;

      let accruedCount = 0;
      let totalAccruedCents = 0;

      for (const acct of raw.loan_accounts) {
        if (targetMemberId && acct.member_id !== targetMemberId) continue;
        if (acct.frozen_on_withdrawal === 1) continue;
        const already = raw.interest_accruals.find(
          (a) => a.member_id === acct.member_id && a.cycle_year === cycleYear && a.month === month
        );
        if (already) continue;

        const startState = computePrincipalAtStartOfMonth(acct.member_id, raw, cycleYear, month);
        if (startState.frozen || startState.totalPrincipalCents <= 0) {
          continue;
        }

        const interestCents = Math.round(startState.totalPrincipalCents * org.monthly_interest_rate);
        const accId = nextId(raw.interest_accruals);
        const newAcc: InterestAccrual = {
          id: accId,
          member_id: acct.member_id,
          cycle_year: cycleYear,
          month,
          base_principal_cents: startState.totalPrincipalCents,
          accrued_cents: interestCents,
          promoted_disbursement_cents: startState.pendingDisbursementCents,
          created_by_name: clamp(user.full_name, 120),
          device_label: clamp(deviceLabel, 80),
          created_at: now,
        };

        try {
          await setDoc(doc(db, 'organizations', uid, 'interest_accruals', String(accId)), {
            ownerUid: uid,
            ...newAcc,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          raw.interest_accruals.push(newAcc);
          await syncLoanAccountToFirestore(uid, acct.member_id, raw, cycleYear);
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, `organizations/${uid}/interest_accruals/${accId}`);
        }

        accruedCount++;
        totalAccruedCents += interestCents;
      }

      return { ok: true, accruedCount, totalAccruedCents };
    }

    case 'register_loan_payment': {
      const memberId = Number(payload.member_id);
      const month = Number(payload.month);
      const amount_cents = Math.round(Number(payload.amount_soles) * 100);
      const payment_date = clamp(String(payload.payment_date || now.slice(0, 10)), 20);
      const payment_method = String(payload.payment_method || 'efectivo') as PaymentMethod;
      const operation_number = clamp(String(payload.operation_number || ''), 60);
      const observations = clamp(String(payload.observations || ''), 400);

      if (amount_cents <= 0) throw new Error('El importe del pago debe ser mayor a cero.');

      let acct = raw.loan_accounts.find((la) => la.member_id === memberId);
      if (!acct) throw new Error('Cuenta de préstamo no encontrada.');

      // Automatically accrue monthly 3% interest for month >= 2 (e.g. February / 2nd installment) if not yet accrued
      if (month >= 2 && acct.frozen_on_withdrawal !== 1) {
        const alreadyAccrued = raw.interest_accruals.some(
          (a) => a.member_id === memberId && a.cycle_year === cycleYear && a.month === month
        );
        if (!alreadyAccrued) {
          const startState = computePrincipalAtStartOfMonth(memberId, raw, cycleYear, month);
          if (!startState.frozen && startState.totalPrincipalCents > 0) {
            const interestCents = Math.round(startState.totalPrincipalCents * org.monthly_interest_rate);
            const accId = nextId(raw.interest_accruals);
            const autoAcc: InterestAccrual = {
              id: accId,
              member_id: memberId,
              cycle_year: cycleYear,
              month,
              base_principal_cents: startState.totalPrincipalCents,
              accrued_cents: interestCents,
              promoted_disbursement_cents: startState.pendingDisbursementCents,
              created_by_name: clamp(user.full_name, 120),
              device_label: clamp(deviceLabel, 80),
              created_at: now,
            };
            try {
              await setDoc(doc(db, 'organizations', uid, 'interest_accruals', String(accId)), {
                ownerUid: uid,
                ...autoAcc,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
              raw.interest_accruals.push(autoAcc);
              await syncLoanAccountToFirestore(uid, memberId, raw, cycleYear);
              acct = raw.loan_accounts.find((la) => la.member_id === memberId) || acct;
            } catch (err) {
              handleFirestoreError(err, OperationType.CREATE, `organizations/${uid}/interest_accruals/${accId}`);
            }
          }
        }
      }

      const maxDebt = acct.principal_balance_cents + acct.pending_interest_cents;
      if (maxDebt <= 0) throw new Error('El socio no tiene deuda pendiente.');
      if (amount_cents > maxDebt) {
        throw new Error(
          `El pago (S/ ${(amount_cents / 100).toFixed(2)}) excede la deuda total del socio (S/ ${(maxDebt / 100).toFixed(2)}).`
        );
      }

      const toInterest = Math.min(acct.pending_interest_cents, amount_cents);
      const toPrincipal = amount_cents - toInterest;
      const remPrincipal = acct.principal_balance_cents - toPrincipal;
      const remInterest = acct.pending_interest_cents - toInterest;

      const payId = nextId(raw.loan_payments);
      const newPay: LoanPayment = {
        id: payId,
        member_id: memberId,
        cycle_year: cycleYear,
        month,
        amount_cents,
        applied_to_interest_cents: toInterest,
        applied_to_principal_cents: toPrincipal,
        remaining_principal_cents: remPrincipal,
        remaining_interest_cents: remInterest,
        payment_date,
        payment_method,
        operation_number,
        observations,
        created_by_name: clamp(user.full_name, 120),
        device_label: clamp(deviceLabel, 80),
        created_at: now,
      };

      try {
        await setDoc(doc(db, 'organizations', uid, 'loan_payments', String(payId)), {
          ownerUid: uid,
          ...newPay,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        raw.loan_payments.push(newPay);
        await syncLoanAccountToFirestore(uid, memberId, raw, cycleYear);
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `organizations/${uid}/loan_payments/${payId}`);
      }

      return { ok: true, applied_to_interest_cents: toInterest, applied_to_principal_cents: toPrincipal };
    }

    case 'set_opening_loan_balance': {
      const memberId = Number(payload.member_id);
      const principalCents = Math.round(Number(payload.principal_soles || 0) * 100);
      const interestCents = Math.round(Number(payload.interest_soles || 0) * 100);
      const rawInstallments = Number(payload.installments || 1);
      const installments = Math.min(12, Math.max(1, Math.floor(Number.isFinite(rawInstallments) ? rawInstallments : 1)));
      const accrueJanInterest = payload.accrue_january_interest !== false;

      const member = raw.members.find((m) => m.id === memberId);
      if (!member) throw new Error('Socio no encontrado.');
      if (
        !Number.isFinite(principalCents) ||
        principalCents < 0 ||
        !Number.isFinite(interestCents) ||
        interestCents < 0
      ) {
        throw new Error('Los montos de capital e interés del año anterior deben ser mayores o iguales a cero.');
      }

      const priorReal = raw.liquidations.find(
        (l) =>
          l.member_id === memberId &&
          l.cycle_year < cycleYear &&
          l.voucher_ref !== 'SALDO_ANIO_ANTERIOR'
      );
      if (priorReal) {
        throw new Error(
          `El socio ya tiene una liquidación formal del ciclo ${priorReal.cycle_year} (S/ ${(priorReal.carry_over_principal_debt_cents / 100).toFixed(2)} capital, S/ ${(priorReal.carry_over_interest_debt_cents / 100).toFixed(2)} interés).`
        );
      }

      const existingManual = raw.liquidations.filter(
        (l) =>
          l.member_id === memberId &&
          l.cycle_year < cycleYear &&
          l.voucher_ref === 'SALDO_ANIO_ANTERIOR'
      );

      try {
        for (const oldLiq of existingManual) {
          await deleteDoc(doc(db, 'organizations', uid, 'liquidations', String(oldLiq.id)));
        }
        raw.liquidations = raw.liquidations.filter(
          (l) =>
            !(
              l.member_id === memberId &&
              l.cycle_year < cycleYear &&
              l.voucher_ref === 'SALDO_ANIO_ANTERIOR'
            )
        );

        if (principalCents > 0 || interestCents > 0) {
          const liqId = nextId(raw.liquidations);
          const openingLiq: AnnualLiquidation = {
            id: liqId,
            cycle_year: cycleYear - 1,
            member_id: memberId,
            total_shares: 0,
            share_capital_cents: 0,
            shares_months_score: 0,
            participation_pct: 0,
            profit_share_cents: 0,
            pending_interest_deducted_cents: 0,
            pending_principal_deducted_cents: 0,
            net_payout_cents: 0,
            carry_over_principal_debt_cents: principalCents,
            carry_over_interest_debt_cents: interestCents,
            status: 'pagada',
            payment_method: null,
            payment_date: null,
            operation_number: clamp(`CUOTAS:${installments}`, 60),
            voucher_ref: 'SALDO_ANIO_ANTERIOR',
            paid_by_name: clamp(user.full_name, 120),
          };
          await setDoc(doc(db, 'organizations', uid, 'liquidations', String(liqId)), {
            ownerUid: uid,
            ...openingLiq,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          raw.liquidations.push(openingLiq);
        }

        // Sync January (month 1) 3% simple interest accrual if requested or when clearing prior balance
        const existingJanAcc = raw.interest_accruals.find(
          (a) => a.member_id === memberId && a.cycle_year === cycleYear && a.month === 1
        );

        if (principalCents === 0 && interestCents === 0) {
          if (existingJanAcc && existingJanAcc.promoted_disbursement_cents === 0) {
            await deleteDoc(doc(db, 'organizations', uid, 'interest_accruals', String(existingJanAcc.id)));
            raw.interest_accruals = raw.interest_accruals.filter((a) => a.id !== existingJanAcc.id);
          }
        } else if (accrueJanInterest && principalCents > 0) {
          const janInterestCents = Math.round(principalCents * org.monthly_interest_rate);
          if (existingJanAcc) {
            if (existingJanAcc.base_principal_cents !== principalCents) {
              const preservedPromoted = existingJanAcc.promoted_disbursement_cents;
              await deleteDoc(doc(db, 'organizations', uid, 'interest_accruals', String(existingJanAcc.id)));
              raw.interest_accruals = raw.interest_accruals.filter((a) => a.id !== existingJanAcc.id);
              const newAccId = nextId(raw.interest_accruals);
              const updatedAcc: InterestAccrual = {
                id: newAccId,
                member_id: memberId,
                cycle_year: cycleYear,
                month: 1,
                base_principal_cents: principalCents,
                accrued_cents: janInterestCents,
                promoted_disbursement_cents: preservedPromoted,
                created_by_name: clamp(user.full_name, 120),
                device_label: clamp(deviceLabel, 80),
                created_at: now,
              };
              await setDoc(doc(db, 'organizations', uid, 'interest_accruals', String(newAccId)), {
                ownerUid: uid,
                ...updatedAcc,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
              raw.interest_accruals.push(updatedAcc);
            }
          } else {
            const newAccId = nextId(raw.interest_accruals);
            const janAcc: InterestAccrual = {
              id: newAccId,
              member_id: memberId,
              cycle_year: cycleYear,
              month: 1,
              base_principal_cents: principalCents,
              accrued_cents: janInterestCents,
              promoted_disbursement_cents: 0,
              created_by_name: clamp(user.full_name, 120),
              device_label: clamp(deviceLabel, 80),
              created_at: now,
            };
            await setDoc(doc(db, 'organizations', uid, 'interest_accruals', String(newAccId)), {
              ownerUid: uid,
              ...janAcc,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            raw.interest_accruals.push(janAcc);
          }
        }

        await syncLoanAccountToFirestore(uid, memberId, raw, cycleYear);
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `organizations/${uid}/liquidations`);
      }

      return {
        ok: true,
        carry_over_principal_debt_cents: principalCents,
        carry_over_interest_debt_cents: interestCents,
        installments,
      };
    }

    case 'record_attendance': {
      const month = Number(payload.month);
      const memberId = Number(payload.member_id);
      const status = String(payload.status) as AttendanceStatus;
      const justification_reason = clamp(String(payload.justification_reason || ''), 400);
      const offlineFlag = payload.offline_recorded ? 1 : 0;

      const meeting = await ensureMeetingInFirestore(
        uid,
        raw,
        cycleYear,
        month,
        user.full_name,
        deviceLabel,
        offlineFlag
      );
      const fineCents = status === 'ausente_injustificado' ? org.absence_fine_cents : 0;
      const existing = raw.attendance.find(
        (a) => a.meeting_id === meeting.id && a.member_id === memberId
      );

      if (existing) {
        if (existing.fine_paid === 1 && status !== 'ausente_injustificado') {
          throw new Error('La multa ya fue cobrada; use Corrección del Secretario para modificarla.');
        }
        try {
          await updateDoc(doc(db, 'organizations', uid, 'attendance', String(existing.id)), {
            status,
            fine_cents: fineCents,
            justification_reason,
            updated_by_name: clamp(user.full_name, 120),
            device_label: clamp(deviceLabel, 80),
            updatedAt: serverTimestamp(),
          });
          existing.status = status;
          existing.fine_cents = fineCents;
          existing.justification_reason = justification_reason;
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, `organizations/${uid}/attendance/${existing.id}`);
        }
      } else {
        const attId = nextId(raw.attendance);
        const newAtt: AttendanceRecord = {
          id: attId,
          meeting_id: meeting.id,
          member_id: memberId,
          cycle_year: cycleYear,
          month,
          status,
          fine_cents: fineCents,
          fine_paid: 0,
          fine_paid_date: null,
          fine_payment_method: null,
          justification_reason,
          vote_presidente: null,
          vote_tesorero: null,
          vote_secretario: null,
          updated_by_name: clamp(user.full_name, 120),
          device_label: clamp(deviceLabel, 80),
        };
        try {
          await setDoc(doc(db, 'organizations', uid, 'attendance', String(attId)), {
            ownerUid: uid,
            ...newAtt,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          raw.attendance.push(newAtt);
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, `organizations/${uid}/attendance/${attId}`);
        }
      }

      return { ok: true };
    }

    case 'vote_justification': {
      const attId = Number(payload.attendance_id);
      const approve = payload.vote ? 1 : 0;
      const voteRole = String(payload.as_role || user.role) as BoardRole;
      const att = raw.attendance.find((a) => a.id === attId);
      if (!att) throw new Error('Registro de asistencia no encontrado.');

      const votes = {
        vote_presidente: voteRole === 'presidente' ? approve : att.vote_presidente,
        vote_tesorero: voteRole === 'tesorero' ? approve : att.vote_tesorero,
        vote_secretario: voteRole === 'secretario' ? approve : att.vote_secretario,
      };
      const yes =
        (votes.vote_presidente === 1 ? 1 : 0) +
        (votes.vote_tesorero === 1 ? 1 : 0) +
        (votes.vote_secretario === 1 ? 1 : 0);
      const no =
        (votes.vote_presidente === 0 ? 1 : 0) +
        (votes.vote_tesorero === 0 ? 1 : 0) +
        (votes.vote_secretario === 0 ? 1 : 0);

      let nextStatus: AttendanceStatus = 'ausente_justificacion_pendiente';
      let nextFine = 0;
      if (yes >= 2) {
        nextStatus = 'ausente_justificado';
        nextFine = 0;
      } else if (no >= 2) {
        nextStatus = 'ausente_injustificado';
        nextFine = org.absence_fine_cents;
      }

      const col =
        voteRole === 'presidente'
          ? 'vote_presidente'
          : voteRole === 'tesorero'
          ? 'vote_tesorero'
          : 'vote_secretario';

      try {
        await updateDoc(doc(db, 'organizations', uid, 'attendance', String(attId)), {
          [col]: approve,
          status: nextStatus,
          fine_cents: nextFine,
          updated_by_name: clamp(user.full_name, 120),
          device_label: clamp(deviceLabel, 80),
          updatedAt: serverTimestamp(),
        });
        att[col] = approve;
        att.status = nextStatus;
        att.fine_cents = nextFine;
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `organizations/${uid}/attendance/${attId}`);
      }

      return { ok: true, status: nextStatus };
    }

    case 'pay_fine': {
      const attId = Number(payload.attendance_id);
      const payment_method = String(payload.payment_method || 'efectivo') as PaymentMethod;
      const paid_date = clamp(String(payload.paid_date || now.slice(0, 10)), 20);
      const att = raw.attendance.find((a) => a.id === attId);
      if (!att || att.fine_cents <= 0) return { ok: true };

      try {
        await updateDoc(doc(db, 'organizations', uid, 'attendance', String(attId)), {
          fine_paid: 1,
          fine_paid_date: paid_date,
          fine_payment_method: payment_method,
          updated_by_name: clamp(user.full_name, 120),
          device_label: clamp(deviceLabel, 80),
          updatedAt: serverTimestamp(),
        });
        att.fine_paid = 1;
        att.fine_paid_date = paid_date;
        att.fine_payment_method = payment_method;
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `organizations/${uid}/attendance/${attId}`);
      }
      return { ok: true };
    }

    case 'save_dieta': {
      const month = Math.floor(Number(payload.month));
      if (!Number.isFinite(month) || month < 1 || month > 12) {
        throw new Error('Mes de dieta inválido.');
      }
      const role = String(payload.role) as BoardRole;
      if (role !== 'presidente' && role !== 'tesorero' && role !== 'secretario') {
        throw new Error('Cargo de directivo inválido para dieta.');
      }
      const parsedAmount = Number(payload.amount_soles);
      if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
        throw new Error('Importe de dieta inválido.');
      }

      const dietaCheck = checkDietaMonthAllowed(raw.meetings, cycleYear, month);
      if (!dietaCheck.allowed) {
        throw new Error(
          dietaCheck.reason ||
            'No se pueden registrar ni modificar dietas cuando el cierre de caja mensual ya fue aprobado.'
        );
      }

      const beneficiary_name = clamp(String(payload.beneficiary_name || '').trim(), 120);
      const amount_cents = Math.max(0, Math.round(parsedAmount * 100));
      const payment_method = String(payload.payment_method || 'efectivo') as PaymentMethod;
      const paid_date = clamp(String(payload.paid_date || now.slice(0, 10)), 20);

      const meeting = await ensureMeetingInFirestore(uid, raw, cycleYear, month, user.full_name, deviceLabel);
      const existing = raw.dietas.find((d) => d.meeting_id === meeting.id && d.role === role);

      if (existing) {
        try {
          await updateDoc(doc(db, 'organizations', uid, 'dietas', String(existing.id)), {
            beneficiary_name,
            amount_cents,
            payment_method,
            paid_date,
            created_by_name: clamp(user.full_name, 120),
            device_label: clamp(deviceLabel, 80),
            updatedAt: serverTimestamp(),
          });
          existing.beneficiary_name = beneficiary_name;
          existing.amount_cents = amount_cents;
          existing.payment_method = payment_method;
          existing.paid_date = paid_date;
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, `organizations/${uid}/dietas/${existing.id}`);
        }
      } else {
        const dId = nextId(raw.dietas);
        const newDieta: BoardDieta = {
          id: dId,
          meeting_id: meeting.id,
          cycle_year: cycleYear,
          month,
          role,
          beneficiary_name,
          amount_cents,
          payment_method,
          paid_date,
          created_by_name: clamp(user.full_name, 120),
          device_label: clamp(deviceLabel, 80),
        };
        try {
          await setDoc(doc(db, 'organizations', uid, 'dietas', String(dId)), {
            ownerUid: uid,
            ...newDieta,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          raw.dietas.push(newDieta);
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, `organizations/${uid}/dietas/${dId}`);
        }
      }
      return { ok: true };
    }

    case 'create_expense': {
      const month = Number(payload.month);
      const concept = clamp(String(payload.concept || '').trim(), 200);
      const category = clamp(String(payload.category || 'Otros').trim(), 80);
      const amount_cents = Math.round(Number(payload.amount_soles) * 100);
      const expense_date = clamp(String(payload.expense_date || now.slice(0, 10)), 20);
      const payment_method = String(payload.payment_method || 'efectivo') as PaymentMethod;
      const voucher_number = clamp(String(payload.voucher_number || ''), 60);

      if (!concept || amount_cents <= 0) throw new Error('Concepto e importe válidos son obligatorios.');

      const votePres = user.role === 'presidente' ? 1 : null;
      const voteTeso = user.role === 'tesorero' ? 1 : null;
      const voteSec = user.role === 'secretario' ? 1 : null;
      const initialStatus: OccasionalExpense['status'] = votePres === 1 ? 'aprobado' : 'pendiente';
      const expId = nextId(raw.expenses);

      const newExp: OccasionalExpense = {
        id: expId,
        cycle_year: cycleYear,
        month,
        concept,
        category,
        amount_cents,
        expense_date,
        payment_method,
        voucher_number,
        vote_presidente: votePres,
        vote_tesorero: voteTeso,
        vote_secretario: voteSec,
        status: initialStatus,
        created_by_name: clamp(user.full_name, 120),
        device_label: clamp(deviceLabel, 80),
        created_at: now,
      };

      try {
        await setDoc(doc(db, 'organizations', uid, 'expenses', String(expId)), {
          ownerUid: uid,
          ...newExp,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        raw.expenses.push(newExp);
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `organizations/${uid}/expenses/${expId}`);
      }
      return { ok: true, status: initialStatus };
    }

    case 'vote_expense': {
      const expenseId = Number(payload.expense_id);
      const approve = payload.vote ? 1 : 0;
      const voteRole = String(payload.as_role || user.role) as BoardRole;
      if (user.role !== 'presidente' || voteRole !== 'presidente') {
        throw new Error('Solo el Presidente puede aprobar o rechazar gastos ocasionales.');
      }
      const exp = raw.expenses.find((e) => e.id === expenseId);
      if (!exp) throw new Error('Gasto no encontrado.');
      if (exp.status !== 'pendiente') {
        throw new Error('Este gasto ocasional ya fue evaluado.');
      }

      const nextStatus: OccasionalExpense['status'] = approve === 1 ? 'aprobado' : 'rechazado';

      try {
        await updateDoc(doc(db, 'organizations', uid, 'expenses', String(expenseId)), {
          vote_presidente: approve,
          status: nextStatus,
          updatedAt: serverTimestamp(),
        });
        exp.vote_presidente = approve;
        exp.status = nextStatus;
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `organizations/${uid}/expenses/${expenseId}`);
      }
      return { ok: true, status: nextStatus };
    }

    case 'save_treasurer_count': {
      const month = Number(payload.month);
      const meeting = await ensureMeetingInFirestore(uid, raw, cycleYear, month, user.full_name, deviceLabel);
      const sharesIn = Math.round(Number(payload.shares_in_soles || 0) * 100);
      const principalIn = Math.round(Number(payload.principal_in_soles || 0) * 100);
      const interestIn = Math.round(Number(payload.interest_in_soles || 0) * 100);
      const finesIn = Math.round(Number(payload.fines_in_soles || 0) * 100);
      const disbOut = Math.round(Number(payload.disbursements_out_soles || 0) * 100);
      const expDietasOut = Math.round(Number(payload.expenses_dietas_out_soles || 0) * 100);
      const physicalCash = Math.round(Number(payload.physical_cash_counted_soles || 0) * 100);
      const digitalBank = Math.round(Number(payload.digital_bank_balance_soles || 0) * 100);
      const notes = clamp(String(payload.notes || ''), 500);

      const existing = raw.treasurer_counts.find((tc) => tc.meeting_id === meeting.id);
      if (existing) {
        try {
          await updateDoc(doc(db, 'organizations', uid, 'treasurer_counts', String(existing.id)), {
            shares_in_cents: sharesIn,
            principal_in_cents: principalIn,
            interest_in_cents: interestIn,
            fines_in_cents: finesIn,
            disbursements_out_cents: disbOut,
            expenses_dietas_out_cents: expDietasOut,
            physical_cash_counted_cents: physicalCash,
            digital_bank_balance_cents: digitalBank,
            notes,
            recorded_by_name: clamp(user.full_name, 120),
            device_label: clamp(deviceLabel, 80),
            updated_at: now,
            updatedAt: serverTimestamp(),
          });
          Object.assign(existing, {
            shares_in_cents: sharesIn,
            principal_in_cents: principalIn,
            interest_in_cents: interestIn,
            fines_in_cents: finesIn,
            disbursements_out_cents: disbOut,
            expenses_dietas_out_cents: expDietasOut,
            physical_cash_counted_cents: physicalCash,
            digital_bank_balance_cents: digitalBank,
            notes,
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, `organizations/${uid}/treasurer_counts/${existing.id}`);
        }
      } else {
        const tcId = nextId(raw.treasurer_counts);
        const newTc: TreasurerCashCount = {
          id: tcId,
          meeting_id: meeting.id,
          cycle_year: cycleYear,
          month,
          shares_in_cents: sharesIn,
          principal_in_cents: principalIn,
          interest_in_cents: interestIn,
          fines_in_cents: finesIn,
          disbursements_out_cents: disbOut,
          expenses_dietas_out_cents: expDietasOut,
          physical_cash_counted_cents: physicalCash,
          digital_bank_balance_cents: digitalBank,
          notes,
          recorded_by_name: clamp(user.full_name, 120),
          device_label: clamp(deviceLabel, 80),
          updated_at: now,
        };
        try {
          await setDoc(doc(db, 'organizations', uid, 'treasurer_counts', String(tcId)), {
            ownerUid: uid,
            ...newTc,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          raw.treasurer_counts.push(newTc);
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, `organizations/${uid}/treasurer_counts/${tcId}`);
        }
      }
      return { ok: true };
    }

    case 'save_agreement': {
      const month = Number(payload.month);
      const title = clamp(String(payload.title || '').trim(), 180);
      const description = clamp(String(payload.description || '').trim(), 1000);
      const offlineFlag = payload.recorded_offline ? 1 : 0;
      if (!title || !description) throw new Error('Título y detalle del acuerdo son obligatorios.');

      const meeting = await ensureMeetingInFirestore(
        uid,
        raw,
        cycleYear,
        month,
        user.full_name,
        deviceLabel,
        offlineFlag
      );
      const agId = nextId(raw.agreements);
      const newAg: MeetingAgreement = {
        id: agId,
        meeting_id: meeting.id,
        cycle_year: cycleYear,
        month,
        title,
        description,
        recorded_offline: offlineFlag,
        created_by_name: clamp(user.full_name, 120),
        device_label: clamp(deviceLabel, 80),
        created_at: now,
      };
      try {
        await setDoc(doc(db, 'organizations', uid, 'agreements', String(agId)), {
          ownerUid: uid,
          ...newAg,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        raw.agreements.push(newAg);
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `organizations/${uid}/agreements/${agId}`);
      }
      return { ok: true };
    }

    case 'approve_monthly_close': {
      const month = Number(payload.month);
      const asRole = String(payload.as_role || user.role) as BoardRole;
      const meeting = await ensureMeetingInFirestore(uid, raw, cycleYear, month, user.full_name, deviceLabel);

      const pres = asRole === 'presidente' ? 1 : meeting.president_approved;
      const isClosedByPresident = pres === 1;
      const col =
        asRole === 'presidente'
          ? 'president_approved'
          : asRole === 'tesorero'
          ? 'treasurer_approved'
          : 'secretary_approved';

      try {
        await updateDoc(doc(db, 'organizations', uid, 'meetings', String(meeting.id)), {
          [col]: 1,
          status: isClosedByPresident ? 'cerrada' : 'abierta',
          closed_at: isClosedByPresident ? now : null,
          needs_review: 0,
          updatedAt: serverTimestamp(),
        });
        meeting[col] = 1;
        meeting.status = isClosedByPresident ? 'cerrada' : 'abierta';
        meeting.closed_at = isClosedByPresident ? now : null;
        meeting.needs_review = 0;
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `organizations/${uid}/meetings/${meeting.id}`);
      }
      return { ok: true, unanimous: isClosedByPresident, closed: isClosedByPresident };
    }

    default:
      throw new Error(`Acción desconocida: ${actionType}`);
  }
}

export async function dispatchUnicaFirestore<T = Record<string, unknown>>(
  url: string,
  options: RequestInit = {},
  currentSession: AuthSession | null
): Promise<T> {
  const uid = getUidOrThrow();
  const method = (options.method || 'GET').toUpperCase();
  const body = options.body ? (JSON.parse(String(options.body)) as Record<string, unknown>) : {};
  const pathname = url.split('?')[0];
  const queryStr = url.includes('?') ? url.split('?')[1] : '';
  const searchParams = new URLSearchParams(queryStr);

  // Reset board passwords to defaults (allowed for verified Google owner of the org)
  if (pathname === '/api/auth/reset-defaults' && method === 'POST') {
    await ensureOrgInitialized(uid);
    const existingBoard = await listSubcollection<StoredBoardUser>(uid, 'board_users');
    try {
      for (const def of DEFAULT_BOARD_USERS) {
        const password_hash = await hashBoardPassword(def.password);
        const existing = existingBoard.find((u) => u.id === def.id || u.username.toLowerCase() === def.username);
        if (existing) {
          await updateDoc(doc(db, 'organizations', uid, 'board_users', String(existing.id)), {
            password_hash,
            active: 1,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(doc(db, 'organizations', uid, 'board_users', String(def.id)), {
            ownerUid: uid,
            id: def.id,
            username: def.username,
            password_hash,
            full_name: def.full_name,
            role: def.role,
            dni: def.dni,
            phone: def.phone,
            active: 1,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `organizations/${uid}/board_users`);
    }
    return { ok: true } as unknown as T;
  }

  // Public board officer names & roles for the authenticated org owner (used on LoginScreen before board login)
  if (pathname === '/api/auth/board-profiles' && method === 'GET') {
    await ensureOrgInitialized(uid);
    const existingBoard = await listSubcollection<StoredBoardUser>(uid, 'board_users');
    const roleOrder: Record<BoardRole, number> = { presidente: 1, tesorero: 2, secretario: 3 };
    const board_users = existingBoard
      .filter((u) => u.active === 1)
      .sort((a, b) => (roleOrder[a.role] ?? 99) - (roleOrder[b.role] ?? 99) || a.id - b.id)
      .map((u) => ({
        id: u.id,
        username: u.username,
        full_name: u.full_name,
        role: u.role,
        phone: u.phone,
        active: u.active,
      }));
    return { board_users } as unknown as T;
  }

  // Auth login
  if (pathname === '/api/auth/login' && method === 'POST') {
    const raw = await loadRawCollections(uid);
    const username = String(body.username || '').trim().toLowerCase();
    const password = String(body.password || '');
    const device_id = clamp(String(body.device_id || `dev-${Date.now()}`), 80);
    const device_label = clamp(String(body.device_label || 'Navegador Web'), 80);

    const userRow = raw.stored_board_users.find(
      (u) => u.username.toLowerCase() === username && u.active === 1
    );
    if (!userRow || !(await verifyBoardPassword(password, userRow.password_hash))) {
      throw new Error('Usuario o contraseña incorrectos.');
    }

    const now = new Date().toISOString();
    const sessionDocId = `${userRow.id}_${device_id}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
    const sessRef = doc(db, 'organizations', uid, 'sessions', sessionDocId);
    try {
      const existingSess = await getDoc(sessRef);
      if (existingSess.exists()) {
        await updateDoc(sessRef, {
          user_id: userRow.id,
          full_name: clamp(userRow.full_name, 120),
          role: userRow.role,
          username: clamp(userRow.username, 40),
          device_label,
          last_seen_at_iso: now,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(sessRef, {
          ownerUid: uid,
          user_id: userRow.id,
          full_name: clamp(userRow.full_name, 120),
          role: userRow.role,
          username: clamp(userRow.username, 40),
          device_id,
          device_label,
          created_at_iso: now,
          last_seen_at_iso: now,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `organizations/${uid}/sessions/${sessionDocId}`);
    }

    const result: AuthSession = {
      token: `fb-${uid}-${userRow.id}`,
      device_id,
      device_label,
      user: {
        id: userRow.id,
        username: userRow.username,
        full_name: userRow.full_name,
        role: userRow.role,
        dni: userRow.dni,
        phone: userRow.phone,
        active: userRow.active,
      },
    };
    return result as unknown as T;
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    return { ok: true } as unknown as T;
  }

  if (pathname === '/api/auth/sessions' && method === 'GET') {
    const sessionsRaw = await listSubcollection<StoredSession>(uid, 'sessions');
    const sessions = sessionsRaw
      .sort((a, b) => b.last_seen_at_iso.localeCompare(a.last_seen_at_iso))
      .slice(0, 30)
      .map((s) => ({
        device_id: s.device_id,
        device_label: s.device_label,
        created_at: s.created_at_iso,
        last_seen_at: s.last_seen_at_iso,
        full_name: s.full_name,
        role: s.role,
        username: s.username,
      }));
    return { sessions } as unknown as T;
  }

  // All remaining routes require an active board session
  const raw = await loadRawCollections(uid);
  const activeUser: BoardUser =
    currentSession?.user ||
    raw.board_users.find((u) => u.role === 'secretario') ||
    raw.board_users[0];
  const deviceId = currentSession?.device_id || 'web-device';
  const deviceLabel = currentSession?.device_label || 'Navegador Web';

  if (pathname === '/api/state' && method === 'GET') {
    const cy = searchParams.get('cycleYear') ? Number(searchParams.get('cycleYear')) : undefined;
    const fullState = computeFullAppState(raw, cy);
    const portalState =
      cy === undefined || cy === raw.organization.current_cycle_year
        ? fullState
        : computeFullAppState(raw, raw.organization.current_cycle_year);
    await syncMemberPortalsToFirestore(uid, portalState);
    return fullState as unknown as T;
  }

  if (pathname === '/api/admin/reset-clean' && method === 'POST') {
    const subsToClear = [
      'audit_corrections',
      'liquidations',
      'early_withdrawals',
      'agreements',
      'expenses',
      'dietas',
      'attendance',
      'treasurer_counts',
      'meetings',
      'loan_payments',
      'interest_accruals',
      'loan_requests',
      'loan_accounts',
      'share_purchases',
      'members',
      'cycles',
    ];
    try {
      for (const sub of subsToClear) {
        const q = query(collection(db, 'organizations', uid, sub), where('ownerUid', '==', uid));
        const snap = await getDocs(q);
        for (const d of snap.docs) {
          await deleteDoc(d.ref);
        }
      }
      await setDoc(doc(db, 'organizations', uid, 'cycles', '1'), {
        ownerUid: uid,
        id: 1,
        year: 2026,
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
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await updateDoc(doc(db, 'organizations', uid), {
        current_cycle_year: 2026,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `organizations/${uid}`);
    }
    await clearAllMemberPortalsForOrg(uid);
    const freshRaw = await loadRawCollections(uid);
    return { ok: true, state: computeFullAppState(freshRaw, 2026) } as unknown as T;
  }

  const result = await dispatchBoardRoute<T>(
    uid,
    pathname,
    method,
    body,
    activeUser,
    deviceId,
    deviceLabel,
    raw
  );
  if (pathname !== '/api/auth/credentials' && pathname !== '/api/config/portal-visibility') {
    const maybeState = (result as { state?: FullAppState } | null)?.state;
    const portalState =
      maybeState && maybeState.cycle.year === raw.organization.current_cycle_year
        ? maybeState
        : computeFullAppState(raw, raw.organization.current_cycle_year);
    await syncMemberPortalsToFirestore(uid, portalState);
  }
  return result;
}

async function dispatchBoardRoute<T>(
  uid: string,
  pathname: string,
  method: string,
  body: Record<string, unknown>,
  activeUser: BoardUser,
  deviceId: string,
  deviceLabel: string,
  raw: UnicaRawCollections & { stored_board_users: StoredBoardUser[] }
): Promise<T> {

  if (pathname === '/api/auth/credentials' && method === 'PUT') {
    const targetId = Number(body.user_id || activeUser.id);
    if (targetId !== activeUser.id && activeUser.role !== 'secretario') {
      throw new Error('Solo puede editar sus propias credenciales o mediante Secretaría.');
    }
    const targetUser = raw.stored_board_users.find((u) => u.id === targetId);
    if (!targetUser) throw new Error('Usuario no encontrado.');

    const updates: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (body.full_name) {
      updates.full_name = clamp(String(body.full_name).trim(), 120);
      updates.phone = clamp(String(body.phone || '').trim(), 30);
    }
    if (body.new_password && String(body.new_password).length >= 6) {
      updates.password_hash = await hashBoardPassword(String(body.new_password));
    }
    try {
      await updateDoc(doc(db, 'organizations', uid, 'board_users', String(targetId)), updates);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `organizations/${uid}/board_users/${targetId}`);
    }
    return { ok: true } as unknown as T;
  }

  if (pathname === '/api/board-users' && method === 'PUT') {
    const incomingUsers = Array.isArray(body.users)
      ? (body.users as { id?: number; full_name?: string; phone?: string }[])
      : [];
    if (incomingUsers.length === 0) {
      throw new Error('Debe enviar la lista de directivos a actualizar.');
    }

    const updatedUsers: { id: number; full_name: string; phone: string }[] = [];
    for (const item of incomingUsers) {
      const targetId = Number(item.id);
      const targetUser = raw.stored_board_users.find((u) => u.id === targetId);
      if (!targetUser) continue;

      const trimmedName = clamp(String(item.full_name || '').trim(), 120);
      if (!trimmedName) {
        throw new Error(`El nombre del cargo ${targetUser.role} no puede estar vacío.`);
      }
      const trimmedPhone = clamp(String(item.phone ?? targetUser.phone ?? '').trim(), 30);

      if (trimmedName !== targetUser.full_name || trimmedPhone !== targetUser.phone) {
        try {
          await updateDoc(doc(db, 'organizations', uid, 'board_users', String(targetId)), {
            full_name: trimmedName,
            phone: trimmedPhone,
            updatedAt: serverTimestamp(),
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, `organizations/${uid}/board_users/${targetId}`);
        }
      }
      updatedUsers.push({ id: targetId, full_name: trimmedName, phone: trimmedPhone });
    }

    return { ok: true, updated_users: updatedUsers } as unknown as T;
  }

  if (pathname === '/api/config' && method === 'PUT') {
    const updates = {
      name: clamp(String(body.name || 'UNICA').trim(), 120),
      ruc_or_code: clamp(String(body.ruc_or_code || 'UNICA-2026').trim(), 40),
      location: clamp(String(body.location || 'Perú').trim(), 120),
      share_value_cents: Math.max(100, Math.round(Number(body.share_value_soles || 10) * 100)),
      monthly_min_shares:
        body.monthly_min_shares !== undefined && body.monthly_min_shares !== ''
          ? Math.max(0.01, Math.round(Number(body.monthly_min_shares) * 10000) / 10000)
          : 10,
      initial_min_shares:
        body.initial_min_shares !== undefined && body.initial_min_shares !== ''
          ? Math.max(0, Math.round(Number(body.initial_min_shares) * 10000) / 10000)
          : 50,
      absence_fine_cents:
        body.absence_fine_soles !== undefined && body.absence_fine_soles !== ''
          ? Math.max(0, Math.round(Number(body.absence_fine_soles) * 100))
          : 500,
      default_dieta_cents:
        body.default_dieta_soles !== undefined && body.default_dieta_soles !== ''
          ? Math.max(0, Math.round(Number(body.default_dieta_soles) * 100))
          : 1000,
      updatedAt: serverTimestamp(),
    };
    try {
      await updateDoc(doc(db, 'organizations', uid), updates);
      Object.assign(raw.organization, updates);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `organizations/${uid}`);
    }
    return computeFullAppState(raw) as unknown as T;
  }

  if (pathname === '/api/config/portal-visibility' && method === 'PUT') {
    const asOptBool = (val: unknown): boolean | undefined =>
      typeof val === 'boolean' ? val : undefined;
    const normalized = normalizeMemberPortalVisibility({
      show_kpi_shares: asOptBool(body.show_kpi_shares),
      show_kpi_share_capital: asOptBool(body.show_kpi_share_capital),
      show_kpi_loan_debt: asOptBool(body.show_kpi_loan_debt),
      show_kpi_fines: asOptBool(body.show_kpi_fines),
      show_kpi_final_debt: asOptBool(body.show_kpi_final_debt),
      show_section_resumen: asOptBool(body.show_section_resumen),
      show_section_acciones: asOptBool(body.show_section_acciones),
      show_section_prestamos: asOptBool(body.show_section_prestamos),
      show_section_pagos: asOptBool(body.show_section_pagos),
      show_section_asistencia: asOptBool(body.show_section_asistencia),
    });
    try {
      await updateDoc(doc(db, 'organizations', uid), {
        portal_visibility: normalized,
        updatedAt: serverTimestamp(),
      });
      raw.organization.portal_visibility = normalized;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `organizations/${uid}`);
    }
    const nextState = computeFullAppState(raw);
    const portalState =
      nextState.cycle.year === raw.organization.current_cycle_year
        ? nextState
        : computeFullAppState(raw, raw.organization.current_cycle_year);
    const portalSync = await syncMemberPortalsToFirestore(uid, portalState);
    return { state: nextState, portalSync } as unknown as T;
  }



  if (pathname === '/api/members' && method === 'POST') {
    const res = await executeUnicaAction(uid, 'create_member', body, activeUser, deviceId, deviceLabel, raw);
    return { ...res, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname === '/api/members/import' && method === 'POST') {
    const res = await executeUnicaAction(uid, 'import_members', body, activeUser, deviceId, deviceLabel, raw);
    return { ...res, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname.startsWith('/api/members/') && pathname.endsWith('/withdraw') && method === 'POST') {
    const memberId = Number(pathname.split('/')[3]);
    const cycleYear = raw.organization.current_cycle_year;
    const wDate = clamp(String(body.withdrawal_date || new Date().toISOString().slice(0, 10)), 20);
    const wMonth = Math.min(12, Math.max(1, parseInt(wDate.split('-')[1] || '1', 10)));
    const payMethod = String(body.payment_method || 'efectivo') as PaymentMethod;

    const state = computeFullAppState(raw, cycleYear);
    const summary = state.member_summaries.find((ms) => ms.member.id === memberId);
    if (!summary) throw new Error('Socio no encontrado.');
    if (summary.member.status !== 'activo' && summary.member.status !== 'retiro_solicitado') {
      throw new Error('El socio ya se encuentra retirado.');
    }

    const shareCapital = summary.share_capital_cents;
    const pendingInt = summary.pending_interest_cents;
    const pendingPrin = summary.principal_balance_cents;
    let remainingFavor = shareCapital;
    const intDeducted = Math.min(remainingFavor, pendingInt);
    remainingFavor -= intDeducted;
    const prinDeducted = Math.min(remainingFavor, pendingPrin);
    remainingFavor -= prinDeducted;
    const netPayout = remainingFavor;
    const remainingFrozenDebt = (pendingInt - intDeducted) + (pendingPrin - prinDeducted);

    if (netPayout > state.kpis.available_cash_cents) {
      throw new Error(
        `Liquidez insuficiente en caja (disponible S/ ${(state.kpis.available_cash_cents / 100).toFixed(2)}) para devolver S/ ${(netPayout / 100).toFixed(2)}.`
      );
    }

    const nextStatus: Member['status'] = remainingFrozenDebt > 0 ? 'retirado_con_deuda' : 'retirado_sin_deuda';
    const wId = nextId(raw.early_withdrawals);
    const now = new Date().toISOString();
    const newW: EarlyWithdrawal = {
      id: wId,
      member_id: memberId,
      cycle_year: cycleYear,
      month: wMonth,
      withdrawal_date: wDate,
      share_capital_cents: shareCapital,
      pending_interest_deducted_cents: intDeducted,
      pending_principal_deducted_cents: prinDeducted,
      net_payout_cents: netPayout,
      remaining_frozen_debt_cents: remainingFrozenDebt,
      payment_method: payMethod,
      notes: clamp(String(body.notes || 'Retiro anticipado aprobado por directiva'), 400),
      created_by_name: clamp(activeUser.full_name, 120),
      device_label: clamp(deviceLabel, 80),
      created_at: now,
    };

    try {
      await setDoc(doc(db, 'organizations', uid, 'early_withdrawals', String(wId)), {
        ownerUid: uid,
        ...newW,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      raw.early_withdrawals.push(newW);

      await updateDoc(doc(db, 'organizations', uid, 'members', String(memberId)), {
        status: nextStatus,
        withdrawal_date: wDate,
        updatedAt: serverTimestamp(),
      });
      const mem = raw.members.find((m) => m.id === memberId);
      if (mem) {
        mem.status = nextStatus;
        mem.withdrawal_date = wDate;
      }
      await syncLoanAccountToFirestore(uid, memberId, raw, cycleYear);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `organizations/${uid}/early_withdrawals/${wId}`);
    }

    return {
      ok: true,
      net_payout_cents: netPayout,
      remaining_frozen_debt_cents: remainingFrozenDebt,
      state: computeFullAppState(raw),
    } as unknown as T;
  }

  if (pathname.startsWith('/api/members/') && method === 'PUT') {
    const memberId = Number(pathname.split('/')[3]);
    const mem = raw.members.find((m) => m.id === memberId);
    if (!mem) throw new Error('Socio no encontrado.');

    const code = clamp(String(body.code ?? mem.code).trim(), 30);
    const first_names = clamp(String(body.first_names ?? mem.first_names).trim(), 100);
    const last_names = clamp(String(body.last_names ?? mem.last_names).trim(), 100);
    const dni = clamp(String(body.dni ?? mem.dni).trim(), 20);
    const phone = clamp(String(body.phone ?? mem.phone).trim(), 30);
    const address = clamp(String(body.address ?? mem.address).trim(), 200);
    const request_date = clamp(String(body.request_date ?? mem.request_date).trim(), 20);
    const approval_date = clamp(String(body.approval_date ?? mem.approval_date).trim(), 20);
    const approved_by = clamp(String(body.approved_by ?? mem.approved_by).trim(), 120);
    const join_date = clamp(String(body.join_date ?? mem.join_date).trim(), 20);
    const observations = clamp(String(body.observations ?? mem.observations), 500);

    if (!code || !first_names || !last_names || !dni) {
      throw new Error('Código, nombres, apellidos y DNI son obligatorios.');
    }
    if (!request_date || !approval_date || !approved_by || !join_date) {
      throw new Error('Las fechas y responsable de aprobación son obligatorios.');
    }
    const duplicateCode = raw.members.find(
      (m) => m.id !== memberId && m.code.toLowerCase() === code.toLowerCase()
    );
    if (duplicateCode) {
      throw new Error(`Ya existe otro socio registrado con el código ${code}.`);
    }

    try {
      await updateDoc(doc(db, 'organizations', uid, 'members', String(memberId)), {
        code,
        first_names,
        last_names,
        dni,
        phone,
        address,
        request_date,
        approval_date,
        approved_by,
        join_date,
        observations,
        updatedAt: serverTimestamp(),
      });
      Object.assign(mem, {
        code,
        first_names,
        last_names,
        dni,
        phone,
        address,
        request_date,
        approval_date,
        approved_by,
        join_date,
        observations,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `organizations/${uid}/members/${memberId}`);
    }
    return { ok: true, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname.startsWith('/api/members/') && method === 'DELETE') {
    const memberId = Number(pathname.split('/')[3]);
    const member = raw.members.find((m) => m.id === memberId);
    if (!member) throw new Error('Socio no encontrado.');

    const relatedCollections: [string, { id: number; member_id: number }[]][] = [
      ['share_purchases', raw.share_purchases],
      ['loan_payments', raw.loan_payments],
      ['interest_accruals', raw.interest_accruals],
      ['loan_requests', raw.loan_requests],
      ['loan_accounts', raw.loan_accounts],
      ['attendance', raw.attendance],
      ['early_withdrawals', raw.early_withdrawals],
      ['liquidations', raw.liquidations],
    ];

    try {
      for (const [sub, items] of relatedCollections) {
        for (const item of items.filter((i) => i.member_id === memberId)) {
          await deleteDoc(doc(db, 'organizations', uid, sub, String(item.id)));
        }
      }
      await deleteDoc(doc(db, 'organizations', uid, 'members', String(memberId)));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `organizations/${uid}/members/${memberId}`);
    }

    const freshRaw = await loadRawCollections(uid);
    Object.assign(raw, freshRaw);
    return { ok: true, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname === '/api/shares' && method === 'POST') {
    const res = await executeUnicaAction(uid, 'buy_shares', body, activeUser, deviceId, deviceLabel, raw);
    return { ...res, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname === '/api/shares/prior-year' && method === 'POST') {
    const res = await executeUnicaAction(uid, 'set_prior_year_shares', body, activeUser, deviceId, deviceLabel, raw);
    return { ...res, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname === '/api/loans/request' && method === 'POST') {
    const res = await executeUnicaAction(uid, 'create_loan_request', body, activeUser, deviceId, deviceLabel, raw);
    return { ...res, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname.startsWith('/api/loans/') && pathname.endsWith('/vote') && method === 'POST') {
    const reqId = pathname.split('/')[3];
    const res = await executeUnicaAction(
      uid,
      'vote_loan_request',
      { ...body, request_id: reqId },
      activeUser,
      deviceId,
      deviceLabel,
      raw
    );
    return { ...res, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname.startsWith('/api/loans/') && pathname.endsWith('/disburse') && method === 'POST') {
    const reqId = pathname.split('/')[3];
    const res = await executeUnicaAction(
      uid,
      'disburse_loan',
      { ...body, request_id: reqId },
      activeUser,
      deviceId,
      deviceLabel,
      raw
    );
    return { ...res, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname.startsWith('/api/loans/') && pathname.endsWith('/term') && method === 'POST') {
    const reqId = pathname.split('/')[3];
    const res = await executeUnicaAction(
      uid,
      'update_loan_term',
      { ...body, request_id: reqId },
      activeUser,
      deviceId,
      deviceLabel,
      raw
    );
    return { ...res, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname.startsWith('/api/loans/') && method === 'DELETE') {
    const reqId = Number(pathname.split('/')[3]);
    const reqRow = raw.loan_requests.find((r) => r.id === reqId);
    if (!reqRow) throw new Error('Solicitud de préstamo no encontrada.');
    if (reqRow.status === 'desembolsado') {
      throw new Error('No se puede quitar un préstamo que ya fue desembolsado.');
    }

    try {
      await deleteDoc(doc(db, 'organizations', uid, 'loan_requests', String(reqId)));
      raw.loan_requests = raw.loan_requests.filter((r) => r.id !== reqId);
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `organizations/${uid}/loan_requests/${reqId}`);
    }

    return { ok: true, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname === '/api/loans/accrue-interest' && method === 'POST') {
    const res = await executeUnicaAction(uid, 'accrue_monthly_interest', body, activeUser, deviceId, deviceLabel, raw);
    return { ...res, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname === '/api/loans/payment' && method === 'POST') {
    const res = await executeUnicaAction(uid, 'register_loan_payment', body, activeUser, deviceId, deviceLabel, raw);
    return { ...res, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname === '/api/loans/opening-balance' && method === 'POST') {
    const res = await executeUnicaAction(uid, 'set_opening_loan_balance', body, activeUser, deviceId, deviceLabel, raw);
    return { ...res, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname === '/api/meetings' && method === 'POST') {
    const month = Number(body.month);
    const cycleYear = raw.organization.current_cycle_year;
    const exists = raw.meetings.find((m) => m.cycle_year === cycleYear && m.month === month);
    if (exists) throw new Error('Ya existe una reunión registrada para este mes.');

    const mId = nextId(raw.meetings);
    const newM: Meeting = {
      id: mId,
      cycle_year: cycleYear,
      month,
      meeting_date: clamp(String(body.meeting_date || new Date().toISOString().slice(0, 10)), 20),
      status: 'abierta',
      agenda_notes: clamp(String(body.agenda_notes || ''), 500),
      president_approved: 0,
      treasurer_approved: 0,
      secretary_approved: 0,
      closed_at: null,
      needs_review: 0,
      offline_recorded: body.offline_recorded ? 1 : 0,
      created_by_name: clamp(activeUser.full_name, 120),
      device_label: clamp(deviceLabel, 80),
    };
    try {
      await setDoc(doc(db, 'organizations', uid, 'meetings', String(mId)), {
        ownerUid: uid,
        ...newM,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      raw.meetings.push(newM);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `organizations/${uid}/meetings/${mId}`);
    }
    return { ok: true, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname.startsWith('/api/meetings/') && pathname.endsWith('/treasurer-count') && method === 'POST') {
    const month = pathname.split('/')[3];
    const res = await executeUnicaAction(
      uid,
      'save_treasurer_count',
      { ...body, month },
      activeUser,
      deviceId,
      deviceLabel,
      raw
    );
    return { ...res, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname.startsWith('/api/meetings/') && pathname.endsWith('/approve-close') && method === 'POST') {
    const month = pathname.split('/')[3];
    const res = await executeUnicaAction(
      uid,
      'approve_monthly_close',
      { ...body, month },
      activeUser,
      deviceId,
      deviceLabel,
      raw
    );
    return { ...res, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname.startsWith('/api/meetings/') && pathname.endsWith('/agreements') && method === 'POST') {
    const month = pathname.split('/')[3];
    const res = await executeUnicaAction(
      uid,
      'save_agreement',
      { ...body, month },
      activeUser,
      deviceId,
      deviceLabel,
      raw
    );
    return { ...res, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname === '/api/attendance' && method === 'POST') {
    const res = await executeUnicaAction(uid, 'record_attendance', body, activeUser, deviceId, deviceLabel, raw);
    return { ...res, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname.startsWith('/api/attendance/') && pathname.endsWith('/vote-justification') && method === 'POST') {
    const attId = pathname.split('/')[3];
    const res = await executeUnicaAction(
      uid,
      'vote_justification',
      { ...body, attendance_id: attId },
      activeUser,
      deviceId,
      deviceLabel,
      raw
    );
    return { ...res, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname.startsWith('/api/attendance/') && pathname.endsWith('/pay-fine') && method === 'POST') {
    const attId = pathname.split('/')[3];
    const res = await executeUnicaAction(
      uid,
      'pay_fine',
      { ...body, attendance_id: attId },
      activeUser,
      deviceId,
      deviceLabel,
      raw
    );
    return { ...res, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname === '/api/dietas' && method === 'POST') {
    const res = await executeUnicaAction(uid, 'save_dieta', body, activeUser, deviceId, deviceLabel, raw);
    return { ...res, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname === '/api/expenses' && method === 'POST') {
    const res = await executeUnicaAction(uid, 'create_expense', body, activeUser, deviceId, deviceLabel, raw);
    return { ...res, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname.startsWith('/api/expenses/') && pathname.endsWith('/vote') && method === 'POST') {
    const expId = pathname.split('/')[3];
    const res = await executeUnicaAction(
      uid,
      'vote_expense',
      { ...body, expense_id: expId },
      activeUser,
      deviceId,
      deviceLabel,
      raw
    );
    return { ...res, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname === '/api/annual-close/calculate' && method === 'POST') {
    const cycleYear = Number(body.cycle_year || raw.organization.current_cycle_year);
    if (
      body.include_retired_profit !== undefined &&
      typeof body.include_retired_profit !== 'boolean'
    ) {
      throw new Error('El parámetro include_retired_profit debe ser booleano.');
    }
    const includeRetiredProfit = body.include_retired_profit !== false;

    const state = computeFullAppState(raw, cycleYear);
    if (state.cycle.status === 'cerrado') {
      throw new Error('Este ciclo anual ya está cerrado.');
    }

    const withdrawnMemberIdsInCycle = new Set(
      raw.early_withdrawals
        .filter((w) => w.cycle_year === cycleYear)
        .map((w) => w.member_id)
    );
    const scenario = computeAnnualCloseScenario(
      state,
      includeRetiredProfit,
      withdrawnMemberIdsInCycle
    );

    const cycleDoc = raw.cycles.find((c) => c.year === cycleYear);
    try {
      if (cycleDoc) {
        await updateDoc(doc(db, 'organizations', uid, 'cycles', String(cycleDoc.id)), {
          net_profit_cents: scenario.net_profit_cents,
          gift_reserve_cents: scenario.gift_reserve_cents,
          admin_reserve_cents: scenario.admin_reserve_cents,
          distributable_profit_cents: scenario.distributable_profit_cents,
          updatedAt: serverTimestamp(),
        });
        Object.assign(cycleDoc, {
          net_profit_cents: scenario.net_profit_cents,
          gift_reserve_cents: scenario.gift_reserve_cents,
          admin_reserve_cents: scenario.admin_reserve_cents,
          distributable_profit_cents: scenario.distributable_profit_cents,
        });
      }

      for (const liq of raw.liquidations.filter((l) => l.cycle_year === cycleYear && l.status !== 'pagada')) {
        await deleteDoc(doc(db, 'organizations', uid, 'liquidations', String(liq.id)));
      }
      raw.liquidations = raw.liquidations.filter((l) => !(l.cycle_year === cycleYear && l.status !== 'pagada'));

      for (const row of scenario.rows) {
        const alreadyPaid = raw.liquidations.find(
          (l) => l.cycle_year === cycleYear && l.member_id === row.member_id && l.status === 'pagada'
        );
        if (alreadyPaid) continue;

        const liqId = nextId(raw.liquidations);
        const hasCarryOverDebt =
          row.carry_over_principal_debt_cents > 0 || row.carry_over_interest_debt_cents > 0;
        const newLiq: AnnualLiquidation = {
          id: liqId,
          cycle_year: cycleYear,
          member_id: row.member_id,
          total_shares: row.total_shares,
          share_capital_cents: row.share_capital_cents,
          shares_months_score: row.shares_months_score,
          participation_pct: row.participation_pct,
          profit_share_cents: row.profit_share_cents,
          pending_interest_deducted_cents: row.pending_interest_deducted_cents,
          pending_principal_deducted_cents: row.pending_principal_deducted_cents,
          net_payout_cents: row.net_payout_cents,
          carry_over_principal_debt_cents: row.carry_over_principal_debt_cents,
          carry_over_interest_debt_cents: row.carry_over_interest_debt_cents,
          status: 'calculada',
          payment_method: null,
          payment_date: null,
          operation_number: hasCarryOverDebt ? `CUOTAS:${CARRY_OVER_DEBT_INSTALLMENTS}` : null,
          voucher_ref: null,
          paid_by_name: null,
        };
        await setDoc(doc(db, 'organizations', uid, 'liquidations', String(liqId)), {
          ownerUid: uid,
          ...newLiq,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        raw.liquidations.push(newLiq);
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `organizations/${uid}/liquidations`);
    }
    return { ok: true, state: computeFullAppState(raw, cycleYear) } as unknown as T;
  }

  if (pathname === '/api/annual-close/approve' && method === 'POST') {
    const cycleYear = Number(body.cycle_year || raw.organization.current_cycle_year);
    const asRole = activeUser.role;
    const offlineNote = body.offline_agreement_note ? clamp(String(body.offline_agreement_note), 500) : null;

    const cycleDoc = raw.cycles.find((c) => c.year === cycleYear);
    if (!cycleDoc) throw new Error('Ciclo no encontrado.');
    if (cycleDoc.status === 'cerrado') throw new Error('Este ciclo anual ya está cerrado.');
    const liqsCount = raw.liquidations.filter((l) => l.cycle_year === cycleYear).length;
    if (liqsCount === 0) {
      throw new Error('Primero debe calcular las utilidades y liquidaciones del ciclo.');
    }

    const pres = asRole === 'presidente' ? 1 : cycleDoc.president_approved;
    const teso = asRole === 'tesorero' ? 1 : cycleDoc.treasurer_approved;
    const sec = asRole === 'secretario' ? 1 : cycleDoc.secretary_approved;
    const approvedByPresident = pres === 1;
    const closedAt = approvedByPresident ? new Date().toISOString() : null;

    try {
      await updateDoc(doc(db, 'organizations', uid, 'cycles', String(cycleDoc.id)), {
        president_approved: pres,
        treasurer_approved: teso,
        secretary_approved: sec,
        offline_agreement_note: offlineNote ?? cycleDoc.offline_agreement_note,
        status: approvedByPresident ? 'cerrado' : 'abierto',
        closed_at: closedAt,
        updatedAt: serverTimestamp(),
      });
      Object.assign(cycleDoc, {
        president_approved: pres,
        treasurer_approved: teso,
        secretary_approved: sec,
        offline_agreement_note: offlineNote ?? cycleDoc.offline_agreement_note,
        status: approvedByPresident ? 'cerrado' : 'abierto',
        closed_at: closedAt,
      });

      if (approvedByPresident) {
        for (const liq of raw.liquidations.filter((l) => l.cycle_year === cycleYear && l.status === 'calculada')) {
          const nextSt: AnnualLiquidation['status'] = liq.net_payout_cents === 0 ? 'pagada' : 'aprobada';
          await updateDoc(doc(db, 'organizations', uid, 'liquidations', String(liq.id)), {
            status: nextSt,
            updatedAt: serverTimestamp(),
          });
          liq.status = nextSt;
        }
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `organizations/${uid}/cycles/${cycleDoc.id}`);
    }
    return {
      ok: true,
      unanimous: approvedByPresident,
      closed: approvedByPresident,
      state: computeFullAppState(raw, cycleYear),
    } as unknown as T;
  }

  if (pathname.startsWith('/api/liquidations/') && pathname.endsWith('/pay') && method === 'POST') {
    const liqId = Number(pathname.split('/')[3]);
    const liq = raw.liquidations.find((l) => l.id === liqId);
    if (!liq) throw new Error('Liquidación no encontrada.');
    if (liq.status === 'pagada') throw new Error('Esta liquidación ya fue pagada.');
    if (liq.status === 'calculada') {
      throw new Error('La liquidación debe estar aprobada por el Presidente en el cierre anual antes del pago.');
    }

    const state = computeFullAppState(raw, raw.organization.current_cycle_year);
    if (state.kpis.available_cash_cents < liq.net_payout_cents) {
      try {
        await updateDoc(doc(db, 'organizations', uid, 'liquidations', String(liqId)), {
          status: 'pendiente',
          updatedAt: serverTimestamp(),
        });
        liq.status = 'pendiente';
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `organizations/${uid}/liquidations/${liqId}`);
      }
      throw new Error(
        `Liquidez insuficiente en caja (disponible S/ ${(state.kpis.available_cash_cents / 100).toFixed(2)}) para pagar el importe completo (S/ ${(liq.net_payout_cents / 100).toFixed(2)}). No se permiten pagos parciales; la liquidación permanece pendiente.`
      );
    }

    const payMethod = String(body.payment_method || 'efectivo') as PaymentMethod;
    const payDate = clamp(String(body.payment_date || new Date().toISOString().slice(0, 10)), 20);
    const opNum = clamp(String(body.operation_number || ''), 60);
    const vRef = clamp(String(body.voucher_ref || ''), 60);
    const paidBy = clamp(activeUser.full_name, 120);

    try {
      await updateDoc(doc(db, 'organizations', uid, 'liquidations', String(liqId)), {
        status: 'pagada',
        payment_method: payMethod,
        payment_date: payDate,
        operation_number: opNum,
        voucher_ref: vRef,
        paid_by_name: paidBy,
        updatedAt: serverTimestamp(),
      });
      Object.assign(liq, {
        status: 'pagada',
        payment_method: payMethod,
        payment_date: payDate,
        operation_number: opNum,
        voucher_ref: vRef,
        paid_by_name: paidBy,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `organizations/${uid}/liquidations/${liqId}`);
    }
    return { ok: true, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname === '/api/cycles/start-next' && method === 'POST') {
    const currentYear = raw.organization.current_cycle_year;
    const state = computeFullAppState(raw, currentYear);
    if (state.cycle.status !== 'cerrado') {
      throw new Error('Debe aprobar el cierre anual por el Presidente antes de iniciar el siguiente ciclo.');
    }
    const nextYear = currentYear + 1;
    if (raw.cycles.find((c) => c.year === nextYear)) {
      throw new Error(`El ciclo ${nextYear} ya fue iniciado.`);
    }

    const openingCash = state.kpis.available_cash_cents;
    try {
      for (const liq of raw.liquidations.filter((l) => l.cycle_year === currentYear)) {
        const hasCarryOver =
          liq.carry_over_principal_debt_cents > 0 || liq.carry_over_interest_debt_cents > 0;
        const needsCuotasTag = hasCarryOver && !/CUOTAS:\d+/i.test(liq.operation_number || '');
        const needsPendingStatus = liq.status === 'aprobada';
        if (needsCuotasTag || needsPendingStatus) {
          const nextOpNum = needsCuotasTag
            ? `CUOTAS:${CARRY_OVER_DEBT_INSTALLMENTS}`
            : liq.operation_number;
          const nextStatus = needsPendingStatus ? 'pendiente' : liq.status;
          await updateDoc(doc(db, 'organizations', uid, 'liquidations', String(liq.id)), {
            status: nextStatus,
            operation_number: nextOpNum,
            updatedAt: serverTimestamp(),
          });
          liq.status = nextStatus;
          liq.operation_number = nextOpNum;
        }
      }

      const nextCycleId = nextId(raw.cycles);
      const newCycle: Cycle = {
        id: nextCycleId,
        year: nextYear,
        opening_cash_cents: openingCash,
        status: 'abierto',
        carry_over_from_cycle_id: state.cycle.id,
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
      await setDoc(doc(db, 'organizations', uid, 'cycles', String(nextCycleId)), {
        ownerUid: uid,
        ...newCycle,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      raw.cycles.push(newCycle);

      await updateDoc(doc(db, 'organizations', uid), {
        current_cycle_year: nextYear,
        updatedAt: serverTimestamp(),
      });
      raw.organization.current_cycle_year = nextYear;

      const mId = nextId(raw.meetings);
      const openMeeting: Meeting = {
        id: mId,
        cycle_year: nextYear,
        month: 1,
        meeting_date: `${nextYear}-01-10`,
        status: 'abierta',
        agenda_notes: 'Reunión de apertura del ciclo anual (mínimo 10 acciones para socios continuadores)',
        president_approved: 0,
        treasurer_approved: 0,
        secretary_approved: 0,
        closed_at: null,
        needs_review: 0,
        offline_recorded: 0,
        created_by_name: clamp(activeUser.full_name, 120),
        device_label: clamp(deviceLabel, 80),
      };
      await setDoc(doc(db, 'organizations', uid, 'meetings', String(mId)), {
        ownerUid: uid,
        ...openMeeting,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      raw.meetings.push(openMeeting);

      for (const m of raw.members) {
        await syncLoanAccountToFirestore(uid, m.id, raw, nextYear);
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `organizations/${uid}/cycles`);
    }
    return { ok: true, nextYear, state: computeFullAppState(raw, nextYear) } as unknown as T;
  }

  if (pathname === '/api/corrections' && method === 'POST') {
    if (activeUser.role !== 'secretario' && activeUser.role !== 'presidente') {
      throw new Error('Solo el Presidente o el Secretario están autorizados para registrar correcciones de operaciones.');
    }
    const {
      operation_type,
      operation_id,
      new_amount_soles,
      new_quantity,
      new_month,
      new_date,
      new_term_months,
      new_member_id,
      reason,
    } = body;
    const cleanReason = clamp(String(reason || '').trim(), 400);
    if (!cleanReason) {
      throw new Error('Debe ingresar un motivo obligatorio para la corrección de auditoría.');
    }

    const opId = Number(operation_id);
    const opType = String(operation_type || '');
    const now = new Date().toISOString();
    const MONTH_LABELS = [
      'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
      'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
    ];
    let prevText = '';
    let newText = '';
    let cycleYear = raw.organization.current_cycle_year;
    let month = 1;
    let minAffectedMonth = 1;
    let summary = '';
    const affectedMemberIds = new Set<number>();
    let affectsClosedCashLedger = true;

    if (opType === 'share_purchase') {
      const row = raw.share_purchases.find((s) => s.id === opId);
      if (!row) throw new Error('Compra de acciones no encontrada.');
      const qty =
        new_quantity !== undefined && new_quantity !== ''
          ? Math.round(Number(new_quantity) * 10000) / 10000
          : row.quantity;
      if (!Number.isFinite(qty) || qty < 0) throw new Error('Nueva cantidad inválida.');
      const targetMonth =
        new_month !== undefined && new_month !== '' ? Math.floor(Number(new_month)) : row.month;
      if (!Number.isInteger(targetMonth) || targetMonth < 1 || targetMonth > 12) {
        throw new Error('El mes seleccionado es inválido (debe ser entre 1 y 12).');
      }
      const targetDate = clamp(
        String(new_date !== undefined && String(new_date).trim() ? new_date : row.operation_date).trim(),
        20
      );
      if (!targetDate) {
        throw new Error('Debe indicar una fecha de operación válida.');
      }
      if (qty === row.quantity && targetMonth === row.month && targetDate === row.operation_date) {
        throw new Error('No se detectaron cambios respecto al registro original.');
      }

      const newTotal = Math.round(qty * row.unit_value_cents);
      const oldMonth = row.month;
      const oldDate = row.operation_date;

      prevText = clamp(
        `${MONTH_LABELS[oldMonth - 1] || `Mes ${oldMonth}`} (${oldDate}) · ${row.quantity} acc. (S/ ${(row.total_cents / 100).toFixed(2)})`,
        200
      );
      newText = clamp(
        `${MONTH_LABELS[targetMonth - 1] || `Mes ${targetMonth}`} (${targetDate}) · ${qty} acc. (S/ ${(newTotal / 100).toFixed(2)})`,
        200
      );
      cycleYear = row.cycle_year;
      month = targetMonth;
      minAffectedMonth = Math.min(oldMonth, targetMonth);
      summary = clamp(`Acciones socio #${row.member_id}: ${prevText} -> ${newText}`, 300);

      try {
        await updateDoc(doc(db, 'organizations', uid, 'share_purchases', String(opId)), {
          quantity: qty,
          total_cents: newTotal,
          month: targetMonth,
          operation_date: targetDate,
          updatedAt: serverTimestamp(),
        });
        row.quantity = qty;
        row.total_cents = newTotal;
        row.month = targetMonth;
        row.operation_date = targetDate;
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `organizations/${uid}/share_purchases/${opId}`);
      }
    } else if (opType === 'loan_payment') {
      const row = raw.loan_payments.find((p) => p.id === opId);
      if (!row) throw new Error('Pago de préstamo no encontrado.');
      const newCents =
        new_amount_soles !== undefined && new_amount_soles !== ''
          ? Math.round(Number(new_amount_soles) * 100)
          : row.amount_cents;
      if (!Number.isFinite(newCents) || newCents <= 0) throw new Error('Nuevo monto inválido.');
      const targetMonth =
        new_month !== undefined && new_month !== '' ? Math.floor(Number(new_month)) : row.month;
      if (!Number.isInteger(targetMonth) || targetMonth < 1 || targetMonth > 12) {
        throw new Error('El mes seleccionado es inválido (debe ser entre 1 y 12).');
      }
      const targetDate = clamp(
        String(new_date !== undefined && String(new_date).trim() ? new_date : row.payment_date).trim(),
        20
      );
      if (!targetDate) {
        throw new Error('Debe indicar una fecha de pago válida.');
      }
      if (newCents === row.amount_cents && targetMonth === row.month && targetDate === row.payment_date) {
        throw new Error('No se detectaron cambios respecto al registro original.');
      }

      const oldMonth = row.month;
      const oldDate = row.payment_date;
      cycleYear = row.cycle_year;
      month = targetMonth;
      minAffectedMonth = Math.min(oldMonth, targetMonth);
      affectedMemberIds.add(row.member_id);

      // Simulate accruals & payment timeline in memory before writing to Firestore
      const simPayments = raw.loan_payments.map((p) =>
        p.id === opId ? { ...p, amount_cents: newCents, month: targetMonth, payment_date: targetDate } : { ...p }
      );
      let simAccruals = raw.interest_accruals.map((a) => ({ ...a }));

      let orphanOldAccrual: InterestAccrual | null = null;
      if (targetMonth < oldMonth && oldMonth >= 2) {
        const hasOtherMembersInOldMonth = simAccruals.some(
          (a) => a.cycle_year === cycleYear && a.month === oldMonth && a.member_id !== row.member_id
        );
        const hasOtherPaymentsInOldMonth = simPayments.some(
          (p) => p.cycle_year === cycleYear && p.month === oldMonth && p.member_id === row.member_id
        );
        if (!hasOtherMembersInOldMonth && !hasOtherPaymentsInOldMonth) {
          const candidate = simAccruals.find(
            (a) => a.member_id === row.member_id && a.cycle_year === cycleYear && a.month === oldMonth
          );
          if (candidate) {
            orphanOldAccrual = candidate;
            simAccruals = simAccruals.filter((a) => a.id !== candidate.id);
          }
        }
      }

      let accrualToCreate: InterestAccrual | null = null;
      const simRaw: UnicaRawCollections = {
        ...raw,
        loan_payments: simPayments,
        interest_accruals: simAccruals,
      };
      if (targetMonth >= 2) {
        const alreadyAccrued = simAccruals.some(
          (a) => a.member_id === row.member_id && a.cycle_year === cycleYear && a.month === targetMonth
        );
        if (!alreadyAccrued) {
          const startState = computePrincipalAtStartOfMonth(row.member_id, simRaw, cycleYear, targetMonth);
          if (!startState.frozen && startState.totalPrincipalCents > 0) {
            const orgRate = raw.organization.monthly_interest_rate;
            const interestCents = Math.round(startState.totalPrincipalCents * orgRate);
            const accId = nextId(raw.interest_accruals);
            accrualToCreate = {
              id: accId,
              member_id: row.member_id,
              cycle_year: cycleYear,
              month: targetMonth,
              base_principal_cents: startState.totalPrincipalCents,
              accrued_cents: interestCents,
              promoted_disbursement_cents: startState.pendingDisbursementCents,
              created_by_name: clamp(activeUser.full_name, 120),
              device_label: clamp(deviceLabel, 80),
              created_at: now,
            };
            simAccruals.push(accrualToCreate);
          }
        }
      }

      // Validate that all payments for this member in the simulated timeline fit available debt
      computeLoanAccountStateForMember(row.member_id, simRaw, cycleYear);
      const simTargetPay = simPayments.find((p) => p.id === opId);
      if (
        simTargetPay &&
        simTargetPay.applied_to_interest_cents + simTargetPay.applied_to_principal_cents < newCents
      ) {
        throw new Error(
          `En ${MONTH_LABELS[targetMonth - 1] || `el mes ${targetMonth}`} el socio aún no registraba deuda suficiente para cubrir este pago.`
        );
      }

      prevText = clamp(
        `${MONTH_LABELS[oldMonth - 1] || `Mes ${oldMonth}`} (${oldDate}) · S/ ${(row.amount_cents / 100).toFixed(2)}`,
        200
      );
      newText = clamp(
        `${MONTH_LABELS[targetMonth - 1] || `Mes ${targetMonth}`} (${targetDate}) · S/ ${(newCents / 100).toFixed(2)}`,
        200
      );
      summary = clamp(`Pago préstamo socio #${row.member_id}: ${prevText} -> ${newText}`, 300);

      try {
        if (orphanOldAccrual) {
          await deleteDoc(doc(db, 'organizations', uid, 'interest_accruals', String(orphanOldAccrual.id)));
          raw.interest_accruals = raw.interest_accruals.filter((a) => a.id !== orphanOldAccrual!.id);
        }
        if (accrualToCreate) {
          await setDoc(doc(db, 'organizations', uid, 'interest_accruals', String(accrualToCreate.id)), {
            ownerUid: uid,
            ...accrualToCreate,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          raw.interest_accruals.push(accrualToCreate);
        }
        await updateDoc(doc(db, 'organizations', uid, 'loan_payments', String(opId)), {
          amount_cents: newCents,
          month: targetMonth,
          payment_date: targetDate,
          updatedAt: serverTimestamp(),
        });
        row.amount_cents = newCents;
        row.month = targetMonth;
        row.payment_date = targetDate;
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `organizations/${uid}/loan_payments/${opId}`);
      }
    } else if (opType === 'loan_request') {
      const row = raw.loan_requests.find((r) => r.id === opId);
      if (!row) throw new Error('Solicitud o préstamo no encontrado.');

      const targetMemberId =
        new_member_id !== undefined && new_member_id !== ''
          ? Number(new_member_id)
          : row.member_id;
      const targetMember = raw.members.find((m) => m.id === targetMemberId);
      if (!targetMember) {
        throw new Error('Socio destinatario no encontrado.');
      }
      const memberChanged = targetMemberId !== row.member_id;
      if (memberChanged && targetMember.status !== 'activo') {
        throw new Error('El socio destinatario seleccionado debe encontrarse activo.');
      }

      const targetMonth =
        new_month !== undefined && new_month !== '' ? Math.floor(Number(new_month)) : row.month;
      if (!Number.isInteger(targetMonth) || targetMonth < 1 || targetMonth > 12) {
        throw new Error('El mes seleccionado es inválido (debe ser entre 1 y 12).');
      }

      const currentCents = row.approved_cents > 0 ? row.approved_cents : row.requested_cents;
      const targetCents =
        new_amount_soles !== undefined && new_amount_soles !== ''
          ? Math.round(Number(new_amount_soles) * 100)
          : currentCents;
      if (!Number.isFinite(targetCents) || targetCents <= 0) {
        throw new Error('El monto del préstamo debe ser mayor a cero.');
      }

      const targetTermMonths =
        new_term_months !== undefined && new_term_months !== ''
          ? Math.floor(Number(new_term_months))
          : row.term_months;
      if (!Number.isInteger(targetTermMonths) || targetTermMonths < 1 || targetTermMonths > 12) {
        throw new Error('El plazo en cuotas debe estar entre 1 y 12 meses.');
      }

      const isDisbursed = row.status === 'desembolsado';
      const targetDisbursedAt = isDisbursed
        ? clamp(
            String(
              new_date !== undefined && String(new_date).trim()
                ? new_date
                : row.disbursed_at || `${row.cycle_year}-${String(targetMonth).padStart(2, '0')}-15`
            ).trim(),
            30
          )
        : row.disbursed_at;

      const monthChanged = targetMonth !== row.month;
      const amountChanged = targetCents !== currentCents;
      const termChanged = targetTermMonths !== row.term_months;
      const dateChanged = isDisbursed && targetDisbursedAt !== row.disbursed_at;

      if (!memberChanged && !monthChanged && !amountChanged && !termChanged && !dateChanged) {
        throw new Error('No se detectaron cambios respecto al registro original.');
      }

      if (row.status !== 'rechazado' && (memberChanged || monthChanged)) {
        const monthlyLimitCheck = checkMemberMonthlyLoanLimit(
          raw.loan_requests,
          targetMemberId,
          row.cycle_year,
          targetMonth,
          opId
        );
        if (!monthlyLimitCheck.allowed) {
          throw new Error(monthlyLimitCheck.reason!);
        }
      }

      const oldMemberId = row.member_id;
      const oldMember = raw.members.find((m) => m.id === oldMemberId);
      const oldMemberTag = oldMember ? oldMember.code : `#${oldMemberId}`;
      const newMemberTag = targetMember.code;

      const oldMonth = row.month;
      const oldCents = currentCents;
      const oldTerm = row.term_months;
      const oldDisbursedAt = row.disbursed_at;

      cycleYear = row.cycle_year;
      month = targetMonth;
      minAffectedMonth = Math.min(oldMonth, targetMonth);
      affectsClosedCashLedger = isDisbursed && (monthChanged || amountChanged);

      let affectedOldAccruals: InterestAccrual[] = [];
      const accrualsToCreate: InterestAccrual[] = [];

      if (isDisbursed) {
        affectedMemberIds.add(oldMemberId);
        affectedMemberIds.add(targetMemberId);

        if (memberChanged || monthChanged || amountChanged) {
          const simRequests = raw.loan_requests.map((r) =>
            r.id === opId
              ? {
                  ...r,
                  member_id: targetMemberId,
                  month: targetMonth,
                  approved_cents: targetCents,
                  term_months: targetTermMonths,
                  disbursed_at: targetDisbursedAt,
                }
              : { ...r }
          );
          const simPayments = raw.loan_payments.map((p) => ({ ...p }));
          const membersToRecalc = memberChanged ? [oldMemberId, targetMemberId] : [oldMemberId];
          const fromMonthByMember = new Map<number, number>();
          if (memberChanged) {
            fromMonthByMember.set(oldMemberId, oldMonth + 1);
            fromMonthByMember.set(targetMemberId, targetMonth + 1);
          } else {
            fromMonthByMember.set(oldMemberId, minAffectedMonth + 1);
          }

          const cycleAccruedMonths = new Set(
            raw.interest_accruals
              .filter((a) => a.cycle_year === cycleYear)
              .map((a) => a.month)
          );

          affectedOldAccruals = raw.interest_accruals
            .filter((a) => {
              const fromM = fromMonthByMember.get(a.member_id);
              return fromM !== undefined && a.cycle_year === cycleYear && a.month >= fromM;
            })
            .sort((a, b) => a.month - b.month);

          const removedIds = new Set(affectedOldAccruals.map((a) => a.id));
          const simAccruals = raw.interest_accruals
            .filter((a) => !removedIds.has(a.id))
            .map((a) => ({ ...a }));

          let nextAccId = nextId(raw.interest_accruals);
          for (const mId of membersToRecalc) {
            const fromM = fromMonthByMember.get(mId) || 13;
            const monthsSet = new Set<number>(
              affectedOldAccruals.filter((a) => a.member_id === mId).map((a) => a.month)
            );
            if (memberChanged && mId === targetMemberId) {
              for (const accruedM of cycleAccruedMonths) {
                if (accruedM >= fromM) monthsSet.add(accruedM);
              }
            }
            const sortedMonths = Array.from(monthsSet).sort((a, b) => a - b);

            for (const m of sortedMonths) {
              const simRawStep: UnicaRawCollections = {
                ...raw,
                loan_requests: simRequests,
                loan_payments: simPayments,
                interest_accruals: simAccruals,
              };
              const startState = computePrincipalAtStartOfMonth(
                mId,
                simRawStep,
                cycleYear,
                m
              );
              if (!startState.frozen && startState.totalPrincipalCents > 0) {
                const interestCents = Math.round(
                  startState.totalPrincipalCents * raw.organization.monthly_interest_rate
                );
                const replacementAcc: InterestAccrual = {
                  id: nextAccId++,
                  member_id: mId,
                  cycle_year: cycleYear,
                  month: m,
                  base_principal_cents: startState.totalPrincipalCents,
                  accrued_cents: interestCents,
                  promoted_disbursement_cents: startState.pendingDisbursementCents,
                  created_by_name: clamp(activeUser.full_name, 120),
                  device_label: clamp(deviceLabel, 80),
                  created_at: now,
                };
                simAccruals.push(replacementAcc);
                accrualsToCreate.push(replacementAcc);
              }
            }
          }

          const simRawFinal: UnicaRawCollections = {
            ...raw,
            loan_requests: simRequests,
            loan_payments: simPayments,
            interest_accruals: simAccruals,
          };
          for (const mId of membersToRecalc) {
            computeLoanAccountStateForMember(mId, simRawFinal, cycleYear);
            for (const p of simPayments.filter(
              (x) => x.member_id === mId && x.cycle_year === cycleYear
            )) {
              if (p.applied_to_interest_cents + p.applied_to_principal_cents < p.amount_cents) {
                const errMember = raw.members.find((m) => m.id === mId);
                const errLabel = errMember
                  ? `${errMember.code} — ${errMember.last_names}, ${errMember.first_names}`
                  : `Socio #${mId}`;
                throw new Error(
                  `No se puede aplicar la corrección porque en ${MONTH_LABELS[p.month - 1] || `el mes ${p.month}`} el socio ${errLabel} ya registró un pago (S/ ${(p.amount_cents / 100).toFixed(2)}) que superaría la deuda disponible.`
                );
              }
            }
          }
        }
      }

      prevText = clamp(
        `${oldMemberTag} · ${MONTH_LABELS[oldMonth - 1] || `Mes ${oldMonth}`}${isDisbursed && oldDisbursedAt ? ` (${oldDisbursedAt})` : ''} · S/ ${(oldCents / 100).toFixed(2)} · ${oldTerm}c`,
        200
      );
      newText = clamp(
        `${newMemberTag} · ${MONTH_LABELS[targetMonth - 1] || `Mes ${targetMonth}`}${isDisbursed && targetDisbursedAt ? ` (${targetDisbursedAt})` : ''} · S/ ${(targetCents / 100).toFixed(2)} · ${targetTermMonths}c`,
        200
      );
      summary = clamp(
        memberChanged
          ? `Préstamo ${row.digital_confirmation_code} (${row.status}) ${oldMemberTag} -> ${newMemberTag}: ${prevText} -> ${newText}`
          : `Préstamo ${row.digital_confirmation_code} (${row.status}) ${newMemberTag}: ${prevText} -> ${newText}`,
        300
      );

      try {
        if (isDisbursed && (memberChanged || monthChanged || amountChanged)) {
          for (const oldAcc of affectedOldAccruals) {
            await deleteDoc(
              doc(db, 'organizations', uid, 'interest_accruals', String(oldAcc.id))
            );
          }
          if (affectedOldAccruals.length > 0) {
            const removedIds = new Set(affectedOldAccruals.map((a) => a.id));
            raw.interest_accruals = raw.interest_accruals.filter((a) => !removedIds.has(a.id));
          }
          for (const newAcc of accrualsToCreate) {
            await setDoc(doc(db, 'organizations', uid, 'interest_accruals', String(newAcc.id)), {
              ownerUid: uid,
              ...newAcc,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            raw.interest_accruals.push(newAcc);
          }
        }

        const nextRequestedCents = isDisbursed ? row.requested_cents : targetCents;
        const updateFields: Record<string, unknown> = {
          member_id: targetMemberId,
          month: targetMonth,
          requested_cents: nextRequestedCents,
          approved_cents: targetCents,
          term_months: targetTermMonths,
          updatedAt: serverTimestamp(),
        };
        if (isDisbursed) {
          updateFields.disbursed_at = targetDisbursedAt;
        }
        await updateDoc(doc(db, 'organizations', uid, 'loan_requests', String(opId)), updateFields);

        row.member_id = targetMemberId;
        row.month = targetMonth;
        row.requested_cents = nextRequestedCents;
        row.approved_cents = targetCents;
        row.term_months = targetTermMonths;
        if (isDisbursed) {
          row.disbursed_at = targetDisbursedAt;
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `organizations/${uid}/loan_requests/${opId}`);
      }
    } else if (opType === 'occasional_expense') {
      const row = raw.expenses.find((e) => e.id === opId);
      if (!row) throw new Error('Gasto no encontrado.');
      const newCents = Math.round(Number(new_amount_soles) * 100);
      if (newCents <= 0) throw new Error('Nuevo monto inválido.');

      prevText = clamp(`S/ ${(row.amount_cents / 100).toFixed(2)}`, 200);
      newText = clamp(`S/ ${(newCents / 100).toFixed(2)}`, 200);
      cycleYear = row.cycle_year;
      month = row.month;
      minAffectedMonth = row.month;
      summary = clamp(`Gasto "${row.concept}" mes ${month}: ${prevText} -> ${newText}`, 300);

      try {
        await updateDoc(doc(db, 'organizations', uid, 'expenses', String(opId)), {
          amount_cents: newCents,
          updatedAt: serverTimestamp(),
        });
        row.amount_cents = newCents;
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `organizations/${uid}/expenses/${opId}`);
      }
    } else if (opType === 'board_dieta') {
      const row = raw.dietas.find((d) => d.id === opId);
      if (!row) throw new Error('Dieta no encontrada.');
      const newCents = Math.round(Number(new_amount_soles) * 100);
      if (newCents < 0) throw new Error('Nuevo monto inválido.');

      prevText = clamp(`S/ ${(row.amount_cents / 100).toFixed(2)}`, 200);
      newText = clamp(`S/ ${(newCents / 100).toFixed(2)}`, 200);
      cycleYear = row.cycle_year;
      month = row.month;
      minAffectedMonth = row.month;
      summary = clamp(`Dieta (${row.role}) mes ${month}: ${prevText} -> ${newText}`, 300);

      try {
        await updateDoc(doc(db, 'organizations', uid, 'dietas', String(opId)), {
          amount_cents: newCents,
          updatedAt: serverTimestamp(),
        });
        row.amount_cents = newCents;
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `organizations/${uid}/dietas/${opId}`);
      }
    } else {
      throw new Error('Tipo de operación no soportado para corrección.');
    }

    const acId = nextId(raw.audit_corrections);
    const newAc: AuditCorrection = {
      id: acId,
      operation_type: clamp(opType, 50),
      operation_id: opId,
      cycle_year: cycleYear,
      month,
      previous_value: prevText,
      new_value: newText,
      reason: cleanReason,
      affected_balances_summary: summary,
      user_id: activeUser.id,
      user_name: clamp(activeUser.full_name, 120),
      user_role: activeUser.role,
      device_id: clamp(deviceId, 80),
      device_label: clamp(deviceLabel, 80),
      created_at: now,
    };

    try {
      await setDoc(doc(db, 'organizations', uid, 'audit_corrections', String(acId)), {
        ownerUid: uid,
        ...newAc,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      raw.audit_corrections.push(newAc);

      if (affectsClosedCashLedger) {
        for (const mt of raw.meetings.filter((m) => m.cycle_year === cycleYear && m.month >= minAffectedMonth && m.status === 'cerrada')) {
          await updateDoc(doc(db, 'organizations', uid, 'meetings', String(mt.id)), {
            needs_review: 1,
            updatedAt: serverTimestamp(),
          });
          mt.needs_review = 1;
        }
      }

      for (const mId of affectedMemberIds) {
        await syncLoanAccountToFirestore(uid, mId, raw, cycleYear);
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `organizations/${uid}/audit_corrections/${acId}`);
    }

    return { ok: true, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname === '/api/sync' && method === 'POST') {
    const queue = Array.isArray(body.operations) ? (body.operations as Record<string, unknown>[]) : [];
    const results: { local_id: string; ok: boolean; error?: string }[] = [];

    for (const item of queue) {
      try {
        const endpoint = String(item.endpoint || '');
        const itemPayload: Record<string, unknown> = {
          ...((item.payload as Record<string, unknown>) || {}),
          offline_recorded: 1,
        };
        const devId = String(item.device_id || deviceId);
        const devLabel = String(item.device_label || deviceLabel);

        let actionType = '';
        if (endpoint === '/api/shares') actionType = 'buy_shares';
        else if (endpoint === '/api/loans/payment') actionType = 'register_loan_payment';
        else if (endpoint === '/api/attendance') actionType = 'record_attendance';
        else if (endpoint.includes('/agreements')) {
          actionType = 'save_agreement';
          const parts = endpoint.split('/');
          itemPayload.month = itemPayload.month || Number(parts[3]);
        } else if (endpoint === '/api/dietas') actionType = 'save_dieta';
        else if (endpoint === '/api/expenses') actionType = 'create_expense';
        else if (endpoint === '/api/loans/request') actionType = 'create_loan_request';

        if (!actionType) throw new Error(`Endpoint offline no soportado: ${endpoint}`);

        await executeUnicaAction(uid, actionType, itemPayload, activeUser, devId, devLabel, raw);
        results.push({ local_id: String(item.local_id), ok: true });
      } catch (err) {
        results.push({
          local_id: String(item.local_id),
          ok: false,
          error: err instanceof Error ? err.message : 'Error de sincronización',
        });
      }
    }
    return { results, state: computeFullAppState(raw) } as unknown as T;
  }

  if (pathname === '/api/admin/clear-months' && method === 'POST') {
    const targetYear = Number(body.cycle_year || raw.organization.current_cycle_year);
    const fromMonth = Math.min(12, Math.max(1, Math.floor(Number(body.from_month || 4))));
    const includeMembers = Boolean(body.include_members);
    const MONTH_LABELS = [
      'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
      'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
    ];

    const parseYearMonth = (iso: string | null | undefined): { year: number; month: number } | null => {
      if (!iso) return null;
      const m = /^(\d{4})-(\d{2})/.exec(iso.trim());
      if (!m) return null;
      const year = Number(m[1]);
      const month = Number(m[2]);
      if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) return null;
      return { year, month };
    };

    let deletedCount = 0;

    try {
      const monthScopedSubs = [
        'share_purchases',
        'loan_requests',
        'loan_payments',
        'interest_accruals',
        'meetings',
        'treasurer_counts',
        'attendance',
        'dietas',
        'expenses',
        'agreements',
        'early_withdrawals',
        'audit_corrections',
      ] as const;

      const withdrawnMemberIdsToRestore = new Set<number>();

      for (const sub of monthScopedSubs) {
        const list = raw[sub] as unknown as { id: number; cycle_year: number; month: number; member_id?: number }[];
        const toDelete = list.filter((item) => item.cycle_year === targetYear && item.month >= fromMonth);
        for (const item of toDelete) {
          if (sub === 'early_withdrawals' && typeof item.member_id === 'number') {
            withdrawnMemberIdsToRestore.add(item.member_id);
          }
          await deleteDoc(doc(db, 'organizations', uid, sub, String(item.id)));
          deletedCount += 1;
        }
        const remaining = list.filter((item) => !(item.cycle_year === targetYear && item.month >= fromMonth));
        (raw as unknown as Record<string, unknown[]>)[sub] = remaining;
      }

      // Delete annual liquidations for targetYear since partial cycle was purged
      const liqsToDelete = raw.liquidations.filter((l) => l.cycle_year === targetYear);
      for (const liq of liqsToDelete) {
        await deleteDoc(doc(db, 'organizations', uid, 'liquidations', String(liq.id)));
        deletedCount += 1;
      }
      raw.liquidations = raw.liquidations.filter((l) => l.cycle_year !== targetYear);

      // Revert attendance fines paid in purged months for earlier meetings
      for (const att of raw.attendance) {
        if (att.cycle_year === targetYear && att.month < fromMonth && att.fine_paid === 1) {
          const paidYm = parseYearMonth(att.fine_paid_date);
          if (paidYm && paidYm.year === targetYear && paidYm.month >= fromMonth) {
            await updateDoc(doc(db, 'organizations', uid, 'attendance', String(att.id)), {
              fine_paid: 0,
              fine_paid_date: null,
              fine_payment_method: null,
              updated_by_name: clamp(activeUser.full_name, 120),
              device_label: clamp(deviceLabel, 80),
              updatedAt: serverTimestamp(),
            });
            att.fine_paid = 0;
            att.fine_paid_date = null;
            att.fine_payment_method = null;
          }
        }
      }

      // Restore members whose early withdrawal was in the purged months
      for (const mId of withdrawnMemberIdsToRestore) {
        const hasEarlierWithdrawal = raw.early_withdrawals.some(
          (w) => w.cycle_year === targetYear && w.member_id === mId
        );
        if (!hasEarlierWithdrawal) {
          const mem = raw.members.find((m) => m.id === mId);
          if (mem && mem.status !== 'activo') {
            await updateDoc(doc(db, 'organizations', uid, 'members', String(mem.id)), {
              status: 'activo',
              withdrawal_date: null,
              updatedAt: serverTimestamp(),
            });
            mem.status = 'activo';
            mem.withdrawal_date = null;
          }
        }
      }

      // Optionally remove members registered in the purged months
      if (includeMembers) {
        const membersToDelete = raw.members.filter((m) => {
          const joinYm = parseYearMonth(m.join_date);
          return !!joinYm && joinYm.year === targetYear && joinYm.month >= fromMonth;
        });
        const delMemberIds = new Set(membersToDelete.map((m) => m.id));
        if (delMemberIds.size > 0) {
          const memberOwnedSubs = [
            'share_purchases',
            'loan_requests',
            'loan_payments',
            'interest_accruals',
            'attendance',
            'early_withdrawals',
            'loan_accounts',
            'liquidations',
          ] as const;
          for (const sub of memberOwnedSubs) {
            const list = raw[sub] as unknown as { id: number; member_id: number }[];
            const subDel = list.filter((item) => delMemberIds.has(item.member_id));
            for (const item of subDel) {
              await deleteDoc(doc(db, 'organizations', uid, sub, String(item.id)));
              deletedCount += 1;
            }
            (raw as unknown as Record<string, unknown[]>)[sub] = list.filter(
              (item) => !delMemberIds.has(item.member_id)
            );
          }
          for (const mem of membersToDelete) {
            await deleteDoc(doc(db, 'organizations', uid, 'members', String(mem.id)));
            deletedCount += 1;
          }
          raw.members = raw.members.filter((m) => !delMemberIds.has(m.id));
        }
      }

      // Recalculate loan_accounts and loan_payment splits for all remaining members
      for (const mem of raw.members) {
        await syncLoanAccountToFirestore(uid, mem.id, raw, targetYear);
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `organizations/${uid}`);
    }

    const fromLabel = MONTH_LABELS[fromMonth - 1] || `Mes ${fromMonth}`;
    return {
      ok: true,
      deletedCount,
      fromMonth,
      fromLabel,
      targetYear,
      state: computeFullAppState(raw, targetYear),
    } as unknown as T;
  }

  throw new Error(`Operación no soportada: ${method} ${pathname}`);
}
