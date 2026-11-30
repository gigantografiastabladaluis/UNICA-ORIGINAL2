import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'unica.db');

export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export function hashPassword(password: string, salt?: string): string {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, s, 64).toString('hex');
  return `${s}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [s, original] = parts;
  const derived = crypto.scryptSync(password, s, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(original, 'hex'), Buffer.from(derived, 'hex'));
}

export function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS organization_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      name TEXT NOT NULL,
      ruc_or_code TEXT NOT NULL,
      location TEXT NOT NULL,
      share_value_cents INTEGER NOT NULL DEFAULT 1000,
      monthly_min_shares REAL NOT NULL DEFAULT 10,
      initial_min_shares REAL NOT NULL DEFAULT 50,
      monthly_interest_rate REAL NOT NULL DEFAULT 0.03,
      absence_fine_cents INTEGER NOT NULL DEFAULT 500,
      default_dieta_cents INTEGER NOT NULL DEFAULT 1000,
      current_cycle_year INTEGER NOT NULL DEFAULT 2026,
      logo_url TEXT NOT NULL DEFAULT '/src/assets/images/unica_emblem_1795116724626.jpg'
    );

    CREATE TABLE IF NOT EXISTS board_users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('presidente', 'tesorero', 'secretario')),
      dni TEXT NOT NULL,
      phone TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      device_id TEXT NOT NULL,
      device_label TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES board_users(id)
    );

    CREATE TABLE IF NOT EXISTS cycles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      year INTEGER UNIQUE NOT NULL,
      opening_cash_cents INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'abierto' CHECK (status IN ('abierto', 'cerrado')),
      carry_over_from_cycle_id INTEGER,
      president_approved INTEGER NOT NULL DEFAULT 0,
      treasurer_approved INTEGER NOT NULL DEFAULT 0,
      secretary_approved INTEGER NOT NULL DEFAULT 0,
      offline_agreement_note TEXT,
      closed_at TEXT,
      net_profit_cents INTEGER NOT NULL DEFAULT 0,
      gift_reserve_cents INTEGER NOT NULL DEFAULT 0,
      admin_reserve_cents INTEGER NOT NULL DEFAULT 0,
      distributable_profit_cents INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE NOT NULL,
      first_names TEXT NOT NULL,
      last_names TEXT NOT NULL,
      dni TEXT NOT NULL,
      phone TEXT NOT NULL,
      address TEXT NOT NULL,
      request_date TEXT NOT NULL,
      approval_date TEXT NOT NULL,
      approved_by TEXT NOT NULL,
      join_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'activo' CHECK (status IN ('activo', 'retiro_solicitado', 'retirado_sin_deuda', 'retirado_con_deuda')),
      withdrawal_date TEXT,
      observations TEXT NOT NULL DEFAULT '',
      created_by_user_id INTEGER NOT NULL,
      created_by_name TEXT NOT NULL,
      device_id TEXT NOT NULL,
      device_label TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS share_purchases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL,
      cycle_year INTEGER NOT NULL,
      month INTEGER NOT NULL,
      quantity REAL NOT NULL,
      unit_value_cents INTEGER NOT NULL,
      total_cents INTEGER NOT NULL,
      operation_date TEXT NOT NULL,
      payment_method TEXT NOT NULL DEFAULT 'efectivo',
      observations TEXT NOT NULL DEFAULT '',
      is_initial_incorporation INTEGER NOT NULL DEFAULT 0,
      created_by_user_id INTEGER NOT NULL,
      created_by_name TEXT NOT NULL,
      created_by_role TEXT NOT NULL,
      device_id TEXT NOT NULL,
      device_label TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (member_id) REFERENCES members(id)
    );

    CREATE TABLE IF NOT EXISTS loan_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER UNIQUE NOT NULL,
      principal_balance_cents INTEGER NOT NULL DEFAULT 0,
      interest_bearing_principal_cents INTEGER NOT NULL DEFAULT 0,
      pending_disbursement_principal_cents INTEGER NOT NULL DEFAULT 0,
      pending_interest_cents INTEGER NOT NULL DEFAULT 0,
      total_disbursed_cycle_cents INTEGER NOT NULL DEFAULT 0,
      total_principal_paid_cycle_cents INTEGER NOT NULL DEFAULT 0,
      total_interest_accrued_cycle_cents INTEGER NOT NULL DEFAULT 0,
      total_interest_paid_cycle_cents INTEGER NOT NULL DEFAULT 0,
      frozen_on_withdrawal INTEGER NOT NULL DEFAULT 0,
      frozen_date TEXT,
      last_interest_month_key TEXT,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (member_id) REFERENCES members(id)
    );

    CREATE TABLE IF NOT EXISTS loan_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL,
      cycle_year INTEGER NOT NULL,
      month INTEGER NOT NULL,
      requested_cents INTEGER NOT NULL,
      approved_cents INTEGER NOT NULL DEFAULT 0,
      term_months INTEGER NOT NULL DEFAULT 6,
      purpose TEXT NOT NULL DEFAULT '',
      credit_evaluation_note TEXT NOT NULL DEFAULT '',
      indicative_capacity_cents INTEGER NOT NULL DEFAULT 0,
      vote_presidente INTEGER,
      vote_tesorero INTEGER,
      vote_secretario INTEGER,
      status TEXT NOT NULL DEFAULT 'solicitado' CHECK (status IN ('solicitado', 'aprobado', 'rechazado', 'desembolsado')),
      digital_confirmation_code TEXT NOT NULL DEFAULT '',
      disbursed_at TEXT,
      disbursed_by_name TEXT,
      payment_method TEXT NOT NULL DEFAULT 'efectivo',
      created_by_user_id INTEGER NOT NULL,
      created_by_name TEXT NOT NULL,
      device_id TEXT NOT NULL,
      device_label TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (member_id) REFERENCES members(id)
    );

    CREATE TABLE IF NOT EXISTS loan_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL,
      cycle_year INTEGER NOT NULL,
      month INTEGER NOT NULL,
      amount_cents INTEGER NOT NULL,
      applied_to_interest_cents INTEGER NOT NULL,
      applied_to_principal_cents INTEGER NOT NULL,
      remaining_principal_cents INTEGER NOT NULL,
      remaining_interest_cents INTEGER NOT NULL,
      payment_date TEXT NOT NULL,
      payment_method TEXT NOT NULL DEFAULT 'efectivo',
      operation_number TEXT NOT NULL DEFAULT '',
      observations TEXT NOT NULL DEFAULT '',
      created_by_user_id INTEGER NOT NULL,
      created_by_name TEXT NOT NULL,
      device_id TEXT NOT NULL,
      device_label TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (member_id) REFERENCES members(id)
    );

    CREATE TABLE IF NOT EXISTS interest_accruals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL,
      cycle_year INTEGER NOT NULL,
      month INTEGER NOT NULL,
      base_principal_cents INTEGER NOT NULL,
      accrued_cents INTEGER NOT NULL,
      promoted_disbursement_cents INTEGER NOT NULL DEFAULT 0,
      created_by_name TEXT NOT NULL,
      device_label TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(member_id, cycle_year, month),
      FOREIGN KEY (member_id) REFERENCES members(id)
    );

    CREATE TABLE IF NOT EXISTS meetings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cycle_year INTEGER NOT NULL,
      month INTEGER NOT NULL,
      meeting_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'abierta' CHECK (status IN ('abierta', 'cerrada')),
      agenda_notes TEXT NOT NULL DEFAULT '',
      president_approved INTEGER NOT NULL DEFAULT 0,
      treasurer_approved INTEGER NOT NULL DEFAULT 0,
      secretary_approved INTEGER NOT NULL DEFAULT 0,
      closed_at TEXT,
      needs_review INTEGER NOT NULL DEFAULT 0,
      offline_recorded INTEGER NOT NULL DEFAULT 0,
      created_by_name TEXT NOT NULL,
      device_label TEXT NOT NULL,
      UNIQUE(cycle_year, month)
    );

    CREATE TABLE IF NOT EXISTS treasurer_cash_counts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      meeting_id INTEGER UNIQUE NOT NULL,
      cycle_year INTEGER NOT NULL,
      month INTEGER NOT NULL,
      shares_in_cents INTEGER NOT NULL DEFAULT 0,
      principal_in_cents INTEGER NOT NULL DEFAULT 0,
      interest_in_cents INTEGER NOT NULL DEFAULT 0,
      fines_in_cents INTEGER NOT NULL DEFAULT 0,
      disbursements_out_cents INTEGER NOT NULL DEFAULT 0,
      expenses_dietas_out_cents INTEGER NOT NULL DEFAULT 0,
      physical_cash_counted_cents INTEGER NOT NULL DEFAULT 0,
      digital_bank_balance_cents INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      recorded_by_name TEXT NOT NULL,
      device_label TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (meeting_id) REFERENCES meetings(id)
    );

    CREATE TABLE IF NOT EXISTS attendance_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      meeting_id INTEGER NOT NULL,
      member_id INTEGER NOT NULL,
      cycle_year INTEGER NOT NULL,
      month INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'presente' CHECK (status IN ('presente', 'ausente_injustificado', 'ausente_justificacion_pendiente', 'ausente_justificado')),
      fine_cents INTEGER NOT NULL DEFAULT 0,
      fine_paid INTEGER NOT NULL DEFAULT 0,
      fine_paid_date TEXT,
      fine_payment_method TEXT,
      justification_reason TEXT NOT NULL DEFAULT '',
      vote_presidente INTEGER,
      vote_tesorero INTEGER,
      vote_secretario INTEGER,
      updated_by_name TEXT NOT NULL,
      device_label TEXT NOT NULL,
      UNIQUE(meeting_id, member_id),
      FOREIGN KEY (meeting_id) REFERENCES meetings(id),
      FOREIGN KEY (member_id) REFERENCES members(id)
    );

    CREATE TABLE IF NOT EXISTS board_dietas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      meeting_id INTEGER NOT NULL,
      cycle_year INTEGER NOT NULL,
      month INTEGER NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('presidente', 'tesorero', 'secretario')),
      beneficiary_name TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      payment_method TEXT NOT NULL DEFAULT 'efectivo',
      paid_date TEXT NOT NULL,
      created_by_name TEXT NOT NULL,
      device_label TEXT NOT NULL,
      UNIQUE(meeting_id, role),
      FOREIGN KEY (meeting_id) REFERENCES meetings(id)
    );

    CREATE TABLE IF NOT EXISTS occasional_expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cycle_year INTEGER NOT NULL,
      month INTEGER NOT NULL,
      concept TEXT NOT NULL,
      category TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      expense_date TEXT NOT NULL,
      payment_method TEXT NOT NULL DEFAULT 'efectivo',
      voucher_number TEXT NOT NULL DEFAULT '',
      vote_presidente INTEGER,
      vote_tesorero INTEGER,
      vote_secretario INTEGER,
      status TEXT NOT NULL DEFAULT 'pendiente' CHECK (status IN ('pendiente', 'aprobado', 'rechazado')),
      created_by_name TEXT NOT NULL,
      device_label TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS meeting_agreements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      meeting_id INTEGER NOT NULL,
      cycle_year INTEGER NOT NULL,
      month INTEGER NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      recorded_offline INTEGER NOT NULL DEFAULT 0,
      created_by_name TEXT NOT NULL,
      device_label TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (meeting_id) REFERENCES meetings(id)
    );

    CREATE TABLE IF NOT EXISTS early_withdrawals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL,
      cycle_year INTEGER NOT NULL,
      month INTEGER NOT NULL,
      withdrawal_date TEXT NOT NULL,
      share_capital_cents INTEGER NOT NULL,
      pending_interest_deducted_cents INTEGER NOT NULL,
      pending_principal_deducted_cents INTEGER NOT NULL,
      net_payout_cents INTEGER NOT NULL,
      remaining_frozen_debt_cents INTEGER NOT NULL,
      payment_method TEXT NOT NULL DEFAULT 'efectivo',
      notes TEXT NOT NULL DEFAULT '',
      created_by_name TEXT NOT NULL,
      device_label TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (member_id) REFERENCES members(id)
    );

    CREATE TABLE IF NOT EXISTS annual_liquidations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cycle_year INTEGER NOT NULL,
      member_id INTEGER NOT NULL,
      total_shares REAL NOT NULL,
      share_capital_cents INTEGER NOT NULL,
      shares_months_score REAL NOT NULL,
      participation_pct REAL NOT NULL,
      profit_share_cents INTEGER NOT NULL,
      pending_interest_deducted_cents INTEGER NOT NULL,
      pending_principal_deducted_cents INTEGER NOT NULL,
      net_payout_cents INTEGER NOT NULL,
      carry_over_principal_debt_cents INTEGER NOT NULL DEFAULT 0,
      carry_over_interest_debt_cents INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'calculada' CHECK (status IN ('calculada', 'aprobada', 'pendiente', 'pagada')),
      payment_method TEXT,
      payment_date TEXT,
      operation_number TEXT,
      voucher_ref TEXT,
      paid_by_name TEXT,
      UNIQUE(cycle_year, member_id),
      FOREIGN KEY (member_id) REFERENCES members(id)
    );

    CREATE TABLE IF NOT EXISTS audit_corrections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      operation_type TEXT NOT NULL,
      operation_id INTEGER NOT NULL,
      cycle_year INTEGER NOT NULL,
      month INTEGER NOT NULL,
      previous_value TEXT NOT NULL,
      new_value TEXT NOT NULL,
      reason TEXT NOT NULL,
      affected_balances_summary TEXT NOT NULL,
      user_id INTEGER NOT NULL,
      user_name TEXT NOT NULL,
      user_role TEXT NOT NULL,
      device_id TEXT NOT NULL,
      device_label TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  seedInitialDataIfEmpty();
}

function seedInitialDataIfEmpty() {
  const existingOrg = db.prepare('SELECT id FROM organization_config WHERE id = 1').get();
  if (existingOrg) return;

  const now = new Date().toISOString();
  const seedTx = db.transaction(() => {
    db.prepare(`
      INSERT INTO organization_config (
        id, name, ruc_or_code, location, share_value_cents, monthly_min_shares,
        initial_min_shares, monthly_interest_rate, absence_fine_cents, default_dieta_cents, current_cycle_year
      ) VALUES (1, ?, ?, ?, 1000, 10, 50, 0.03, 500, 1000, 2026)
    `).run('UNICA', 'UNICA-2026', 'Perú');

    const insertUser = db.prepare(`
      INSERT INTO board_users (username, password_hash, full_name, role, dni, phone, active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?)
    `);
    insertUser.run('presidente', hashPassword('Presidente2026!'), 'Elena Huamán Quispe', 'presidente', '42819034', '966112233', now);
    insertUser.run('tesorero', hashPassword('Tesorero2026!'), 'Marco Antonio Silva Ramos', 'tesorero', '41058291', '966445566', now);
    insertUser.run('secretario', hashPassword('Secretario2026!'), 'Lucía Flores Mendoza', 'secretario', '45901278', '966778899', now);

    db.prepare(`
      INSERT INTO cycles (year, opening_cash_cents, status)
      VALUES (2026, 0, 'abierto')
    `).run();
  });

  seedTx();
}
