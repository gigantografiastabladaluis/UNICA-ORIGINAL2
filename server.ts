import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { createServer as createViteServer } from 'vite';
import { db, initDatabase, hashPassword, verifyPassword } from './server/db.ts';
import {
  allocateCentsProportional,
  buildFullAppState,
  recalculateLoanAccountForMember,
} from './server/financeEngine.ts';
import type { BoardRole, BoardUser, PaymentMethod } from './src/types.ts';

initDatabase();

interface AuthedRequest extends Request {
  authUser?: BoardUser;
  deviceId?: string;
  deviceLabel?: string;
}

function authMiddleware(req: AuthedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ error: 'Sesión no iniciada. Inicie sesión con sus credenciales de directivo.' });
    return;
  }

  const session = db
    .prepare(
      `SELECT s.token, s.device_id, s.device_label, u.id, u.username, u.full_name, u.role, u.dni, u.phone, u.active
       FROM user_sessions s
       JOIN board_users u ON u.id = s.user_id
       WHERE s.token = ? AND u.active = 1`
    )
    .get(token) as
    | (BoardUser & { token: string; device_id: string; device_label: string })
    | undefined;

  if (!session) {
    res.status(401).json({ error: 'Sesión inválida o expirada.' });
    return;
  }

  const headerDeviceId = (req.headers['x-device-id'] as string) || session.device_id;
  const headerDeviceLabel = (req.headers['x-device-label'] as string) || session.device_label;

  db.prepare('UPDATE user_sessions SET last_seen_at = ? WHERE token = ?').run(
    new Date().toISOString(),
    token
  );

  req.authUser = {
    id: session.id,
    username: session.username,
    full_name: session.full_name,
    role: session.role,
    dni: session.dni,
    phone: session.phone,
    active: session.active,
  };
  req.deviceId = headerDeviceId;
  req.deviceLabel = headerDeviceLabel;
  next();
}

function getOrgConfig() {
  return db.prepare('SELECT * FROM organization_config WHERE id = 1').get() as {
    current_cycle_year: number;
    share_value_cents: number;
    monthly_min_shares: number;
    initial_min_shares: number;
    monthly_interest_rate: number;
    absence_fine_cents: number;
    default_dieta_cents: number;
  };
}

function ensureMeetingExists(cycleYear: number, month: number, userName: string, deviceLabel: string, offline = 0) {
  const existing = db
    .prepare('SELECT * FROM meetings WHERE cycle_year = ? AND month = ?')
    .get(cycleYear, month) as { id: number; status: string } | undefined;
  if (existing) return existing;

  const dateStr = `${cycleYear}-${String(month).padStart(2, '0')}-15`;
  const info = db
    .prepare(
      `INSERT INTO meetings (cycle_year, month, meeting_date, status, agenda_notes, offline_recorded, created_by_name, device_label)
       VALUES (?, ?, ?, 'abierta', ?, ?, ?, ?)`
    )
    .run(cycleYear, month, dateStr, `Reunión ordinaria mes ${month}`, offline, userName, deviceLabel);
  return { id: Number(info.lastInsertRowid), status: 'abierta' };
}

