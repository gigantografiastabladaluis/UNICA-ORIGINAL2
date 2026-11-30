import * as XLSX from 'xlsx';
import type { Member, MemberFinancialSummary, PaymentMethod } from '../types';
import { memberStatusLabel } from './format';

export interface ParsedImportMemberRow {
  rowNumber: number;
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
  initial_shares: number;
  payment_method: PaymentMethod;
  observations: string;
  importStatus: 'ready' | 'duplicate' | 'error';
  issueReason?: string;
}

function normalizeHeader(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function cleanCellText(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '';
    return String(val);
  }
  return String(val).trim();
}

function parseExcelDateToIso(val: unknown, fallbackIso: string): string {
  if (val === null || val === undefined || val === '') return fallbackIso;
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const y = val.getUTCFullYear();
    const m = String(val.getUTCMonth() + 1).padStart(2, '0');
    const d = String(val.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  if (typeof val === 'number' && Number.isFinite(val) && val > 1000) {
    const parsed = XLSX.SSF.parse_date_code(val);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      return `${String(parsed.y).padStart(4, '0')}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`;
    }
  }
  const str = String(val).trim();
  if (!str) return fallbackIso;
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
    return str.slice(0, 10);
  }
  const dmy = str.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    let year = Number(dmy[3]);
    if (year < 100) year += 2000;
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12 && year >= 1900) {
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }
  return fallbackIso;
}

function normalizePaymentMethod(val: unknown): PaymentMethod {
  const s = normalizeHeader(cleanCellText(val));
  if (s.includes('transfer')) return 'transferencia';
  if (s.includes('digital') || s.includes('yape') || s.includes('plin') || s.includes('billetera')) {
    return 'digital';
  }
  return 'efectivo';
}

function splitFullName(full: string): { first_names: string; last_names: string } {
  const trimmed = full.trim();
  if (!trimmed) return { first_names: '', last_names: '' };
  if (trimmed.includes(',')) {
    const [last, first] = trimmed.split(',').map((s) => s.trim());
    return { first_names: first || '', last_names: last || '' };
  }
  const parts = trimmed.split(/\s+/);
  if (parts.length === 1) return { first_names: parts[0], last_names: '' };
  if (parts.length === 2) return { first_names: parts[0], last_names: parts[1] };
  const mid = Math.ceil(parts.length / 2);
  return {
    first_names: parts.slice(0, mid).join(' '),
    last_names: parts.slice(mid).join(' '),
  };
}

