import { defineStore } from "pinia";
import { computed, ref, shallowRef, toRaw } from "vue";
import { DAMAGED_PREFIX, KEYS, browserKV, listDamaged, type KV } from "../lib/kv";
import {
  canonicalDoc,
  mergeImport,
  mergeSync,
  mergeSyncInto,
  undoImport,
  type ImportMerge,
} from "../lib/merge-sync";
import { browserDesktop, type DesktopApi, type DesktopPermission } from "../lib/desktop";
import { datedOpenTasks, dueCounts, isDueDate, nextDueDate } from "../lib/due";
import { buildIcs } from "../lib/ics";
import { MSG } from "../lib/messages";
import { IMPORT_HOLD_MS, clearHold, setHold } from "../../sync/hold";
import { readMarker } from "../../sync/marker";
import {
  DEFAULT_PREFS,
  INBOX_ID,
  iso,
  toDoc,
  type Board,
  type BoardDoc,
  type Prefs,
  type Priority,
  type Status,
  type Task,
} from "../lib/model";
import * as ops from "../lib/ops";
import { parseQuickAdd, titleValid } from "../lib/quickadd";
import {
  commit,
  loadBoard,
  loadPrefs,
  savePrefs,
  type Change,
  type ReadonlyReason,
} from "../lib/storage";
import { doneThisWeek, localDate, nextLocalMidnight } from "../lib/time";
import { exportDoc, parseImport } from "../lib/transfer";
import { columnTasks, completedInView, liveProjects as listLiveProjects } from "../lib/view";

export interface Toast {
  id: number;
  text: string;
  undo?: () => void;
  /** Set on a task delete: the toast region moves keyboard focus to this toast's Undo. */
  focus?: boolean;
}

