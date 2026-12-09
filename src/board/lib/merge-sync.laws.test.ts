import { afterEach, describe, expect, test, vi } from "vitest";
import { canonical } from "./merge";
import { canonicalDoc, mergeSync } from "./merge-sync";
import {
  INBOX_ID,
  iso,
  type BoardDoc,
  type Project,
  type PurgeEntry,
  type Task,
  SCHEMA_VERSION,
} from "./model";
import { BASE, GEN_CONFIGS, LAWS, genDoc, lawFailures, mulberry32, type Join } from "./test-merge";

afterEach(() => {
  vi.useRealTimers();
});

interface Case {
  label: string;
  docs: BoardDoc[];
}

const CONFIGS = Object.keys(GEN_CONFIGS) as (keyof typeof GEN_CONFIGS)[];
const TRIPLES_PER_CONFIG = 1000; // per raw and per normalized: 6000 triples
const QUADS_PER_CONFIG = 500; // 1500 quadruples

/** One corpus for every law, built once and seeded. */
function build(): { triples: Case[]; quads: Case[] } {
  const triples: Case[] = [];
  const quads: Case[] = [];
  for (const cfg of CONFIGS) {
    for (const normalized of [false, true]) {
      const r = mulberry32(normalized ? 1235 : 1234);
      for (let i = 0; i < TRIPLES_PER_CONFIG; i++) {
        const docs = [0, 1, 2].map(() => genDoc(r, GEN_CONFIGS[cfg], normalized));
        triples.push({ label: `${cfg}/${normalized ? "norm" : "raw"}/#${i}`, docs });
      }
      const q = mulberry32(normalized ? 4321 : 4320);
      for (let i = 0; i < QUADS_PER_CONFIG / 2; i++) {
        const docs = [0, 1, 2, 3].map(() => genDoc(q, GEN_CONFIGS[cfg], normalized));
        quads.push({ label: `${cfg}/${normalized ? "norm" : "raw"}/#${i}`, docs });
      }
    }
  }
  return { triples, quads };
}

const { triples, quads } = build();

/** The case labels on which `join` breaks `law`. */
function broken(join: Join, law: string, cases: Case[]): string[] {
  return cases.filter((c) => lawFailures(join, c.docs, [law]).length > 0).map((c) => c.label);
}

