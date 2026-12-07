import { createContext, useCallback, useContext, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { AppState, DriveSyncSettings } from '../types';
import { buildDriveDocText, buildDriveJson } from './driveContent';
import {
  DriveError, hasValidToken, isDriveConfigured, isGoogleReady, preloadGoogle, pullFromDrive, requestTokenFromGesture, revokeToken, syncToDrive,
} from './googleDrive';
import { addsAnything, mergeStates } from '../lib/merge';
import { normalizeState } from '../lib/storage';

// ===== Drive sync state machine (React side) =====
// Saving never waits for Drive. ANY change to the log (circuit, walk, food, a delete) syncs a moment later.
// The Google token lives in memory only (~1 h). Google's sign-in window may only open from a tap, so a tap on
// a save button (marked data-drive-sync-tap) renews it when it has expired, and the sync runs once it arrives.
// Only if that fails does the "Not synced — tap to retry" chip ask for a tap of its own.
// Why: a browser set to clear site data on close (the owner's laptop Chrome) wiped every entry that had not
// reached Drive yet, so the newest days kept disappearing.

export type DriveStatus = 'idle' | 'syncing' | 'error';

export interface DriveSync {
  /** False when the build has no VITE_GOOGLE_CLIENT_ID: hide everything. */
  configured: boolean;
  settings: DriveSyncSettings | undefined;
  enabled: boolean;
  status: DriveStatus;
  lastError: string | null;
  /** Call after a save (circuit, safety check). Never blocks; no-op when sync is off. */
  requestAutoSync: () => void;
  /** Click handlers only (they may open the Google sign-in popup). */
  connect: () => void;
  syncNow: () => void;
  disconnect: () => void;
  /** Load Google's script ahead of a tap (e.g. when the Settings card is shown). */
  preload: () => void;
}

const NOOP_SYNC: DriveSync = {
  configured: false, settings: undefined, enabled: false, status: 'idle', lastError: null,
  requestAutoSync: () => {}, connect: () => {}, syncNow: () => {}, disconnect: () => {}, preload: () => {},
};

export const DriveSyncContext = createContext<DriveSync>(NOOP_SYNC);
export const useDrive = () => useContext(DriveSyncContext);

/** True for a tap on (or inside) a button that saves to the log. */
export const isSyncTap = (target: EventTarget | null): boolean =>
  typeof Element !== 'undefined' && target instanceof Element && target.closest('[data-drive-sync-tap]') !== null;

const activeProfile = (s: AppState) => s.profiles.find((p) => p.id === s.activeProfileId) ?? s.profiles[0];

export function useDriveSync(state: AppState | null, setState: Dispatch<SetStateAction<AppState | null>>): DriveSync {
  const configured = isDriveConfigured();
  const settings = state?.driveSync;
  const enabled = configured && !!settings?.enabled;

  const [status, setStatus] = useState<DriveStatus>('idle');
  const [lastError, setLastError] = useState<string | null>(null);
  const [autoTick, setAutoTick] = useState(0);

  // Latest committed state, for click handlers and the async sync loop (never read during render).
  const stateRef = useRef(state);
  useEffect(() => { stateRef.current = state; }, [state]);
  const busyRef = useRef(false);
  const againRef = useRef(false);
  /** A sign-in started from a save tap is on its way; the sync runs when it arrives. */
  const awaitingTokenRef = useRef(false);

  const patchDrive = useCallback((patch: Partial<DriveSyncSettings>) => {
    setState((prev) => (prev ? { ...prev, driveSync: { enabled: false, ...prev.driveSync, ...patch } } : prev));
  }, [setState]);

  /** Sync the latest state. Coalesces overlapping requests into one follow-up run. */
  const runSync = useCallback(async (forceEnabled = false): Promise<void> => {
    await Promise.resolve(); // always start asynchronously (never inside a render/effect body)
    if (busyRef.current) { againRef.current = true; return; }
    busyRef.current = true;
    try {
      do {
        againRef.current = false;
        const s = stateRef.current;
        if (!s || !(forceEnabled || s.driveSync?.enabled)) return;
        if (!hasValidToken()) {
          patchDrive({ pendingSync: true });
          if (awaitingTokenRef.current) return; // the save tap's sign-in will sync when it arrives
          setStatus('error');
          setLastError('Sign-in needed — tap to sync.');
          return;
        }
        setStatus('syncing');
        try {
          // Pull first and merge, so the Drive copy only ever grows (never replaced by a smaller local copy).
          const remote = await pullFromDrive(s.driveSync ?? {});
          const copies = remote.raws.map(normalizeState).filter((c): c is AppState => c !== null);
          const merged = copies.reduce((acc, c) => mergeStates(acc, c), s);
          if (addsAnything(s, merged)) {
            setState((prev) => (prev ? copies.reduce((acc, c) => mergeStates(acc, c), prev) : prev));
          }
          const ids = await syncToDrive(remote.ids, {
            docText: buildDriveDocText(activeProfile(merged)),
            json: buildDriveJson(merged),
          });
          const lastSyncAt = new Date().toISOString();
          // Only record the result if sync is still on (the user may have tapped Disconnect meanwhile).
          setState((prev) => (prev?.driveSync?.enabled
            ? { ...prev, driveSync: { ...prev.driveSync, ...ids, lastSyncAt, pendingSync: false } }
            : prev));
          setStatus('idle');
          setLastError(null);
        } catch (e) {
          patchDrive({ pendingSync: true });
          setStatus('error');
          setLastError(e instanceof Error ? e.message : String(e));
          return;
        }
        forceEnabled = false;
      } while (againRef.current);
    } finally {
      busyRef.current = false;
    }
  }, [patchDrive, setState]);

  // Automatic sync after saves: runs once the save is committed, so it always sees the saved data.
  useEffect(() => {
    if (autoTick === 0) return;
    void runSync();
  }, [autoTick, runSync]);

  // Any change to the saved log syncs (debounced). Before, only a saved circuit did: food and walks never left
  // the device on their own.
  const profiles = state?.profiles;
  const seenProfilesRef = useRef(profiles);
  useEffect(() => {
    if (profiles === seenProfilesRef.current) return;
    seenProfilesRef.current = profiles;
    if (!enabled || !profiles) return;
    const t = setTimeout(() => setAutoTick((n) => n + 1), 600);
    return () => clearTimeout(t);
  }, [profiles, enabled]);

  // A tap on a save button renews an expired Google sign-in. It must start inside the tap itself (Android
  // blocks the window otherwise), so it listens to clicks before the button's own handler runs.
  useEffect(() => {
    if (!enabled) return;
    let lastAsk = 0;
    const onTap = (e: MouseEvent) => {
      if (!isSyncTap(e.target) || hasValidToken() || !isGoogleReady() || Date.now() - lastAsk < 15_000) return;
      lastAsk = Date.now();
      awaitingTokenRef.current = true;
      const done = () => { awaitingTokenRef.current = false; void runSync(); };
      requestTokenFromGesture().then(done, done); // on failure the sync marks "Not synced — tap to retry"
    };
    document.addEventListener('click', onTap, true);
    return () => document.removeEventListener('click', onTap, true);
  }, [enabled, runSync]);

  // Keep Google's script warm while sync is on, so a retry tap can open the popup immediately.
  useEffect(() => {
    if (enabled) void preloadGoogle().catch(() => {});
  }, [enabled]);

  const requestAutoSync = useCallback(() => {
    if (stateRef.current?.driveSync?.enabled && isDriveConfigured()) setAutoTick((n) => n + 1);
  }, []);

  /** Get a token from a tap (synchronously starts the popup when needed), then run `after`. */
  const withToken = useCallback((after: () => Promise<void>) => {
    if (hasValidToken()) { void after(); return; }
    const p = requestTokenFromGesture(); // must stay synchronous inside the click handler
    setStatus('syncing');
    p.then(after, (e: unknown) => {
      setStatus('error');
      setLastError(e instanceof DriveError || e instanceof Error ? e.message : String(e));
    });
  }, []);

  const connect = useCallback(() => {
    withToken(async () => {
      patchDrive({ enabled: true });
      await runSync(true);
    });
  }, [withToken, patchDrive, runSync]);

  const syncNow = useCallback(() => {
    withToken(() => runSync());
  }, [withToken, runSync]);

  const disconnect = useCallback(() => {
    void revokeToken();
    setState((prev) => (prev ? { ...prev, driveSync: { enabled: false } } : prev));
    setStatus('idle');
    setLastError(null);
  }, [setState]);

  const preload = useCallback(() => { if (isDriveConfigured()) void preloadGoogle().catch(() => {}); }, []);

  if (!configured) return NOOP_SYNC;
  return { configured, settings, enabled, status, lastError, requestAutoSync, connect, syncNow, disconnect, preload };
}