export interface StoreDeps {
  kv?: KV;
  now?: () => number;
  uuid?: () => string;
  persist?: () => Promise<boolean>;
  /**
   * The device clock, for "today". Never falls back to `now`: with sync on, `now` may carry the
   * server offset, and a due date is the date on this device's wall clock.
   */
  deviceNow?: () => number;
  /** Desktop notifications; the browser's by default. */
  desktop?: DesktopApi;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const UNDO_MS = 5000;
const IMPORT_UNDO_MS = 10_000;
const NOTICE_MS = 5000;
const REMINDER_AFTER_MS = 7 * DAY_MS;

const unavailable = (): never => {
  throw new DOMException("Storage is unavailable.", "SecurityError");
};

/** Every call throws, so `loadBoard` reports "blocked". */
const blockedKV: KV = {
  get: unavailable,
  set: unavailable,
  remove: unavailable,
  keys: unavailable,
};

/** Reading `window.localStorage` itself throws when site data is blocked. */
function defaultKV(): KV {
  try {
    return browserKV(window.localStorage);
  } catch {
    return blockedKV;
  }
}

const defaultPersist = (): Promise<boolean> =>
  navigator.storage?.persist?.() ?? Promise.resolve(false);

/** "all" and Inbox are always valid; a project id only while that project is live. */
function viewIsLive(b: Board, view: string): boolean {
  if (view === "all" || view === INBOX_ID) return true;
  const p = b.projects.get(view);
  return p !== undefined && p.deletedAt === null;
}

function hasLiveTask(b: Board): boolean {
  for (const t of b.tasks.values()) if (t.deletedAt === null) return true;
  return false;
}

/** Any task, or any project besides Inbox, deleted ones included: something worth exporting. */
function hasRecords(b: Board): boolean {
  return b.tasks.size > 0 || [...b.projects.keys()].some((id) => id !== INBOX_ID);
}

/** What a sync merge reports; the engine decides what each failure means. */
export type MergeOutcome =
  | { kind: "changed" }
  | { kind: "unchanged" }
  | { kind: "failed"; reason: "reload" | "full" | "blocked" | "invalid" | "readonly" };

type ApplyResult =
  { ok: true } | { ok: false; reason: "full" | "blocked" | "invalid" | "reload" | "readonly" };

export const useBoardStore = defineStore("board", () => {
  let kv: KV = blockedKV;
  let now: () => number = Date.now;
  let uuid: () => string = () => crypto.randomUUID();
  let persist: () => Promise<boolean> = defaultPersist;
  let deviceNow: () => number = () => Date.now();
  let desktop: DesktopApi = browserDesktop();
  /** The text this tab last loaded or wrote: `commit` reuses `board` while storage still holds it. */
  let raw: string | null = null;
  let persistAsked = false;
  let toastSeq = 0;
  const changeListeners = new Set<() => void>();

  // Never deep-reactive: `commit` structuredClones the board, which throws on a Vue proxy.
  const board = shallowRef<Board>({ projects: new Map(), tasks: new Map(), purged: new Map() });
  const prefs = ref<Prefs>({ ...DEFAULT_PREFS });
  const readonly = ref<{ reason: ReadonlyReason; download: string | null } | null>(null);
  const storageFull = ref(false);
  const damaged = ref<string[]>([]);
  const downloadedDamaged = ref(new Set<string>());
  const toasts = ref<Toast[]>([]);
  /** The one "today" every card reads: the device's local date, `YYYY-MM-DD`. */
  const today = ref(localDate(Date.now()));
  /** The reminder's text, frozen when it was shown; null once dismissed or a new day began. */
  const dueNotice = ref<string | null>(null);
  /** `Notification.permission` is not reactive: kept here, refreshed on init, wake and the click. */
  const permission = ref<DesktopPermission>("unsupported");
  const desktopSupported = computed(() => permission.value !== "unsupported");
  const desktopOn = computed(() => prefs.value.remind && permission.value === "granted");

  const canEdit = computed(() => readonly.value === null);
  const liveProjects = computed(() => listLiveProjects(board.value));
  const viewLabel = computed(() => {
    const view = prefs.value.view;
    if (view === "all") return MSG.allProjects;
    if (view === INBOX_ID) return MSG.inbox;
    return board.value.projects.get(view)?.name ?? MSG.allProjects;
  });
  const columns = computed<Record<Status, Task[]>>(() => {
    const view = prefs.value.view;
    return {
      todo: columnTasks(board.value, view, "todo"),
      doing: columnTasks(board.value, view, "doing"),
      done: columnTasks(board.value, view, "done"),
    };
  });
  const openCount = computed(() => columns.value.todo.length + columns.value.doing.length);
  // ponytail: getters that read now() refresh on a board or prefs change, not when the clock alone
  // crosses a week or the 7-day mark; an interval tick would keep a long-open tab current.
  const doneThisWeekCount = computed(() =>
    doneThisWeek(completedInView(board.value, prefs.value.view), now()),
  );
  const exportReminder = computed(() => {
    if (!hasLiveTask(board.value)) return null;
    const last = prefs.value.lastExportAt;
    if (last === null) return MSG.exportReminder(null);
    const elapsed = now() - Date.parse(last);
    return elapsed > REMINDER_AFTER_MS ? MSG.exportReminder(Math.floor(elapsed / DAY_MS)) : null;
  });
  const dueExportCount = computed(() => datedOpenTasks(board.value.tasks.values()).length);
  const pendingPurge = computed(() => ops.deletedCounts(board.value));

  /** The view fallback lives in memory only; only explicit view changes are saved. */
  function fallBack(): void {
    if (!viewIsLive(board.value, prefs.value.view)) prefs.value = { ...prefs.value, view: "all" };
  }

  function setBoard(next: Board, nextRaw: string | null): void {
    board.value = next;
    raw = nextRaw;
    fallBack();
  }

  /** Storage gets a read-modify-write of the patched keys; memory keeps this tab's other fields. */
  function patchPrefs(patch: Partial<Prefs>): void {
    savePrefs(kv, patch);
    prefs.value = { ...prefs.value, ...patch };
    fallBack();
  }

  function listDamagedSafe(): string[] {
    try {
      return listDamaged(kv);
    } catch {
      return [];
    }
  }

  function notifyChange(): void {
    for (const cb of changeListeners) cb();
  }

  function load(): boolean {
    const before = raw;
    const r = loadBoard(kv, now());
    if (r.kind === "ok") {
      readonly.value = null;
      setBoard(r.board, r.raw);
    } else {
      readonly.value = { reason: r.reason, download: r.download };
      setBoard(r.board, null);
    }
    damaged.value = listDamagedSafe();
    return before !== raw;
  }

  function init(deps: StoreDeps = {}): void {
    kv = deps.kv ?? defaultKV();
    now = deps.now ?? Date.now;
    uuid = deps.uuid ?? (() => crypto.randomUUID());
    persist = deps.persist ?? defaultPersist;
    deviceNow = deps.deviceNow ?? (() => Date.now());
    today.value = localDate(deviceNow());
    desktop = deps.desktop ?? browserDesktop();
    permission.value = desktop.permission();
    prefs.value = loadPrefs(kv);
    load();
  }

  /** True when the local date moved. */
  function refreshToday(): boolean {
    const next = localDate(deviceNow());
    if (next === today.value) return false;
    today.value = next;
    // Yesterday's count is stale text; a new day shows its own or nothing.
    dueNotice.value = null;
    return true;
  }

  function dismissDueNotice(): void {
    dueNotice.value = null;
  }

  /**
   * Once per local day per device: counts open dated tasks of every project, shows the notice
   * and, when opted in and allowed, sends the same text as a desktop notification. Never runs
   * on edits or on the ordinary heartbeat, so a task just dated is not announced back.
   */
  function remindIfDue(): void {
    if (readonly.value !== null) return;
    const day = today.value;
    let stored: string | null = null;
    try {
      stored = loadPrefs(kv).remindedOn;
    } catch {
      // unreadable storage: the in-memory value below still holds
    }
    // One day ahead is also "today": a clock that moved back at midnight must not repeat it.
    // Anything further ahead (a skewed clock's write) does not silence the reminder.
    const done = (d: string | null) => d !== null && (d === day || d === nextDueDate(day));
    if (done(stored) || done(prefs.value.remindedOn)) return;
    const n = dueCounts(board.value.tasks.values(), day);
    if (n.today === 0 && n.overdue === 0) return;
    const text = MSG.due.summary(n.today, n.overdue);
    dueNotice.value = text;
    patchPrefs({ remindedOn: day });
    // The preference is read at fire time: "Stop desktop reminders" in one tab stops every tab.
    let remind = prefs.value.remind;
    try {
      remind = loadPrefs(kv).remind;
    } catch {
      // unreadable storage: this tab's own copy stands
    }
    if (remind && desktop.permission() === "granted") {
      desktop.show(text, `prune-due-${day}`);
    }
  }

  /**
   * Asks for permission synchronously, as the first thing a click does: the browser ties the
   * prompt to that click. "refused" covers a denied and a dismissed prompt alike.
   */
  async function setDesktopReminder(
    on: boolean,
  ): Promise<"on" | "off" | "blocked" | "refused" | "unsupported"> {
    if (!on) {
      patchPrefs({ remind: false });
      return "off";
    }
    const now = desktop.permission();
    permission.value = now;
    if (now === "unsupported") return "unsupported";
    if (now === "denied") return "blocked";
    const asked = desktop.request();
    permission.value = await asked;
    if (permission.value !== "granted") return "refused";
    // Android Chrome defines Notification but its constructor throws: the confirmation is the probe.
    if (!desktop.show(MSG.due.remindOn, "prune-remind-on")) return "unsupported";
    patchPrefs({ remind: true });
    return "on";
  }

  function onVisible(): void {
    refreshToday();
    permission.value = desktop.permission();
    remindIfDue();
  }

  const HEARTBEAT_MS = 60_000;

  /**
   * Re-arms every minute at most, so a timer that slept through midnight (a suspended laptop)
   * is a minute late, not a day. Each tick recomputes from the clock; none trusts the last.
   */
  function startDayClock(): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      const t = deviceNow();
      timer = setTimeout(tick, Math.min(HEARTBEAT_MS, Math.max(1000, nextLocalMidnight(t) - t)));
    };
    const tick = () => {
      if (refreshToday()) remindIfDue();
      arm();
    };
    arm();
    remindIfDue();
    return () => clearTimeout(timer);
  }

