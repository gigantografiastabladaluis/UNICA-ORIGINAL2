import type { AuthSession, OfflineQueuedOp } from '../types';
import { dispatchUnicaFirestore } from './unicaFirestore';

const SESSION_KEY = 'unica_auth_session_v1';
const DEVICE_ID_KEY = 'unica_device_id_v1';
const DEVICE_LABEL_KEY = 'unica_device_label_v1';
const QUEUE_KEY = 'unica_offline_queue_v1';
const OFFLINE_MODE_KEY = 'unica_simulated_offline_v1';

export function getOrCreateDeviceId(): string {
  let id = localStorage.getItem(DEVICE_ID_KEY);
  if (!id) {
    id = `disp-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(DEVICE_ID_KEY, id);
  }
  return id;
}

export function getDefaultDeviceLabel(): string {
  const saved = localStorage.getItem(DEVICE_LABEL_KEY);
  if (saved) return saved;
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isMobile = /Android|iPhone|iPad|Mobile/i.test(ua);
  const label = isMobile ? 'Celular Directivo' : 'Computadora Directiva';
  localStorage.setItem(DEVICE_LABEL_KEY, label);
  return label;
}

export function setDeviceLabel(label: string) {
  localStorage.setItem(DEVICE_LABEL_KEY, label.trim() || 'Dispositivo Web');
}

export function getSavedSession(): AuthSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as AuthSession) : null;
  } catch {
    return null;
  }
}

export function saveSession(session: AuthSession | null) {
  if (!session) {
    localStorage.removeItem(SESSION_KEY);
  } else {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  }
}

export function isOfflineModeActive(): boolean {
  const manualOffline = localStorage.getItem(OFFLINE_MODE_KEY) === '1';
  const browserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  return manualOffline || browserOffline;
}

export function setManualOfflineMode(active: boolean) {
  localStorage.setItem(OFFLINE_MODE_KEY, active ? '1' : '0');
}

export function getOfflineQueue(): OfflineQueuedOp[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    return raw ? (JSON.parse(raw) as OfflineQueuedOp[]) : [];
  } catch {
    return [];
  }
}

export function enqueueOfflineOp(op: Omit<OfflineQueuedOp, 'local_id' | 'queued_at'>): OfflineQueuedOp[] {
  const current = getOfflineQueue();
  const next: OfflineQueuedOp[] = [
    ...current,
    {
      ...op,
      local_id: `off-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      queued_at: new Date().toISOString(),
    },
  ];
  localStorage.setItem(QUEUE_KEY, JSON.stringify(next));
  return next;
}

export function clearSyncedOfflineOps(syncedIds: Set<string>): OfflineQueuedOp[] {
  const remaining = getOfflineQueue().filter((item) => !syncedIds.has(item.local_id));
  localStorage.setItem(QUEUE_KEY, JSON.stringify(remaining));
  return remaining;
}

export async function apiFetch<T = Record<string, unknown>>(
  url: string,
  options: RequestInit = {}
): Promise<T> {
  const session = getSavedSession();
  return dispatchUnicaFirestore<T>(url, options, session);
}
