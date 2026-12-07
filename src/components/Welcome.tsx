import { useEffect, useState } from 'react';
import { Activity, CloudDownload } from 'lucide-react';
import type { AppState } from '../types';
import { driveSyncAfterRestore, mergeStates } from '../lib/merge';
import { isDriveConfigured } from '../sync/googleDrive';
import { normalizeState } from '../lib/storage';
import { fetchDriveBackups, isDriveRestoreConfigured, preloadDriveRestore } from '../sync/driveRestore';

interface Props {
  onStart: (n: string, a: number, kg: number) => void;
  /** A returning user on a new phone or browser: their whole log, merged from every Google Drive copy. */
  onRestored: (s: AppState) => void;
}

export default function Welcome({ onStart, onRestored }: Props) {
  const driveOn = isDriveRestoreConfigured();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (driveOn) void preloadDriveRestore().catch(() => { /* retried on tap */ }); }, [driveOn]);
  const bringBack = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const copies = (await fetchDriveBackups()).map((b) => normalizeState(b.raw)).filter((x): x is AppState => x !== null);
      if (!copies.length) { setError('No EvidenceFit data was found in your Google Drive.'); return; }
      // Newest copy first, then every older one merged in: nothing from any copy is dropped.
      const [first, ...rest] = copies;
      const merged = rest.reduce((acc, c) => mergeStates(acc, c), first);
      // Drive saving goes on here too, so what is logged next reaches Drive (signed in on the next save tap).
      onRestored({ ...merged, driveSync: driveSyncAfterRestore(undefined, isDriveConfigured()) });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read Google Drive.');
    } finally {
      setBusy(false);
    }
  };
  const [name, setName] = useState('');
  const [age, setAge] = useState('');
  const [kg, setKg] = useState('');
  const valid = name.trim() && Number(age) >= 18 && Number(age) <= 110 && Number(kg) >= 30 && Number(kg) <= 250;
  return (
    <main className="min-h-screen flex items-center justify-center p-4 bg-slate-50">
      <div className="max-w-md w-full bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
        <h1 className="flex items-center gap-2 text-2xl font-extrabold"><Activity className="w-7 h-7 text-emerald-700" /> EvidenceFit</h1>
        <p className="mt-2 text-sm text-slate-700">Log your own circuit freely. Get muscles worked, approx. calories, benefits, and tomorrow's suggestion automatically.</p>
        <form className="mt-5 space-y-3" onSubmit={(e) => { e.preventDefault(); if (valid) onStart(name.trim(), Number(age), Number(kg)); }}>
          <label className="block text-sm font-semibold">Your name<input value={name} onChange={(e) => setName(e.target.value)} className="mt-1 w-full min-h-[44px] px-3 rounded-lg border border-slate-300" /></label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-sm font-semibold">Age<input type="number" value={age} onChange={(e) => setAge(e.target.value)} className="mt-1 w-full min-h-[44px] px-3 rounded-lg border border-slate-300" /></label>
            <label className="block text-sm font-semibold">Weight (kg)<input type="number" value={kg} onChange={(e) => setKg(e.target.value)} className="mt-1 w-full min-h-[44px] px-3 rounded-lg border border-slate-300" /></label>
          </div>
          <button type="submit" disabled={!valid} className="w-full min-h-[48px] rounded-xl bg-emerald-700 text-white font-bold disabled:opacity-40">Start</button>
        </form>
        {driveOn && (
          <div className="mt-6 pt-5 border-t border-slate-200 space-y-2">
            <p className="text-base font-semibold text-slate-900">Used EvidenceFit before?</p>
            <button type="button" onClick={() => void bringBack()} disabled={busy}
              className="w-full inline-flex items-center justify-center gap-2 min-h-[48px] rounded-xl border-2 border-emerald-700 text-emerald-800 text-base font-bold disabled:opacity-60">
              <CloudDownload className="w-5 h-5" aria-hidden /> {busy ? 'Reading Google Drive…' : 'Bring back my log from Google Drive'}
            </button>
            {error && <p role="alert" className="text-base text-red-700">{error}</p>}
          </div>
        )}
      </div>
    </main>
  );
}
