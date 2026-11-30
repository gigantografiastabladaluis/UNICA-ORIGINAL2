import React, { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { doc, onSnapshot } from 'firebase/firestore';
import {
  Award,
  BarChart3,
  BookOpen,
  CalendarCheck,
  Coins,
  CreditCard,
  FileSpreadsheet,
  Landmark,
  LogOut,
  Menu,
  Receipt,
  RefreshCw,
  Settings,
  ShieldCheck,
  Users,
  Wallet,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type { AuthSession, FullAppState, MemberPortalSnapshot, OfflineQueuedOp } from './types';
import { auth, db } from './lib/firebase';
import { fetchMemberPortalById } from './lib/memberPortal';
import {
  apiFetch,
  clearSyncedOfflineOps,
  enqueueOfflineOp,
  getDefaultDeviceLabel,
  getOfflineQueue,
  getOrCreateDeviceId,
  getSavedSession,
  isOfflineModeActive,
  saveSession,
  setManualOfflineMode,
} from './lib/offlineQueue';
import { roleLabel } from './lib/format';
import { LoginScreen } from './components/LoginScreen';
import { MemberPortalView } from './components/MemberPortalView';
import { DashboardView } from './components/DashboardView';
import { SociosView } from './components/SociosView';
import { AccionesPagosView } from './components/AccionesPagosView';
import { AccionesView } from './components/AccionesView';
import { PrestamosView } from './components/PrestamosView';
import { CajaMensualView } from './components/CajaMensualView';
import { AsistenciaView } from './components/AsistenciaView';
import { GastosDietasView } from './components/GastosDietasView';
import { CierreAnualView } from './components/CierreAnualView';
import { ReportesView } from './components/ReportesView';
import { AuditoriaConfigView } from './components/AuditoriaConfigView';

type TabId =
  | 'dashboard'
  | 'socios'
  | 'acciones_pagos'
  | 'acciones'
  | 'prestamos'
  | 'caja'
  | 'asistencia'
  | 'gastos'
  | 'cierre'
  | 'reportes'
  | 'auditoria';

const NAV_ITEMS: { id: TabId; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'dashboard', label: 'Panel Principal', icon: BarChart3 },
  { id: 'socios', label: 'Socios', icon: Users },
  { id: 'acciones_pagos', label: 'Acciones y Pagos', icon: CreditCard },
  { id: 'acciones', label: 'Acciones', icon: Coins },
  { id: 'prestamos', label: 'Préstamos', icon: Landmark },
  { id: 'caja', label: 'Caja Mensual', icon: Wallet },
  { id: 'asistencia', label: 'Asistencia y Multas', icon: CalendarCheck },
  { id: 'gastos', label: 'Gastos y Dietas', icon: Receipt },
  { id: 'cierre', label: 'Cierre Anual', icon: Award },
  { id: 'reportes', label: 'Reportes', icon: FileSpreadsheet },
  { id: 'auditoria', label: 'Auditoría y Config', icon: Settings },
];

function formatAppError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : fallback;
  try {
    const parsed = JSON.parse(raw) as { error?: string; path?: string };
    if (parsed?.error) {
      return `Error de base de datos${parsed.path ? ` (${parsed.path})` : ''}: ${parsed.error}`;
    }
  } catch {
    // Plain text message
  }
  return raw || fallback;
}

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [session, setSession] = useState<AuthSession | null>(() => getSavedSession());
  const [appState, setAppState] = useState<FullAppState | null>(null);
  const [selectedCycleYear, setSelectedCycleYear] = useState<number | undefined>(undefined);
  const [activeTab, setActiveTab] = useState<TabId>('dashboard');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [offlineActive, setOfflineActive] = useState<boolean>(() => isOfflineModeActive());
  const [offlineQueue, setOfflineQueue] = useState<OfflineQueuedOp[]>(() => getOfflineQueue());
  const [syncing, setSyncing] = useState(false);
  const [logoError, setLogoError] = useState(false);
  const [payTargetMemberId, setPayTargetMemberId] = useState<number | null>(null);
  const [memberPortal, setMemberPortal] = useState<MemberPortalSnapshot | null>(null);
  const [memberPortalId, setMemberPortalId] = useState<string | null>(null);
  const [memberRefreshing, setMemberRefreshing] = useState(false);
  const [memberRefreshError, setMemberRefreshError] = useState<string | null>(null);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      if (!user) {
        saveSession(null);
        setSession(null);
        setAppState(null);
      } else {
        const saved = getSavedSession();
        if (saved && !saved.token.startsWith(`fb-${user.uid}-`)) {
          saveSession(null);
          setSession(null);
        }
      }
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  const sessionToken = session?.token;

  const fetchState = useCallback(async (cycleYear?: number) => {
    setLoading(true);
    setLoadError(null);
    try {
      const qs = cycleYear ? `?cycleYear=${cycleYear}` : '';
      const data = await apiFetch<FullAppState>(`/api/state${qs}`);
      setAppState(data);
      setSession((prev) => {
        if (!prev) return prev;
        const freshUser = data.board_users.find((u) => u.id === prev.user.id);
        if (
          freshUser &&
          (freshUser.full_name !== prev.user.full_name || freshUser.phone !== prev.user.phone)
        ) {
          const updated: AuthSession = {
            ...prev,
            user: {
              ...prev.user,
              full_name: freshUser.full_name,
              phone: freshUser.phone,
            },
          };
          saveSession(updated);
          return updated;
        }
        return prev;
      });
    } catch (err) {
      const msg = formatAppError(err, 'Error al cargar datos.');
      if (msg.includes('Sesión') || msg.includes('401') || msg.includes('iniciar sesión con Google')) {
        saveSession(null);
        setSession(null);
      } else {
        setLoadError(msg);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authReady && firebaseUser && sessionToken) {
      fetchState(selectedCycleYear);
    }
  }, [authReady, firebaseUser, sessionToken, selectedCycleYear, fetchState]);

  useEffect(() => {
    const onOnline = () => setOfflineActive(isOfflineModeActive());
    const onOffline = () => setOfflineActive(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const handleToggleOffline = () => {
    const next = !offlineActive;
    setManualOfflineMode(next);
    setOfflineActive(next || (typeof navigator !== 'undefined' && !navigator.onLine));
  };

  const handleSyncOffline = async () => {
    if (offlineQueue.length === 0) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setLoadError('El navegador reporta ausencia de conexión a internet para sincronizar.');
      return;
    }
    setSyncing(true);
    setLoadError(null);
    try {
      setManualOfflineMode(false);
      setOfflineActive(false);
      const res = await apiFetch<{
        results: { local_id: string; ok: boolean; error?: string }[];
        state: FullAppState;
      }>('/api/sync', {
        method: 'POST',
        body: JSON.stringify({ operations: offlineQueue }),
      });
      const okIds = new Set(res.results.filter((r) => r.ok).map((r) => r.local_id));
      const remaining = clearSyncedOfflineOps(okIds);
      setOfflineQueue(remaining);
      setAppState(res.state);
      const failed = res.results.filter((r) => !r.ok);
      if (failed.length > 0) {
        setLoadError(`Algunas operaciones no pudieron sincronizarse: ${failed[0].error}`);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Error al sincronizar cola offline.');
    } finally {
      setSyncing(false);
    }
  };

  const handleAction = async (
    url: string,
    method: 'POST' | 'PUT' | 'DELETE',
    body: Record<string, unknown>,
    offlineSummary?: string
  ) => {
    const queueableEndpoints = [
      '/api/shares',
      '/api/loans/payment',
      '/api/attendance',
      '/api/dietas',
      '/api/expenses',
      '/api/loans/request',
    ];
    const isQueueable =
      offlineActive &&
      method === 'POST' &&
      (queueableEndpoints.includes(url) || url.includes('/agreements'));

    if (isQueueable) {
      const updated = enqueueOfflineOp({
        endpoint: url,
        method: 'POST',
        payload: body,
        summary: offlineSummary || `Operación presencial (${url})`,
        user_name: session?.user.full_name || 'Directivo',
        device_id: getOrCreateDeviceId(),
        device_label: getDefaultDeviceLabel(),
      });
      setOfflineQueue(updated);
      return;
    }

    const res = await apiFetch<{ state?: FullAppState }>(url, {
      method,
      body: JSON.stringify(body),
    });
    if (res.state) {
      setAppState(res.state);
    } else {
      await fetchState(selectedCycleYear);
    }
  };

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore network errors on logout
    }
    saveSession(null);
    setSession(null);
    setAppState(null);
  };

  const handleMemberRefresh = async () => {
    if (!memberPortalId) return;
    setMemberRefreshing(true);
    setMemberRefreshError(null);
    try {
      const fresh = await fetchMemberPortalById(memberPortalId);
      setMemberPortal(fresh);
    } catch (err) {
      setMemberRefreshError(formatAppError(err, 'No se pudo actualizar su información.'));
    } finally {
      setMemberRefreshing(false);
    }
  };

  const handleMemberLogout = () => {
    setMemberPortal(null);
    setMemberPortalId(null);
    setMemberRefreshError(null);
  };

  useEffect(() => {
    if (!memberPortalId) return;
    const unsub = onSnapshot(
      doc(db, 'member_portals', memberPortalId),
      (snap) => {
        if (snap.exists()) {
          setMemberPortal(snap.data() as MemberPortalSnapshot);
          setMemberRefreshError(null);
        }
      },
      (err) => {
        console.warn('No se pudo escuchar actualizaciones del portal:', err);
      }
    );
    return () => unsub();
  }, [memberPortalId]);

  if (memberPortal) {
    return (
      <MemberPortalView
        portal={memberPortal}
        refreshing={memberRefreshing}
        refreshError={memberRefreshError}
        onRefresh={handleMemberRefresh}
        onLogout={handleMemberLogout}
      />
    );
  }

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="bg-white border border-slate-200 rounded-xl px-6 py-5 text-center space-y-2 shadow-sm">
          <div className="w-8 h-8 rounded-full border-2 border-emerald-800 border-t-transparent animate-spin mx-auto" />
          <p className="text-xs font-medium text-slate-600">Conectando con la base de datos en la nube...</p>
        </div>
      </div>
    );
  }

  if (!firebaseUser || !session) {
    return (
      <LoginScreen
        firebaseUser={firebaseUser}
        onLoggedIn={(s) => setSession(s)}
        onMemberLogin={(portal, portalId) => {
          setMemberPortal(portal);
          setMemberPortalId(portalId);
          setMemberRefreshError(null);
        }}
      />
    );
  }

  const activeNavObj = NAV_ITEMS.find((n) => n.id === activeTab) || NAV_ITEMS[0];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col lg:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 bg-white border-r border-slate-200 z-30">
        <div className="px-5 py-5 border-b border-slate-200 flex items-center gap-3">
          {!logoError ? (
            <img
              src={appState?.organization.logo_url || '/src/assets/images/unica_emblem_1795116724626.jpg'}
              alt="Logo UNICA"
              referrerPolicy="no-referrer"
              onError={() => setLogoError(true)}
              className="w-10 h-10 rounded-lg object-cover border border-slate-200 shrink-0"
            />
          ) : (
            <div className="w-10 h-10 rounded-lg bg-emerald-900 text-white flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
          )}
          <div className="min-w-0">
            <div className="text-sm font-bold text-slate-900 truncate">
              {appState?.organization.name || 'UNICA'}
            </div>
            <div className="text-[11px] text-slate-500 truncate">
              Ciclo {appState?.cycle.year || 2026} · Moneda PEN
            </div>
          </div>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-emerald-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-3 text-xs">
          <div className="min-w-0">
            <div className="font-semibold text-slate-900 truncate">{session.user.full_name}</div>
            <div className="text-slate-500 truncate">
              {roleLabel(session.user.role)} · {getDefaultDeviceLabel()}
            </div>
            {firebaseUser.email && (
              <div className="text-[11px] text-emerald-700 truncate mt-0.5">
                Nube: {firebaseUser.email}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-lg font-medium whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            Cambiar directivo / salir
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-900/40" onClick={() => setMobileNavOpen(false)} />
          <div className="relative w-72 max-w-[85vw] bg-white h-full flex flex-col border-r border-slate-200 z-10">
            <div className="px-4 py-4 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <BookOpen className="w-5 h-5 text-emerald-800" />
                <span className="font-bold text-sm text-slate-900">
                  {appState?.organization.name || 'UNICA'}
                </span>
              </div>
              <button type="button" onClick={() => setMobileNavOpen(false)} className="p-1 text-slate-500">
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileNavOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg ${
                      active ? 'bg-emerald-900 text-white' : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-200 space-y-2 text-xs">
              <div className="font-semibold text-slate-900">{session.user.full_name}</div>
              <div className="text-slate-500">
                {roleLabel(session.user.role)} · {getDefaultDeviceLabel()}
              </div>
              <button
                type="button"
                onClick={handleLogout}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 border border-slate-300 rounded-lg font-medium"
              >
                <LogOut className="w-3.5 h-3.5" /> Cerrar sesión
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        {/* Top Bar (Clean 3-zone header) */}
        <header className="sticky top-0 z-20 bg-white/95 backdrop-blur border-b border-slate-200 px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-2 -ml-1 text-slate-600 hover:text-slate-900 rounded-lg"
              aria-label="Abrir menú"
            >
              <Menu className="w-5 h-5" />
            </button>
            <h1 className="text-sm sm:text-base font-bold text-slate-900 truncate">
              {activeNavObj.label}
            </h1>
            {appState && appState.all_cycles.length > 0 && (
              <select
                value={selectedCycleYear || appState.cycle.year}
                onChange={(e) => setSelectedCycleYear(Number(e.target.value))}
                className="hidden sm:block text-xs border border-slate-200 rounded-md px-2 py-1 bg-slate-50 font-mono text-slate-700"
                aria-label="Seleccionar ciclo anual"
              >
                {appState.all_cycles.map((c) => (
                  <option key={c.id} value={c.year}>
                    Ciclo {c.year} ({c.status})
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleToggleOffline}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                offlineActive
                  ? 'bg-amber-50 border-amber-300 text-amber-900'
                  : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
              }`}
              title="Permite registrar acuerdos y cobros presenciales sin internet y sincronizar luego"
            >
              {offlineActive ? <WifiOff className="w-3.5 h-3.5" /> : <Wifi className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{offlineActive ? 'Modo Sin Internet' : 'En Línea'}</span>
            </button>

            {offlineQueue.length > 0 && (
              <button
                type="button"
                disabled={syncing}
                onClick={handleSyncOffline}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-800 hover:bg-emerald-900 text-white text-xs font-semibold rounded-lg whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                Sincronizar ({offlineQueue.length})
              </button>
            )}
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto">
          {loadError && (
            <div className="mb-5 p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center justify-between gap-4">
              <span>{loadError}</span>
              <button
                type="button"
                onClick={() => setLoadError(null)}
                className="font-semibold underline whitespace-nowrap"
              >
                Cerrar
              </button>
            </div>
          )}

          {loading && !appState ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                {[1, 2, 3, 4].map((n) => (
                  <div key={n} className="h-28 bg-white border border-slate-200 rounded-xl animate-pulse" />
                ))}
              </div>
              <div className="h-72 bg-white border border-slate-200 rounded-xl animate-pulse" />
            </div>
          ) : appState ? (
            <>
              {activeTab === 'dashboard' && (
                <DashboardView
                  state={appState}
                  offlinePendingCount={offlineQueue.length}
                  onSyncOffline={handleSyncOffline}
                  onNavigate={(tab) => setActiveTab(tab as TabId)}
                />
              )}
              {activeTab === 'socios' && (
                <SociosView state={appState} onAction={handleAction} />
              )}
              {activeTab === 'acciones_pagos' && (
                <AccionesPagosView
                  state={appState}
                  initialPayMemberId={payTargetMemberId}
                  onClearInitialPayMember={() => setPayTargetMemberId(null)}
                  onAction={handleAction}
                />
              )}
              {activeTab === 'acciones' && (
                <AccionesView
                  state={appState}
                  onGoToAccionesPagos={() => setActiveTab('acciones_pagos')}
                  onAction={handleAction}
                />
              )}
              {activeTab === 'prestamos' && (
                <PrestamosView
                  state={appState}
                  currentRole={session.user.role}
                  onGoToPayMember={(memberId) => {
                    setPayTargetMemberId(memberId);
                    setActiveTab('acciones_pagos');
                  }}
                  onAction={handleAction}
                />
              )}
              {activeTab === 'caja' && (
                <CajaMensualView
                  state={appState}
                  currentRole={session.user.role}
                  isOffline={offlineActive}
                  onAction={handleAction}
                />
              )}
              {activeTab === 'asistencia' && (
                <AsistenciaView
                  state={appState}
                  currentRole={session.user.role}
                  onAction={handleAction}
                />
              )}
              {activeTab === 'gastos' && (
                <GastosDietasView
                  state={appState}
                  currentRole={session.user.role}
                  onAction={handleAction}
                />
              )}
              {activeTab === 'cierre' && (
                <CierreAnualView
                  state={appState}
                  currentRole={session.user.role}
                  onAction={handleAction}
                />
              )}
              {activeTab === 'reportes' && <ReportesView state={appState} />}
              {activeTab === 'auditoria' && (
                <AuditoriaConfigView
                  state={appState}
                  currentUser={session.user}
                  onRefreshState={() => fetchState(selectedCycleYear)}
                />
              )}
            </>
          ) : null}
        </main>
      </div>
    </div>
  );
}
