// ===== Data safety: persistent storage, offline shell, backup age =====
import type { AppState } from '../types';

export type PersistStatus = 'persisted' | 'not-persisted' | 'unsupported';

/**
 * Ask the browser not to evict this site's storage under disk pressure.
 * Chrome answers silently. It usually grants this once the app is installed to the home screen or used
 * often, so it's asked again on every start. Never throws.
 */
export async function requestPersistentStorage(): Promise<PersistStatus> {
  try {
    const s = typeof navigator !== 'undefined' ? navigator.storage : undefined;
    if (!s?.persist || !s.persisted) return 'unsupported';
    if (await s.persisted()) return 'persisted';
    return (await s.persist()) ? 'persisted' : 'not-persisted';
  } catch {
    return 'unsupported';
  }
}

/**
 * Register the offline shell (production builds only; dev and HMR stay untouched).
 * A new deploy must reach the phone on the next open, not days later:
 * - `updateViaCache: 'none'` makes the browser fetch sw.js itself, never from its HTTP cache;
 * - the worker is re-checked whenever the app comes back to the foreground;
 * - when a new worker takes over a page that an older one was serving, the page reloads once onto the new build.
 */
export function registerServiceWorker(): void {
  if (!import.meta.env?.PROD || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  const sw = navigator.serviceWorker;
  const hadController = !!sw.controller;
  let reloaded = false;
  sw.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return; // first install: nothing old to replace
    reloaded = true;
    window.location.reload();
  });
  window.addEventListener('load', () => {
    sw.register(`${import.meta.env.BASE_URL}sw.js`, { updateViaCache: 'none' }).then((reg) => {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') void reg.update().catch(() => { /* offline */ });
      });
    }).catch(() => { /* offline shell is optional */ });
  });
}

export const BACKUP_STALE_DAYS = 7;
const DAY_MS = 86_400_000;

/** Whole days since an ISO timestamp, or null if missing/invalid. */
export const daysSince = (iso: string | null | undefined, now = Date.now()): number | null => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / DAY_MS)) : null;
};

/**
 * Should Today nag for a backup? Only when there is something to lose and no recent copy anywhere.
 * A copy is either a downloaded backup or a successful Drive sync with nothing pending.
 */
export function backupReminderNeeded(state: AppState, now = Date.now()): boolean {
  const hasData = state.profiles.some((p) => p.circuitLogs.length > 0 || Object.values(p.proteinLogs).some((d) => d.length > 0));
  if (!hasData) return false;
  const backupAge = daysSince(state.lastBackupAt, now);
  if (backupAge !== null && backupAge < BACKUP_STALE_DAYS) return false;
  const d = state.driveSync;
  const driveAge = d?.enabled && !d.pendingSync ? daysSince(d.lastSyncAt, now) : null;
  return !(driveAge !== null && driveAge < BACKUP_STALE_DAYS);
}