  function toast(
    text: string,
    ms: number,
    undoChange?: Change,
    focus = false,
    afterUndo?: () => void,
  ): void {
    const id = ++toastSeq;
    let pending = undoChange ?? null;
    const dismiss = () => {
      pending = null;
      toasts.value = toasts.value.filter((t) => t.id !== id);
    };
    if (undoChange) {
      // Clears itself on first use: a second press, or one after expiry, writes nothing.
      const undo = () => {
        const change = pending;
        dismiss();
        if (change && apply(change)) afterUndo?.();
      };
      toasts.value.push(focus ? { id, text, undo, focus } : { id, text, undo });
    } else {
      toasts.value.push({ id, text });
    }
    setTimeout(dismiss, ms);
  }

  /**
   * The only way a change reaches storage; an Undo is a change too, never a snapshot write.
   * A merge that came from sync (`fromSync`) never touches `storageFull`: that banner is about the
   * user's own last change.
   */
  function applyResult(change: Change, fromSync = false): ApplyResult {
    if (readonly.value !== null) return { ok: false, reason: "readonly" };
    const r = commit(kv, { board: toRaw(board.value), raw }, change, now());
    if (r.ok) {
      if (!fromSync) storageFull.value = false;
      setBoard(r.board, r.raw);
      notifyChange();
      return { ok: true };
    }
    if (r.reason === "full") {
      if (!fromSync) storageFull.value = true;
    } else if (r.reason === "blocked") readonly.value = { reason: "blocked", download: null };
    else if (r.reason === "reload") onStorage({ key: KEYS.board });
    return { ok: false, reason: r.reason };
  }

