import type {
  AttendanceStatus,
  BoardRole,
  ExpenseStatus,
  LiquidationStatus,
  LoanRequestStatus,
  MemberStatus,
  PaymentMethod,
} from '../types';

export const MONTH_NAMES_ES = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
];

export function formatPEN(cents: number): string {
  const soles = (cents || 0) / 100;
  const formatted = new Intl.NumberFormat('es-PE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(soles);
  return `S/ ${formatted}`;
}

export function formatDateES(isoOrDate: string | null | undefined): string {
  if (!isoOrDate) return '—';
  const d = isoOrDate.slice(0, 10);
  const parts = d.split('-');
  if (parts.length !== 3) return isoOrDate;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

export function formatDateTimeES(iso: string | null | undefined): string {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('es-PE', {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function roleLabel(role: BoardRole): string {
  switch (role) {
    case 'presidente':
      return 'Presidente';
    case 'tesorero':
      return 'Tesorero';
    case 'secretario':
      return 'Secretario';
  }
}

export function memberStatusLabel(status: MemberStatus): string {
  switch (status) {
    case 'activo':
      return 'Activo';
    case 'retiro_solicitado':
      return 'Retiro solicitado';
    case 'retirado_sin_deuda':
      return 'Retirado sin deuda';
    case 'retirado_con_deuda':
      return 'Retirado con deuda';
  }
}

export function loanStatusLabel(status: LoanRequestStatus): string {
  switch (status) {
    case 'solicitado':
      return 'En evaluación';
    case 'aprobado':
      return 'Aprobado (pend. desembolso)';
    case 'rechazado':
      return 'Rechazado';
    case 'desembolsado':
      return 'Desembolsado';
  }
}

export function attendanceStatusLabel(status: AttendanceStatus): string {
  switch (status) {
    case 'presente':
      return 'Presente';
    case 'ausente_injustificado':
      return 'Ausente injustificado';
    case 'ausente_justificacion_pendiente':
      return 'Justificación pendiente';
    case 'ausente_justificado':
      return 'Ausente justificado';
  }
}

export function expenseStatusLabel(status: ExpenseStatus): string {
  switch (status) {
    case 'pendiente':
      return 'Pendiente de Presidencia';
    case 'aprobado':
      return 'Aprobado';
    case 'rechazado':
      return 'Rechazado';
  }
}

export function liquidationStatusLabel(status: LiquidationStatus): string {
  switch (status) {
    case 'calculada':
      return 'Calculada';
    case 'aprobada':
      return 'Aprobada';
    case 'pendiente':
      return 'Pendiente por liquidez';
    case 'pagada':
      return 'Pagada';
  }
}

export function paymentMethodLabel(method: PaymentMethod | null | undefined): string {
  switch (method) {
    case 'efectivo':
      return 'Efectivo';
    case 'transferencia':
      return 'Transferencia bancaria';
    case 'digital':
      return 'Billetera / Medio digital';
    default:
      return '—';
  }
}
