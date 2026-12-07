// Regression tests for "the newest entries vanish when the app is opened again" (7 Dec 2026).
// The owner's laptop Chrome clears site data on close, so anything not yet in Google Drive was lost.
// Every save must therefore reach Drive: food and walks included, sign-in renewed from the save tap,
// Drive saving left on after a restore, and the restore must not withdraw the app's Drive permission.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ProteinCard from '../features/today/ProteinCard';
import TodayTab from '../features/today/TodayTab';
import WalkCard from '../features/today/WalkCard';
import { driveSyncAfterRestore } from '../lib/merge';
import { createBlankProfile, createFreshState } from '../lib/storage';
import { formatDateISO } from '../lib/dates';
import { isSyncTap } from './useDriveSync';

const noop = () => {};
/** Count the save buttons that renew Google sign-in and trigger a Drive sync. */
const syncTaps = (html: string) => (html.match(/<button[^>]*data-drive-sync-tap/g) ?? []).length;

describe('every save button is a Drive sync tap', () => {
  const profile = createBlankProfile();
  const today = formatDateISO();

  it('food: the "Other food" Add button', () => {
    const html = renderToStaticMarkup(<ProteinCard profile={profile} updateProfile={noop} showToast={noop} date={today} />);
    expect(syncTaps(html)).toBeGreaterThanOrEqual(1);
  });

  it('walk or cardio: the Save button', () => {
    const html = renderToStaticMarkup(<WalkCard profile={profile} date={today} updateProfile={noop} showToast={noop} />);
    expect(syncTaps(html)).toBe(1);
  });

  it('Today: circuit save, walk save and food add are all marked', () => {
    const state = createFreshState('Test', 66, 80);
    const p = state.profiles[0];
    const html = renderToStaticMarkup(<TodayTab profile={p} aiCoach={state.aiCoach} updateProfile={noop} showToast={noop} />);
    // Save circuit appears once entries exist; walk Save and food Add are always there.
    expect(syncTaps(html)).toBeGreaterThanOrEqual(2);
  });
});

describe('isSyncTap', () => {
  it('is false outside a browser or for non-elements', () => {
    expect(isSyncTap(null)).toBe(false);
    expect(isSyncTap({} as EventTarget)).toBe(false);
  });
});

describe('Drive saving after "Bring back my log"', () => {
  it('a new or wiped device gets Drive saving switched on, waiting for the next save tap', () => {
    expect(driveSyncAfterRestore(undefined, true)).toEqual({ enabled: true, pendingSync: true });
  });
  it('keeps file IDs it already knows and turns saving back on', () => {
    expect(driveSyncAfterRestore({ enabled: false, jsonId: 'abcdefghijk' }, true)).toEqual({ enabled: true, jsonId: 'abcdefghijk', pendingSync: true });
  });
  it('leaves a working connection alone', () => {
    const on = { enabled: true, jsonId: 'abcdefghijk', lastSyncAt: '2026-12-07T10:00:00Z' };
    expect(driveSyncAfterRestore(on, true)).toBe(on);
  });
  it('does nothing in a build without Google Drive', () => {
    expect(driveSyncAfterRestore(undefined, false)).toBeUndefined();
  });
});

describe('Drive restore does not withdraw the Drive permission', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules(); });

  it('reads every copy and never calls google.accounts.oauth2.revoke', async () => {
    vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'test-client.apps.googleusercontent.com');
    const revoke = vi.fn();
    const oauth2 = {
      initTokenClient: (cfg: { callback: (r: { access_token: string }) => void }) => ({
        requestAccessToken: () => cfg.callback({ access_token: 'tok' }),
      }),
      revoke,
    };
    vi.stubGlobal('window', { google: { accounts: { oauth2 } } });
    vi.resetModules();
    const { fetchDriveBackups } = await import('./driveRestore');
    const fetchImpl = vi.fn(async (url: string) => (url.includes('alt=media')
      ? new Response(JSON.stringify({ profiles: [] }))
      : new Response(JSON.stringify({ files: [{ id: 'f1', modifiedTime: '2026-12-07T00:00:00Z' }] }))));
    const out = await fetchDriveBackups(fetchImpl as unknown as typeof fetch);
    expect(out).toHaveLength(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(revoke).not.toHaveBeenCalled();
  });
});
