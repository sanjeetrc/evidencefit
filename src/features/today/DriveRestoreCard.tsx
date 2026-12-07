import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { CloudDownload } from 'lucide-react';
import { describeAdded, driveSyncAfterRestore, logIsEmpty, mergeRawCopies, mergeStates } from '../../lib/merge';
import { isDriveConfigured } from '../../sync/googleDrive';
import { normalizeState, PRE_RESTORE_KEY } from '../../lib/storage';
import { fetchDriveBackups, isDriveRestoreConfigured, preloadDriveRestore } from '../../sync/driveRestore';
import type { AppState, ShowToast } from '../../types';

interface Props {
  state: AppState;
  setState: Dispatch<SetStateAction<AppState | null>>;
  showToast: ShowToast;
}

/**
 * Top-of-Today card on an empty device: one tap reads every EvidenceFit copy in Google Drive and merges them in.
 * Google needs that one tap to open its sign-in window; nothing on this device is removed (it is empty anyway,
 * and an undo copy is kept).
 */
export default function DriveRestoreCard({ state, setState, showToast }: Props) {
  // Only on a device (or browser) with nothing logged.
  const offered = isDriveRestoreConfigured() && logIsEmpty(state);
  const [busy, setBusy] = useState(false);
  const [hidden, setHidden] = useState(false);
  useEffect(() => { if (offered) void preloadDriveRestore().catch(() => { /* retried on tap */ }); }, [offered]);
  if (!offered || hidden) return null;

  const bringBack = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const backups = await fetchDriveBackups();
      const { copies, add } = mergeRawCopies(state, backups.map((b) => b.raw), normalizeState);
      const parts = describeAdded(add);
      if (!parts) { showToast('Google Drive has no saved sessions or protein yet.'); setHidden(true); return; }
      try { localStorage.setItem(PRE_RESTORE_KEY, JSON.stringify(state)); } catch { /* storage full */ }
      setState((prev) => {
        if (!prev) return prev;
        const merged = copies.reduce((acc, c) => mergeStates(acc, c), prev);
        return { ...merged, driveSync: driveSyncAfterRestore(prev.driveSync, isDriveConfigured()) };
      });
      showToast(`Your log is back: added ${parts} from Google Drive.`);
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Could not read Google Drive.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-2xl border-2 border-emerald-600 bg-emerald-50 p-4 space-y-3" aria-label="Bring back your log">
      <p className="flex items-start gap-2 text-base font-bold text-emerald-950">
        <CloudDownload className="w-6 h-6 shrink-0" aria-hidden />
        Nothing is logged on this device yet.
      </p>
      <p className="text-base text-emerald-950">
        If you've used EvidenceFit before, your log is saved in Google Drive. Tap below to bring it all back. Nothing is deleted.
      </p>
      <div className="flex flex-col sm:flex-row gap-2">
        <button type="button" onClick={() => void bringBack()} disabled={busy}
          className="flex-1 inline-flex items-center justify-center gap-2 min-h-[48px] rounded-xl bg-emerald-700 text-white text-base font-bold disabled:opacity-60">
          <CloudDownload className="w-5 h-5" aria-hidden /> {busy ? 'Reading Google Drive…' : 'Bring back my log from Google Drive'}
        </button>
        <button type="button" onClick={() => setHidden(true)}
          className="min-h-[48px] px-4 rounded-xl border-2 border-emerald-600 bg-white text-base font-bold text-emerald-950">
          I'm new, hide this
        </button>
      </div>
    </section>
  );
}
