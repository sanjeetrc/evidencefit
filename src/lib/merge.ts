import type { AppState, DriveSyncSettings, LoggedWorkout, Profile, ProteinItem } from '../types';

// ===== Merging two copies of the data (Drive restore and Drive sync) =====
//
// Never drops a record. Everything from both copies is kept, matched by id; on a clash the
// local copy (`base`) wins. A record deleted on purpose is remembered in `deletedIds`, so a
// merge does not bring it back from an older copy.

/** Same session saved twice under different ids (e.g. the same Gemini-app import on two devices). */
const workoutKey = (w: LoggedWorkout) =>
  `${w.date}|${w.location}|${w.entries.map((e) => `${e.name.toLowerCase()}:${e.sets}x${e.reps}${e.unit}@${e.load ?? ''}`).join(',')}`;
const proteinKey = (i: ProteinItem) => `${i.mealSlot}|${i.name.toLowerCase()}|${i.grams}`;

function mergeWorkouts(base: LoggedWorkout[], incoming: LoggedWorkout[], deleted: Set<string>): LoggedWorkout[] {
  const ids = new Set(base.map((w) => w.id));
  const keys = new Set(base.map(workoutKey));
  const out = base.filter((w) => !deleted.has(w.id));
  for (const w of incoming) {
    if (deleted.has(w.id) || ids.has(w.id) || keys.has(workoutKey(w))) continue;
    ids.add(w.id);
    keys.add(workoutKey(w));
    out.push(w);
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

function mergeProtein(base: Record<string, ProteinItem[]>, incoming: Record<string, ProteinItem[]>, deleted: Set<string>): Record<string, ProteinItem[]> {
  const out: Record<string, ProteinItem[]> = {};
  for (const date of new Set([...Object.keys(base), ...Object.keys(incoming)])) {
    const mine = (base[date] ?? []).filter((i) => !deleted.has(i.id));
    const ids = new Set(mine.map((i) => i.id));
    // Items without a matching id are only skipped when the same food is already logged that day
    // as many times as in the incoming copy (keeps two genuine eggs, avoids doubling a re-import).
    const counts = new Map<string, number>();
    for (const i of mine) counts.set(proteinKey(i), (counts.get(proteinKey(i)) ?? 0) + 1);
    const list = [...mine];
    for (const i of incoming[date] ?? []) {
      if (deleted.has(i.id) || ids.has(i.id)) continue;
      const k = proteinKey(i);
      const left = counts.get(k) ?? 0;
      if (left > 0) { counts.set(k, left - 1); continue; }
      ids.add(i.id);
      list.push(i);
    }
    if (list.length) out[date] = list;
  }
  return out;
}

const byId = <T extends { id: string }>(a: T[], b: T[]) => {
  const ids = new Set(a.map((x) => x.id));
  return [...a, ...b.filter((x) => !ids.has(x.id))];
};

/** Merge one profile from another copy into a local profile. Settings (age, target, health) stay local. */
export function mergeProfile(base: Profile, incoming: Profile): Profile {
  const deletedIds = [...new Set([...(base.deletedIds ?? []), ...(incoming.deletedIds ?? [])])];
  const deleted = new Set(deletedIds);
  return {
    ...base,
    circuitLogs: mergeWorkouts(base.circuitLogs, incoming.circuitLogs, deleted),
    proteinLogs: mergeProtein(base.proteinLogs, incoming.proteinLogs, deleted),
    safetyChecks: { ...(incoming.safetyChecks ?? {}), ...(base.safetyChecks ?? {}) },
    chatHistory: byId(base.chatHistory, incoming.chatHistory).slice(-40),
    voiceGlossary: [...base.voiceGlossary, ...incoming.voiceGlossary.filter((r) => !base.voiceGlossary.some((g) => g.from === r.from))],
    ...(deletedIds.length ? { deletedIds } : {}),
  };
}

const sameName = (a: Profile, b: Profile) => a.name.trim().toLowerCase() === b.name.trim().toLowerCase();

/**
 * Merge `incoming` into `base`. Profiles match by id, then by name, then (one profile each side) by
 * being the only one. Unmatched incoming profiles are added. This device's AI and Drive settings stay.
 */
export function mergeStates(base: AppState, incoming: AppState): AppState {
  const profiles = [...base.profiles];
  for (const p of incoming.profiles) {
    let i = profiles.findIndex((q) => q.id === p.id);
    if (i < 0) i = profiles.findIndex((q) => sameName(q, p));
    if (i < 0 && profiles.length === 1 && incoming.profiles.length === 1) i = 0;
    if (i >= 0) profiles[i] = mergeProfile(profiles[i], p);
    else profiles.push(p);
  }
  return { ...base, profiles };
}

export interface MergeCounts { sessions: number; proteinItems: number; profiles: number }

/** How much `after` holds beyond `before` (for the confirm dialog and tests). */
export function countAdded(before: AppState, after: AppState): MergeCounts {
  const sessions = (s: AppState) => s.profiles.reduce((n, p) => n + p.circuitLogs.length, 0);
  const protein = (s: AppState) => s.profiles.reduce((n, p) => n + Object.values(p.proteinLogs).reduce((m, l) => m + l.length, 0), 0);
  return {
    sessions: sessions(after) - sessions(before),
    proteinItems: protein(after) - protein(before),
    profiles: after.profiles.length - before.profiles.length,
  };
}

/** True when `after` has anything `before` lacks (so a sync must save it locally too). */
export const addsAnything = (before: AppState, after: AppState) => {
  const c = countAdded(before, after);
  return c.sessions > 0 || c.proteinItems > 0 || c.profiles > 0
    || after.profiles.some((p, i) => Object.keys(p.safetyChecks ?? {}).length !== Object.keys(before.profiles[i]?.safetyChecks ?? {}).length);
};

/** Record that a session or protein item was deleted on purpose, so merges never bring it back. */
export const withDeleted = (p: Profile, id: string): Pick<Profile, 'deletedIds'> =>
  ({ deletedIds: [...new Set([...(p.deletedIds ?? []), id])].slice(-2000) });

/** True when no profile has a single session or protein item (a new browser, or one whose data was cleared). */
export const logIsEmpty = (s: AppState) =>
  s.profiles.every((p) => p.circuitLogs.length === 0 && Object.values(p.proteinLogs).every((d) => d.length === 0));

/** "7 sessions, 19 protein entries" (empty string when nothing is added). */
export function describeAdded(add: MergeCounts): string {
  return [
    add.sessions > 0 ? `${add.sessions} session${add.sessions === 1 ? '' : 's'}` : '',
    add.proteinItems > 0 ? `${add.proteinItems} protein entr${add.proteinItems === 1 ? 'y' : 'ies'}` : '',
    add.profiles > 0 ? `${add.profiles} profile${add.profiles === 1 ? '' : 's'}` : '',
  ].filter(Boolean).join(', ');
}

/** Merge every readable copy (raw JSON from Drive) into `state`. */
export function mergeRawCopies(state: AppState, raws: unknown[], normalize: (raw: unknown) => AppState | null) {
  const copies = raws.map(normalize).filter((x): x is AppState => x !== null);
  const merged = copies.reduce((acc, c) => mergeStates(acc, c), state);
  return { copies, merged, add: countAdded(state, merged) };
}

/**
 * Drive saving after "Bring back my log": stays on, or is switched on (waiting for the next save tap to sign in),
 * so new entries on this device reach Drive. Before, a restore left it off and the next days were only ever on
 * the device, where a browser that clears site data on close then lost them.
 */
export const driveSyncAfterRestore = (current: DriveSyncSettings | undefined, configured: boolean): DriveSyncSettings | undefined =>
  !configured || current?.enabled ? current : { ...current, enabled: true, pendingSync: true };
