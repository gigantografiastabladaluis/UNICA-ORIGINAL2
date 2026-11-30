import React, { useEffect, useMemo, useState } from 'react';
import { signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  Cloud,
  Eye,
  EyeOff,
  Lock,
  LogOut,
  Phone,
  RotateCcw,
  Search,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import type { AuthSession, MemberPortalSnapshot } from '../types';
import { auth, googleProvider } from '../lib/firebase';
import { fetchMemberPortalByPhone } from '../lib/memberPortal';
import {
  apiFetch,
  getDefaultDeviceLabel,
  getOrCreateDeviceId,
  saveSession,
  setDeviceLabel,
} from '../lib/offlineQueue';

interface LoginScreenProps {
  firebaseUser: User | null;
  onLoggedIn: (session: AuthSession) => void;
  onMemberLogin: (portal: MemberPortalSnapshot, portalId: string) => void;
}

type WelcomeMode = 'socio' | 'directivo';

const QUICK_ACCOUNTS = [
  {
    roleLabel: 'Presidente',
    name: 'Elena Huamán Quispe',
    username: 'presidente',
    pass: 'Presidente2026!',
    scope: 'Aprobaciones, gastos, cierres y consulta financiera',
  },
  {
    roleLabel: 'Tesorero',
    name: 'Marco Antonio Silva Ramos',
    username: 'tesorero',
    pass: 'Tesorero2026!',
    scope: 'Arqueo de caja, conciliación, pagos y desembolsos',
  },
  {
    roleLabel: 'Secretario',
    name: 'Lucía Flores Mendoza',
    username: 'secretario',
    pass: 'Secretario2026!',
    scope: 'Registros oficiales, actas, correcciones y reportes',
  },
];

export const LoginScreen: React.FC<LoginScreenProps> = ({
  firebaseUser,
  onLoggedIn,
  onMemberLogin,
}) => {
  const [mode, setMode] = useState<WelcomeMode>('socio');
  const [memberPhone, setMemberPhone] = useState('');
  const [memberLoading, setMemberLoading] = useState(false);
  const [memberError, setMemberError] = useState<string | null>(null);

  const [username, setUsername] = useState('secretario');
  const [password, setPassword] = useState('Secretario2026!');
  const [showPassword, setShowPassword] = useState(false);
  const [deviceLabelInput, setDeviceLabelInput] = useState(getDefaultDeviceLabel());
  const [loading, setLoading] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);
  const [boardProfiles, setBoardProfiles] = useState<
    { id: number; username: string; full_name: string; role: string }[]
  >([]);

  useEffect(() => {
    let active = true;
    if (!firebaseUser) {
      setBoardProfiles([]);
      return;
    }
    apiFetch<{ board_users: { id: number; username: string; full_name: string; role: string }[] }>(
      '/api/auth/board-profiles'
    )
      .then((res) => {
        if (active && Array.isArray(res.board_users)) {
          setBoardProfiles(res.board_users);
        }
      })
      .catch(() => {
        // Fallback silently to default labels if offline or unavailable
      });
    return () => {
      active = false;
    };
  }, [firebaseUser]);

  const quickAccounts = useMemo(
    () =>
      QUICK_ACCOUNTS.map((acc) => {
        const live = boardProfiles.find(
          (u) => u.username.toLowerCase() === acc.username || u.role === acc.username
        );
        return {
          ...acc,
          name: live?.full_name || acc.name,
        };
      }),
    [boardProfiles]
  );

  const handleMemberSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMemberError(null);
    setMemberLoading(true);
    try {
      const { portal, portalId } = await fetchMemberPortalByPhone(memberPhone);
      onMemberLogin(portal, portalId);
    } catch (err) {
      const raw = err instanceof Error ? err.message : 'No se pudo consultar sus datos.';
      try {
        const parsed = JSON.parse(raw) as { error?: string };
        setMemberError(parsed?.error || raw);
      } catch {
        setMemberError(raw);
      }
    } finally {
      setMemberLoading(false);
    }
  };

  const handleGoogleConnect = async () => {
    setError(null);
    setInfoMsg(null);
    setGoogleBusy(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo conectar la cuenta de Google.';
      if (msg.includes('popup-closed-by-user')) {
        setError('Se cerró la ventana de Google antes de completar la conexión.');
      } else {
        setError(msg);
      }
    } finally {
      setGoogleBusy(false);
    }
  };

  const handleGoogleDisconnect = async () => {
    setError(null);
    setInfoMsg(null);
    saveSession(null);
    await signOut(auth);
  };

  const handleResetDefaultCredentials = async () => {
    if (!firebaseUser) return;
    setError(null);
    setInfoMsg(null);
    setResetting(true);
    try {
      await apiFetch('/api/auth/reset-defaults', { method: 'POST' });
      const res = await apiFetch<{
        board_users: { id: number; username: string; full_name: string; role: string }[];
      }>('/api/auth/board-profiles').catch(() => null);
      if (res && Array.isArray(res.board_users)) {
        setBoardProfiles(res.board_users);
      }
      const selectedAcc = QUICK_ACCOUNTS.find((a) => a.username === username.trim().toLowerCase()) || QUICK_ACCOUNTS[2];
      setUsername(selectedAcc.username);
      setPassword(selectedAcc.pass);
      setInfoMsg(`Claves restablecidas. Puede ingresar ahora con "${selectedAcc.username}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron restablecer las claves.');
    } finally {
      setResetting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) {
      setError('Primero debe conectar su cuenta Google para cargar los datos en la nube.');
      return;
    }
    setError(null);
    setInfoMsg(null);
    setLoading(true);
    try {
      setDeviceLabel(deviceLabelInput);
      const device_id = getOrCreateDeviceId();
      const res = await apiFetch<AuthSession>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          username: username.trim().toLowerCase(),
          password,
          device_id,
          device_label: deviceLabelInput.trim() || 'Navegador Web',
        }),
      });
      saveSession(res);
      onLoggedIn(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo iniciar sesión.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center py-8 px-4 sm:px-6 lg:px-8">
      <div className="max-w-5xl w-full mx-auto grid grid-cols-1 lg:grid-cols-12 bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm">
        {/* Left Institutional Column */}
        <div className="lg:col-span-5 bg-emerald-950 text-white p-8 lg:p-10 flex flex-col justify-center">
          <div>
            <div className="flex items-center gap-3.5 mb-8">
              {!imgFailed ? (
                <img
                  src="/src/assets/images/unica_emblem_1795116724626.jpg"
                  alt="Emblema institucional UNICA"
                  referrerPolicy="no-referrer"
                  onError={() => setImgFailed(true)}
                  className="w-12 h-12 rounded-lg object-cover bg-white p-0.5 shrink-0"
                />
              ) : (
                <div className="w-12 h-12 rounded-lg bg-emerald-800 flex items-center justify-center shrink-0">
                  <ShieldCheck className="w-6 h-6 text-emerald-200" />
                </div>
              )}
              <div>
                <h1 className="text-xl font-bold tracking-tight text-white">UNICA</h1>
                <p className="text-xs text-emerald-200/90">Unión de Crédito y Ahorro</p>
              </div>
            </div>

            <h2 className="text-2xl font-semibold leading-snug text-white text-balance">
              Administración financiera comunitaria
            </h2>
          </div>
        </div>

        {/* Right Form Column */}
        <div className="lg:col-span-7 p-8 lg:p-10 flex flex-col justify-center">
          {/* Welcome Mode Switcher */}
          <div className="grid grid-cols-2 gap-2 p-1 rounded-lg bg-slate-100 border border-slate-200 mb-6">
            <button
              type="button"
              onClick={() => setMode('socio')}
              className={`flex items-center justify-center gap-2 py-2 px-3 rounded-md text-xs font-semibold whitespace-nowrap transition-colors ${
                mode === 'socio'
                  ? 'bg-white text-emerald-900 shadow-sm border border-slate-200'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Phone className="w-3.5 h-3.5 shrink-0" />
              Soy Socio
            </button>
            <button
              type="button"
              onClick={() => setMode('directivo')}
              className={`flex items-center justify-center gap-2 py-2 px-3 rounded-md text-xs font-semibold whitespace-nowrap transition-colors ${
                mode === 'directivo'
                  ? 'bg-white text-emerald-900 shadow-sm border border-slate-200'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <UserCheck className="w-3.5 h-3.5 shrink-0" />
              Acceso Directivos
            </button>
          </div>

          {mode === 'socio' ? (
            <div className="space-y-5">
              <div>
                <h3 className="text-xl font-bold text-slate-900">Consulta Individual de Socio</h3>
              </div>

              <form onSubmit={handleMemberSubmit} className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="member-phone">
                    Número de teléfono registrado
                  </label>
                  <div className="relative">
                    <Phone className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="member-phone"
                      type="tel"
                      required
                      autoComplete="tel"
                      value={memberPhone}
                      onChange={(e) => {
                        setMemberPhone(e.target.value);
                        if (memberError) setMemberError(null);
                      }}
                      className="w-full pl-10 pr-3.5 py-2.5 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700"
                      placeholder="Ej. 987 654 321"
                    />
                  </div>
                </div>

                {memberError && (
                  <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                    {memberError}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={memberLoading}
                  className="w-full flex items-center justify-center gap-2 py-3 px-4 bg-emerald-800 hover:bg-emerald-900 text-white text-sm font-semibold rounded-lg transition-colors disabled:opacity-60 whitespace-nowrap"
                >
                  <Search className="w-4 h-4" />
                  {memberLoading ? 'Buscando su ficha...' : 'Consultar mis datos'}
                </button>
              </form>

              <div className="px-4 py-3 rounded-xl bg-slate-50 border border-slate-200 text-xs font-semibold text-slate-700">
                Acceso limitado y de solo lectura
              </div>
            </div>
          ) : (
            <>
              <div className="mb-6">
                <h3 className="text-xl font-bold text-slate-900">Acceso de Directivos</h3>
                <p className="text-sm text-slate-500 mt-1">
                  Conecte su cuenta de nube y acceda con las credenciales de su cargo directivo.
                </p>
              </div>

          {!firebaseUser ? (
            <div className="space-y-5">
              <div className="p-5 rounded-xl border border-slate-200 bg-slate-50 space-y-3">
                <div className="flex items-center gap-2.5 text-sm font-semibold text-slate-900">
                  <Cloud className="w-5 h-5 text-emerald-800 shrink-0" />
                  Paso 1: Conectar base de datos en la nube
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Inicie sesión con Google para vincular la base de datos permanente de su UNICA.
                  Todos los socios, acciones, préstamos y actas permanecerán guardados entre sesiones,
                  recargas y republicaciones.
                </p>
                {error && (
                  <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                    {error}
                  </div>
                )}
                <button
                  type="button"
                  disabled={googleBusy}
                  onClick={handleGoogleConnect}
                  className="w-full flex items-center justify-center gap-2.5 py-3 px-4 bg-emerald-800 hover:bg-emerald-900 text-white text-sm font-semibold rounded-lg transition-colors disabled:opacity-60"
                >
                  <Cloud className="w-4 h-4" />
                  {googleBusy ? 'Conectando con Google...' : 'Conectar con Google y continuar'}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="mb-5 px-3.5 py-2.5 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-3">
                <div className="min-w-0 flex items-center gap-2.5">
                  <Cloud className="w-4 h-4 text-emerald-800 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-[11px] font-medium text-emerald-800">Nube conectada</div>
                    <div className="text-xs font-semibold text-slate-900 truncate">
                      {firebaseUser.email || firebaseUser.displayName}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleGoogleDisconnect}
                  className="flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 px-2.5 py-1 rounded-md border border-slate-200 bg-white shrink-0"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Cambiar cuenta
                </button>
              </div>

              <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="login-user">
                    Usuario directivo
                  </label>
                  <input
                    id="login-user"
                    type="text"
                    required
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700"
                    placeholder="presidente, tesorero o secretario"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="login-pass">
                    Contraseña personal
                  </label>
                  <div className="relative">
                    <input
                      id="login-pass"
                      type={showPassword ? 'text' : 'password'}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full px-3.5 py-2.5 pr-10 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      className="absolute inset-y-0 right-0 px-3 flex items-center text-slate-400 hover:text-slate-700"
                      aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="login-device">
                    Nombre de este dispositivo (auditoría)
                  </label>
                  <input
                    id="login-device"
                    type="text"
                    required
                    value={deviceLabelInput}
                    onChange={(e) => setDeviceLabelInput(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700"
                    placeholder="Ej. Laptop Secretaría / Celular Tesorero"
                  />
                </div>

                {infoMsg && (
                  <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
                    {infoMsg}
                  </div>
                )}

                {error && (
                  <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800 space-y-2">
                    <div>{error}</div>
                    {error.includes('Usuario o contraseña incorrectos') && (
                      <button
                        type="button"
                        disabled={resetting}
                        onClick={handleResetDefaultCredentials}
                        className="inline-flex items-center gap-1.5 font-semibold text-rose-900 underline hover:text-rose-950 disabled:opacity-60"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        {resetting
                          ? 'Restableciendo claves...'
                          : 'Restablecer claves predeterminadas de directivos'}
                      </button>
                    )}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-emerald-800 hover:bg-emerald-900 text-white text-sm font-semibold rounded-lg transition-colors disabled:opacity-60 whitespace-nowrap"
                >
                  <Lock className="w-4 h-4" />
                  {loading ? 'Verificando acceso...' : 'Ingresar al sistema UNICA'}
                </button>
              </form>

              <div className="mt-8 pt-6 border-t border-slate-200">
                <p className="text-xs font-semibold text-slate-500 mb-3">
                  Credenciales de directivos configuradas (clic para autocompletar):
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {quickAccounts.map((acc) => {
                    const selected = username.trim().toLowerCase() === acc.username;
                    return (
                      <button
                        key={acc.username}
                        type="button"
                        onClick={() => {
                          setUsername(acc.username);
                          setPassword(acc.pass);
                          setError(null);
                        }}
                        className={`text-left p-3 rounded-lg border transition-colors ${
                          selected
                            ? 'border-emerald-700 bg-emerald-50/70'
                            : 'border-slate-200 hover:border-slate-300 bg-slate-50/50'
                        }`}
                      >
                        <div className="text-xs font-semibold text-slate-900">{acc.roleLabel}</div>
                        <div className="text-xs text-slate-600 truncate mt-0.5">{acc.name}</div>
                        <div className="text-[11px] font-mono text-emerald-800 mt-1">
                          {acc.username} · {acc.pass}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
