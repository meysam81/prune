// Test-only helpers for the merge laws and the gossip simulation: never import from app code.
import { canonical } from "./merge";
import { canonicalDoc } from "./merge-sync";
import {
  INBOX_ID,
  iso,
  toBoard,
  type BoardDoc,
  type Project,
  type PurgeEntry,
  type Task,
  SCHEMA_VERSION,
} from "./model";
import { boardDocSchema } from "./schema";
import { effectiveProjectId, tasksInView } from "./view";

export type Rand = () => number;
export type Join = (a: BoardDoc, b: BoardDoc) => BoardDoc;
type Rec = Task | Project;

export function mulberry32(seed: number): Rand {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const BASE = Date.parse("2026-01-01T00:00:00.000Z");

const uid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const PROJECT_IDS = [uid(1), uid(2), uid(3)];
const TASK_IDS = [uid(4), uid(5), uid(6), uid(7)];

const NAMES = [
  "Work",
  "work",
  "Home",
  "Inbox",
  "inbox",
  "Café", // precomposed
  "Café", // combining accent: the same name, another normalisation
  "İ",
  "i",
];

export interface GenConfig {
  /** Offsets in ms from `BASE`. */
  times: number[];
  names: string[];
}

export const GEN_CONFIGS: Record<"wide" | "tight" | "spread", GenConfig> = {
  wide: { times: [0, 1, 2, 3, 5], names: NAMES },
  tight: { times: [0, 1], names: NAMES },
  spread: { times: [0, 1, 2, 3, 5, 1000, 86_400_000], names: NAMES },
};

const byId = (a: { id: string }, b: { id: string }): number =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
const ms = (s: string): number => Date.parse(s);

/** Reachable-ish: a purge entry and a record it removes never coexist in one document. */
function normalize(d: BoardDoc): BoardDoc {
  const at = new Map(d.purged.map((e) => [e.id, ms(e.at)]));
  const removed = (r: Rec) => at.has(r.id) && ms(r.updatedAt) <= at.get(r.id)!;
  const beats = (e: PurgeEntry) =>
    [...d.projects, ...d.tasks].some((r) => r.id === e.id && ms(r.updatedAt) > ms(e.at));
  return {
    ...d,
    projects: d.projects.filter((p) => !removed(p)),
    tasks: d.tasks.filter((t) => !removed(t)),
    purged: d.purged.filter((e) => !beats(e)),
  };
}

/** A schema-valid document drawn from small pools, so ids, names and timestamps collide often. */
export function genDoc(r: Rand, cfg: GenConfig, normalized: boolean): BoardDoc {
  const pick = <T>(a: readonly T[]): T => a[Math.floor(r() * a.length)]!;
  const T = () => BASE + pick(cfg.times);
  const projects: Project[] = [];
  const mk = (id: string, name: string): Project => {
    const c = T();
    const u = Math.max(c, T());
    return {
      id,
      name,
      createdAt: iso(c),
      updatedAt: iso(u),
      deletedAt: r() < 0.3 ? (r() < 0.8 ? iso(u) : iso(Math.max(c, T()))) : null,
    };
  };
  if (r() < 0.9) {
    const p = mk(INBOX_ID, "Inbox");
    if (r() < 0.8) p.deletedAt = null;
    projects.push(p);
  }
  for (const id of PROJECT_IDS) if (r() < 0.55) projects.push(mk(id, pick(cfg.names)));
  const tasks: Task[] = [];
  const pids = [INBOX_ID, ...PROJECT_IDS];
  for (const id of TASK_IDS) {
    if (r() >= 0.65) continue;
    const c = T();
    const u = Math.max(c, T());
    const done = r() < 0.2;
    tasks.push({
      id,
      projectId: pick(pids),
      title: pick(["a", "b"]),
      body: "",
      priority: null,
      status: done ? "done" : "todo",
      createdAt: iso(c),
      updatedAt: iso(u),
      startedAt: null,
      completedAt: done ? iso(c) : null,
      deletedAt: r() < 0.25 ? iso(u) : null,
      due: r() < 0.3 ? pick(["2026-12-15", "2026-12-16", "2027-01-01"]) : null,
    });
  }
  const purged: PurgeEntry[] = [];
  for (const id of [...PROJECT_IDS, ...TASK_IDS]) if (r() < 0.2) purged.push({ id, at: iso(T()) });
  const d: BoardDoc = { schemaVersion: SCHEMA_VERSION, projects, tasks, purged };
  return normalized ? normalize(d) : d;
}

/**
 * The expected join, written independently of `mergeSync`: per id the record with the
 * greatest `updatedAt` (ties: greater canonical JSON); an entry's `at` is the greatest
 * over the inputs; a record lives iff no entry or `updatedAt > at`, otherwise the entry stays.
 */
export function oracle(docs: BoardDoc[]): BoardDoc {
  const best = new Map<string, Rec>();
  const isProject = new Set<string>();
  const at = new Map<string, string>();
  for (const d of docs) {
    for (const [group, rs] of [
      ["p", d.projects],
      ["t", d.tasks],
    ] as const) {
      for (const r of rs) {
        if (group === "p") isProject.add(r.id);
        const cur = best.get(r.id);
        if (
          !cur ||
          ms(r.updatedAt) > ms(cur.updatedAt) ||
          (ms(r.updatedAt) === ms(cur.updatedAt) && canonical(r) > canonical(cur))
        )
          best.set(r.id, r);
      }
    }
    for (const e of d.purged) {
      const prev = at.get(e.id);
      if (prev === undefined || ms(e.at) > ms(prev)) at.set(e.id, e.at);
    }
  }
  const projects: Project[] = [];
  const tasks: Task[] = [];
  const purged: PurgeEntry[] = [];
  for (const id of new Set([...best.keys(), ...at.keys()])) {
    const r = best.get(id);
    const a = at.get(id);
    if (r && (a === undefined || ms(r.updatedAt) > ms(a))) {
      if (isProject.has(id)) projects.push(r as Project);
      else tasks.push(r as Task);
    } else if (a !== undefined) purged.push({ id, at: a });
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    projects: projects.sort(byId),
    tasks: tasks.sort(byId),
    purged: purged.sort(byId),
  };
}

/** What the screen shows: per bucket (the Inbox and every live project) the live task ids. */
export function viewOf(doc: BoardDoc): { bucket: string; taskIds: string[] }[] {
  const b = toBoard(doc);
  const buckets = new Set<string>([INBOX_ID]);
  for (const p of b.projects.values()) if (p.deletedAt === null) buckets.add(p.id);
  return [...buckets].sort().map((bucket) => ({
    bucket,
    taskIds: tasksInView(b, bucket)
      .map((t) => t.id)
      .sort(),
  }));
}

/** Every live task is in exactly the bucket `effectiveProjectId` names. */
export function viewIsComplete(doc: BoardDoc): boolean {
  const b = toBoard(doc);
  const shown = viewOf(doc)
    .flatMap((v) => v.taskIds)
    .sort();
  const live = [...b.tasks.values()].filter((t) => t.deletedAt === null);
  const want = live.map((t) => t.id).sort();
  const inBucket = live.every((t) =>
    viewOf(doc).some((v) => v.bucket === effectiveProjectId(b, t) && v.taskIds.includes(t.id)),
  );
  return JSON.stringify(shown) === JSON.stringify(want) && inBucket;
}

const same = (a: BoardDoc, b: BoardDoc): boolean => canonicalDoc(a) === canonicalDoc(b);

const recKey = (r: Rec): string => canonical(r);

function permutations<T>(xs: T[]): T[][] {
  return xs.length <= 1
    ? [xs]
    : xs.flatMap((x, i) =>
        permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]),
      );
}