describe("mergeSync laws (seeded corpus)", () => {
  test("commutative: join(a,b) equals join(b,a)", () => {
    expect(broken(mergeSync, "commutative", triples)).toEqual([]);
  });

  test("associative: join(join(a,b),c) equals join(a,join(b,c))", () => {
    expect(broken(mergeSync, "associative", triples)).toEqual([]);
  });

  test("associative over every order of three documents (six left folds)", () => {
    expect(broken(mergeSync, "associative over every order of three", triples)).toEqual([]);
  });

  test("four documents: all 24 left folds, ((a,b),(c,d)) and (a,(b,(c,d))) equal the oracle", () => {
    expect(broken(mergeSync, "four documents", quads)).toEqual([]);
  });

  test("idempotent: join(m,m) = m, and join(m,a) = join(m,b) = m for m = join(a,b)", () => {
    expect(broken(mergeSync, "idempotent", triples)).toEqual([]);
  });

  test("idempotent on raw input: join(join(a,a),a) = join(a,a)", () => {
    expect(broken(mergeSync, "idempotent on raw input", triples)).toEqual([]);
  });

  test("the output passes boardDocSchema", () => {
    expect(broken(mergeSync, "schema", triples)).toEqual([]);
  });

  test("provenance: every record appears verbatim in an input, no timestamp is new, every purge entry appears in an input", () => {
    expect(broken(mergeSync, "provenance", triples)).toEqual([]);
  });

  test("the output equals the per-id-maximum oracle", () => {
    expect(broken(mergeSync, "oracle", triples)).toEqual([]);
  });

  test("no purge entry coexists with a record it removes", () => {
    expect(broken(mergeSync, "no entry beside a record it removes", triples)).toEqual([]);
  });

  test("no clock: the same output at two system times", () => {
    const sample = triples.filter((_, i) => i % 60 === 0).slice(0, 100);
    expect(sample).toHaveLength(100);
    const at = (t: number): string[] => {
      vi.useFakeTimers();
      vi.setSystemTime(t);
      const out = sample.map((c) =>
        canonicalDoc(mergeSync(mergeSync(c.docs[0]!, c.docs[1]!), c.docs[2]!)),
      );
      vi.useRealTimers();
      return out;
    };
    expect(at(0)).toEqual(at(BASE + 365 * 86_400_000));
  });

  test("the corpus exercises every input class", () => {
    const n = { purgeVsRecord: 0, equalDiffers: 0, oneSided: 0, tombstones: 0, inboxCreated: 0 };
    for (const { docs } of triples) {
      const recs = (d: BoardDoc) => [...d.projects, ...d.tasks];
      for (const d of docs)
        for (const e of d.purged)
          for (const o of docs) if (recs(o).some((r) => r.id === e.id)) n.purgeVsRecord++;
      const seen = new Map<string, string[]>();
      for (const d of docs)
        for (const r of recs(d)) seen.set(r.id, [...(seen.get(r.id) ?? []), canonical(r)]);
      for (const [, versions] of seen) if (versions.length === 1) n.oneSided++;
      for (const d of docs)
        n.tombstones += recs(d).filter((r) => r.deletedAt !== null).length > 0 ? 1 : 0;
      const all = docs.flatMap(recs);
      for (let i = 0; i < all.length; i++)
        for (let j = i + 1; j < all.length; j++)
          if (
            all[i]!.id === all[j]!.id &&
            all[i]!.updatedAt === all[j]!.updatedAt &&
            canonical(all[i]!) !== canonical(all[j]!)
          )
            n.equalDiffers++;
      const created = new Set(
        docs.flatMap((d) => d.projects.filter((p) => p.id === INBOX_ID).map((p) => p.createdAt)),
      );
      if (created.size > 1) n.inboxCreated++;
    }
    for (const v of Object.values(n)) expect(v).toBeGreaterThanOrEqual(100);
  });
});

describe("mergeSync laws have teeth (mutants must fail)", () => {
  const sample = triples.slice(0, 500);
  const orphan = (d: BoardDoc, t: Task): boolean => {
    const p = d.projects.find((x) => x.id === t.projectId);
    return t.deletedAt === null && (!p || p.deletedAt !== null);
  };

  test("mutant: re-homing orphans with a derived timestamp is caught", () => {
    const mutant: Join = (a, b) => {
      const m = mergeSync(a, b);
      return {
        ...m,
        tasks: m.tasks.map((t) =>
          orphan(m, t)
            ? { ...t, projectId: INBOX_ID, updatedAt: iso(Date.parse(t.updatedAt) + 1) }
            : t,
        ),
      };
    };
    expect(sample.flatMap((c) => lawFailures(mutant, c.docs)).length).toBeGreaterThan(0);
  });

  test("mutant: the first purge entry wins is caught", () => {
    const mutant: Join = (a, b) =>
      mergeSync(a, {
        ...b,
        purged: b.purged.map((e) => a.purged.find((x) => x.id === e.id) ?? e),
      });
    expect(sample.flatMap((c) => lawFailures(mutant, c.docs)).length).toBeGreaterThan(0);
  });

  test("every law is registered and passes on the real join for a sample", () => {
    expect(Object.keys(LAWS)).toHaveLength(10);
    expect(lawFailures(mergeSync, sample[0]!.docs)).toEqual([]);
  });
});

// ---- Named cases (purge against edit, revive, clock skew) ----