function checkPriorCyclePendingLiquidations(currentCycleYear: number): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) as cnt FROM annual_liquidations
       WHERE cycle_year < ? AND status IN ('calculada', 'aprobada', 'pendiente')`
    )
    .get(currentCycleYear) as { cnt: number };
  return row.cnt;
}

function executeAction(
  actionType: string,
  payload: Record<string, unknown>,
  user: BoardUser,
  deviceId: string,
  deviceLabel: string
): Record<string, unknown> {
  const org = getOrgConfig();
  const cycleYear = Number(payload.cycle_year || org.current_cycle_year);
  const now = new Date().toISOString();

  switch (actionType) {
    case 'create_member': {
      const first_names = String(payload.first_names || '').trim();
      const last_names = String(payload.last_names || '').trim();
      const dni = String(payload.dni || '').trim();
      const phone = String(payload.phone || '').trim();
      const address = String(payload.address || '').trim();
      const request_date = String(payload.request_date || now.slice(0, 10));
      const approval_date = String(payload.approval_date || now.slice(0, 10));
      const approved_by = String(payload.approved_by || 'Directiva (2/3 votos)');
      const join_date = String(payload.join_date || now.slice(0, 10));
      const observations = String(payload.observations || '');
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

      const existingRows = db.prepare('SELECT code FROM members').all() as { code: string }[];
      const existingCodes = new Set(existingRows.map((m) => m.code.trim().toLowerCase()).filter(Boolean));
      let nextSeq = 1;
      for (const row of existingRows) {
        const match = String(row.code || '').trim().match(/^S(?:[O0]C-?)?0*(\d+)$/i);
        if (match) {
          const num = parseInt(match[1], 10);
          if (num >= nextSeq) nextSeq = num + 1;
        }
      }
      while (existingCodes.has(`s${String(nextSeq).padStart(2, '0')}`)) {
        nextSeq += 1;
      }
      const rawCodeInput = String(payload.code || '').trim();
      const code = rawCodeInput || `S${String(nextSeq).padStart(2, '0')}`;

      const joinMonth = Math.min(12, Math.max(1, parseInt(join_date.split('-')[1] || '1', 10)));
      const joinYear = parseInt(join_date.split('-')[0] || String(cycleYear), 10);

      const tx = db.transaction(() => {
        const res = db
          .prepare(
            `INSERT INTO members (
              code, first_names, last_names, dni, phone, address, request_date,
              approval_date, approved_by, join_date, status, observations,
              created_by_user_id, created_by_name, device_id, device_label, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'activo', ?, ?, ?, ?, ?, ?)`
          )
          .run(
            code, first_names, last_names, dni, phone, address, request_date,
            approval_date, approved_by, join_date, observations,
            user.id, user.full_name, deviceId, deviceLabel, now
          );
        const memberId = Number(res.lastInsertRowid);

        db.prepare(
          `INSERT INTO loan_accounts (member_id, updated_at) VALUES (?, ?)`
        ).run(memberId, now);

        if (initial_shares > 0) {
          const totalCents = Math.round(initial_shares * org.share_value_cents);
          const initialNote =
            initial_shares < org.initial_min_shares
              ? `Compra inicial de incorporación (${initial_shares} acc., menor al mínimo referencial de ${org.initial_min_shares})`
              : 'Compra inicial obligatoria (incluye compra mínima del primer mes)';
          db.prepare(
            `INSERT INTO share_purchases (
              member_id, cycle_year, month, quantity, unit_value_cents, total_cents,
              operation_date, payment_method, observations, is_initial_incorporation,
              created_by_user_id, created_by_name, created_by_role, device_id, device_label, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`
          ).run(
            memberId,
            joinYear,
            joinMonth,
            initial_shares,
            org.share_value_cents,
            totalCents,
            join_date,
            payment_method,
            initialNote,
            user.id,
            user.full_name,
            user.role,
            deviceId,
            deviceLabel,
            now
          );
        }

        return { memberId, code };
      });
      return tx();
    }

    case 'import_members': {
      const entries = Array.isArray(payload.members) ? (payload.members as Record<string, unknown>[]) : [];
      const skipDuplicates = payload.skip_duplicates !== false;
      if (entries.length === 0) {
        throw new Error('No se recibieron socios para importar.');
      }

      const existingRows = db.prepare('SELECT code, dni FROM members').all() as { code: string; dni: string }[];
      const existingDnis = new Set(existingRows.map((m) => m.dni.trim().toLowerCase()).filter(Boolean));
      const existingCodes = new Set(existingRows.map((m) => m.code.trim().toLowerCase()).filter(Boolean));

      const tx = db.transaction(() => {
        let importedCount = 0;
        let skippedCount = 0;
        let nextCodeSeq = 1;
        for (const row of existingRows) {
          const match = String(row.code || '').trim().match(/^S(?:[O0]C-?)?0*(\d+)$/i);
          if (match) {
            const num = parseInt(match[1], 10);
            if (num >= nextCodeSeq) nextCodeSeq = num + 1;
          }
        }

        for (const entry of entries) {
          const first_names = String(entry.first_names || '').trim();
          const last_names = String(entry.last_names || '').trim();
          const dni = String(entry.dni || '').trim();
          if (!first_names || !last_names || !dni) {
            throw new Error('Cada socio a importar debe tener Nombres, Apellidos y DNI.');
          }
          const normDni = dni.toLowerCase();
          const rawCode = String(entry.code || '').trim();
          const normRawCode = rawCode.toLowerCase();
          if (existingDnis.has(normDni) || (normRawCode && existingCodes.has(normRawCode))) {
            if (skipDuplicates) {
              skippedCount += 1;
              continue;
            }
            throw new Error(`El socio ${first_names} ${last_names} (DNI ${dni}) ya existe.`);
          }

          const phone = String(entry.phone || '').trim();
          const address = String(entry.address || '').trim();
          const join_date = String(entry.join_date || '').trim() || now.slice(0, 10);
          const request_date = String(entry.request_date || '').trim() || join_date;
          const approval_date = String(entry.approval_date || '').trim() || join_date;
          const approved_by = String(entry.approved_by || '').trim() || 'Directiva (3/3 votos)';
          const observations = String(entry.observations || '').trim();
          const initial_shares =
            entry.initial_shares !== undefined && entry.initial_shares !== null && entry.initial_shares !== ''
              ? Math.max(0, Math.round(Number(entry.initial_shares) * 10000) / 10000)
              : 0;
          const rawMethod = String(entry.payment_method || 'efectivo');
          const payment_method: PaymentMethod =
            rawMethod === 'transferencia' || rawMethod === 'digital' ? rawMethod : 'efectivo';

          let code = rawCode;
          if (!code) {
            while (existingCodes.has(`s${String(nextCodeSeq).padStart(2, '0')}`)) {
              nextCodeSeq += 1;
            }
            code = `S${String(nextCodeSeq).padStart(2, '0')}`;
            nextCodeSeq += 1;
          }
          existingDnis.add(normDni);
          existingCodes.add(code.toLowerCase());

          const joinMonth = Math.min(12, Math.max(1, parseInt(join_date.split('-')[1] || '1', 10) || 1));
          const joinYear = parseInt(join_date.split('-')[0] || String(cycleYear), 10) || cycleYear;

          const res = db
            .prepare(
              `INSERT INTO members (
                code, first_names, last_names, dni, phone, address, request_date,
                approval_date, approved_by, join_date, status, observations,
                created_by_user_id, created_by_name, device_id, device_label, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'activo', ?, ?, ?, ?, ?, ?)`
            )
            .run(
              code, first_names, last_names, dni, phone, address, request_date,
              approval_date, approved_by, join_date, observations,
              user.id, user.full_name, deviceId, deviceLabel, now
            );
          const memberId = Number(res.lastInsertRowid);
          db.prepare('INSERT INTO loan_accounts (member_id, updated_at) VALUES (?, ?)').run(memberId, now);

          if (initial_shares > 0) {
            const totalCents = Math.round(initial_shares * org.share_value_cents);
            const initialNote =
              initial_shares < org.initial_min_shares
                ? `Compra inicial importada (${initial_shares} acc., menor al mínimo referencial de ${org.initial_min_shares})`
                : 'Compra inicial obligatoria (importación Excel)';
            db.prepare(
              `INSERT INTO share_purchases (
                member_id, cycle_year, month, quantity, unit_value_cents, total_cents,
                operation_date, payment_method, observations, is_initial_incorporation,
                created_by_user_id, created_by_name, created_by_role, device_id, device_label, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`
            ).run(
              memberId, joinYear, joinMonth, initial_shares, org.share_value_cents, totalCents,
              join_date, payment_method, initialNote,
              user.id, user.full_name, user.role, deviceId, deviceLabel, now
            );
          }
          importedCount += 1;
        }
        return { ok: true, imported_count: importedCount, skipped_count: skippedCount };
      });
      return tx();
    }

    case 'buy_shares': {
      const memberId = Number(payload.member_id);
      const month = Number(payload.month);
      const quantity = Math.round(Number(payload.quantity) * 10000) / 10000;
      const payment_method = String(payload.payment_method || 'efectivo') as PaymentMethod;
      const operation_date = String(payload.operation_date || now.slice(0, 10));
      const rawObservations = String(payload.observations || '').trim();
      const observations =
        rawObservations || (quantity === 0 ? 'Excepción mensual: sin compra de acciones' : '');

      const member = db.prepare('SELECT * FROM members WHERE id = ?').get(memberId) as
        | { id: number; status: string; join_date: string }
        | undefined;
      if (!member) throw new Error('Socio no encontrado.');
      if (member.status !== 'activo') {
        throw new Error('Solo los socios activos pueden comprar acciones.');
      }
      if (!Number.isFinite(quantity) || quantity < 0) {
        throw new Error('La cantidad de acciones debe ser un número mayor o igual a cero.');
      }

      const unitValue = org.share_value_cents;
      const totalCents = Math.round(quantity * unitValue);

      db.prepare(
        `INSERT INTO share_purchases (
          member_id, cycle_year, month, quantity, unit_value_cents, total_cents,
          operation_date, payment_method, observations, is_initial_incorporation,
          created_by_user_id, created_by_name, created_by_role, device_id, device_label, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`
      ).run(
        memberId,
        cycleYear,
        month,
        quantity,
        unitValue,
        totalCents,
        operation_date,
        payment_method,
        observations,
        user.id,
        user.full_name,
        user.role,
        deviceId,
        deviceLabel,
        now
      );

      return { ok: true, total_cents: totalCents };
    }

    case 'create_loan_request': {
      const memberId = Number(payload.member_id);
      const month = Number(payload.month);
      const requested_cents = Math.round(Number(payload.requested_soles) * 100);
      const term_months = Number(payload.term_months || 6);
      const purpose = String(payload.purpose || '').trim();
      const credit_evaluation_note = String(payload.credit_evaluation_note || '').trim();

      const member = db.prepare('SELECT * FROM members WHERE id = ?').get(memberId) as
        | { id: number; status: string }
        | undefined;
      if (!member || member.status !== 'activo') {
        throw new Error('Solo los socios activos y autorizados pueden solicitar préstamos.');
      }
      if (requested_cents <= 0) {
        throw new Error('El monto solicitado debe ser mayor a cero.');
      }

      const sharesSum = db
        .prepare(
          `SELECT COALESCE(SUM(total_cents), 0) as cap FROM share_purchases WHERE member_id = ? AND cycle_year = ?`
        )
        .get(memberId, cycleYear) as { cap: number };
      const indicativeCapacity = sharesSum.cap * 3;
      const code = `SOL-${cycleYear}-${String(month).padStart(2, '0')}${Math.floor(100 + Math.random() * 900)}`;

      // Creator's role casts initial favorable vote if desired
      const votePres = user.role === 'presidente' && payload.auto_vote ? 1 : null;
      const voteTeso = user.role === 'tesorero' && payload.auto_vote ? 1 : null;
      const voteSec = user.role === 'secretario' && payload.auto_vote ? 1 : null;

      const res = db
        .prepare(
          `INSERT INTO loan_requests (
            member_id, cycle_year, month, requested_cents, approved_cents, term_months,
            purpose, credit_evaluation_note, indicative_capacity_cents,
            vote_presidente, vote_tesorero, vote_secretario, status,
            digital_confirmation_code, created_by_user_id, created_by_name, device_id, device_label, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'solicitado', ?, ?, ?, ?, ?, ?)`
        )
        .run(
          memberId,
          cycleYear,
          month,
          requested_cents,
          requested_cents,
          term_months,
          purpose,
          credit_evaluation_note,
          indicativeCapacity,
          votePres,
          voteTeso,
          voteSec,
          code,
          user.id,
          user.full_name,
          deviceId,
          deviceLabel,
          now
        );

      return { id: Number(res.lastInsertRowid), code };
    }

    case 'vote_loan_request': {
      const requestId = Number(payload.request_id);
      const approve = payload.vote ? 1 : 0;
      const approved_cents = payload.approved_soles
        ? Math.round(Number(payload.approved_soles) * 100)
        : undefined;
      const voteRole = (String(payload.as_role || user.role) as BoardRole);

      if (voteRole !== 'presidente') {
        throw new Error('Solo el Presidente puede aprobar o rechazar solicitudes de préstamo.');
      }

      const reqRow = db.prepare('SELECT * FROM loan_requests WHERE id = ?').get(requestId) as
        | {
            id: number;
            member_id: number;
            status: string;
            approved_cents: number;
            payment_method: string;
            vote_presidente: number | null;
            vote_tesorero: number | null;
            vote_secretario: number | null;
          }
        | undefined;
      if (!reqRow) throw new Error('Solicitud de préstamo no encontrada.');
      if (reqRow.status === 'desembolsado') {
        throw new Error('Este préstamo ya fue desembolsado.');
      }

      const nextStatus = approve === 1 ? 'aprobado' : 'rechazado';
      const finalApprovedCents = approved_cents !== undefined ? approved_cents : reqRow.approved_cents;
      const autoDisburse = approve === 1;

      if (autoDisburse) {
        const pendingPriorCount = checkPriorCyclePendingLiquidations(cycleYear);
        if (pendingPriorCount > 0) {
          throw new Error(
            `Bloqueo obligatorio: existen ${pendingPriorCount} liquidación(es) pendiente(s) de pago del ciclo anterior. Deben cancelarse antes de otorgar nuevos préstamos.`
          );
        }

        const state = buildFullAppState(cycleYear);
        if (state.kpis.available_cash_cents < finalApprovedCents) {
          throw new Error(
            `Liquidez insuficiente en caja (disponible S/ ${(state.kpis.available_cash_cents / 100).toFixed(2)}) para aprobar y desembolsar S/ ${(finalApprovedCents / 100).toFixed(2)}.`
          );
        }

        const payment_method = String(payload.payment_method || reqRow.payment_method || 'efectivo') as PaymentMethod;
        const disbursed_at = String(payload.disbursed_at || now.slice(0, 10));
        const confCode = `DES-${cycleYear}-${String(requestId).padStart(4, '0')}`;

        const tx = db.transaction(() => {
          db.prepare(
            `UPDATE loan_requests
             SET vote_presidente = ?, approved_cents = ?, status = 'desembolsado', disbursed_at = ?, disbursed_by_name = ?, payment_method = ?, digital_confirmation_code = ?
             WHERE id = ?`
          ).run(approve, finalApprovedCents, disbursed_at, user.full_name, payment_method, confCode, requestId);

          recalculateLoanAccountForMember(reqRow.member_id);
        });
        tx();

        return { ok: true, status: 'desembolsado', autoDisbursed: true };
      }

      db.prepare(
        `UPDATE loan_requests SET vote_presidente = ?, approved_cents = ?, status = ? WHERE id = ?`
      ).run(approve, finalApprovedCents, nextStatus, requestId);

      return { ok: true, status: nextStatus };
    }

    case 'disburse_loan': {
      const requestId = Number(payload.request_id);
      const payment_method = String(payload.payment_method || 'efectivo') as PaymentMethod;
      const disbursed_at = String(payload.disbursed_at || now.slice(0, 10));

      const pendingPriorCount = checkPriorCyclePendingLiquidations(cycleYear);
      if (pendingPriorCount > 0) {
        throw new Error(
          `Bloqueo obligatorio: existen ${pendingPriorCount} liquidación(es) pendiente(s) de pago del ciclo anterior. Deben cancelarse antes de otorgar nuevos préstamos.`
        );
      }

      const reqRow = db.prepare('SELECT * FROM loan_requests WHERE id = ?').get(requestId) as
        | { id: number; member_id: number; cycle_year: number; month: number; approved_cents: number; status: string }
        | undefined;
      if (!reqRow) throw new Error('Solicitud no encontrada.');
      if (reqRow.status !== 'aprobado') {
        throw new Error('El préstamo debe contar con la aprobación del Presidente antes del desembolso.');
      }

      const state = buildFullAppState(cycleYear);
      if (state.kpis.available_cash_cents < reqRow.approved_cents) {
        throw new Error(
          `Liquidez insuficiente en caja (disponible S/ ${(state.kpis.available_cash_cents / 100).toFixed(2)}) para desembolsar S/ ${(reqRow.approved_cents / 100).toFixed(2)}.`
        );
      }

      const tx = db.transaction(() => {
        const confCode = `DES-${cycleYear}-${String(requestId).padStart(4, '0')}`;
        db.prepare(
          `UPDATE loan_requests
           SET status = 'desembolsado', disbursed_at = ?, disbursed_by_name = ?, payment_method = ?, digital_confirmation_code = ?
           WHERE id = ?`
        ).run(disbursed_at, user.full_name, payment_method, confCode, requestId);

        recalculateLoanAccountForMember(reqRow.member_id);
      });
      tx();
      return { ok: true };
    }

    case 'update_loan_term': {
      const requestId = Number(payload.request_id);
      const rawTerm = Number(payload.term_months);
      const term_months = Math.min(12, Math.max(1, Math.floor(Number.isFinite(rawTerm) ? rawTerm : 1)));
      const reqRow = db.prepare('SELECT id FROM loan_requests WHERE id = ?').get(requestId);
      if (!reqRow) throw new Error('Solicitud de préstamo no encontrada.');
      db.prepare('UPDATE loan_requests SET term_months = ? WHERE id = ?').run(term_months, requestId);
      return { ok: true, term_months };
    }

    case 'accrue_monthly_interest': {
      const month = Number(payload.month);
      if (month < 1 || month > 12) throw new Error('Mes inválido.');

      const accounts = db.prepare('SELECT * FROM loan_accounts').all() as {
        member_id: number;
        interest_bearing_principal_cents: number;
        pending_disbursement_principal_cents: number;
        frozen_on_withdrawal: number;
      }[];

      let accruedCount = 0;
      let totalAccruedCents = 0;

      const tx = db.transaction(() => {
        for (const acct of accounts) {
          if (acct.frozen_on_withdrawal === 1) continue;

          // Prevent duplicate calculation for same member + cycle + month
          const exists = db
            .prepare(
              'SELECT id FROM interest_accruals WHERE member_id = ? AND cycle_year = ? AND month = ?'
            )
            .get(acct.member_id, cycleYear, month);
          if (exists) continue;

          // Calculate interest ONLY on prior interest_bearing_principal_cents
          // Then promote pending_disbursement_principal_cents for the NEXT month!
          if (
            acct.interest_bearing_principal_cents === 0 &&
            acct.pending_disbursement_principal_cents === 0
          ) {
            continue;
          }

          const interestCents = Math.round(
            acct.interest_bearing_principal_cents * org.monthly_interest_rate
          );

          db.prepare(
            `INSERT INTO interest_accruals (
              member_id, cycle_year, month, base_principal_cents, accrued_cents,
              promoted_disbursement_cents, created_by_name, device_label, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            acct.member_id,
            cycleYear,
            month,
            acct.interest_bearing_principal_cents,
            interestCents,
            acct.pending_disbursement_principal_cents,
            user.full_name,
            deviceLabel,
            now
          );

          recalculateLoanAccountForMember(acct.member_id);
          accruedCount++;
          totalAccruedCents += interestCents;
        }
      });
      tx();
      return { ok: true, accruedCount, totalAccruedCents };
    }

    case 'register_loan_payment': {
      const memberId = Number(payload.member_id);
      const month = Number(payload.month);
      const amount_cents = Math.round(Number(payload.amount_soles) * 100);
      const payment_date = String(payload.payment_date || now.slice(0, 10));
      const payment_method = String(payload.payment_method || 'efectivo') as PaymentMethod;
      const operation_number = String(payload.operation_number || '');
      const observations = String(payload.observations || '');

      if (amount_cents <= 0) throw new Error('El importe del pago debe ser mayor a cero.');

      const acct = db
        .prepare('SELECT * FROM loan_accounts WHERE member_id = ?')
        .get(memberId) as
        | { principal_balance_cents: number; pending_interest_cents: number }
        | undefined;
      if (!acct) throw new Error('Cuenta de préstamo no encontrada.');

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

      const tx = db.transaction(() => {
        db.prepare(
          `INSERT INTO loan_payments (
            member_id, cycle_year, month, amount_cents, applied_to_interest_cents,
            applied_to_principal_cents, remaining_principal_cents, remaining_interest_cents,
            payment_date, payment_method, operation_number, observations,
            created_by_user_id, created_by_name, device_id, device_label, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          memberId,
          cycleYear,
          month,
          amount_cents,
          toInterest,
          toPrincipal,
          remPrincipal,
          remInterest,
          payment_date,
          payment_method,
          operation_number,
          observations,
          user.id,
          user.full_name,
          deviceId,
          deviceLabel,
          now
        );

        recalculateLoanAccountForMember(memberId);
      });
      tx();
      return { ok: true, applied_to_interest_cents: toInterest, applied_to_principal_cents: toPrincipal };
    }

    case 'record_attendance': {
      const month = Number(payload.month);
      const memberId = Number(payload.member_id);
      const status = String(payload.status) as
        | 'presente'
        | 'ausente_injustificado'
        | 'ausente_justificacion_pendiente'
        | 'ausente_justificado';
      const justification_reason = String(payload.justification_reason || '');
      const offlineFlag = payload.offline_recorded ? 1 : 0;

      const meeting = ensureMeetingExists(cycleYear, month, user.full_name, deviceLabel, offlineFlag);
      const fineCents = status === 'ausente_injustificado' ? org.absence_fine_cents : 0;

      const existing = db
        .prepare('SELECT id, fine_paid FROM attendance_records WHERE meeting_id = ? AND member_id = ?')
        .get(meeting.id, memberId) as { id: number; fine_paid: number } | undefined;

      if (existing) {
        if (existing.fine_paid === 1 && status !== 'ausente_injustificado') {
          throw new Error('La multa ya fue cobrada; use Corrección del Secretario para modificarla.');
        }
        db.prepare(
          `UPDATE attendance_records
           SET status = ?, fine_cents = ?, justification_reason = ?, updated_by_name = ?, device_label = ?
           WHERE id = ?`
        ).run(status, fineCents, justification_reason, user.full_name, deviceLabel, existing.id);
      } else {
        db.prepare(
          `INSERT INTO attendance_records (
            meeting_id, member_id, cycle_year, month, status, fine_cents,
            justification_reason, updated_by_name, device_label
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          meeting.id,
          memberId,
          cycleYear,
          month,
          status,
          fineCents,
          justification_reason,
          user.full_name,
          deviceLabel
        );
      }
      return { ok: true };
    }

    case 'vote_justification': {
      const attId = Number(payload.attendance_id);
      const approve = payload.vote ? 1 : 0;
      const voteRole = (String(payload.as_role || user.role) as BoardRole);

      const att = db.prepare('SELECT * FROM attendance_records WHERE id = ?').get(attId) as
        | {
            id: number;
            vote_presidente: number | null;
            vote_tesorero: number | null;
            vote_secretario: number | null;
          }
        | undefined;
      if (!att) throw new Error('Registro de asistencia no encontrado.');

      const col =
        voteRole === 'presidente'
          ? 'vote_presidente'
          : voteRole === 'tesorero'
          ? 'vote_tesorero'
          : 'vote_secretario';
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

      let nextStatus = 'ausente_justificacion_pendiente';
      let nextFine = 0;
      if (yes >= 2) {
        nextStatus = 'ausente_justificado';
        nextFine = 0;
      } else if (no >= 2) {
        nextStatus = 'ausente_injustificado';
        nextFine = org.absence_fine_cents;
      }

      db.prepare(
        `UPDATE attendance_records
         SET ${col} = ?, status = ?, fine_cents = ?, updated_by_name = ?, device_label = ?
         WHERE id = ?`
      ).run(approve, nextStatus, nextFine, user.full_name, deviceLabel, attId);
      return { ok: true, status: nextStatus };
    }

    case 'pay_fine': {
      const attId = Number(payload.attendance_id);
      const payment_method = String(payload.payment_method || 'efectivo') as PaymentMethod;
      const paid_date = String(payload.paid_date || now.slice(0, 10));
      db.prepare(
        `UPDATE attendance_records
         SET fine_paid = 1, fine_paid_date = ?, fine_payment_method = ?, updated_by_name = ?, device_label = ?
         WHERE id = ? AND fine_cents > 0`
      ).run(paid_date, payment_method, user.full_name, deviceLabel, attId);
      return { ok: true };
    }

    case 'save_dieta': {
      const month = Number(payload.month);
      const role = String(payload.role) as BoardRole;
      const beneficiary_name = String(payload.beneficiary_name || '').trim();
      const amount_cents = Math.round(Number(payload.amount_soles) * 100);
      const payment_method = String(payload.payment_method || 'efectivo') as PaymentMethod;
      const paid_date = String(payload.paid_date || now.slice(0, 10));

      const meeting = ensureMeetingExists(cycleYear, month, user.full_name, deviceLabel);
      const existing = db
        .prepare('SELECT id FROM board_dietas WHERE meeting_id = ? AND role = ?')
        .get(meeting.id, role) as { id: number } | undefined;

      if (existing) {
        db.prepare(
          `UPDATE board_dietas
           SET beneficiary_name = ?, amount_cents = ?, payment_method = ?, paid_date = ?, created_by_name = ?, device_label = ?
           WHERE id = ?`
        ).run(beneficiary_name, amount_cents, payment_method, paid_date, user.full_name, deviceLabel, existing.id);
      } else {
        db.prepare(
          `INSERT INTO board_dietas (
            meeting_id, cycle_year, month, role, beneficiary_name, amount_cents,
            payment_method, paid_date, created_by_name, device_label
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          meeting.id,
          cycleYear,
          month,
          role,
          beneficiary_name,
          amount_cents,
          payment_method,
          paid_date,
          user.full_name,
          deviceLabel
        );
      }
      return { ok: true };
    }

    case 'create_expense': {
      const month = Number(payload.month);
      const concept = String(payload.concept || '').trim();
      const category = String(payload.category || 'Otros').trim();
      const amount_cents = Math.round(Number(payload.amount_soles) * 100);
      const expense_date = String(payload.expense_date || now.slice(0, 10));
      const payment_method = String(payload.payment_method || 'efectivo') as PaymentMethod;
      const voucher_number = String(payload.voucher_number || '');

      if (!concept || amount_cents <= 0) throw new Error('Concepto e importe válidos son obligatorios.');

      const votePres = user.role === 'presidente' ? 1 : null;
      const voteTeso = user.role === 'tesorero' ? 1 : null;
      const voteSec = user.role === 'secretario' ? 1 : null;

      db.prepare(
        `INSERT INTO occasional_expenses (
          cycle_year, month, concept, category, amount_cents, expense_date, payment_method,
          voucher_number, vote_presidente, vote_tesorero, vote_secretario, status,
          created_by_name, device_label, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pendiente', ?, ?, ?)`
      ).run(
        cycleYear,
        month,
        concept,
        category,
        amount_cents,
        expense_date,
        payment_method,
        voucher_number,
        votePres,
        voteTeso,
        voteSec,
        user.full_name,
        deviceLabel,
        now
      );
      return { ok: true };
    }

    case 'vote_expense': {
      const expenseId = Number(payload.expense_id);
      const approve = payload.vote ? 1 : 0;
      const voteRole = String(payload.as_role || user.role) as BoardRole;

      const exp = db.prepare('SELECT * FROM occasional_expenses WHERE id = ?').get(expenseId) as
        | {
            id: number;
            vote_presidente: number | null;
            vote_tesorero: number | null;
            vote_secretario: number | null;
          }
        | undefined;
      if (!exp) throw new Error('Gasto no encontrado.');

      const col =
        voteRole === 'presidente'
          ? 'vote_presidente'
          : voteRole === 'tesorero'
          ? 'vote_tesorero'
          : 'vote_secretario';
      const votes = {
        vote_presidente: voteRole === 'presidente' ? approve : exp.vote_presidente,
        vote_tesorero: voteRole === 'tesorero' ? approve : exp.vote_tesorero,
        vote_secretario: voteRole === 'secretario' ? approve : exp.vote_secretario,
      };
      // Unanimous 3 of 3 required for occasional expenses
      let nextStatus = 'pendiente';
      if (votes.vote_presidente === 1 && votes.vote_tesorero === 1 && votes.vote_secretario === 1) {
        nextStatus = 'aprobado';
      } else if (votes.vote_presidente === 0 || votes.vote_tesorero === 0 || votes.vote_secretario === 0) {
        nextStatus = 'rechazado';
      }

      db.prepare(`UPDATE occasional_expenses SET ${col} = ?, status = ? WHERE id = ?`).run(
        approve,
        nextStatus,
        expenseId
      );
      return { ok: true, status: nextStatus };
    }

    case 'save_treasurer_count': {
      const month = Number(payload.month);
      const meeting = ensureMeetingExists(cycleYear, month, user.full_name, deviceLabel);
      const sharesIn = Math.round(Number(payload.shares_in_soles || 0) * 100);
      const principalIn = Math.round(Number(payload.principal_in_soles || 0) * 100);
      const interestIn = Math.round(Number(payload.interest_in_soles || 0) * 100);
      const finesIn = Math.round(Number(payload.fines_in_soles || 0) * 100);
      const disbOut = Math.round(Number(payload.disbursements_out_soles || 0) * 100);
      const expDietasOut = Math.round(Number(payload.expenses_dietas_out_soles || 0) * 100);
      const physicalCash = Math.round(Number(payload.physical_cash_counted_soles || 0) * 100);
      const digitalBank = Math.round(Number(payload.digital_bank_balance_soles || 0) * 100);
      const notes = String(payload.notes || '');

      const existing = db
        .prepare('SELECT id FROM treasurer_cash_counts WHERE meeting_id = ?')
        .get(meeting.id);

      if (existing) {
        db.prepare(
          `UPDATE treasurer_cash_counts SET
            shares_in_cents = ?, principal_in_cents = ?, interest_in_cents = ?,
            fines_in_cents = ?, disbursements_out_cents = ?, expenses_dietas_out_cents = ?,
            physical_cash_counted_cents = ?, digital_bank_balance_cents = ?, notes = ?,
            recorded_by_name = ?, device_label = ?, updated_at = ?
           WHERE meeting_id = ?`
        ).run(
          sharesIn, principalIn, interestIn, finesIn, disbOut, expDietasOut,
          physicalCash, digitalBank, notes, user.full_name, deviceLabel, now, meeting.id
        );
      } else {
        db.prepare(
          `INSERT INTO treasurer_cash_counts (
            meeting_id, cycle_year, month, shares_in_cents, principal_in_cents,
            interest_in_cents, fines_in_cents, disbursements_out_cents, expenses_dietas_out_cents,
            physical_cash_counted_cents, digital_bank_balance_cents, notes,
            recorded_by_name, device_label, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          meeting.id, cycleYear, month, sharesIn, principalIn, interestIn, finesIn,
          disbOut, expDietasOut, physicalCash, digitalBank, notes, user.full_name, deviceLabel, now
        );
      }
      return { ok: true };
    }

    case 'save_agreement': {
      const month = Number(payload.month);
      const title = String(payload.title || '').trim();
      const description = String(payload.description || '').trim();
      const offlineFlag = payload.recorded_offline ? 1 : 0;
      if (!title || !description) throw new Error('Título y detalle del acuerdo son obligatorios.');

      const meeting = ensureMeetingExists(cycleYear, month, user.full_name, deviceLabel, offlineFlag);
      db.prepare(
        `INSERT INTO meeting_agreements (
          meeting_id, cycle_year, month, title, description, recorded_offline,
          created_by_name, device_label, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(meeting.id, cycleYear, month, title, description, offlineFlag, user.full_name, deviceLabel, now);
      return { ok: true };
    }

    case 'approve_monthly_close': {
      const month = Number(payload.month);
      const asRole = String(payload.as_role || user.role) as BoardRole;
      const meeting = ensureMeetingExists(cycleYear, month, user.full_name, deviceLabel);

      const mt = db.prepare('SELECT * FROM meetings WHERE id = ?').get(meeting.id) as {
        id: number;
        president_approved: number;
        treasurer_approved: number;
        secretary_approved: number;
      };
      const col =
        asRole === 'presidente'
          ? 'president_approved'
          : asRole === 'tesorero'
          ? 'treasurer_approved'
          : 'secretary_approved';

      const pres = asRole === 'presidente' ? 1 : mt.president_approved;
      const teso = asRole === 'tesorero' ? 1 : mt.treasurer_approved;
      const sec = asRole === 'secretario' ? 1 : mt.secretary_approved;

      const isUnanimous = pres === 1 && teso === 1 && sec === 1;
      db.prepare(
        `UPDATE meetings
         SET ${col} = 1, status = ?, closed_at = ?, needs_review = 0
         WHERE id = ?`
      ).run(isUnanimous ? 'cerrada' : 'abierta', isUnanimous ? now : null, meeting.id);

      return { ok: true, unanimous: isUnanimous };
    }

    default:
      throw new Error(`Acción desconocida: ${actionType}`);
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));

  // Auth routes
  app.post('/api/auth/login', (req, res) => {
    const { username, password, device_id, device_label } = req.body || {};
    const userRow = db
      .prepare('SELECT * FROM board_users WHERE username = ? AND active = 1')
      .get(String(username || '').trim()) as
      | (BoardUser & { password_hash: string })
      | undefined;

    if (!userRow || !verifyPassword(String(password || ''), userRow.password_hash)) {
      res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
      return;
    }

    const token = crypto.randomBytes(24).toString('hex');
    const devId = String(device_id || `dev-${crypto.randomBytes(4).toString('hex')}`);
    const devLabel = String(device_label || 'Navegador Web');
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO user_sessions (token, user_id, device_id, device_label, created_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(token, userRow.id, devId, devLabel, now, now);

    res.json({
      token,
      device_id: devId,
      device_label: devLabel,
      user: {
        id: userRow.id,
        username: userRow.username,
        full_name: userRow.full_name,
        role: userRow.role,
        dni: userRow.dni,
        phone: userRow.phone,
        active: userRow.active,
      },
    });
  });

  app.get('/api/auth/me', authMiddleware, (req: AuthedRequest, res) => {
    res.json({
      user: req.authUser,
      device_id: req.deviceId,
      device_label: req.deviceLabel,
    });
  });

  app.get('/api/auth/sessions', authMiddleware, (req: AuthedRequest, res) => {
    const sessions = db
      .prepare(
        `SELECT s.device_id, s.device_label, s.created_at, s.last_seen_at, u.full_name, u.role, u.username
         FROM user_sessions s
         JOIN board_users u ON u.id = s.user_id
         ORDER BY s.last_seen_at DESC LIMIT 30`
      )
      .all();
    res.json({ sessions });
  });

  app.post('/api/auth/logout', authMiddleware, (req, res) => {
    const token = (req.headers.authorization || '').slice(7).trim();
    db.prepare('DELETE FROM user_sessions WHERE token = ?').run(token);
    res.json({ ok: true });
  });

  app.put('/api/auth/credentials', authMiddleware, (req: AuthedRequest, res) => {
    const { user_id, full_name, phone, new_password } = req.body || {};
    const targetId = Number(user_id || req.authUser!.id);
    if (targetId !== req.authUser!.id && req.authUser!.role !== 'secretario') {
      res.status(403).json({ error: 'Solo puede editar sus propias credenciales o mediante Secretaría.' });
      return;
    }
    if (full_name) {
      db.prepare('UPDATE board_users SET full_name = ?, phone = ? WHERE id = ?').run(
        String(full_name).trim(),
        String(phone || '').trim(),
        targetId
      );
    }
    if (new_password && String(new_password).length >= 6) {
      db.prepare('UPDATE board_users SET password_hash = ? WHERE id = ?').run(
        hashPassword(String(new_password)),
        targetId
      );
    }
    res.json({ ok: true });
  });

  // Main state endpoint
  app.get('/api/state', authMiddleware, (req, res) => {
    const cycleYear = req.query.cycleYear ? Number(req.query.cycleYear) : undefined;
    res.json(buildFullAppState(cycleYear));
  });

  // Organization configuration
  app.put('/api/config', authMiddleware, (req: AuthedRequest, res) => {
    const {
      name,
      ruc_or_code,
      location,
      share_value_soles,
      monthly_min_shares,
      initial_min_shares,
      absence_fine_soles,
      default_dieta_soles,
    } = req.body || {};

    db.prepare(
      `UPDATE organization_config SET
        name = ?, ruc_or_code = ?, location = ?,
        share_value_cents = ?, monthly_min_shares = ?, initial_min_shares = ?,
        absence_fine_cents = ?, default_dieta_cents = ?
       WHERE id = 1`
    ).run(
      String(name || 'UNICA Progreso del Valle').trim(),
      String(ruc_or_code || 'UNICA-2026').trim(),
      String(location || 'Perú').trim(),
      Math.max(100, Math.round(Number(share_value_soles || 10) * 100)),
      monthly_min_shares !== undefined && monthly_min_shares !== ''
        ? Math.max(0.01, Math.round(Number(monthly_min_shares) * 10000) / 10000)
        : 10,
      initial_min_shares !== undefined && initial_min_shares !== ''
        ? Math.max(0, Math.round(Number(initial_min_shares) * 10000) / 10000)
        : 50,
      Math.max(0, Math.round(Number(absence_fine_soles || 5) * 100)),
      Math.max(0, Math.round(Number(default_dieta_soles || 10) * 100))
    );
    res.json(buildFullAppState());
  });

  app.post('/api/admin/reset-clean', authMiddleware, (_req: AuthedRequest, res) => {
    const tx = db.transaction(() => {
      db.prepare('DELETE FROM audit_corrections').run();
      db.prepare('DELETE FROM annual_liquidations').run();
      db.prepare('DELETE FROM early_withdrawals').run();
      db.prepare('DELETE FROM meeting_agreements').run();
      db.prepare('DELETE FROM occasional_expenses').run();
      db.prepare('DELETE FROM board_dietas').run();
      db.prepare('DELETE FROM attendance_records').run();
      db.prepare('DELETE FROM treasurer_cash_counts').run();
      db.prepare('DELETE FROM meetings').run();
      db.prepare('DELETE FROM loan_payments').run();
      db.prepare('DELETE FROM interest_accruals').run();
      db.prepare('DELETE FROM loan_requests').run();
      db.prepare('DELETE FROM loan_accounts').run();
      db.prepare('DELETE FROM share_purchases').run();
      db.prepare('DELETE FROM members').run();
      db.prepare('DELETE FROM cycles').run();
      db.prepare(`INSERT INTO cycles (year, opening_cash_cents, status) VALUES (2026, 0, 'abierto')`).run();
      db.prepare('UPDATE organization_config SET current_cycle_year = 2026 WHERE id = 1').run();
    });
    tx();
    res.json({ ok: true, state: buildFullAppState(2026) });
  });

  // Generic action wrapper & individual endpoints
  const handleAction = (actionType: string) => (req: AuthedRequest, res: Response) => {
    try {
      const result = executeAction(
        actionType,
        req.body || {},
        req.authUser!,
        req.deviceId!,
        req.deviceLabel!
      );
      res.json({ ...result, state: buildFullAppState() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error al procesar operación.' });
    }
  };

  app.post('/api/members', authMiddleware, handleAction('create_member'));
  app.post('/api/members/import', authMiddleware, handleAction('import_members'));
  app.put('/api/members/:id', authMiddleware, (req: AuthedRequest, res) => {
    const memberId = Number(req.params.id);
    const { phone, address, observations } = req.body || {};
    db.prepare('UPDATE members SET phone = ?, address = ?, observations = ? WHERE id = ?').run(
      String(phone || ''),
      String(address || ''),
      String(observations || ''),
      memberId
    );
    res.json({ ok: true, state: buildFullAppState() });
  });

  app.delete('/api/members/:id', authMiddleware, (req: AuthedRequest, res) => {
    try {
      const memberId = Number(req.params.id);
      const member = db.prepare('SELECT id, code, first_names, last_names FROM members WHERE id = ?').get(memberId) as
        | { id: number; code: string; first_names: string; last_names: string }
        | undefined;
      if (!member) {
        res.status(404).json({ error: 'Socio no encontrado.' });
        return;
      }

      const tx = db.transaction(() => {
        db.prepare('DELETE FROM share_purchases WHERE member_id = ?').run(memberId);
        db.prepare('DELETE FROM loan_payments WHERE member_id = ?').run(memberId);
        db.prepare('DELETE FROM interest_accruals WHERE member_id = ?').run(memberId);
        db.prepare('DELETE FROM loan_requests WHERE member_id = ?').run(memberId);
        db.prepare('DELETE FROM loan_accounts WHERE member_id = ?').run(memberId);
        db.prepare('DELETE FROM attendance_records WHERE member_id = ?').run(memberId);
        db.prepare('DELETE FROM early_withdrawals WHERE member_id = ?').run(memberId);
        db.prepare('DELETE FROM annual_liquidations WHERE member_id = ?').run(memberId);
        db.prepare('DELETE FROM members WHERE id = ?').run(memberId);
      });
      tx();

      res.json({ ok: true, state: buildFullAppState() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error al eliminar socio.' });
    }
  });

  // Early withdrawal (§16)
  app.post('/api/members/:id/withdraw', authMiddleware, (req: AuthedRequest, res) => {
    try {
      const memberId = Number(req.params.id);
      const { withdrawal_date, payment_method, notes } = req.body || {};
      const org = getOrgConfig();
      const cycleYear = org.current_cycle_year;
      const wDate = String(withdrawal_date || new Date().toISOString().slice(0, 10));
      const wMonth = Math.min(12, Math.max(1, parseInt(wDate.split('-')[1] || '11', 10)));
      const method = String(payment_method || 'efectivo') as PaymentMethod;

      const state = buildFullAppState(cycleYear);
      const summary = state.member_summaries.find((ms) => ms.member.id === memberId);
      if (!summary) throw new Error('Socio no encontrado.');
      if (summary.member.status !== 'activo' && summary.member.status !== 'retiro_solicitado') {
        throw new Error('El socio ya se encuentra retirado.');
      }

      // Only share capital is returned (NO annual profits)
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

      const nextStatus = remainingFrozenDebt > 0 ? 'retirado_con_deuda' : 'retirado_sin_deuda';

      const tx = db.transaction(() => {
        db.prepare(
          `INSERT INTO early_withdrawals (
            member_id, cycle_year, month, withdrawal_date, share_capital_cents,
            pending_interest_deducted_cents, pending_principal_deducted_cents,
            net_payout_cents, remaining_frozen_debt_cents, payment_method, notes,
            created_by_name, device_label, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          memberId, cycleYear, wMonth, wDate, shareCapital,
          intDeducted, prinDeducted, netPayout, remainingFrozenDebt, method,
          String(notes || 'Retiro anticipado aprobado por directiva'),
          req.authUser!.full_name, req.deviceLabel!, new Date().toISOString()
        );

        db.prepare(`UPDATE members SET status = ?, withdrawal_date = ? WHERE id = ?`).run(
          nextStatus, wDate, memberId
        );

        recalculateLoanAccountForMember(memberId);
      });
      tx();

      res.json({
        ok: true,
        net_payout_cents: netPayout,
        remaining_frozen_debt_cents: remainingFrozenDebt,
        state: buildFullAppState(),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error en retiro anticipado.' });
    }
  });

  app.post('/api/shares', authMiddleware, handleAction('buy_shares'));
  app.post('/api/loans/request', authMiddleware, handleAction('create_loan_request'));
  app.post('/api/loans/:id/vote', authMiddleware, (req: AuthedRequest, res) => {
    req.body = { ...req.body, request_id: req.params.id };
    handleAction('vote_loan_request')(req, res);
  });
  app.post('/api/loans/:id/disburse', authMiddleware, (req: AuthedRequest, res) => {
    req.body = { ...req.body, request_id: req.params.id };
    handleAction('disburse_loan')(req, res);
  });
  app.post('/api/loans/:id/term', authMiddleware, (req: AuthedRequest, res) => {
    req.body = { ...req.body, request_id: req.params.id };
    handleAction('update_loan_term')(req, res);
  });
  app.delete('/api/loans/:id', authMiddleware, (req: AuthedRequest, res) => {
    try {
      const requestId = Number(req.params.id);
      const reqRow = db.prepare('SELECT id, status FROM loan_requests WHERE id = ?').get(requestId) as
        | { id: number; status: string }
        | undefined;
      if (!reqRow) {
        return res.status(404).json({ error: 'Solicitud de préstamo no encontrada.' });
      }
      if (reqRow.status === 'desembolsado') {
        return res.status(400).json({ error: 'No se puede quitar un préstamo que ya fue desembolsado.' });
      }
      db.prepare('DELETE FROM loan_requests WHERE id = ?').run(requestId);
      res.json({ ok: true, state: buildFullAppState() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error al quitar solicitud.' });
    }
  });
  app.post('/api/loans/accrue-interest', authMiddleware, handleAction('accrue_monthly_interest'));
  app.post('/api/loans/payment', authMiddleware, handleAction('register_loan_payment'));

  app.post('/api/meetings', authMiddleware, (req: AuthedRequest, res) => {
    try {
      const org = getOrgConfig();
      const month = Number(req.body.month);
      const meeting_date = String(req.body.meeting_date || new Date().toISOString().slice(0, 10));
      const agenda_notes = String(req.body.agenda_notes || '');
      const offline = req.body.offline_recorded ? 1 : 0;
      const existing = db
        .prepare('SELECT id FROM meetings WHERE cycle_year = ? AND month = ?')
        .get(org.current_cycle_year, month);
      if (existing) throw new Error('Ya existe una reunión registrada para este mes.');
      db.prepare(
        `INSERT INTO meetings (cycle_year, month, meeting_date, status, agenda_notes, offline_recorded, created_by_name, device_label)
         VALUES (?, ?, ?, 'abierta', ?, ?, ?, ?)`
      ).run(org.current_cycle_year, month, meeting_date, agenda_notes, offline, req.authUser!.full_name, req.deviceLabel!);
      res.json({ ok: true, state: buildFullAppState() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error al abrir reunión.' });
    }
  });

  app.post('/api/meetings/:month/treasurer-count', authMiddleware, (req: AuthedRequest, res) => {
    req.body = { ...req.body, month: req.params.month };
    handleAction('save_treasurer_count')(req, res);
  });
  app.post('/api/meetings/:month/approve-close', authMiddleware, (req: AuthedRequest, res) => {
    req.body = { ...req.body, month: req.params.month };
    handleAction('approve_monthly_close')(req, res);
  });
  app.post('/api/meetings/:month/agreements', authMiddleware, (req: AuthedRequest, res) => {
    req.body = { ...req.body, month: req.params.month };
    handleAction('save_agreement')(req, res);
  });

  app.post('/api/attendance', authMiddleware, handleAction('record_attendance'));
  app.post('/api/attendance/:id/vote-justification', authMiddleware, (req: AuthedRequest, res) => {
    req.body = { ...req.body, attendance_id: req.params.id };
    handleAction('vote_justification')(req, res);
  });
  app.post('/api/attendance/:id/pay-fine', authMiddleware, (req: AuthedRequest, res) => {
    req.body = { ...req.body, attendance_id: req.params.id };
    handleAction('pay_fine')(req, res);
  });

  app.post('/api/dietas', authMiddleware, handleAction('save_dieta'));
  app.post('/api/expenses', authMiddleware, handleAction('create_expense'));
  app.post('/api/expenses/:id/vote', authMiddleware, (req: AuthedRequest, res) => {
    req.body = { ...req.body, expense_id: req.params.id };
    handleAction('vote_expense')(req, res);
  });

  // Annual Close & Profit Distribution (§13, §14)
  app.post('/api/annual-close/calculate', authMiddleware, (req: AuthedRequest, res) => {
    try {
      const org = getOrgConfig();
      const cycleYear = Number(req.body?.cycle_year || org.current_cycle_year);
      const state = buildFullAppState(cycleYear);
      if (state.cycle.status === 'cerrado') {
        throw new Error('Este ciclo anual ya está cerrado.');
      }

      const netProfit = state.kpis.net_profit_cents;
      const giftReserve = netProfit > 0 ? Math.round(netProfit * 0.1) : 0;
      const adminReserve = netProfit > 0 ? Math.round(netProfit * 0.1) : 0;
      const distributableProfit = netProfit > 0 ? netProfit - giftReserve - adminReserve : 0;

      const eligibleMembers = state.member_summaries.filter(
        (ms) => ms.member.status === 'activo' || ms.member.status === 'retiro_solicitado'
      );
      const totalSharesMonths = eligibleMembers.reduce((acc, ms) => acc + ms.shares_months_score, 0);

      // Exact Hamilton cent-level allocation so sum of member profits === distributableProfit!
      const profitMap = allocateCentsProportional(
        distributableProfit,
        eligibleMembers.map((ms) => ({ id: ms.member.id, weight: ms.shares_months_score }))
      );

      const tx = db.transaction(() => {
        db.prepare(
          `UPDATE cycles SET
            net_profit_cents = ?, gift_reserve_cents = ?, admin_reserve_cents = ?, distributable_profit_cents = ?
           WHERE year = ?`
        ).run(netProfit, giftReserve, adminReserve, distributableProfit, cycleYear);

        db.prepare(`DELETE FROM annual_liquidations WHERE cycle_year = ? AND status != 'pagada'`).run(
          cycleYear
        );

        const insertLiq = db.prepare(
          `INSERT INTO annual_liquidations (
            cycle_year, member_id, total_shares, share_capital_cents, shares_months_score,
            participation_pct, profit_share_cents, pending_interest_deducted_cents,
            pending_principal_deducted_cents, net_payout_cents,
            carry_over_principal_debt_cents, carry_over_interest_debt_cents, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'calculada')`
        );

        for (const ms of eligibleMembers) {
          const alreadyPaid = db
            .prepare(
              `SELECT id FROM annual_liquidations WHERE cycle_year = ? AND member_id = ? AND status = 'pagada'`
            )
            .get(cycleYear, ms.member.id);
          if (alreadyPaid) continue;

          const profitShare = profitMap.get(ms.member.id) || 0;
          const pct = totalSharesMonths > 0 ? (ms.shares_months_score / totalSharesMonths) * 100 : 0;
          let favor = ms.share_capital_cents + profitShare;

          // Compensation order: 1. Pending interest, 2. Pending principal
          const intDeducted = Math.min(favor, ms.pending_interest_cents);
          favor -= intDeducted;
          const prinDeducted = Math.min(favor, ms.principal_balance_cents);
          favor -= prinDeducted;

          const netPayout = favor;
          const carryOverInt = ms.pending_interest_cents - intDeducted;
          const carryOverPrin = ms.principal_balance_cents - prinDeducted;

          insertLiq.run(
            cycleYear,
            ms.member.id,
            ms.cycle_shares,
            ms.share_capital_cents,
            ms.shares_months_score,
            Number(pct.toFixed(4)),
            profitShare,
            intDeducted,
            prinDeducted,
            netPayout,
            carryOverPrin,
            carryOverInt
          );
        }
      });
      tx();

      res.json({ ok: true, state: buildFullAppState(cycleYear) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error al calcular cierre anual.' });
    }
  });

  app.post('/api/annual-close/approve', authMiddleware, (req: AuthedRequest, res) => {
    try {
      const org = getOrgConfig();
      const cycleYear = Number(req.body?.cycle_year || org.current_cycle_year);
      const asRole = String(req.body?.as_role || req.authUser!.role) as BoardRole;
      const offlineNote = req.body?.offline_agreement_note ? String(req.body.offline_agreement_note) : null;

      const cycle = db.prepare('SELECT * FROM cycles WHERE year = ?').get(cycleYear) as {
        president_approved: number;
        treasurer_approved: number;
        secretary_approved: number;
      };
      if (!cycle) throw new Error('Ciclo no encontrado.');

      const liqsCount = (
        db.prepare('SELECT COUNT(*) as cnt FROM annual_liquidations WHERE cycle_year = ?').get(cycleYear) as {
          cnt: number;
        }
      ).cnt;
      if (liqsCount === 0) {
        throw new Error('Primero debe calcular las utilidades y liquidaciones del ciclo.');
      }

      const pres = asRole === 'presidente' ? 1 : cycle.president_approved;
      const teso = asRole === 'tesorero' ? 1 : cycle.treasurer_approved;
      const sec = asRole === 'secretario' ? 1 : cycle.secretary_approved;
      const unanimous = pres === 1 && teso === 1 && sec === 1;

      const tx = db.transaction(() => {
        db.prepare(
          `UPDATE cycles SET
            president_approved = ?, treasurer_approved = ?, secretary_approved = ?,
            offline_agreement_note = COALESCE(?, offline_agreement_note),
            status = ?, closed_at = ?
           WHERE year = ?`
        ).run(
          pres, teso, sec, offlineNote,
          unanimous ? 'cerrado' : 'abierto',
          unanimous ? new Date().toISOString() : null,
          cycleYear
        );

        if (unanimous) {
          // Liquidations with net_payout == 0 are settled by debt compensation; others become pendiente/aprobada
          db.prepare(
            `UPDATE annual_liquidations
             SET status = CASE WHEN net_payout_cents = 0 THEN 'pagada' ELSE 'aprobada' END
             WHERE cycle_year = ? AND status = 'calculada'`
          ).run(cycleYear);
        }
      });
      tx();

      res.json({ ok: true, unanimous, state: buildFullAppState(cycleYear) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error al aprobar cierre anual.' });
    }
  });

  // Full-only liquidation payment (§15)
  app.post('/api/liquidations/:id/pay', authMiddleware, (req: AuthedRequest, res) => {
    try {
      const liqId = Number(req.params.id);
      const { payment_method, payment_date, operation_number, voucher_ref } = req.body || {};

      const liq = db.prepare('SELECT * FROM annual_liquidations WHERE id = ?').get(liqId) as
        | { id: number; cycle_year: number; net_payout_cents: number; status: string }
        | undefined;
      if (!liq) throw new Error('Liquidación no encontrada.');
      if (liq.status === 'pagada') throw new Error('Esta liquidación ya fue pagada.');
      if (liq.status === 'calculada') {
        throw new Error('La liquidación debe estar aprobada mediante el cierre anual unánime antes del pago.');
      }

      const org = getOrgConfig();
      const state = buildFullAppState(org.current_cycle_year);
      if (state.kpis.available_cash_cents < liq.net_payout_cents) {
        // Mark as pendiente due to insufficient liquidity (§15)
        db.prepare(`UPDATE annual_liquidations SET status = 'pendiente' WHERE id = ?`).run(liqId);
        throw new Error(
          `Liquidez insuficiente en caja (disponible S/ ${(state.kpis.available_cash_cents / 100).toFixed(2)}) para pagar el importe completo (S/ ${(liq.net_payout_cents / 100).toFixed(2)}). No se permiten pagos parciales; la liquidación permanece pendiente.`
        );
      }

      db.prepare(
        `UPDATE annual_liquidations SET
          status = 'pagada',
          payment_method = ?,
          payment_date = ?,
          operation_number = ?,
          voucher_ref = ?,
          paid_by_name = ?
         WHERE id = ?`
      ).run(
        String(payment_method || 'efectivo'),
        String(payment_date || new Date().toISOString().slice(0, 10)),
        String(operation_number || ''),
        String(voucher_ref || ''),
        req.authUser!.full_name,
        liqId
      );

      res.json({ ok: true, state: buildFullAppState() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error al pagar liquidación.' });
    }
  });

  // Start next annual cycle & carry over cash & debts (§17)
  app.post('/api/cycles/start-next', authMiddleware, (req: AuthedRequest, res) => {
    try {
      const org = getOrgConfig();
      const currentYear = org.current_cycle_year;
      const state = buildFullAppState(currentYear);
      if (state.cycle.status !== 'cerrado') {
        throw new Error('Debe aprobar el cierre anual (3 de 3 directivos) antes de iniciar el siguiente ciclo.');
      }

      const nextYear = currentYear + 1;
      const existingNext = db.prepare('SELECT id FROM cycles WHERE year = ?').get(nextYear);
      if (existingNext) throw new Error(`El ciclo ${nextYear} ya fue iniciado.`);

      // Remaining cash at closing of current cycle (subtracting current cycle liquidations already paid)
      const openingCash = state.kpis.available_cash_cents;

      const tx = db.transaction(() => {
        // Unpaid approved liquidations become 'pendiente' so they block new loans in next cycle (§15)
        db.prepare(
          `UPDATE annual_liquidations SET status = 'pendiente' WHERE cycle_year = ? AND status = 'aprobada'`
        ).run(currentYear);

        db.prepare(
          `INSERT INTO cycles (year, opening_cash_cents, status, carry_over_from_cycle_id)
           VALUES (?, ?, 'abierto', ?)`
        ).run(nextYear, openingCash, state.cycle.id);

        db.prepare('UPDATE organization_config SET current_cycle_year = ? WHERE id = 1').run(nextYear);

        // Open January meeting for the new cycle
        db.prepare(
          `INSERT INTO meetings (cycle_year, month, meeting_date, status, agenda_notes, created_by_name, device_label)
           VALUES (?, 1, ?, 'abierta', 'Reunión de apertura del ciclo anual (mínimo 10 acciones para socios continuadores)', ?, ?)`
        ).run(nextYear, `${nextYear}-01-10`, req.authUser!.full_name, req.deviceLabel!);

        // Recalculate loan accounts for all members under the new cycle (carries over unpaid debts!)
        const members = db.prepare('SELECT id FROM members').all() as { id: number }[];
        for (const m of members) {
          recalculateLoanAccountForMember(m.id);
        }
      });
      tx();

      res.json({ ok: true, nextYear, state: buildFullAppState(nextYear) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error al iniciar nuevo ciclo.' });
    }
  });

  // Secretary-only Corrections with Mandatory Audit (§18)
  app.post('/api/corrections', authMiddleware, (req: AuthedRequest, res) => {
    try {
      if (req.authUser!.role !== 'secretario' && req.authUser!.role !== 'presidente') {
        res.status(403).json({
          error: 'Solo el Presidente o el Secretario están autorizados para registrar correcciones de operaciones.',
        });
        return;
      }

      const { operation_type, operation_id, new_amount_soles, new_quantity, reason } = req.body || {};
      const cleanReason = String(reason || '').trim();
      if (!cleanReason) {
        throw new Error('Debe ingresar un motivo obligatorio para la corrección de auditoría.');
      }

      const opId = Number(operation_id);
      const now = new Date().toISOString();

      const tx = db.transaction(() => {
        let prevJson = '';
        let newJson = '';
        let cycleYear = getOrgConfig().current_cycle_year;
        let month = 1;
        let summary = '';
        let affectedMemberId: number | null = null;

        if (operation_type === 'share_purchase') {
          const row = db.prepare('SELECT * FROM share_purchases WHERE id = ?').get(opId) as
            | { id: number; member_id: number; cycle_year: number; month: number; quantity: number; unit_value_cents: number; total_cents: number }
            | undefined;
          if (!row) throw new Error('Compra de acciones no encontrada.');
          const qty = Math.round(Number(new_quantity) * 10000) / 10000;
          if (!Number.isFinite(qty) || qty < 0) throw new Error('Nueva cantidad inválida.');
          const newTotal = Math.round(qty * row.unit_value_cents);

          prevJson = JSON.stringify({ quantity: row.quantity, total_cents: row.total_cents });
          newJson = JSON.stringify({ quantity: qty, total_cents: newTotal });
          cycleYear = row.cycle_year;
          month = row.month;
          summary = `Acciones socio #${row.member_id} mes ${month}: ${row.quantity} -> ${qty} acc. (S/ ${(row.total_cents / 100).toFixed(2)} -> S/ ${(newTotal / 100).toFixed(2)})`;

          db.prepare('UPDATE share_purchases SET quantity = ?, total_cents = ? WHERE id = ?').run(
            qty, newTotal, opId
          );
        } else if (operation_type === 'loan_payment') {
          const row = db.prepare('SELECT * FROM loan_payments WHERE id = ?').get(opId) as
            | { id: number; member_id: number; cycle_year: number; month: number; amount_cents: number }
            | undefined;
          if (!row) throw new Error('Pago de préstamo no encontrado.');
          const newCents = Math.round(Number(new_amount_soles) * 100);
          if (newCents <= 0) throw new Error('Nuevo monto inválido.');

          prevJson = JSON.stringify({ amount_cents: row.amount_cents });
          newJson = JSON.stringify({ amount_cents: newCents });
          cycleYear = row.cycle_year;
          month = row.month;
          affectedMemberId = row.member_id;
          summary = `Pago préstamo socio #${row.member_id} mes ${month}: S/ ${(row.amount_cents / 100).toFixed(2)} -> S/ ${(newCents / 100).toFixed(2)}`;

          db.prepare('UPDATE loan_payments SET amount_cents = ? WHERE id = ?').run(newCents, opId);
        } else if (operation_type === 'occasional_expense') {
          const row = db.prepare('SELECT * FROM occasional_expenses WHERE id = ?').get(opId) as
            | { id: number; cycle_year: number; month: number; amount_cents: number; concept: string }
            | undefined;
          if (!row) throw new Error('Gasto no encontrado.');
          const newCents = Math.round(Number(new_amount_soles) * 100);
          if (newCents <= 0) throw new Error('Nuevo monto inválido.');

          prevJson = JSON.stringify({ amount_cents: row.amount_cents });
          newJson = JSON.stringify({ amount_cents: newCents });
          cycleYear = row.cycle_year;
          month = row.month;
          summary = `Gasto "${row.concept}" mes ${month}: S/ ${(row.amount_cents / 100).toFixed(2)} -> S/ ${(newCents / 100).toFixed(2)}`;

          db.prepare('UPDATE occasional_expenses SET amount_cents = ? WHERE id = ?').run(newCents, opId);
        } else if (operation_type === 'board_dieta') {
          const row = db.prepare('SELECT * FROM board_dietas WHERE id = ?').get(opId) as
            | { id: number; cycle_year: number; month: number; amount_cents: number; role: string }
            | undefined;
          if (!row) throw new Error('Dieta no encontrada.');
          const newCents = Math.round(Number(new_amount_soles) * 100);
          if (newCents < 0) throw new Error('Nuevo monto inválido.');

          prevJson = JSON.stringify({ amount_cents: row.amount_cents });
          newJson = JSON.stringify({ amount_cents: newCents });
          cycleYear = row.cycle_year;
          month = row.month;
          summary = `Dieta (${row.role}) mes ${month}: S/ ${(row.amount_cents / 100).toFixed(2)} -> S/ ${(newCents / 100).toFixed(2)}`;

          db.prepare('UPDATE board_dietas SET amount_cents = ? WHERE id = ?').run(newCents, opId);
        } else {
          throw new Error('Tipo de operación no soportado para corrección.');
        }

        // Log immutable audit entry
        db.prepare(
          `INSERT INTO audit_corrections (
            operation_type, operation_id, cycle_year, month, previous_value, new_value,
            reason, affected_balances_summary, user_id, user_name, user_role,
            device_id, device_label, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          operation_type, opId, cycleYear, month, prevJson, newJson,
          cleanReason, summary, req.authUser!.id, req.authUser!.full_name, req.authUser!.role,
          req.deviceId!, req.deviceLabel!, now
        );

        // Flag any closed meetings from this month onward as needing review (without deleting history)
        db.prepare(
          `UPDATE meetings SET needs_review = 1 WHERE cycle_year = ? AND month >= ? AND status = 'cerrada'`
        ).run(cycleYear, month);

        if (affectedMemberId) {
          recalculateLoanAccountForMember(affectedMemberId);
        }
      });
      tx();

      res.json({ ok: true, state: buildFullAppState() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error al registrar corrección.' });
    }
  });

  // Offline Sync Queue endpoint (§3, §20)
  app.post('/api/sync', authMiddleware, (req: AuthedRequest, res) => {
    const queue = Array.isArray(req.body?.operations) ? req.body.operations : [];
    const results: { local_id: string; ok: boolean; error?: string }[] = [];

    for (const item of queue) {
      try {
        const endpoint = String(item.endpoint || '');
        const payload = { ...(item.payload || {}), offline_recorded: 1 };
        const devId = String(item.device_id || req.deviceId);
        const devLabel = String(item.device_label || req.deviceLabel);

        let actionType = '';
        if (endpoint === '/api/shares') actionType = 'buy_shares';
        else if (endpoint === '/api/loans/payment') actionType = 'register_loan_payment';
        else if (endpoint === '/api/attendance') actionType = 'record_attendance';
        else if (endpoint.includes('/agreements')) {
          actionType = 'save_agreement';
          const parts = endpoint.split('/');
          payload.month = payload.month || Number(parts[3]);
        } else if (endpoint === '/api/dietas') actionType = 'save_dieta';
        else if (endpoint === '/api/expenses') actionType = 'create_expense';
        else if (endpoint === '/api/loans/request') actionType = 'create_loan_request';

        if (!actionType) throw new Error(`Endpoint offline no soportado: ${endpoint}`);

        executeAction(actionType, payload, req.authUser!, devId, devLabel);
        results.push({ local_id: String(item.local_id), ok: true });
      } catch (err) {
        results.push({
          local_id: String(item.local_id),
          ok: false,
          error: err instanceof Error ? err.message : 'Error de sincronización',
        });
      }
    }

    res.json({ results, state: buildFullAppState() });
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`UNICA server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start UNICA server:', err);
  process.exit(1);
});
