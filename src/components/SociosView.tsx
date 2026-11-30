import React, { useMemo, useRef, useState } from 'react';
import {
  Download,
  Eye,
  FileSpreadsheet,
  Pencil,
  Search,
  Trash2,
  Upload,
  UserMinus,
  UserPlus,
  X,
} from 'lucide-react';
import type { FullAppState, MemberFinancialSummary, MemberStatus, PaymentMethod } from '../types';
import { formatDateES, formatPEN, memberStatusLabel } from '../lib/format';
import {
  downloadMembersImportTemplate,
  exportMembersToExcel,
  parseMembersExcelFile,
  type ParsedImportMemberRow,
} from '../lib/membersExcel';
import { buildCarryOver12MonthProjection } from '../lib/unicaEngine';

interface SociosViewProps {
  state: FullAppState;
  onAction: (url: string, method: 'POST' | 'PUT' | 'DELETE', body: Record<string, unknown>, offlineSummary?: string) => Promise<void>;
}

export const SociosView: React.FC<SociosViewProps> = ({ state, onAction }) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'todos' | MemberStatus>('todos');
  const [showCreate, setShowCreate] = useState(false);
  const [detailMember, setDetailMember] = useState<MemberFinancialSummary | null>(null);
  const [editMember, setEditMember] = useState<MemberFinancialSummary | null>(null);
  const [withdrawMember, setWithdrawMember] = useState<MemberFinancialSummary | null>(null);
  const [deleteMember, setDeleteMember] = useState<MemberFinancialSummary | null>(null);

  const [unifyDates, setUnifyDates] = useState(true);
  const [editUnifyDates, setEditUnifyDates] = useState(true);
  const [editForm, setEditForm] = useState({
    code: '',
    first_names: '',
    last_names: '',
    dni: '',
    phone: '',
    address: '',
    request_date: '',
    approval_date: '',
    approved_by: '',
    join_date: '',
    observations: '',
  });
  const todayIso = new Date().toISOString().slice(0, 10);
  const [form, setForm] = useState({
    first_names: '',
    last_names: '',
    dni: '',
    phone: '',
    address: '',
    request_date: todayIso,
    approval_date: todayIso,
    approved_by: 'Directiva (3/3 votos)',
    join_date: todayIso,
    initial_shares: String(state.organization.initial_min_shares),
    payment_method: 'efectivo' as PaymentMethod,
    observations: '',
  });

  const [withdrawForm, setWithdrawForm] = useState({
    withdrawal_date: new Date().toISOString().slice(0, 10),
    payment_method: 'efectivo' as PaymentMethod,
    notes: 'Retiro anticipado aprobado por directiva',
  });

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Excel Import modal state
  const [showImport, setShowImport] = useState(false);
  const [importFileName, setImportFileName] = useState<string>('');
  const [importRows, setImportRows] = useState<ParsedImportMemberRow[]>([]);
  const [importParsing, setImportParsing] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const filtered = useMemo(() => {
    const q = search.toLowerCase().trim();
    return state.member_summaries.filter((ms) => {
      if (statusFilter !== 'todos' && ms.member.status !== statusFilter) return false;
      if (!q) return true;
      return (
        ms.member.code.toLowerCase().includes(q) ||
        ms.member.first_names.toLowerCase().includes(q) ||
        ms.member.last_names.toLowerCase().includes(q) ||
        ms.member.dni.includes(q)
      );
    });
  }, [state.member_summaries, search, statusFilter]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const initialSharesCount = Math.max(0, Math.round(Number(form.initial_shares || 0) * 10000) / 10000);
      await onAction(
        '/api/members',
        'POST',
        { ...form, initial_shares: initialSharesCount },
        `Alta de socio: ${form.first_names} ${form.last_names}`
      );
      setShowCreate(false);
      setForm({
        ...form,
        first_names: '',
        last_names: '',
        dni: '',
        phone: '',
        address: '',
        initial_shares: String(state.organization.initial_min_shares),
        observations: '',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al registrar socio.');
    } finally {
      setSubmitting(false);
    }
  };

  const openEditModal = (ms: MemberFinancialSummary) => {
    const m = ms.member;
    setError(null);
    setEditUnifyDates(m.request_date === m.approval_date && m.approval_date === m.join_date);
    setEditForm({
      code: m.code,
      first_names: m.first_names,
      last_names: m.last_names,
      dni: m.dni,
      phone: m.phone,
      address: m.address,
      request_date: m.request_date,
      approval_date: m.approval_date,
      approved_by: m.approved_by,
      join_date: m.join_date,
      observations: m.observations,
    });
    setEditMember(ms);
  };

  const handleEditSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editMember) return;
    setError(null);
    setSubmitting(true);
    try {
      await onAction(`/api/members/${editMember.member.id}`, 'PUT', editForm);
      setEditMember(null);
      if (detailMember?.member.id === editMember.member.id) {
        setDetailMember(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al actualizar datos del socio.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleWithdraw = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!withdrawMember) return;
    setError(null);
    setSubmitting(true);
    try {
      await onAction(
        `/api/members/${withdrawMember.member.id}/withdraw`,
        'POST',
        withdrawForm
      );
      setWithdrawMember(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al procesar retiro.');
    } finally {
      setSubmitting(false);
    }
  };

  // Preview math for early withdrawal modal
  const withdrawPreview = useMemo(() => {
    if (!withdrawMember) return null;
    const shareCapital = withdrawMember.share_capital_cents;
    const intDue = withdrawMember.pending_interest_cents;
    const prinDue = withdrawMember.principal_balance_cents;
    let rem = shareCapital;
    const intDed = Math.min(rem, intDue);
    rem -= intDed;
    const prinDed = Math.min(rem, prinDue);
    rem -= prinDed;
    const netReturn = rem;
    const frozenDebt = intDue - intDed + (prinDue - prinDed);
    return { shareCapital, intDed, prinDed, netReturn, frozenDebt };
  }, [withdrawMember]);

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3 flex-1 min-w-[260px]">
          <div className="relative flex-1 max-w-sm">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por código, nombre o DNI..."
              className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-700"
            />
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {(['todos', 'activo', 'retirado_sin_deuda', 'retirado_con_deuda'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  statusFilter === st
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {st === 'todos' ? 'Todos' : memberStatusLabel(st)}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={filtered.length === 0}
            onClick={() => {
              setNotice(null);
              exportMembersToExcel(filtered, state.cycle.year);
              setNotice(`Se exportaron ${filtered.length} socio(s) a Excel.`);
            }}
            className="flex items-center gap-1.5 px-3 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <Download className="w-4 h-4 text-emerald-700" />
            Exportar Excel
          </button>

          <button
            type="button"
            onClick={() => {
              setImportError(null);
              setImportRows([]);
              setImportFileName('');
              setShowImport(true);
            }}
            className="flex items-center gap-1.5 px-3 py-2 bg-white hover:bg-emerald-50 text-emerald-800 border border-emerald-300 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0"
          >
            <Upload className="w-4 h-4" />
            Importar Excel
          </button>

          <button
            type="button"
            onClick={() => {
              setError(null);
              setShowCreate(true);
            }}
            className="flex items-center gap-2 px-4 py-2 bg-emerald-800 hover:bg-emerald-900 text-white text-xs font-semibold rounded-lg whitespace-nowrap shrink-0"
          >
            <UserPlus className="w-4 h-4" />
            Incorporar nuevo socio
          </button>
        </div>
      </div>

      {notice && (
        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-center justify-between gap-2">
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-emerald-700 hover:text-emerald-900"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Members Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-3 px-4 text-left font-semibold">Código</th>
                <th className="py-3 px-4 text-left font-semibold">Socio</th>
                <th className="py-3 px-4 text-left font-semibold">DNI / Teléfono</th>
                <th className="py-3 px-4 text-left font-semibold">Incorporación</th>
                <th className="py-3 px-4 text-left font-semibold">Estado</th>
                <th className="py-3 px-4 text-right font-semibold">Acciones</th>
                <th className="py-3 px-4 text-right font-semibold">Capital Acc.</th>
                <th className="py-3 px-4 text-right font-semibold">Deuda Prést.</th>
                <th className="py-3 px-4 text-right font-semibold">Gestión</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-slate-500">
                    No se encontraron socios con los filtros aplicados.
                  </td>
                </tr>
              ) : (
                filtered.map((ms) => {
                  const m = ms.member;
                  return (
                    <tr key={m.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4 font-mono font-semibold text-slate-800 whitespace-nowrap">
                        {m.code}
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-slate-900">
                          {m.last_names}, {m.first_names}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate max-w-[220px]">{m.address}</div>
                      </td>
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600">
                        <div>{m.dni}</div>
                        <div className="text-[11px] text-slate-400">{m.phone || '—'}</div>
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">
                        {formatDateES(m.join_date)}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <span
                          className={`font-medium ${
                            m.status === 'activo'
                              ? 'text-emerald-700'
                              : m.status === 'retirado_con_deuda'
                              ? 'text-rose-700'
                              : 'text-slate-600'
                          }`}
                        >
                          {memberStatusLabel(m.status)}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-900">
                        <div>{ms.total_shares}</div>
                        {ms.prior_year_shares > 0 && (
                          <div className="text-[10px] text-amber-800">
                            Ant: {ms.prior_year_shares} · Ciclo: {ms.cycle_shares}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums font-medium text-slate-900">
                        {formatPEN(ms.share_capital_cents)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                        {(() => {
                          const liq = state.liquidations.find(
                            (l) => l.member_id === m.id && l.cycle_year === state.cycle.year
                          );
                          const carryOver = liq
                            ? liq.carry_over_principal_debt_cents + liq.carry_over_interest_debt_cents
                            : 0;
                          return (
                            <>
                              {ms.total_debt_cents > 0 ? (
                                <span className="text-amber-800 font-medium">
                                  {formatPEN(ms.total_debt_cents)}
                                </span>
                              ) : (
                                <span className="text-slate-400">S/ 0.00</span>
                              )}
                              {liq && (
                                <div
                                  className={`text-[10px] mt-0.5 ${
                                    carryOver > 0 ? 'text-rose-700 font-medium' : 'text-slate-400'
                                  }`}
                                >
                                  Trasl. {state.cycle.year + 1}: {formatPEN(carryOver)}
                                </div>
                              )}
                            </>
                          );
                        })()}
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setDetailMember(ms)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 hover:text-slate-900 border border-slate-200 rounded-md hover:bg-slate-50"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            Ficha
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(ms)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-emerald-800 hover:text-emerald-900 border border-emerald-200 rounded-md hover:bg-emerald-50"
                            title="Corregir datos del socio"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            Editar
                          </button>
                          {m.status === 'activo' && (
                            <button
                              type="button"
                              onClick={() => {
                                setError(null);
                                setWithdrawMember(ms);
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-amber-800 hover:text-amber-900 border border-amber-200 rounded-md hover:bg-amber-50"
                            >
                              <UserMinus className="w-3.5 h-3.5" />
                              Retiro
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setError(null);
                              setDeleteMember(ms);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-rose-700 hover:text-rose-800 border border-rose-200 rounded-md hover:bg-rose-50"
                            title="Eliminar socio y sus registros"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Eliminar
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Incorporate New Member Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-6">
            <div className="flex items-center justify-between pb-4 border-b border-slate-200">
              <div>
                <h3 className="text-base font-bold text-slate-900">Incorporación de Nuevo Socio</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Compra inicial mínima: {state.organization.initial_min_shares} acciones (
                  {formatPEN(state.organization.initial_min_shares * state.organization.share_value_cents)}). Incluye el primer mes.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreate} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Nombres</label>
                  <input
                    type="text"
                    required
                    value={form.first_names}
                    onChange={(e) => setForm({ ...form, first_names: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Apellidos</label>
                  <input
                    type="text"
                    required
                    value={form.last_names}
                    onChange={(e) => setForm({ ...form, last_names: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">DNI / Documento</label>
                  <input
                    type="text"
                    required
                    value={form.dni}
                    onChange={(e) => setForm({ ...form, dni: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Teléfono / WhatsApp</label>
                  <input
                    type="text"
                    value={form.phone}
                    onChange={(e) => setForm({ ...form, phone: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Dirección</label>
                <input
                  type="text"
                  value={form.address}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-3">
                <label className="flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={unifyDates}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setUnifyDates(checked);
                      if (checked) {
                        const unified = form.join_date || form.approval_date || form.request_date;
                        setForm({
                          ...form,
                          request_date: unified,
                          approval_date: unified,
                          join_date: unified,
                        });
                      }
                    }}
                    className="w-4 h-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                  />
                  Unificar fecha de solicitud, aprobación e incorporación en un solo ítem
                </label>

                {unifyDates ? (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Fecha unificada (Solicitud, Aprobación e Incorporación)
                    </label>
                    <input
                      type="date"
                      required
                      value={form.join_date}
                      onChange={(e) => {
                        const val = e.target.value;
                        setForm({
                          ...form,
                          request_date: val,
                          approval_date: val,
                          join_date: val,
                        });
                      }}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                    />
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Fecha solicitud</label>
                      <input
                        type="date"
                        required
                        value={form.request_date}
                        onChange={(e) => setForm({ ...form, request_date: e.target.value })}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Fecha aprobación</label>
                      <input
                        type="date"
                        required
                        value={form.approval_date}
                        onChange={(e) => setForm({ ...form, approval_date: e.target.value })}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Fecha incorporación</label>
                      <input
                        type="date"
                        required
                        value={form.join_date}
                        onChange={(e) => setForm({ ...form, join_date: e.target.value })}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Aprobado por</label>
                  <input
                    type="text"
                    required
                    value={form.approved_by}
                    onChange={(e) => setForm({ ...form, approved_by: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Acciones iniciales (mín. {state.organization.initial_min_shares})
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="any"
                    required
                    value={form.initial_shares}
                    onChange={(e) => setForm({ ...form, initial_shares: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                  <div className="text-[11px] text-emerald-700 mt-1 font-mono">
                    Importe: {formatPEN(Math.round(Math.max(0, Number(form.initial_shares || 0)) * state.organization.share_value_cents))}
                  </div>
                  {Number(form.initial_shares || 0) < state.organization.initial_min_shares && (
                    <div className="text-[11px] text-amber-700 mt-0.5">
                      Menor al mínimo referencial ({state.organization.initial_min_shares} acc.) — permitido por excepción.
                    </div>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Medio de pago</label>
                  <select
                    value={form.payment_method}
                    onChange={(e) => setForm({ ...form, payment_method: e.target.value as PaymentMethod })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="efectivo">Efectivo</option>
                    <option value="transferencia">Transferencia</option>
                    <option value="digital">Digital / Yape / Plin</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Observaciones</label>
                <textarea
                  rows={2}
                  value={form.observations}
                  onChange={(e) => setForm({ ...form, observations: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              {error && (
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                  {error}
                </div>
              )}

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 text-xs font-semibold text-white bg-emerald-800 hover:bg-emerald-900 rounded-lg"
                >
                  {submitting ? 'Registrando...' : 'Registrar incorporación y aporte inicial'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Member Detail Drawer/Modal */}
      {detailMember && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-5">
            <div className="flex items-start justify-between pb-4 border-b border-slate-200">
              <div>
                <div className="text-xs text-slate-500 font-mono">
                  {detailMember.member.code} · DNI {detailMember.member.dni}
                </div>
                <h3 className="text-lg font-bold text-slate-900 mt-0.5">
                  {detailMember.member.last_names}, {detailMember.member.first_names}
                </h3>
                <div className="text-xs text-slate-500 mt-1">
                  Estado: <span className="font-semibold text-slate-800">{memberStatusLabel(detailMember.member.status)}</span>
                  {' · '}Incorporación: {formatDateES(detailMember.member.join_date)}
                  {detailMember.member.withdrawal_date && ` · Retiro: ${formatDateES(detailMember.member.withdrawal_date)}`}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDetailMember(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                <div className="text-slate-500">Acciones acumuladas</div>
                <div className="text-base font-bold font-mono tabular-nums mt-0.5">
                  {detailMember.total_shares}
                </div>
                {detailMember.prior_year_shares > 0 && (
                  <div className="text-[10px] text-amber-800 font-mono">
                    Ant: {detailMember.prior_year_shares} + Ciclo: {detailMember.cycle_shares}
                  </div>
                )}
              </div>
              <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                <div className="text-slate-500">Capital acciones</div>
                <div className="text-base font-bold font-mono tabular-nums mt-0.5">
                  {formatPEN(detailMember.share_capital_cents)}
                </div>
              </div>
              <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                <div className="text-slate-500">Capital préstamo</div>
                <div className="text-base font-bold font-mono tabular-nums mt-0.5">
                  {formatPEN(detailMember.principal_balance_cents)}
                </div>
              </div>
              <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                <div className="text-slate-500">Interés / Multas pend.</div>
                <div className="text-base font-bold font-mono tabular-nums mt-0.5 text-amber-800">
                  {formatPEN(detailMember.pending_interest_cents + detailMember.pending_fines_cents)}
                </div>
              </div>
            </div>

            {(() => {
              const detailLiq = state.liquidations.find(
                (l) => l.member_id === detailMember.member.id && l.cycle_year === state.cycle.year
              );
              const detailCarryOverCents = detailLiq
                ? detailLiq.carry_over_principal_debt_cents + detailLiq.carry_over_interest_debt_cents
                : 0;
              const detailOpeningDebtCents =
                detailMember.opening_principal_debt_cents + detailMember.opening_interest_debt_cents;
              const detailCarryProj =
                detailLiq && detailCarryOverCents > 0
                  ? buildCarryOver12MonthProjection(
                      detailLiq.carry_over_principal_debt_cents,
                      detailLiq.carry_over_interest_debt_cents,
                      state.organization.monthly_interest_rate,
                      state.cycle.year + 1
                    )
                  : null;
              return (
                <>
                  {(detailLiq || detailOpeningDebtCents > 0) && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      {detailOpeningDebtCents > 0 && (
                        <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                          <div className="text-slate-500">
                            Arrastre ciclo {state.cycle.year - 1} (Saldo inicial)
                          </div>
                          <div className="text-sm font-bold font-mono tabular-nums mt-0.5 text-slate-900">
                            {formatPEN(detailOpeningDebtCents)}
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono">
                            Cap: {formatPEN(detailMember.opening_principal_debt_cents)} · Int:{' '}
                            {formatPEN(detailMember.opening_interest_debt_cents)}
                          </div>
                        </div>
                      )}
                      {detailLiq && (
                        <div
                          className={`p-3 rounded-lg border ${
                            detailCarryOverCents > 0
                              ? 'bg-amber-50 border-amber-200'
                              : 'bg-slate-50 border-slate-200'
                          }`}
                        >
                          <div className="text-slate-600 font-medium">
                            Deuda trasladada ({state.cycle.year + 1})
                          </div>
                          <div
                            className={`text-sm font-bold font-mono tabular-nums mt-0.5 ${
                              detailCarryOverCents > 0 ? 'text-amber-900' : 'text-slate-700'
                            }`}
                          >
                            {formatPEN(detailCarryOverCents)}
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono">
                            Cap: {formatPEN(detailLiq.carry_over_principal_debt_cents)} · Int:{' '}
                            {formatPEN(detailLiq.carry_over_interest_debt_cents)}
                          </div>
                          {detailCarryProj && (
                            <div className="text-[11px] text-amber-900 mt-1">
                              Proyección: 12 cuotas (Cuota 1: {formatPEN(detailCarryProj.firstQuotaCents)} · Total 12m:{' '}
                              {formatPEN(detailCarryProj.totalDueCents)})
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="text-xs space-y-1.5 text-slate-600">
                    <div><span className="font-semibold text-slate-800">Teléfono:</span> {detailMember.member.phone || '—'}</div>
                    <div><span className="font-semibold text-slate-800">Dirección:</span> {detailMember.member.address || '—'}</div>
                    <div><span className="font-semibold text-slate-800">Solicitud / Aprobación:</span> {formatDateES(detailMember.member.request_date)} / {formatDateES(detailMember.member.approval_date)} ({detailMember.member.approved_by})</div>
                    <div><span className="font-semibold text-slate-800">Capacidad crediticia orientativa (2x–3x):</span> {formatPEN(detailMember.indicative_min_loan_cents)} a {formatPEN(detailMember.indicative_max_loan_cents)}</div>
                    <div><span className="font-semibold text-slate-800">Acciones-mes ponderadas:</span> <span className="font-mono">{detailMember.shares_months_score}</span></div>
                    <div><span className="font-semibold text-slate-800">Observaciones:</span> {detailMember.member.observations || 'Sin observaciones'}</div>
                    <div className="text-[11px] text-slate-400 pt-1">
                      Registrado por {detailMember.member.created_by_name} · Dispositivo: {detailMember.member.device_label}
                    </div>
                  </div>
                </>
              );
            })()}

            <div className="pt-3 border-t border-slate-200 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => openEditModal(detailMember)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-emerald-900 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg"
              >
                <Pencil className="w-3.5 h-3.5" />
                Corregir datos del socio
              </button>
              <button
                type="button"
                onClick={() => setDetailMember(null)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
              >
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit / Correct Member Modal */}
      {editMember && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-6">
            <div className="flex items-center justify-between pb-4 border-b border-slate-200">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Corregir Datos del Socio — {editMember.member.code}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Actualice los datos personales, código o fechas de incorporación del socio.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditMember(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleEditSave} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Código de socio</label>
                  <input
                    type="text"
                    required
                    value={editForm.code}
                    onChange={(e) => setEditForm({ ...editForm, code: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">DNI / Documento</label>
                  <input
                    type="text"
                    required
                    value={editForm.dni}
                    onChange={(e) => setEditForm({ ...editForm, dni: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Nombres</label>
                  <input
                    type="text"
                    required
                    value={editForm.first_names}
                    onChange={(e) => setEditForm({ ...editForm, first_names: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Apellidos</label>
                  <input
                    type="text"
                    required
                    value={editForm.last_names}
                    onChange={(e) => setEditForm({ ...editForm, last_names: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Teléfono / WhatsApp</label>
                  <input
                    type="text"
                    value={editForm.phone}
                    onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Aprobado por</label>
                  <input
                    type="text"
                    required
                    value={editForm.approved_by}
                    onChange={(e) => setEditForm({ ...editForm, approved_by: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Dirección</label>
                <input
                  type="text"
                  value={editForm.address}
                  onChange={(e) => setEditForm({ ...editForm, address: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-3">
                <label className="flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={editUnifyDates}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setEditUnifyDates(checked);
                      if (checked) {
                        const unified = editForm.join_date || editForm.approval_date || editForm.request_date;
                        setEditForm({
                          ...editForm,
                          request_date: unified,
                          approval_date: unified,
                          join_date: unified,
                        });
                      }
                    }}
                    className="w-4 h-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                  />
                  Unificar fecha de solicitud, aprobación e incorporación en un solo ítem
                </label>

                {editUnifyDates ? (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Fecha unificada (Solicitud, Aprobación e Incorporación)
                    </label>
                    <input
                      type="date"
                      required
                      value={editForm.join_date}
                      onChange={(e) => {
                        const val = e.target.value;
                        setEditForm({
                          ...editForm,
                          request_date: val,
                          approval_date: val,
                          join_date: val,
                        });
                      }}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                    />
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Fecha solicitud</label>
                      <input
                        type="date"
                        required
                        value={editForm.request_date}
                        onChange={(e) => setEditForm({ ...editForm, request_date: e.target.value })}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Fecha aprobación</label>
                      <input
                        type="date"
                        required
                        value={editForm.approval_date}
                        onChange={(e) => setEditForm({ ...editForm, approval_date: e.target.value })}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Fecha incorporación</label>
                      <input
                        type="date"
                        required
                        value={editForm.join_date}
                        onChange={(e) => setEditForm({ ...editForm, join_date: e.target.value })}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                      />
                    </div>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Observaciones</label>
                <textarea
                  rows={2}
                  value={editForm.observations}
                  onChange={(e) => setEditForm({ ...editForm, observations: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              {error && (
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                  {error}
                </div>
              )}

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setEditMember(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 text-xs font-semibold text-white bg-emerald-800 hover:bg-emerald-900 rounded-lg"
                >
                  {submitting ? 'Guardando...' : 'Guardar cambios'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Early Withdrawal Modal (§16) */}
      {withdrawMember && withdrawPreview && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-6 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <h3 className="text-base font-bold text-slate-900">
                Retiro Anticipado de Socio — {withdrawMember.member.code}
              </h3>
              <button type="button" onClick={() => setWithdrawMember(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="text-xs text-slate-600 space-y-2 bg-slate-50 p-4 rounded-lg border border-slate-200">
              <div className="font-semibold text-slate-900 mb-1">
                Liquidación anticipada (sin utilidades anuales):
              </div>
              <div className="flex justify-between">
                <span>Capital aportado en acciones</span>
                <span className="font-mono font-semibold">{formatPEN(withdrawPreview.shareCapital)}</span>
              </div>
              <div className="flex justify-between text-rose-700">
                <span>(-) Intereses pendientes descontados</span>
                <span className="font-mono">-{formatPEN(withdrawPreview.intDed)}</span>
              </div>
              <div className="flex justify-between text-rose-700">
                <span>(-) Capital de préstamo descontado</span>
                <span className="font-mono">-{formatPEN(withdrawPreview.prinDed)}</span>
              </div>
              <div className="flex justify-between pt-2 border-t border-slate-200 font-bold text-slate-900">
                <span>Saldo neto a devolver al socio</span>
                <span className="font-mono text-emerald-800">{formatPEN(withdrawPreview.netReturn)}</span>
              </div>
              {withdrawPreview.frozenDebt > 0 && (
                <div className="pt-2 text-rose-800 font-medium">
                  Deuda restante tras aplicar todo el capital: {formatPEN(withdrawPreview.frozenDebt)}.
                  Se congela desde la fecha de retiro (0% interés mensual) sin condonarse.
                </div>
              )}
            </div>

            <form onSubmit={handleWithdraw} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Fecha efectiva de retiro</label>
                  <input
                    type="date"
                    required
                    value={withdrawForm.withdrawal_date}
                    onChange={(e) => setWithdrawForm({ ...withdrawForm, withdrawal_date: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Medio de devolución</label>
                  <select
                    value={withdrawForm.payment_method}
                    onChange={(e) => setWithdrawForm({ ...withdrawForm, payment_method: e.target.value as PaymentMethod })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="efectivo">Efectivo</option>
                    <option value="transferencia">Transferencia</option>
                    <option value="digital">Digital</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Motivo / Acuerdo</label>
                <input
                  type="text"
                  required
                  value={withdrawForm.notes}
                  onChange={(e) => setWithdrawForm({ ...withdrawForm, notes: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              {error && (
                <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                  {error}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setWithdrawMember(null)}
                  className="px-4 py-2 text-xs font-medium border border-slate-300 rounded-lg"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 rounded-lg"
                >
                  {submitting ? 'Procesando...' : 'Confirmar retiro anticipado'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Member Confirmation Modal */}
      {deleteMember && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <h3 className="text-base font-bold text-slate-900">
                Eliminar Socio — {deleteMember.member.code}
              </h3>
              <button
                type="button"
                onClick={() => setDeleteMember(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="text-xs text-slate-600 space-y-2">
              <p>
                ¿Está seguro de eliminar permanentemente al socio{' '}
                <strong className="text-slate-900">
                  {deleteMember.member.last_names}, {deleteMember.member.first_names}
                </strong>{' '}
                (DNI {deleteMember.member.dni})?
              </p>
              <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-900">
                Esta acción eliminará al socio junto con sus compras de acciones ({deleteMember.total_shares} acc.),
                préstamos, pagos, asistencias y liquidaciones registradas, recalculando automáticamente la caja y los indicadores.
              </div>
            </div>

            {error && (
              <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                {error}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteMember(null)}
                className="px-4 py-2 text-xs font-medium border border-slate-300 rounded-lg"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={async () => {
                  setError(null);
                  setSubmitting(true);
                  try {
                    await onAction(`/api/members/${deleteMember.member.id}`, 'DELETE', {});
                    setDeleteMember(null);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Error al eliminar socio.');
                  } finally {
                    setSubmitting(false);
                  }
                }}
                className="px-4 py-2 text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 rounded-lg"
              >
                {submitting ? 'Eliminando...' : 'Sí, eliminar socio'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Import Members from Excel Modal */}
      {showImport && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-4xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-4">
            <div className="flex items-start justify-between pb-4 border-b border-slate-200 gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <FileSpreadsheet className="w-5 h-5 text-emerald-700" />
                  Importar Lista de Socios desde Excel
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Cargue un archivo <strong>.xlsx, .xls o .csv</strong> con los datos de los socios. Campos mínimos obligatorios: <strong>Nombres, Apellidos y DNI</strong>.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowImport(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl bg-slate-50 border border-slate-200">
              <div className="space-y-1">
                <div className="text-xs font-semibold text-slate-800">
                  1. Seleccione su archivo Excel o descargue la plantilla modelo
                </div>
                <div className="text-[11px] text-slate-500">
                  Los socios con DNI o código ya registrado se omitirán automáticamente para evitar duplicados. Si «Acciones Iniciales» está vacío o en 0 no se generará cobro de ingreso.
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => downloadMembersImportTemplate(state.cycle.year)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg"
                >
                  <Download className="w-3.5 h-3.5 text-emerald-700" />
                  Descargar plantilla
                </button>
                <label className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-emerald-800 hover:bg-emerald-900 text-white rounded-lg cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  {importParsing ? 'Leyendo...' : 'Elegir archivo Excel'}
                  <input
                    ref={importInputRef}
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      setImportError(null);
                      setImportParsing(true);
                      setImportFileName(file.name);
                      try {
                        const rows = await parseMembersExcelFile(file, state.members);
                        setImportRows(rows);
                      } catch (err) {
                        setImportRows([]);
                        setImportError(
                          err instanceof Error ? err.message : 'No se pudo leer el archivo Excel.'
                        );
                      } finally {
                        setImportParsing(false);
                        if (importInputRef.current) {
                          importInputRef.current.value = '';
                        }
                      }
                    }}
                  />
                </label>
              </div>
            </div>

            {importError && (
              <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                {importError}
              </div>
            )}

            {importRows.length > 0 && (() => {
              const readyRows = importRows.filter((r) => r.importStatus === 'ready');
              const dupRows = importRows.filter((r) => r.importStatus === 'duplicate');
              const errRows = importRows.filter((r) => r.importStatus === 'error');
              return (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="text-slate-700">
                      Archivo: <strong className="font-mono">{importFileName}</strong> ({importRows.length} filas detectadas)
                    </div>
                    <div className="flex flex-wrap items-center gap-2 font-semibold">
                      <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800">
                        {readyRows.length} listos para importar
                      </span>
                      {dupRows.length > 0 && (
                        <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800">
                          {dupRows.length} duplicados (se omitirán)
                        </span>
                      )}
                      {errRows.length > 0 && (
                        <span className="px-2 py-0.5 rounded bg-rose-100 text-rose-800">
                          {errRows.length} con error (se omitirán)
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="border border-slate-200 rounded-lg overflow-hidden">
                    <div className="max-h-72 overflow-y-auto overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
                          <tr>
                            <th className="py-2 px-3 text-left font-semibold">Fila</th>
                            <th className="py-2 px-3 text-left font-semibold">Código</th>
                            <th className="py-2 px-3 text-left font-semibold">Apellidos y Nombres</th>
                            <th className="py-2 px-3 text-left font-semibold">DNI</th>
                            <th className="py-2 px-3 text-left font-semibold">Teléfono</th>
                            <th className="py-2 px-3 text-left font-semibold">Incorporación</th>
                            <th className="py-2 px-3 text-right font-semibold">Acc. Inic.</th>
                            <th className="py-2 px-3 text-left font-semibold">Validación</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {importRows.map((row) => (
                            <tr
                              key={row.rowNumber}
                              className={
                                row.importStatus === 'error'
                                  ? 'bg-rose-50/40'
                                  : row.importStatus === 'duplicate'
                                    ? 'bg-amber-50/40'
                                    : ''
                              }
                            >
                              <td className="py-2 px-3 font-mono text-slate-500">#{row.rowNumber}</td>
                              <td className="py-2 px-3 font-mono text-slate-700">
                                {row.code || <span className="text-slate-400">Auto</span>}
                              </td>
                              <td className="py-2 px-3 font-medium text-slate-900">
                                {row.last_names || '—'}, {row.first_names || '—'}
                              </td>
                              <td className="py-2 px-3 font-mono text-slate-700">{row.dni || '—'}</td>
                              <td className="py-2 px-3 font-mono text-slate-600">{row.phone || '—'}</td>
                              <td className="py-2 px-3 text-slate-600 whitespace-nowrap">
                                {formatDateES(row.join_date)}
                              </td>
                              <td className="py-2 px-3 text-right font-mono">{row.initial_shares}</td>
                              <td className="py-2 px-3">
                                {row.importStatus === 'ready' ? (
                                  <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-emerald-100 text-emerald-800 rounded">
                                    Listo
                                  </span>
                                ) : row.importStatus === 'duplicate' ? (
                                  <span className="text-[11px] font-medium text-amber-800">
                                    {row.issueReason}
                                  </span>
                                ) : (
                                  <span className="text-[11px] font-medium text-rose-700">
                                    {row.issueReason}
                                  </span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div className="flex justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setShowImport(false)}
                      className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      disabled={submitting || readyRows.length === 0}
                      onClick={async () => {
                        setImportError(null);
                        setSubmitting(true);
                        try {
                          await onAction(
                            '/api/members/import',
                            'POST',
                            {
                              members: readyRows.map((r) => ({
                                code: r.code,
                                first_names: r.first_names,
                                last_names: r.last_names,
                                dni: r.dni,
                                phone: r.phone,
                                address: r.address,
                                request_date: r.request_date,
                                approval_date: r.approval_date,
                                approved_by: r.approved_by,
                                join_date: r.join_date,
                                initial_shares: r.initial_shares,
                                payment_method: r.payment_method,
                                observations: r.observations,
                              })),
                              skip_duplicates: true,
                            },
                            `Importación Excel de ${readyRows.length} socios`
                          );
                          setShowImport(false);
                          setImportRows([]);
                          setImportFileName('');
                          setNotice(
                            `Se importaron ${readyRows.length} socio(s) correctamente${
                              dupRows.length + errRows.length > 0
                                ? ` (${dupRows.length + errRows.length} fila(s) omitida(s))`
                                : ''
                            }.`
                          );
                        } catch (err) {
                          setImportError(
                            err instanceof Error ? err.message : 'Error al importar socios.'
                          );
                        } finally {
                          setSubmitting(false);
                        }
                      }}
                      className="px-4 py-2 text-xs font-semibold text-white bg-emerald-800 hover:bg-emerald-900 disabled:opacity-50 rounded-lg"
                    >
                      {submitting
                        ? 'Importando...'
                        : `Importar ${readyRows.length} ${readyRows.length === 1 ? 'socio' : 'socios'}`}
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
};