export function exportMembersToExcel(
  members: MemberFinancialSummary[],
  cycleYear: number
): void {
  const rows = members.map((ms) => {
    const m = ms.member;
    return {
      Código: m.code,
      Apellidos: m.last_names,
      Nombres: m.first_names,
      DNI: m.dni,
      Teléfono: m.phone || '',
      Dirección: m.address || '',
      'Fecha Solicitud': m.request_date,
      'Fecha Aprobación': m.approval_date,
      'Fecha Incorporación': m.join_date,
      'Aprobado por': m.approved_by,
      Estado: memberStatusLabel(m.status),
      'Acciones Año Ant.': ms.prior_year_shares,
      'Acciones Ciclo': ms.cycle_shares,
      'Total Acciones': ms.total_shares,
      'Capital Acciones (S/)': Number((ms.share_capital_cents / 100).toFixed(2)),
      'Deuda Préstamo (S/)': Number((ms.total_debt_cents / 100).toFixed(2)),
      Observaciones: m.observations || '',
    };
  });

  const ws = XLSX.utils.json_to_sheet(rows, {
    header: [
      'Código',
      'Apellidos',
      'Nombres',
      'DNI',
      'Teléfono',
      'Dirección',
      'Fecha Solicitud',
      'Fecha Aprobación',
      'Fecha Incorporación',
      'Aprobado por',
      'Estado',
      'Acciones Año Ant.',
      'Acciones Ciclo',
      'Total Acciones',
      'Capital Acciones (S/)',
      'Deuda Préstamo (S/)',
      'Observaciones',
    ],
  });

  ws['!cols'] = [
    { wch: 12 },
    { wch: 24 },
    { wch: 22 },
    { wch: 13 },
    { wch: 15 },
    { wch: 30 },
    { wch: 15 },
    { wch: 16 },
    { wch: 18 },
    { wch: 22 },
    { wch: 20 },
    { wch: 16 },
    { wch: 14 },
    { wch: 14 },
    { wch: 20 },
    { wch: 18 },
    { wch: 28 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Socios');

  const today = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `UNICA_Socios_${cycleYear}_${today}.xlsx`);
}

export function downloadMembersImportTemplate(cycleYear: number): void {
  const headers = [
    'Código',
    'Nombres',
    'Apellidos',
    'DNI',
    'Teléfono',
    'Dirección',
    'Fecha Incorporación',
    'Aprobado por',
    'Acciones Iniciales',
    'Medio de Pago',
    'Observaciones',
  ];

  const ws = XLSX.utils.aoa_to_sheet([headers]);
  ws['!cols'] = [
    { wch: 12 },
    { wch: 22 },
    { wch: 24 },
    { wch: 13 },
    { wch: 15 },
    { wch: 28 },
    { wch: 19 },
    { wch: 22 },
    { wch: 17 },
    { wch: 15 },
    { wch: 28 },
  ];

  const instrRows = [
    ['Columna', 'Obligatorio', 'Descripción / Ejemplo'],
    ['Código', 'No', 'Opcional. Si se deja vacío se autogenera (ej. S01, S02).'],
    ['Nombres', 'Sí', 'Nombres del socio (ej. María Elena).'],
    ['Apellidos', 'Sí', 'Apellidos del socio (ej. Quispe Ramos).'],
    ['DNI', 'Sí', 'Número de documento único del socio (ej. 45128934).'],
    ['Teléfono', 'No', 'Celular o WhatsApp de contacto.'],
    ['Dirección', 'No', 'Dirección o sector del socio.'],
    ['Fecha Incorporación', 'No', 'Formato AAAA-MM-DD o DD/MM/AAAA. Si se omite usa la fecha de hoy.'],
    ['Aprobado por', 'No', 'Por defecto: Directiva (3/3 votos).'],
    ['Acciones Iniciales', 'No', 'Cantidad de acciones de ingreso (0 o vacío si ya existen o se registrarán luego).'],
    ['Medio de Pago', 'No', 'efectivo, transferencia o digital (si hay acciones iniciales).'],
    ['Observaciones', 'No', 'Notas adicionales sobre la incorporación.'],
  ];
  const wsInstr = XLSX.utils.aoa_to_sheet(instrRows);
  wsInstr['!cols'] = [{ wch: 22 }, { wch: 12 }, { wch: 64 }];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Socios');
  XLSX.utils.book_append_sheet(wb, wsInstr, 'Instrucciones');
  XLSX.writeFile(wb, `Plantilla_Importar_Socios_UNICA_${cycleYear}.xlsx`);
}

export async function parseMembersExcelFile(
  file: File,
  existingMembers: Member[]
): Promise<ParsedImportMemberRow[]> {
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: 'array', cellDates: true });
  const firstSheetName = wb.SheetNames[0];
  if (!firstSheetName) {
    throw new Error('El archivo Excel no contiene hojas.');
  }

  const ws = wb.Sheets[firstSheetName];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '' });
  if (rawRows.length === 0) {
    throw new Error('La hoja seleccionada no contiene filas de socios para importar.');
  }

  const todayIso = new Date().toISOString().slice(0, 10);
  const existingDnis = new Set(existingMembers.map((m) => m.dni.trim().toLowerCase()).filter(Boolean));
  const existingCodes = new Set(existingMembers.map((m) => m.code.trim().toLowerCase()).filter(Boolean));
  const batchDnis = new Set<string>();
  const batchCodes = new Set<string>();

  const parsed: ParsedImportMemberRow[] = [];

  rawRows.forEach((rawRow, idx) => {
    const normMap = new Map<string, unknown>();
    for (const [k, v] of Object.entries(rawRow)) {
      normMap.set(normalizeHeader(k), v);
    }

    const pick = (...candidates: string[]): unknown => {
      for (const c of candidates) {
        if (normMap.has(c)) {
          const v = normMap.get(c);
          if (cleanCellText(v) !== '') return v;
        }
      }
      return '';
    };

    const code = cleanCellText(pick('codigo', 'cod', 'code'));
    let firstNames = cleanCellText(pick('nombres', 'nombre', 'first names', 'first_names'));
    let lastNames = cleanCellText(pick('apellidos', 'apellido', 'last names', 'last_names'));

    if (!firstNames && !lastNames) {
      const combined = cleanCellText(
        pick('apellidos y nombres', 'nombres y apellidos', 'nombre completo', 'socio')
      );
      if (combined) {
        const split = splitFullName(combined);
        firstNames = split.first_names;
        lastNames = split.last_names;
      }
    }

    const dni = cleanCellText(pick('dni', 'documento', 'nro doc', 'nro documento', 'dni documento', 'doc'));
    const phone = cleanCellText(pick('telefono', 'celular', 'whatsapp', 'phone', 'tel'));
    const address = cleanCellText(pick('direccion', 'domicilio', 'address'));

    const joinDateRaw = pick(
      'fecha incorporacion',
      'fecha de incorporacion',
      'incorporacion',
      'fecha ingreso',
      'join date',
      'join_date',
      'fecha'
    );
    const join_date = parseExcelDateToIso(joinDateRaw, todayIso);
    const request_date = parseExcelDateToIso(pick('fecha solicitud', 'request date', 'request_date'), join_date);
    const approval_date = parseExcelDateToIso(pick('fecha aprobacion', 'approval date', 'approval_date'), join_date);
    const approved_by = cleanCellText(pick('aprobado por', 'approved by', 'approved_by')) || 'Directiva (3/3 votos)';

    const hasExportTotalCols =
      normMap.has('total acciones') || normMap.has('acciones ciclo') || normMap.has('acciones ano ant');
    const rawInitialShares = hasExportTotalCols
      ? pick('acciones iniciales', 'initial shares', 'initial_shares')
      : pick('acciones iniciales', 'initial shares', 'initial_shares', 'acciones');
    const parsedInitialNum = rawInitialShares === '' ? 0 : Number(rawInitialShares);
    const initial_shares =
      Number.isFinite(parsedInitialNum) && parsedInitialNum > 0
        ? Math.round(parsedInitialNum * 10000) / 10000
        : 0;

    const payment_method = normalizePaymentMethod(pick('medio de pago', 'pago', 'payment method', 'payment_method'));
    const observations = cleanCellText(pick('observaciones', 'notas', 'observations'));

    // Skip completely empty trailing rows
    if (!code && !firstNames && !lastNames && !dni && !phone && !address) {
      return;
    }

    const rowNumber = idx + 2;
    let importStatus: ParsedImportMemberRow['importStatus'] = 'ready';
    let issueReason: string | undefined;

    if (!firstNames || !lastNames || !dni) {
      importStatus = 'error';
      const missing: string[] = [];
      if (!firstNames) missing.push('Nombres');
      if (!lastNames) missing.push('Apellidos');
      if (!dni) missing.push('DNI');
      issueReason = `Falta ${missing.join(', ')}`;
    } else if (rawInitialShares !== '' && (!Number.isFinite(parsedInitialNum) || parsedInitialNum < 0)) {
      importStatus = 'error';
      issueReason = 'Acciones iniciales inválidas';
    } else {
      const normDni = dni.toLowerCase();
      const normCode = code.toLowerCase();
      if (existingDnis.has(normDni) || batchDnis.has(normDni)) {
        importStatus = 'duplicate';
        issueReason = existingDnis.has(normDni)
          ? `DNI ${dni} ya está registrado`
          : `DNI ${dni} repetido en el Excel`;
      } else if (normCode && (existingCodes.has(normCode) || batchCodes.has(normCode))) {
        importStatus = 'duplicate';
        issueReason = existingCodes.has(normCode)
          ? `Código ${code} ya está registrado`
          : `Código ${code} repetido en el Excel`;
      } else {
        batchDnis.add(normDni);
        if (normCode) batchCodes.add(normCode);
      }
    }

    parsed.push({
      rowNumber,
      code,
      first_names: firstNames,
      last_names: lastNames,
      dni,
      phone,
      address,
      request_date,
      approval_date,
      approved_by,
      join_date,
      initial_shares,
      payment_method,
      observations,
      importStatus,
      issueReason,
    });
  });

  if (parsed.length === 0) {
    throw new Error('No se encontraron registros válidos en el archivo Excel.');
  }

  return parsed;
}