  /** `applyResult` plus the user-facing toasts; a sync merge never goes through here. */
  function apply(change: Change): boolean {
    const r = applyResult(change);
    if (r.ok) return true;
    if (r.reason === "invalid") toast(MSG.saveFailed, NOTICE_MS);
    else if (r.reason === "reload") toast(MSG.conflict, NOTICE_MS);
    return false;
  }

  /** The sync engine's way in: merge `remote` into the stored board, silently. */
  function mergeRemote(remote: BoardDoc): MergeOutcome {
    if (readonly.value !== null) return { kind: "failed", reason: "readonly" };
    const local = toDoc(toRaw(board.value));
    if (canonicalDoc(mergeSync(local, remote)) === canonicalDoc(local))
      return { kind: "unchanged" };
    let changed = false;
    const r = applyResult((d) => void (changed = mergeSyncInto(d, remote)), true);
    if (!r.ok) return { kind: "failed", reason: r.reason };
    return { kind: changed ? "changed" : "unchanged" };
  }

  function docSnapshot(): BoardDoc {
    return structuredClone(toDoc(toRaw(board.value)));
  }

  function onLocalChange(cb: () => void): () => void {
    changeListeners.add(cb);
    return () => void changeListeners.delete(cb);
  }

  function onStorage(e: { key: string | null }): void {
    // Another tab set aside or deleted a damaged copy: list again, and forget a vanished download.
    if (e.key?.startsWith(DAMAGED_PREFIX)) {
      damaged.value = listDamagedSafe();
      for (const k of downloadedDamaged.value)
        if (!damaged.value.includes(k)) downloadedDamaged.value.delete(k);
      return;
    }
    // Every load writes prune:probe, so other tabs hear probe events: only the board matters.
    if (e.key !== KEYS.board && e.key !== null) return;
    if (load()) notifyChange();
  }

  /** Asked once, on the first task ever; the answer is stored even when the browser declines. */
  function askPersist(): void {
    if (prefs.value.persisted !== null || persistAsked) return;
    persistAsked = true;
    persist()
      .catch(() => false)
      .then((ok) => patchPrefs({ persisted: ok }));
  }

  function addTask(input: string, picked: Priority | null): boolean {
    const q = parseQuickAdd(input, picked);
    if (!q || !canEdit.value) return false;
    const view = prefs.value.view;
    const projectId = view === "all" ? INBOX_ID : view;
    const t = { id: uuid(), projectId, title: q.title, priority: q.priority };
    if (!apply((d, at) => ops.addTask(d, t, at))) return false;
    askPersist();
    return true;
  }

  function moveTask(id: string, to: Status): void {
    apply((d, at) => ops.moveTask(d, id, to, at));
  }

  function editTask(id: string, patch: ops.TaskPatch): boolean {
    if (patch.title !== undefined && !titleValid(patch.title)) return false;
    if (patch.due != null && !isDueDate(patch.due)) return false;
    return apply((d, at) => ops.editTask(d, id, patch, at));
  }

  function deleteTask(id: string): void {
    if (!apply((d, at) => ops.deleteTask(d, id, at))) return;
    toast(MSG.taskDeleted, UNDO_MS, (d, at) => ops.restoreTask(d, id, at), true);
  }

  function addProject(name: string): string | null {
    const error = ops.projectNameError(board.value, name);
    if (error) return error;
    const id = uuid();
    if (!apply((d, at) => ops.addProject(d, { id, name }, at))) return MSG.saveFailed;
    setView(id);
    return null;
  }

  function renameProject(id: string, name: string): string | null {
    const error = ops.projectNameError(board.value, name, id);
    if (error) return error;
    return apply((d, at) => ops.renameProject(d, id, name, at)) ? null : MSG.saveFailed;
  }

  function deleteProject(id: string): void {
    const viewing = prefs.value.view === id;
    let moved: string[] = [];
    if (!apply((d, at) => void (moved = ops.deleteProject(d, id, at)))) return;
    if (viewing) setView("all");
    toast(MSG.projectDeleted, UNDO_MS, (d, at) => ops.restoreProject(d, id, moved, at));
  }