const t = (n: number) => iso(BASE + n);
const T1 = "00000000-0000-4000-8000-000000000004";
const inbox = (c = 0): Project => ({
  id: INBOX_ID,
  name: "Inbox",
  createdAt: t(c),
  updatedAt: t(c),
  deletedAt: null,
});
const task = (u: number, o: Partial<Task> = {}): Task => ({
  id: T1,
  projectId: INBOX_ID,
  title: "a",
  body: "",
  priority: null,
  status: "todo",
  createdAt: t(0),
  updatedAt: t(u),
  startedAt: null,
  completedAt: null,
  deletedAt: null,
  due: null,
  ...o,
});
const doc = (o: Partial<BoardDoc> = {}): BoardDoc => ({
  schemaVersion: SCHEMA_VERSION,
  projects: [inbox()],
  tasks: [],
  purged: [],
  ...o,
});
const entry = (at: number): PurgeEntry => ({ id: T1, at: t(at) });
const tomb = (u: number) => task(u, { deletedAt: t(u) });
const view = (d: BoardDoc) => ({
  tasks: d.tasks.map((x) => `${x.updatedAt}${x.deletedAt ? " dead" : ""}`),
  purged: d.purged.map((e) => e.at),
});

describe("mergeSync named cases", () => {
  const A = doc({ tasks: [tomb(3)] });
  const purged = doc({ purged: [entry(3)] });

  test("a tombstone and its own entry tie: the task is dropped, the entry kept", () => {
    expect(view(mergeSync(A, purged))).toEqual({ tasks: [], purged: [t(3)] });
  });

  test("an entry then a later edit: the task is back, the entry dropped", () => {
    expect(view(mergeSync(purged, doc({ tasks: [task(4)] })))).toEqual({
      tasks: [t(4)],
      purged: [],
    });
  });

  test("an entry then an earlier edit: dropped", () => {
    expect(view(mergeSync(purged, doc({ tasks: [task(2)] })))).toEqual({
      tasks: [],
      purged: [t(3)],
    });
  });

  test("an edit at exactly the entry's time: the purge wins", () => {
    expect(view(mergeSync(purged, doc({ tasks: [task(3)] })))).toEqual({
      tasks: [],
      purged: [t(3)],
    });
  });

  const back = mergeSync(purged, doc({ tasks: [task(4)] }));

  test("after a revive, an older copy arrives: stays live", () => {
    expect(view(mergeSync(back, doc({ tasks: [task(1)] }))).tasks).toEqual([t(4)]);
  });

  test("after a revive, an equal or older entry arrives: stays live", () => {
    expect(view(mergeSync(back, purged))).toEqual({ tasks: [t(4)], purged: [] });
    expect(view(mergeSync(back, doc({ purged: [entry(2)] })))).toEqual({
      tasks: [t(4)],
      purged: [],
    });
  });

  test("after a revive, a newer tombstone with its own entry: dropped, entry kept", () => {
    const r = mergeSync(back, doc({ tasks: [tomb(5)], purged: [entry(5)] }));
    expect(view(r)).toEqual({ tasks: [], purged: [t(5)] });
  });

  test("after a revive, a stale tombstone copy arrives: stays live", () => {
    expect(view(mergeSync(back, A)).tasks).toEqual([t(4)]);
  });

  test("the dropped entry is associative: (X+Y)+Z equals X+(Y+Z)", () => {
    const Y = doc({ tasks: [task(4)] });
    const Z = doc({ tasks: [tomb(3)] });
    expect(canonicalDoc(mergeSync(mergeSync(purged, Y), Z))).toBe(
      canonicalDoc(mergeSync(purged, mergeSync(Y, Z))),
    );
  });

  const H = 3_600_000;

  test("a device whose clock is 3 hours ahead wins a concurrent edit (last write wins, by design)", () => {
    const f = doc({ tasks: [{ ...task(0), title: "F", updatedAt: iso(BASE + 3 * H) }] });
    const b = doc({ tasks: [{ ...task(0), title: "B", updatedAt: iso(BASE + H) }] });
    expect(mergeSync(f, b).tasks[0]!.title).toBe("F");
    expect(mergeSync(b, f).tasks[0]!.title).toBe("F");
  });

  test("a purge stamped by a clock 24 hours ahead beats a concurrent edit made an hour later (documented limit)", () => {
    const fast = doc({ purged: [{ id: T1, at: iso(BASE + 24 * H) }] });
    const edit = doc({ tasks: [{ ...task(0), updatedAt: iso(BASE + H) }] });
    expect(mergeSync(fast, edit).tasks).toEqual([]);
    expect(mergeSync(edit, fast).tasks).toEqual([]);
  });
});
