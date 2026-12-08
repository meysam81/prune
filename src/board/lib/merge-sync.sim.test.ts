import { beforeAll, describe, expect, test } from "vitest";
import { canonicalDoc, mergeSync } from "./merge-sync";
import { INBOX_ID, newBoard, toBoard, toDoc, type Board, type BoardDoc } from "./model";
import * as ops from "./ops";
import { boardDocSchema } from "./schema";
import { BASE, mulberry32, oracle, viewIsComplete, viewOf } from "./test-merge";

/** Problem counts by name; every count must be 0. */
type Problems = Record<string, number>;

const SKEWS = [0, 0, 0, 5_000, -5_000, 3_600_000, -3_600_000, 400 * 86_400_000];
const NAMES = ["Work", "work", "Home", "Café", "Café"];

const K = {
  differ: "devices differ after gossip",
  oracle: "converged state differs from the oracle",
  state: "final state depends on the gossip schedule",
  view: "final view depends on the gossip schedule",
  schema: "final document fails the schema",
  local: "a local document fails the schema after an op",
  shown: "a live task is missing or listed twice in the view",
  lost: "task lost (last real-time operation was live)",
  back: "task resurrected (last real-time operation was a delete)",
} as const;

const purgeReal = (b: Board): void => void ops.purgeDeleted(b);

/** The removed behaviour: a purge entry stamped from the click time. */
const purgeAtClickTime = (b: Board, now: number): void => {
  for (const [id, t] of b.tasks) {
    if (t.deletedAt === null) continue;
    b.purged.set(id, ops.stamp(t.updatedAt, now));
    b.tasks.delete(id);
  }
  for (const [id, p] of b.projects) {
    if (p.deletedAt === null || id === INBOX_ID) continue;
    b.purged.set(id, ops.stamp(p.updatedAt, now));
    b.projects.delete(id);
  }
};

interface Dev {
  doc: BoardDoc;
  skew: number;
}

/**
 * Three or four devices act with the real `ops` on skewed clocks, then the final documents
 * gossip on six schedules (pairwise and through a server); the problems found are counted.
 */