  function setView(view: string): void {
    patchPrefs({ view });
  }

  function setHideDone(v: boolean): void {
    patchPrefs({ hideDone: v });
  }

  /** The stored text as it is, named apart from an export because Import refuses it. */
  function readonlyDownload(): { filename: string; text: string } | null {
    const download = readonly.value?.download ?? null;
    return download === null
      ? null
      : { filename: `prune-stored-${localDate(now())}.json`, text: download };
  }

  /**
   * After a failed safety copy, a recovered board that holds anything exports as a normal file
   * Import takes. Otherwise a read-only board that isn't the stored one (newer version, nothing
   * recovered) exports the stored text, never an empty backup. Neither path resets the reminder.
   */
  function exportData(): { filename: string; json: string } {
    const at = now();
    const b = toRaw(board.value);
    if (readonly.value?.reason === "copy-failed" && hasRecords(b)) return exportDoc(b, at);
    const stored = readonlyDownload();
    if (stored) return { filename: stored.filename, json: stored.text };
    const out = exportDoc(b, at);
    patchPrefs({ lastExportAt: iso(at) });
    return out;
  }

  /** Dated open tasks of every project as an .ics file; null when none qualify. Leaves the export reminder alone. */
  function exportDue(): { filename: string; text: string } | null {
    const tasks = datedOpenTasks(toRaw(board.value).tasks.values());
    if (tasks.length === 0) return null;
    return { filename: `prune-due-${today.value}.ics`, text: buildIcs(tasks) };
  }

  /** `bytes` is the file's size (`File.size`). The merge is one commit; its Undo is another. */
  function importData(text: string, bytes: number): string | null {
    const parsed = parseImport(text, bytes, now());
    if (!parsed.ok) return parsed.error;
    let result: ImportMerge = { added: 0, updated: 0, undo: [], unpurged: [] };
    // Date.now(), not the store clock: the hold is compared across the tabs of one device.
    const held = readMarker(kv) !== null;
    if (held) setHold(kv, Date.now() + IMPORT_HOLD_MS);
    if (!apply((d, at) => void (result = mergeImport(d, parsed.doc, at)))) {
      if (held) clearHold(kv);
      return MSG.saveFailed;
    }
    const done = result;
    // The hold goes only once the Undo is saved: a lost Undo leaves the import, and the hold with it.
    toast(
      MSG.imported(done.added, done.updated),
      IMPORT_UNDO_MS,
      (d) => undoImport(d, done),
      false,
      () => clearHold(kv),
    );
    return null;
  }

  function notify(text: string): void {
    toast(text, NOTICE_MS);
  }

  function purgeDeleted(): void {
    apply((d) => void ops.purgeDeleted(d));
  }

  function downloadDamaged(key: string): { filename: string; text: string } | null {
    // Only a listed damaged copy is ever read or marked; any other key is a caller bug.
    if (!damaged.value.includes(key)) return null;
    const text = kv.get(key);
    // Deleted in another tab since it was listed: there is nothing to save, so nothing to mark.
    if (text === null) return null;
    downloadedDamaged.value.add(key);
    return { filename: `prune-damaged-${localDate(now())}.json`, text };
  }

  function deleteDamaged(key: string): void {
    if (!damaged.value.includes(key) || !downloadedDamaged.value.has(key)) return;
    try {
      kv.remove(key);
    } catch {
      return;
    }
    damaged.value = listDamagedSafe();
  }

  return {
    board,
    prefs,
    readonly,
    storageFull,
    damaged,
    downloadedDamaged,
    toasts,
    canEdit,
    liveProjects,
    viewLabel,
    columns,
    openCount,
    doneThisWeekCount,
    exportReminder,
    pendingPurge,
    init,
    today,
    dueNotice,
    permission,
    desktopOn,
    desktopSupported,
    dismissDueNotice,
    remindIfDue,
    setDesktopReminder,
    refreshToday,
    onVisible,
    startDayClock,
    addTask,
    moveTask,
    editTask,
    deleteTask,
    addProject,
    renameProject,
    deleteProject,
    setView,
    setHideDone,
    exportData,
    exportDue,
    dueExportCount,
    importData,
    purgeDeleted,
    notify,
    onStorage,
    downloadDamaged,
    deleteDamaged,
    readonlyDownload,
    docSnapshot,
    mergeRemote,
    onLocalChange,
  };
});
