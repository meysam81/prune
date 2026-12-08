import { expect, test } from "vitest";
import { INBOX_ID, iso } from "./model";
import { boardOf, DAY, makeProject, makeTask, T0 } from "./test-fixtures";
import {
  columnTasks,
  compareDone,
  compareOpen,
  completedInView,
  effectiveProjectId,
  liveProjects,
  tasksInView,
} from "./view";

const ids = (ts: { id: string }[]) => ts.map((t) => t.id);

test("open order: priority, null last, older first, id breaks ties", () => {
  const p5 = makeTask({ id: "a", priority: 5 });
  const p0 = makeTask({ id: "b", priority: 0 });
  const none = makeTask({ id: "c", priority: null });
  const old = makeTask({ id: "d", priority: 5, createdAt: iso(T0 - DAY) });
  const tieA = makeTask({ id: "e", priority: 2 });
  const tieB = makeTask({ id: "f", priority: 2 });
  const sorted = [tieB, none, p5, tieA, old, p0].sort(compareOpen);
  expect(ids(sorted)).toEqual(["b", "e", "f", "d", "a", "c"]);
});

test("done order: newest completion first, id breaks ties", () => {
  const a = makeTask({ id: "a", completedAt: iso(T0) });
  const b = makeTask({ id: "b", completedAt: iso(T0 + DAY) });
  const c = makeTask({ id: "c", completedAt: iso(T0) });
  expect(ids([a, c, b].sort(compareDone))).toEqual(["b", "a", "c"]);
});

test("a task in a deleted project lives in the inbox view", () => {
  const gone = makeProject({ id: "p1", deletedAt: iso(T0) });
  const live = makeProject({ id: "p2" });
  const t1 = makeTask({ id: "t1", projectId: "p1" });
  const t2 = makeTask({ id: "t2", projectId: "p2" });
  const t3 = makeTask({ id: "t3", projectId: "missing" });
  const b = boardOf([t1, t2, t3], [gone, live]);
  expect(effectiveProjectId(b, t1)).toBe(INBOX_ID);
  expect(effectiveProjectId(b, t2)).toBe("p2");
  expect(effectiveProjectId(b, t3)).toBe(INBOX_ID);
  expect(ids(tasksInView(b, INBOX_ID)).sort()).toEqual(["t1", "t3"]);
  expect(ids(tasksInView(b, "p1"))).toEqual([]);
  expect(ids(tasksInView(b, "p2"))).toEqual(["t2"]);
  expect(ids(tasksInView(b, "all")).sort()).toEqual(["t1", "t2", "t3"]);
});

test("tasksInView skips deleted tasks", () => {
  const b = boardOf([makeTask({ id: "x", deletedAt: iso(T0) }), makeTask({ id: "y" })]);
  expect(ids(tasksInView(b, "all"))).toEqual(["y"]);
});

test("columnTasks sorts open columns by priority and done by completion", () => {
  const b = boardOf([
    makeTask({ id: "a", status: "todo", priority: 3 }),
    makeTask({ id: "b", status: "todo", priority: 1 }),
    makeTask({ id: "c", status: "doing" }),
    makeTask({ id: "d", status: "done", completedAt: iso(T0) }),
    makeTask({ id: "e", status: "done", completedAt: iso(T0 + DAY) }),
  ]);
  expect(ids(columnTasks(b, "all", "todo"))).toEqual(["b", "a"]);
  expect(ids(columnTasks(b, "all", "doing"))).toEqual(["c"]);
  expect(ids(columnTasks(b, "all", "done"))).toEqual(["e", "d"]);
});

test("liveProjects is A-Z ignoring case, without Inbox or deleted", () => {
  const b = boardOf(
    [],
    [
      makeProject({ id: "1", name: "banana" }),
      makeProject({ id: "2", name: "Apple" }),
      makeProject({ id: "3", name: "cherry", deletedAt: iso(T0) }),
      makeProject({ id: "4", name: "Cherry" }),
    ],
  );
  expect(liveProjects(b).map((p) => p.name)).toEqual(["Apple", "banana", "Cherry"]);
});

test("completedInView includes deleted completed tasks and honours the view", () => {
  const gone = makeProject({ id: "p1", deletedAt: iso(T0) });
  const live = makeProject({ id: "p2" });
  const b = boardOf(
    [
      makeTask({ id: "a", completedAt: iso(T0), deletedAt: iso(T0) }),
      makeTask({ id: "b", completedAt: iso(T0), projectId: "p1" }),
      makeTask({ id: "c", completedAt: iso(T0), projectId: "p2" }),
      makeTask({ id: "d" }),
    ],
    [gone, live],
  );
  expect(ids(completedInView(b, INBOX_ID)).sort()).toEqual(["a", "b"]);
  expect(ids(completedInView(b, "p2"))).toEqual(["c"]);
  expect(ids(completedInView(b, "all")).sort()).toEqual(["a", "b", "c"]);
});

test("liveProjects lists two projects with the same name in id order, whatever the Map order", () => {
  const p = makeProject({ id: "p", name: "Work" });
  const q = makeProject({ id: "q", name: "work" });
  expect(ids(liveProjects(boardOf([], [q, p])))).toEqual(["p", "q"]);
  expect(ids(liveProjects(boardOf([], [p, q])))).toEqual(["p", "q"]);
});

test("tasksInView counts a project's live tasks exactly as the old dialog rule did", () => {
  const work = makeProject({ id: "p", name: "Work" });
  const gone = makeProject({ id: "g", name: "Old", deletedAt: iso(T0), updatedAt: iso(T0) });
  const mine = makeTask({ id: "a", projectId: "p" });
  const dead = makeTask({ id: "b", projectId: "p", deletedAt: iso(T0) });
  const other = makeTask({ id: "c", projectId: INBOX_ID });
  const orphan = makeTask({ id: "d", projectId: "g" });
  const b = boardOf([mine, dead, other, orphan], [work, gone]);
  const old = [...b.tasks.values()].filter((t) => t.projectId === "p" && t.deletedAt === null);
  expect(tasksInView(b, "p")).toHaveLength(1);
  expect(tasksInView(b, "p")).toEqual(old);
  expect(ids(tasksInView(b, INBOX_ID))).toEqual(["c", "d"]);
  expect(tasksInView(b, "g")).toEqual([]);
});