export function simulate(
  seeds: number,
  skew: boolean,
  purge: (b: Board, now: number) => void,
): Problems {
  const problems: Problems = {};
  const flag = (k: string) => void (problems[k] = (problems[k] ?? 0) + 1);
  let counter = 0;
  const nid = () => `00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`;

  for (let seed = 0; seed < seeds; seed++) {
    const r = mulberry32(seed * 7919 + 13);
    const pick = <T>(a: readonly T[]): T => a[Math.floor(r() * a.length)]!;
    const nd = 3 + (r() < 0.4 ? 1 : 0);
    let real = BASE;
    const devs: Dev[] = [];
    for (let i = 0; i < nd; i++) {
      real += 1 + Math.floor(r() * 3);
      devs.push({ doc: toDoc(newBoard()), skew: skew ? pick(SKEWS) : 0 });
    }
    let server: BoardDoc = devs[0]!.doc;
    const lastOp = new Map<string, "live" | "dead">();
    const touched = new Set<string>();
    const steps = 25 + Math.floor(r() * 25);
    const sync = (d: Dev) => {
      server = mergeSync(server, d.doc);
      d.doc = server;
    };

    for (let s = 0; s < steps; s++) {
      real += 1 + Math.floor(r() * 4);
      const d = pick(devs);
      const now = real + d.skew;
      const b = toBoard(structuredClone(d.doc));
      const before = new Map([...b.tasks].map(([k, t]) => [k, `${t.updatedAt}|${t.deletedAt}`]));
      const tasks = [...b.tasks.values()];
      const liveT = tasks.filter((t) => t.deletedAt === null).map((t) => t.id);
      const deadT = tasks.filter((t) => t.deletedAt !== null).map((t) => t.id);
      const projects = [...b.projects.values()].filter((p) => p.id !== INBOX_ID);
      const liveP = projects.filter((p) => p.deletedAt === null).map((p) => p.id);
      const deadP = projects.filter((p) => p.deletedAt !== null).map((p) => p.id);
      const x = r();
      const pids = [INBOX_ID, ...liveP];
      if (x < 0.22) {
        ops.addTask(b, { id: nid(), projectId: pick(pids), title: "t", priority: null }, now);
      } else if (x < 0.34 && liveT.length) {
        ops.editTask(b, pick(liveT), { title: pick(["a", "b", "c"]), projectId: pick(pids) }, now);
      } else if (x < 0.4 && liveT.length) {
        ops.moveTask(b, pick(liveT), pick(["doing", "done", "todo"] as const), now);
      } else if (x < 0.5 && liveT.length) {
        ops.deleteTask(b, pick(liveT), now);
      } else if (x < 0.56 && deadT.length) {
        ops.restoreTask(b, pick(deadT), now);
      } else if (x < 0.64) {
        const n = pick(NAMES);
        if (!ops.projectNameError(b, n)) ops.addProject(b, { id: nid(), name: n }, now);
      } else if (x < 0.68 && liveP.length) {
        const n = pick(NAMES);
        const id = pick(liveP);
        if (!ops.projectNameError(b, n, id)) ops.renameProject(b, id, n, now);
      } else if (x < 0.74 && liveP.length) {
        ops.deleteProject(b, pick(liveP), now);
      } else if (x < 0.77 && deadP.length) {
        ops.restoreProject(b, pick(deadP), [], now);
      } else if (x < 0.82) {
        purge(b, now);
      } else {
        sync(d);
        continue;
      }
      ops.ensureInbox(b, now);
      d.doc = toDoc(b);
      for (const [id, t] of b.tasks) {
        if (before.get(id) === `${t.updatedAt}|${t.deletedAt}`) continue;
        lastOp.set(id, t.deletedAt === null ? "live" : "dead");
        touched.add(id);
      }
      if (!boardDocSchema.safeParse(d.doc).success) flag(K.local);
    }

    const snap = devs.map((d) => structuredClone(d.doc));
    const expected = oracle([...snap, server]);
    const finals: string[] = [];
    const views: string[] = [];
    for (let k = 0; k < 6; k++) {
      const rr = mulberry32(seed * 31 + k * 1_000_003);
      const ds = structuredClone(snap);
      let srv = structuredClone(server);
      const pull = (i: number) => {
        srv = mergeSync(srv, ds[i]!);
        ds[i] = srv;
      };
      const chaos = Math.floor(rr() * 20);
      for (let q = 0; q < chaos; q++) {
        const i = Math.floor(rr() * ds.length);
        const j = Math.floor(rr() * ds.length);
        if (rr() < 0.5) {
          if (i !== j) ds[i] = mergeSync(ds[i]!, ds[j]!);
        } else pull(i);
      }
      for (let sweep = 0; sweep < 4; sweep++) {
        for (const i of [...ds.keys()].sort(() => rr() - 0.5)) pull(i);
      }
      for (let sweep = 0; sweep < 2; sweep++) {
        for (const i of ds.keys()) ds[i] = mergeSync(srv, ds[i]!);
      }
      if (new Set(ds.map(canonicalDoc)).size !== 1) flag(K.differ);
      finals.push(canonicalDoc(ds[0]!));
      views.push(JSON.stringify(viewOf(ds[0]!)));
      if (canonicalDoc(ds[0]!) !== canonicalDoc(expected)) flag(K.oracle);
      if (!boardDocSchema.safeParse(ds[0]).success) flag(K.schema);
    }
    if (new Set(finals).size > 1) flag(K.state);
    if (new Set(views).size > 1) flag(K.view);

    if (!skew) {
      for (const id of touched) {
        const t = expected.tasks.find((x) => x.id === id);
        const live = !!t && t.deletedAt === null;
        const want = lastOp.get(id) === "live";
        if (live !== want) flag(want ? K.lost : K.back);
      }
    }
    if (!viewIsComplete(expected)) flag(K.shown);
  }
  return problems;
}

describe.each([
  { name: "zero skew", skew: false },
  { name: "with skew", skew: true },
])("gossip simulation, $name", ({ skew }) => {
  let result: Problems = {};
  beforeAll(() => {
    result = simulate(300, skew, purgeReal);
  }, 60_000);

  const always = [K.differ, K.oracle, K.state, K.view, K.schema, K.local, K.shown];
  for (const key of always) test(`no problem: ${key}`, () => expect(result[key] ?? 0).toBe(0));
  if (!skew) {
    for (const key of [K.lost, K.back])
      test(`no problem: ${key}`, () => expect(result[key] ?? 0).toBe(0));
  }
});

describe("simulation teeth", () => {
  test("mutant: the old purge stamp (click time) loses tasks", () => {
    const result = simulate(300, false, purgeAtClickTime);
    expect(result[K.lost] ?? 0).toBeGreaterThan(0);
  }, 60_000);

  test("the simulation is deterministic", () => {
    expect(simulate(20, true, purgeReal)).toEqual(simulate(20, true, purgeReal));
  });
});
