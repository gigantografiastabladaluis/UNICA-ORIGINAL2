import React, { useMemo, useState } from 'react';
import {
  Copy,
  FileSpreadsheet,
  FileText,
  MessageCircle,
  Search,
  Share2,
  ShieldCheck,
  Table2,
} from 'lucide-react';
import type { FullAppState } from '../types';
import { formatDateES, formatPEN, memberStatusLabel, MONTH_NAMES_ES } from '../lib/format';
import {
  buildMemberReportData,
  buildMonthlyConsolidatedReport,
  buildWhatsAppMessage,
  exportMemberExcel,
  exportMonthlyConsolidatedExcel,
  generateMemberPDF,
  generateMonthlyConsolidatedPDF,
  type ReportMode,
} from '../lib/reports';

interface ReportesViewProps {
  state: FullAppState;
}

type ReportTab = 'tabla' | ReportMode;

export const ReportesView: React.FC<ReportesViewProps> = ({ state }) => {
  const [selectedMemberId, setSelectedMemberId] = useState<number>(
    state.member_summaries[0]?.member.id || 0
  );
  const [selectedMonth, setSelectedMonth] = useState<number>(
    Math.min(12, Math.max(1, state.meetings[state.meetings.length - 1]?.month || 1))
  );
  const [activeTab, setActiveTab] = useState<ReportTab>('tabla');
  const [tableSearch, setTableSearch] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [busyPdf, setBusyPdf] = useState(false);

  const summary = useMemo(
    () =>
      state.member_summaries.find((ms) => ms.member.id === selectedMemberId) ||
      state.member_summaries[0],
    [state.member_summaries, selectedMemberId]
  );

  const individualMode: ReportMode = activeTab === 'mensual' ? 'mensual' : 'acumulado';

  const reportData = useMemo(() => {
    if (!summary) return null;
    return buildMemberReportData({ state, summary, selectedMonth, mode: individualMode });
  }, [state, summary, selectedMonth, individualMode]);

  const consolidated = useMemo(
    () => buildMonthlyConsolidatedReport(state, selectedMonth),
    [state, selectedMonth]
  );

  const filteredRows = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    if (!q) return consolidated.rows;
    return consolidated.rows.filter(
      (r) => r.code.toLowerCase().includes(q) || r.fullName.toLowerCase().includes(q)
    );
  }, [consolidated.rows, tableSearch]);

  const filteredDietas = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    if (!q) return consolidated.dietas;
    return consolidated.dietas.filter(
      (d) =>
        'dieta'.includes(q) ||
        d.roleName.toLowerCase().includes(q) ||
        d.beneficiaryName.toLowerCase().includes(q)
    );
  }, [consolidated.dietas, tableSearch]);

  if (state.member_summaries.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
        No hay socios registrados para emitir reportes.
      </div>
    );
  }

  const payload = summary
    ? { state, summary, selectedMonth, mode: individualMode }
    : null;
  const waText = payload ? buildWhatsAppMessage(payload) : '';
  const phoneDigits = (summary?.member.phone || '').replace(/\D/g, '');
  const waPhone = phoneDigits.length === 9 ? `51${phoneDigits}` : phoneDigits;
  const waHref = `https://wa.me/${waPhone}?text=${encodeURIComponent(waText)}`;

  const handleNativeShare = async () => {
    if (!payload || !summary || !reportData) return;
    try {
      const pdfBlob = await generateMemberPDF(payload, true);
      if (pdfBlob && navigator.share) {
        const fileName = `UNICA_${summary.member.code}_${individualMode}_${MONTH_NAMES_ES[selectedMonth - 1]}.pdf`;
        const file = new File([pdfBlob], fileName, { type: 'application/pdf' });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({
            title: `${state.organization.name} — ${summary.member.code}`,
            text: `Estado de cuenta individual (${reportData.periodTitle})`,
            files: [file],
          });
          return;
        }
        await navigator.share({
          title: `${state.organization.name} — ${summary.member.code}`,
          text: waText,
        });
        return;
      }
      await navigator.clipboard.writeText(waText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      await navigator.clipboard?.writeText(waText).catch(() => {});
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Mode Switcher */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Módulo de Reportes — Ciclo Vigente {state.cycle.year}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {activeTab === 'tabla'
                ? 'Cuadro mensual consolidado con saldos, intereses generados, acciones, pagos totales, préstamos y dietas por socio y directivo.'
                : 'Privacidad garantizada: el reporte individual incluye únicamente los datos del socio seleccionado, sin datos de otros socios.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setActiveTab('tabla')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                activeTab === 'tabla' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              <Table2 className="w-3.5 h-3.5" />
              Cuadro Mensual (Tabla)
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('mensual')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                activeTab === 'mensual' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              Individual Mensual
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('acumulado')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                activeTab === 'acumulado' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              Estado de Cuenta Acumulado
            </button>
          </div>
        </div>

        {activeTab === 'tabla' ? (
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
            <div className="md:col-span-5">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Filtrar socio
              </label>
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={tableSearch}
                  onChange={(e) => setTableSearch(e.target.value)}
                  placeholder="Buscar por código (S01) o nombre..."
                  className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-emerald-700"
                />
              </div>
            </div>

            <div className="md:col-span-3">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Mes del reporte
              </label>
              <select
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                {MONTH_NAMES_ES.map((m, idx) => (
                  <option key={m} value={idx + 1}>
                    {m} {state.cycle.year}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busyPdf}
                onClick={async () => {
                  setBusyPdf(true);
                  await generateMonthlyConsolidatedPDF(state, selectedMonth);
                  setBusyPdf(false);
                }}
                className="flex items-center gap-1.5 px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg whitespace-nowrap"
              >
                <FileText className="w-3.5 h-3.5" />
                {busyPdf ? 'Generando...' : 'Exportar PDF'}
              </button>

              <button
                type="button"
                onClick={() => exportMonthlyConsolidatedExcel(state, selectedMonth)}
                className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-800 hover:bg-emerald-900 text-white text-xs font-semibold rounded-lg whitespace-nowrap"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                Exportar Excel
              </button>
            </div>
          </div>
        ) : (
          summary &&
          payload && (
            <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
              <div className="md:col-span-5">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Socio destinatario
                </label>
                <select
                  value={summary.member.id}
                  onChange={(e) => setSelectedMemberId(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  {state.member_summaries.map((ms) => (
                    <option key={ms.member.id} value={ms.member.id}>
                      {ms.member.code} — {ms.member.last_names}, {ms.member.first_names} (
                      {memberStatusLabel(ms.member.status)})
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-3">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {individualMode === 'mensual' ? 'Mes del reporte' : 'Acumulado hasta mes'}
                </label>
                <select
                  value={selectedMonth}
                  onChange={(e) => setSelectedMonth(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  {MONTH_NAMES_ES.map((m, idx) => (
                    <option key={m} value={idx + 1}>
                      {m} {state.cycle.year}
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-4 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busyPdf}
                  onClick={async () => {
                    setBusyPdf(true);
                    await generateMemberPDF(payload, false);
                    setBusyPdf(false);
                  }}
                  className="flex items-center gap-1.5 px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg whitespace-nowrap"
                >
                  <FileText className="w-3.5 h-3.5" />
                  {busyPdf ? 'Generando...' : 'PDF'}
                </button>

                <button
                  type="button"
                  onClick={() => exportMemberExcel(payload)}
                  className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-800 hover:bg-emerald-900 text-white text-xs font-semibold rounded-lg whitespace-nowrap"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  Excel
                </button>

                <a
                  href={waHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-lg whitespace-nowrap"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  WhatsApp
                </a>

                <button
                  type="button"
                  onClick={handleNativeShare}
                  className="flex items-center gap-1.5 px-3 py-2 border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-medium rounded-lg whitespace-nowrap"
                  title="Compartir mediante sistema del dispositivo"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  Compartir
                </button>

                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard?.writeText(waText);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 2000);
                  }}
                  className="flex items-center gap-1 px-2.5 py-2 border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-medium rounded-lg whitespace-nowrap"
                >
                  <Copy className="w-3.5 h-3.5" />
                  {copied ? 'Copiado' : 'Copiar'}
                </button>
              </div>
            </div>
          )
        )}
      </div>

      {/* Consolidated Monthly Table View */}
      {activeTab === 'tabla' ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h4 className="text-sm font-bold text-slate-900">
                Reporte Consolidado — {MONTH_NAMES_ES[selectedMonth - 1]} {state.cycle.year}
              </h4>
              <p className="text-xs text-slate-500 mt-0.5">
                {filteredRows.length} socio{filteredRows.length === 1 ? '' : 's'} mostrado
                {filteredRows.length === 1 ? '' : 's'} · Interés mensual:{' '}
                {(state.organization.monthly_interest_rate * 100).toFixed(1)}% · Valor acción:{' '}
                {formatPEN(state.organization.share_value_cents)}
              </p>
            </div>
            <div className="text-xs text-slate-500">
              Emisión: {formatDateES(new Date().toISOString())}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-700">
                <tr>
                  <th className="py-3 px-4 text-left font-semibold whitespace-nowrap">
                    Socio
                  </th>
                  <th className="py-3 px-4 text-right font-semibold whitespace-nowrap">
                    Saldo
                  </th>
                  <th className="py-3 px-4 text-right font-semibold whitespace-nowrap">
                    Capital pagado
                  </th>
                  <th className="py-3 px-4 text-right font-semibold whitespace-nowrap">
                    Intereses
                  </th>
                  <th className="py-3 px-4 text-right font-semibold whitespace-nowrap">
                    Acciones
                  </th>
                  <th className="py-3 px-4 text-right font-semibold whitespace-nowrap">
                    Total pago
                  </th>
                  <th className="py-3 px-4 text-right font-semibold whitespace-nowrap">
                    Préstamos/Dietas
                  </th>
                  <th className="py-3 px-4 text-right font-semibold whitespace-nowrap">
                    Nuevo Saldo
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRows.length === 0 && filteredDietas.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-slate-500">
                      No se encontraron socios con el filtro ingresado.
                    </td>
                  </tr>
                ) : (
                  filteredRows.map((row) => (
                    <tr key={row.memberId} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <div className="font-semibold text-slate-900">
                          <span className="font-mono text-emerald-900">{row.code}</span> —{' '}
                          {row.fullName}
                        </div>
                        {row.status !== 'activo' && (
                          <div className="text-[11px] text-rose-700">
                            {memberStatusLabel(row.status)}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">
                        {formatPEN(row.accumulatedBalanceCents)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                        <span
                          className={
                            row.loanPaidPrincipalCents > 0
                              ? 'font-semibold text-slate-800'
                              : 'text-slate-400'
                          }
                        >
                          {formatPEN(row.loanPaidPrincipalCents)}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                        <span
                          className={
                            row.interestToPayCents > 0
                              ? 'font-semibold text-amber-800'
                              : 'text-slate-400'
                          }
                        >
                          {formatPEN(row.interestToPayCents)}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                        <span
                          className={
                            row.sharesCents > 0
                              ? 'font-semibold text-emerald-800'
                              : 'text-slate-400'
                          }
                        >
                          {formatPEN(row.sharesCents)}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                        <span
                          className={
                            row.totalPaymentCents > 0
                              ? 'font-bold text-slate-900'
                              : 'text-slate-400'
                          }
                        >
                          {formatPEN(row.totalPaymentCents)}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                        <span
                          className={
                            row.loansDisbursedCents > 0
                              ? 'font-semibold text-sky-800'
                              : 'text-slate-400'
                          }
                        >
                          {formatPEN(row.loansDisbursedCents)}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                        <div
                          className={
                            row.newBalanceAfterPaymentsCents > 0
                              ? 'font-bold text-slate-900'
                              : 'text-slate-500'
                          }
                        >
                          {formatPEN(row.newBalanceAfterPaymentsCents)}
                        </div>
                        {row.remainingInterestAfterMonthCents > 0 && (
                          <div className="text-[10px] text-amber-700">
                            + Int. pend. {formatPEN(row.remainingInterestAfterMonthCents)}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))
                )}
                {filteredDietas.map((d) => (
                  <tr key={`dieta-${d.id}`} className="bg-slate-50/60 hover:bg-slate-100/70">
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      <div className="font-semibold text-slate-800">
                        Dieta {d.roleName}{' '}
                        <span className="font-normal text-slate-600">— {d.beneficiaryName}</span>
                      </div>
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                      —
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                      —
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                      —
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                      —
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                      —
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                      <span className="font-semibold text-sky-800">
                        {formatPEN(d.amountCents)}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                      —
                    </td>
                  </tr>
                ))}
              </tbody>
              {(filteredRows.length > 0 || filteredDietas.length > 0) && (
                <tfoot className="bg-slate-100 border-t-2 border-slate-300 text-slate-900 font-bold">
                  <tr>
                    <td className="py-3 px-4 text-left whitespace-nowrap">
                      TOTALES ({MONTH_NAMES_ES[selectedMonth - 1].toUpperCase()})
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                      {formatPEN(
                        filteredRows.reduce((s, r) => s + r.accumulatedBalanceCents, 0)
                      )}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                      {formatPEN(
                        filteredRows.reduce((s, r) => s + r.loanPaidPrincipalCents, 0)
                      )}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-amber-900 whitespace-nowrap">
                      {formatPEN(filteredRows.reduce((s, r) => s + r.interestToPayCents, 0))}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-900 whitespace-nowrap">
                      {formatPEN(filteredRows.reduce((s, r) => s + r.sharesCents, 0))}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                      {formatPEN(filteredRows.reduce((s, r) => s + r.totalPaymentCents, 0))}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-sky-900 whitespace-nowrap">
                      {formatPEN(
                        filteredRows.reduce((s, r) => s + r.loansDisbursedCents, 0) +
                          filteredDietas.reduce((s, d) => s + d.amountCents, 0)
                      )}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                      {formatPEN(
                        filteredRows.reduce((s, r) => s + r.newBalanceAfterPaymentsCents, 0)
                      )}
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      ) : (
        /* Live Individual Report Preview Sheet */
        summary &&
        reportData && (
          <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 max-w-4xl mx-auto shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b border-slate-200">
              <div className="flex items-center gap-4">
                <img
                  src={state.organization.logo_url}
                  alt="Logo UNICA"
                  referrerPolicy="no-referrer"
                  className="w-14 h-14 rounded-lg object-cover border border-slate-200"
                  onError={(e) => {
                    (e.currentTarget as HTMLImageElement).style.display = 'none';
                  }}
                />
                <div>
                  <h4 className="text-lg font-bold text-emerald-900">{state.organization.name}</h4>
                  <div className="text-xs text-slate-500">
                    {state.organization.location} · {state.organization.ruc_or_code}
                  </div>
                  <div className="text-xs font-semibold text-slate-800 mt-1">
                    {reportData.periodTitle}
                  </div>
                </div>
              </div>

              <div className="text-right text-xs text-slate-500">
                <div className="inline-flex items-center gap-1 text-emerald-800 font-medium">
                  <ShieldCheck className="w-3.5 h-3.5" /> Reporte Individual Privado
                </div>
                <div className="mt-1">Emisión: {formatDateES(new Date().toISOString())}</div>
              </div>
            </div>

            {/* Member Header */}
            <div className="py-4 border-b border-slate-100 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div>
                <span className="text-slate-500">Socio:</span>{' '}
                <strong className="text-slate-900">
                  {summary.member.code} — {summary.member.last_names}, {summary.member.first_names}
                </strong>
              </div>
              <div>
                <span className="text-slate-500">DNI / Teléfono:</span>{' '}
                <span className="font-mono text-slate-800">
                  {summary.member.dni} · {summary.member.phone || '—'}
                </span>
              </div>
              <div>
                <span className="text-slate-500">Estado:</span>{' '}
                <span className="font-semibold text-slate-800">
                  {memberStatusLabel(summary.member.status)}
                </span>
              </div>
            </div>

            {/* Summary Metrics */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 py-5 border-b border-slate-100 text-xs">
              <div>
                <div className="text-slate-500">Acciones en período</div>
                <div className="text-base font-bold font-mono tabular-nums mt-0.5">
                  {reportData.periodSharesQty} ({formatPEN(reportData.periodSharesCents)})
                </div>
              </div>
              <div>
                <div className="text-slate-500">Capital acumulado ciclo</div>
                <div className="text-base font-bold font-mono tabular-nums text-emerald-800 mt-0.5">
                  {formatPEN(summary.share_capital_cents)}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Préstamos / Amortizado</div>
                <div className="text-base font-bold font-mono tabular-nums mt-0.5">
                  {formatPEN(reportData.periodDisbursedCents)} /{' '}
                  {formatPEN(reportData.periodAmortizedCents)}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Deuda total actual</div>
                <div className="text-base font-bold font-mono tabular-nums text-amber-800 mt-0.5">
                  {formatPEN(summary.total_debt_cents + summary.pending_fines_cents)}
                </div>
              </div>
            </div>

            {/* Detailed Breakdown */}
            <div className="py-5 space-y-2 text-xs">
              <div className="flex justify-between py-1">
                <span className="text-slate-600">Total acciones acumuladas del socio</span>
                <span className="font-mono tabular-nums font-semibold">
                  {summary.total_shares} acciones
                  {summary.prior_year_shares > 0
                    ? ` (Año Ant.: ${summary.prior_year_shares} + Ciclo: ${summary.cycle_shares})`
                    : ''}
                </span>
              </div>
              <div className="flex justify-between py-1">
                <span className="text-slate-600">
                  Intereses generados en el período (3% mensual)
                </span>
                <span className="font-mono tabular-nums">
                  {formatPEN(reportData.periodInterestGeneratedCents)}
                </span>
              </div>
              <div className="flex justify-between py-1">
                <span className="text-slate-600">Intereses pagados en el período</span>
                <span className="font-mono tabular-nums text-emerald-700">
                  {formatPEN(reportData.periodInterestPaidCents)}
                </span>
              </div>
              <div className="flex justify-between py-1">
                <span className="text-slate-600">Capital de préstamo pendiente actual</span>
                <span className="font-mono tabular-nums">
                  {formatPEN(summary.principal_balance_cents)}
                </span>
              </div>
              <div className="flex justify-between py-1">
                <span className="text-slate-600">Intereses pendientes actuales</span>
                <span className="font-mono tabular-nums text-amber-800">
                  {formatPEN(summary.pending_interest_cents)}
                </span>
              </div>
              <div className="flex justify-between py-1">
                <span className="text-slate-600">Multas generadas / pendientes</span>
                <span className="font-mono tabular-nums">
                  {formatPEN(reportData.periodFinesCents)} /{' '}
                  {formatPEN(summary.pending_fines_cents)} pend.
                </span>
              </div>
              {reportData.openingDebtCents > 0 && (
                <div className="flex justify-between py-1 border-t border-slate-100 pt-2">
                  <span className="text-slate-600">
                    Deuda trasladada del ciclo {state.cycle.year - 1} (Saldo inicial)
                  </span>
                  <span className="font-mono tabular-nums text-slate-800">
                    {formatPEN(reportData.openingDebtCents)} (Cap.{' '}
                    {formatPEN(summary.opening_principal_debt_cents)} · Int.{' '}
                    {formatPEN(summary.opening_interest_debt_cents)})
                  </span>
                </div>
              )}
              {reportData.memberLiquidation && (
                <div className="space-y-2 border-t border-slate-200 mt-1 pt-2">
                  <div className="flex justify-between py-1.5 bg-amber-50/60 px-2.5 rounded-lg">
                    <span className="font-semibold text-slate-800">
                      Deuda trasladada para el ciclo {state.cycle.year + 1}
                    </span>
                    <span
                      className={`font-mono tabular-nums font-semibold ${
                        reportData.carryOverDebtCents > 0 ? 'text-amber-800' : 'text-slate-700'
                      }`}
                    >
                      {formatPEN(reportData.carryOverDebtCents)}
                      {reportData.carryOverDebtCents > 0
                        ? ` (Cap. ${formatPEN(reportData.carryOverPrincipalCents)} · Int. ${formatPEN(reportData.carryOverInterestCents)})`
                        : ''}
                    </span>
                  </div>
                  {reportData.carryOverSchedule &&
                    reportData.carryOverSchedule.installments.length > 0 && (
                      <div className="border border-amber-200 rounded-lg overflow-hidden">
                        <div className="px-3 py-2 bg-amber-50 border-b border-amber-200 flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold text-amber-950">
                          <span>
                            Proyección a 12 cuotas ({reportData.carryOverSchedule.targetCycleYear}) — Enero a Diciembre
                          </span>
                          <span className="font-mono">
                            Total 12 cuotas: {formatPEN(reportData.carryOverSchedule.totalDueCents)}
                          </span>
                        </div>
                        <div className="overflow-x-auto">
                          <table className="w-full text-[11px]">
                            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                              <tr>
                                <th className="py-1.5 px-2.5 text-left font-semibold">Cuota</th>
                                <th className="py-1.5 px-2.5 text-left font-semibold">Mes</th>
                                <th className="py-1.5 px-2.5 text-right font-semibold">Capital</th>
                                <th className="py-1.5 px-2.5 text-right font-semibold">Interés</th>
                                <th className="py-1.5 px-2.5 text-right font-semibold">Total Cuota</th>
                                <th className="py-1.5 px-2.5 text-right font-semibold">Saldo Tras Cuota</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {reportData.carryOverSchedule.installments.map((q) => (
                                <tr key={q.installment_number}>
                                  <td className="py-1 px-2.5 font-mono">#{q.installment_number}/12</td>
                                  <td className="py-1 px-2.5">
                                    {q.month_label} {reportData.carryOverSchedule!.targetCycleYear}
                                  </td>
                                  <td className="py-1 px-2.5 text-right font-mono tabular-nums">
                                    {formatPEN(q.principal_cents)}
                                  </td>
                                  <td className="py-1 px-2.5 text-right font-mono tabular-nums">
                                    {formatPEN(q.interest_cents + q.prior_interest_cents)}
                                  </td>
                                  <td className="py-1 px-2.5 text-right font-mono tabular-nums font-semibold">
                                    {formatPEN(q.total_due_cents)}
                                  </td>
                                  <td className="py-1 px-2.5 text-right font-mono tabular-nums text-slate-600">
                                    {formatPEN(q.remaining_principal_after_cents)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                </div>
              )}
            </div>
          </div>
        )
      )}
    </div>
  );
};