type Law = (join: Join, docs: BoardDoc[]) => boolean;

/** Each law reads the first documents it needs: 1, 2 or 3 (`four documents` reads 4). */
export const LAWS: Record<string, Law> = {
  commutative: (j, [a, b]) => same(j(a!, b!), j(b!, a!)),
  associative: (j, [a, b, c]) => same(j(j(a!, b!), c!), j(a!, j(b!, c!))),
  "associative over every order of three": (j, [a, b, c]) => {
    const want = canonicalDoc(j(j(a!, b!), c!));
    return permutations([a!, b!, c!]).every(([p, q, r]) => canonicalDoc(j(j(p!, q!), r!)) === want);
  },
  idempotent: (j, [a, b]) => {
    const m = j(a!, b!);
    return same(j(m, m), m) && same(j(m, a!), m) && same(j(m, b!), m);
  },
  "idempotent on raw input": (j, [a]) => {
    const n = j(a!, a!);
    return same(j(n, a!), n) && same(j(n, n), n);
  },
  schema: (j, [a, b]) => boardDocSchema.safeParse(j(a!, b!)).success,
  provenance: (j, [a, b, c]) => {
    const m = j(j(a!, b!), c!);
    const ins = [a!, b!, c!];
    const recs = new Set(ins.flatMap((d) => [...d.projects, ...d.tasks].map(recKey)));
    const ats = new Set(ins.flatMap((d) => d.purged.map((e) => `${e.id}@${e.at}`)));
    return (
      [...m.projects, ...m.tasks].every((r) => recs.has(recKey(r))) &&
      m.purged.every((e) => ats.has(`${e.id}@${e.at}`))
    );
  },
  oracle: (j, [a, b, c]) => same(j(j(a!, b!), c!), oracle([a!, b!, c!])),
  "no entry beside a record it removes": (j, [a, b]) => {
    const m = j(a!, b!);
    return m.purged.every((e) => ![...m.projects, ...m.tasks].some((r) => r.id === e.id));
  },
  "four documents": (j, docs) => {
    const [a, b, c, d] = docs as [BoardDoc, BoardDoc, BoardDoc, BoardDoc];
    const want = canonicalDoc(oracle(docs));
    return (
      permutations(docs).every((p) => canonicalDoc(p.reduce((x, y) => j(x, y))) === want) &&
      canonicalDoc(j(j(a, b), j(c, d))) === want &&
      canonicalDoc(j(a, j(b, j(c, d)))) === want
    );
  },
};

/**
 * Names of the laws `join` breaks on `docs` (3 documents, or 4 for "four documents").
 * `only` limits the check to those laws.
 */
export function lawFailures(join: Join, docs: BoardDoc[], only?: string[]): string[] {
  const names =
    only ?? Object.keys(LAWS).filter((n) => (n === "four documents") === (docs.length === 4));
  return names.filter((n) => !LAWS[n]!(join, docs));
}
