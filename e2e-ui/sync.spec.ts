import { expect, test as base, type BrowserContext, type Page } from "@playwright/test";
import { SCHEMA_VERSION } from "../src/board/lib/model";
import notices from "../src/notices.json" with { type: "json" };
import { sealBoard } from "../src/sync/crypto/envelope";
import { deriveBoardKeys } from "../src/sync/crypto/keys";
import { parseKit } from "../src/sync/crypto/kit";
import { fieldsUnder16px } from "../e2e/fixtures";
import { MockApi } from "./mock";

const test = base.extend<{ api: MockApi }>({
  api: [
    async ({ context }, use) => {
      const api = new MockApi();
      await api.install(context);
      await use(api);
    },
    { auto: true },
  ],
});

const JOIN_BUTTON = "Already syncing? Enter your Recovery Kit.";
const MERGED = "Sync is on. Your synced board is now on this device, merged with what was here.";
const ELSEWHERE =
  "Sync was turned on from another tab, with that tab's Recovery Kit. The kit shown here was not used and will not work: keep the other one, or replace the Recovery Kit below.";

async function open(page: Page): Promise<void> {
  await page.goto("/app/");
  await expect(page.getByRole("button", { name: "Sync", exact: true })).toBeVisible();
}

const dialog = (page: Page) => page.getByRole("dialog", { name: "Sync" });

async function openDialog(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Sync", exact: true }).click();
  await expect(dialog(page)).toBeVisible();
}

/** Opens the dialog and shows a kit; returns its code. */
async function showKit(page: Page): Promise<string> {
  await openDialog(page);
  await page.getByRole("button", { name: "Turn on sync" }).click();
  await expect(page.getByTestId("kit-code")).toBeVisible();
  return (await page.getByTestId("kit-code").textContent())!.trim();
}

const third = (code: string) => code.split("-")[2]!;

async function turnOn(page: Page): Promise<string> {
  const code = await showKit(page);
  await page.getByLabel(/Third group/).fill(third(code));
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByTestId("sync-message")).toHaveText("Sync is on.");
  return code;
}

async function twoTabs(context: BrowserContext): Promise<[Page, Page]> {
  const a = await context.newPage();
  const b = await context.newPage();
  await open(a);
  await open(b);
  return [a, b];
}

const heading = (page: Page) => page.locator("dialog[open] h3").first();

test.describe("a visitor who never turned sync on", () => {
  test("no sync database is created and the header shows nothing", async ({ page }) => {
    await open(page);
    await page.waitForTimeout(500);
    const names = await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
    expect(names).not.toContain("prune-sync");
    await expect(page.getByTestId("sync-status")).toHaveText("");
    await expect(page.getByText("Paused")).toHaveCount(0);
  });

  test("a failing IndexedDB shows no pause, and the dialog offers Turn on sync", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      IDBFactory.prototype.open = function () {
        const req = {} as IDBOpenDBRequest;
        setTimeout(() => (req as { onerror?: () => void }).onerror?.(), 0);
        return req;
      };
    });
    await open(page);
    await page.waitForTimeout(500);
    await expect(page.getByText("Paused")).toHaveCount(0);
    await openDialog(page);
    await expect(page.getByRole("button", { name: "Turn on sync" })).toBeVisible();
  });
});

/** Sets the sync status directly: the header shows whatever the store holds. */
async function setStatus(page: Page, status: object): Promise<void> {
  await page.evaluate((st) => {
    const pinia = (
      document.querySelector("astro-island") as unknown as {
        __vue_app__: {
          config: { globalProperties: { $pinia: { _s: Map<string, { status: object }> } } };
        };
      }
    ).__vue_app__.config.globalProperties.$pinia;
    pinia._s.get("sync")!.status = st;
  }, status);
}

test.describe("the header", () => {
  const box = async (page: Page, name: string) =>
    (await page.getByRole("banner").getByRole("button", { name, exact: true }).boundingBox())!;

  test("Projects, Sync and the status sit one 8px gap apart", async ({ page }) => {
    await open(page);
    await setStatus(page, { kind: "synced" });
    const projects = await box(page, "Projects");
    const sync = await box(page, "Sync");
    const pill = (await page.getByTestId("sync-status").boundingBox())!;
    expect(Math.abs(sync.x - (projects.x + projects.width) - 8)).toBeLessThan(1);
    expect(Math.abs(pill.x - (sync.x + sync.width) - 8)).toBeLessThan(1);
  });

  test("on a 320px phone a paused status sits above the controls and nothing scrolls sideways", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await open(page);
    await setStatus(page, { kind: "paused", reason: "too-large" });
    const pill = (await page.getByTestId("sync-status").boundingBox())!;
    const select = (await page.getByLabel("Project", { exact: true }).boundingBox())!;
    const sync = await box(page, "Sync");
    expect(pill.y + pill.height).toBeLessThanOrEqual(select.y);
    expect(Math.abs(sync.y - select.y)).toBeLessThan(1);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    expect(over).toBeLessThanOrEqual(0);
  });
});

test.describe("a click outside the dialog", () => {
  // 1280px wide: the dialog is a centred card, so the top-left corner is the dimmed area.
  const outside = (page: Page) => page.mouse.click(10, 10);

  test("closes it before anything is started, and focus returns to Sync", async ({ page }) => {
    await open(page);
    await openDialog(page);
    await outside(page);
    await expect(dialog(page)).toBeHidden();
    await expect(page.getByRole("button", { name: "Sync", exact: true })).toBeFocused();
  });

  test("keeps a Recovery Kit that is on screen", async ({ page }) => {
    await open(page);
    const code = await showKit(page);
    await outside(page);
    await expect(dialog(page)).toBeVisible();
    expect((await page.getByTestId("kit-code").textContent())!.trim()).toBe(code);
  });

  test("keeps what was typed while joining", async ({ page }) => {
    await open(page);
    await openDialog(page);
    await page.getByRole("button", { name: JOIN_BUTTON }).click();
    await page.locator("#sync-join").fill("ABCD-EFGH");
    await outside(page);
    await expect(dialog(page)).toBeVisible();
    await expect(page.locator("#sync-join")).toHaveValue("ABCD-EFGH");
  });
});

test.describe("the intro", () => {
  test("links the privacy page in a new tab with an accessible name", async ({ page }) => {
    await open(page);
    await openDialog(page);
    const link = dialog(page).getByRole("link", { name: /privacy page/ });
    await expect(link).toHaveAttribute("href", "/privacy/");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAccessibleName("privacy page (opens in a new tab)");
    await expect(dialog(page)).toContainText("How sync handles your data is on the privacy page");
  });
});

test.describe("the intro and the privacy page", () => {
  test("the dialog's link opens the privacy page of this build", async ({ page, context }) => {
    await open(page);
    await openDialog(page);
    const [popup] = await Promise.all([
      context.waitForEvent("page"),
      dialog(page)
        .getByRole("link", { name: /privacy page/ })
        .click(),
    ]);
    await popup.waitForLoadState();
    expect(new URL(popup.url()).pathname).toBe("/privacy/");
    await expect(popup.getByRole("heading", { level: 1 })).toHaveText("Privacy");
    await expect(popup.locator("main")).toContainText("If you turn on sync");
  });
});

test.describe("the terms notice", () => {
  const notice = (page: Page) => page.getByText("The terms or the privacy page changed on");

  test("a syncing device that has not seen the date is told, can read both pages, and dismisses it", async ({
    page,
  }) => {
    await open(page);
    await turnOn(page);
    await page.keyboard.press("Escape");
    await page.evaluate(() => localStorage.setItem("prune:noticeSeen", "2000-01-01"));
    await page.reload();
    await expect(notice(page)).toBeVisible();
    await expect(notice(page)).toContainText(notices.termsChangedOn);
    const banner = page.getByRole("region", { name: "Notice about the terms" });
    await expect(banner.getByRole("link", { name: /terms/ })).toHaveAttribute("href", "/terms/");
    await expect(banner.getByRole("link", { name: /privacy page/ })).toHaveAttribute(
      "href",
      "/privacy/",
    );
    await banner.getByRole("button", { name: "Dismiss" }).click();
    await expect(notice(page)).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("prune:noticeSeen"))).toBe(
      notices.termsChangedOn,
    );
    await page.reload();
    await expect(page.getByRole("button", { name: "Sync", exact: true })).toBeVisible();
    await expect(notice(page)).toHaveCount(0);
  });

  test("turning sync on does not show the notice at once, and joining does not either", async ({
    page,
    browser,
    api,
  }) => {
    await open(page);
    await page.getByLabel("New task").fill("from the first device");
    await page.getByLabel("New task").press("Enter");
    const code = await turnOn(page);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    await expect(notice(page)).toHaveCount(0);
    const other = await browser.newContext();
    await api.install(other);
    const second = await other.newPage();
    await open(second);
    // A device with a task of its own: only then does joining read "merged with what was here".
    await second.getByLabel("New task").fill("from the second device");
    await second.getByLabel("New task").press("Enter");
    await openDialog(second);
    await second.getByRole("button", { name: "Already syncing? Enter your Recovery Kit." }).click();
    await second.locator("#sync-join").fill(code);
    await second.getByRole("button", { name: "Sync this device" }).click();
    await expect(second.getByTestId("sync-message")).toHaveText(MERGED);
    await second.keyboard.press("Escape");
    await second.waitForTimeout(300);
    await expect(notice(second)).toHaveCount(0);
    await other.close();
  });

  test("the notice never shows while sync is still being turned on", async ({ page, api }) => {
    await open(page);
    const code = await showKit(page);
    api.delayPutMs = 2500;
    await page.getByLabel(/Third group/).fill(third(code));
    await page.getByRole("button", { name: "Continue" }).click();
    // Sample the page for the whole create: sync is on from the first moment, the board is not.
    const seenWhileSyncing = await page.evaluate(async () => {
      let shown = false;
      const end = Date.now() + 2200;
      while (Date.now() < end) {
        if (document.body.innerText.includes("changed on")) shown = true;
        await new Promise((r) => setTimeout(r, 50));
      }
      return shown;
    });
    expect(seenWhileSyncing).toBe(false);
    await expect(page.getByTestId("sync-message")).toHaveText("Sync is on.");
  });

  test("dismissing in one tab hides the notice in the other tab of the device", async ({
    context,
  }) => {
    const a = await context.newPage();
    await open(a);
    await turnOn(a);
    await a.keyboard.press("Escape");
    await a.evaluate(() => localStorage.setItem("prune:noticeSeen", "2000-01-01"));
    await a.reload();
    const b = await context.newPage();
    await open(b);
    await expect(notice(a)).toBeVisible();
    await expect(notice(b)).toBeVisible();
    await a
      .getByRole("region", { name: "Notice about the terms" })
      .getByRole("button", { name: "Dismiss" })
      .click();
    await expect(notice(a)).toHaveCount(0);
    await expect(notice(b)).toHaveCount(0);
  });

  test("with the due-date reminder both notices show, apart, keep the focus, and dismiss separately", async ({
    page,
  }) => {
    const stamp = "2026-12-01T09:00:00.000Z";
    const doc = {
      schemaVersion: SCHEMA_VERSION,
      projects: [
        { id: "inbox", name: "Inbox", createdAt: stamp, updatedAt: stamp, deletedAt: null },
      ],
      purged: [],
      tasks: [
        {
          id: "6f1c1b7e-4d0a-4f43-9a51-2a4f0e8d7c11",
          projectId: "inbox",
          title: "late task",
          body: "",
          priority: null,
          status: "todo",
          createdAt: stamp,
          updatedAt: stamp,
          startedAt: null,
          completedAt: null,
          deletedAt: null,
          due: "2000-01-01",
        },
      ],
    };
    await open(page);
    await turnOn(page);
    await page.keyboard.press("Escape");
    await page.evaluate((json) => {
      localStorage.setItem("prune:board", json);
      localStorage.setItem("prune:noticeSeen", "2000-01-01");
      localStorage.removeItem("prune:prefs");
    }, JSON.stringify(doc));
    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await page.reload();
      const terms = page.getByRole("region", { name: "Notice about the terms" });
      const due = page.getByRole("status").filter({ hasText: "overdue" });
      await expect(terms).toBeVisible();
      await expect(due).toBeVisible();
      const [a, b] = [await terms.boundingBox(), await due.boundingBox()];
      expect(a && b && (a.y + a.height <= b.y + 1 || b.y + b.height <= a.y + 1)).toBe(true);
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
      await terms.getByRole("button", { name: "Dismiss" }).click();
      await expect(terms).toHaveCount(0);
      await expect(due).toBeVisible();
      await due.getByRole("button", { name: "Dismiss" }).click();
      await expect(due).toHaveCount(0);
      await page.evaluate(() => {
        localStorage.setItem("prune:noticeSeen", "2000-01-01");
        localStorage.removeItem("prune:prefs");
      });
    }
  });

  test("a device that never turned sync on is not told", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("prune:noticeSeen", "2000-01-01"));
    await open(page);
    await page.waitForTimeout(300);
    await expect(notice(page)).toHaveCount(0);
  });
});

test.describe("the kit view", () => {
  test("the title is on screen once, not twice", async ({ page }) => {
    await open(page);
    await showKit(page);
    await expect(page.getByText("Your Recovery Kit", { exact: true })).toHaveCount(1);
    await expect(page.getByRole("heading", { name: "Your Recovery Kit" })).toHaveCount(1);
  });

  test("Esc leaves no part of the kit in the page", async ({ page }) => {
    await open(page);
    const code = await showKit(page);
    await page.getByLabel(/Third group/).fill(third(code));
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
    await expect
      .poll(() => page.evaluate((g) => document.documentElement.outerHTML.includes(g), third(code)))
      .toBe(false);
    await expect(page.locator("#kit-third")).toHaveCount(0);
  });

  test("a fresh kit after a taken code starts with an empty field and no mismatch", async ({
    page,
    api,
  }) => {
    await open(page);
    const first = await showKit(page);
    api.failNextPut = { status: 401, code: "unauthorized" };
    await page.getByLabel(/Third group/).fill(third(first));
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByTestId("sync-message")).toContainText("already in use");
    const second = (await page.getByTestId("kit-code").textContent())!.trim();
    expect(second).not.toBe(first);
    await expect(page.getByLabel(/Third group/)).toHaveValue("");
    await expect(page.getByText("That isn't the third group.")).toHaveCount(0);
  });

  test("after a refused create the keyboard user is put back on the field", async ({
    page,
    api,
  }) => {
    await open(page);
    const code = await showKit(page);
    api.failNextPut = { status: 507, code: "full" };
    await page.getByLabel(/Third group/).fill(third(code));
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByTestId("sync-message")).toContainText("isn't taking new boards");
    await expect(page.locator("#kit-third")).toBeFocused();
  });
});

test.describe("the privacy link in the intro", () => {
  for (const scheme of ["light", "dark"] as const) {
    test(`A1: it reads like the text around it, underlined (${scheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await open(page);
      await openDialog(page);
      const link = dialog(page).getByRole("link", { name: /privacy page/ });
      await expect(link).toBeVisible();
      const styles = await link.evaluate((a) => ({
        link: getComputedStyle(a).color,
        text: getComputedStyle(a.parentElement!).color,
        line: getComputedStyle(a).textDecorationLine,
      }));
      expect(styles.link).toBe(styles.text);
      expect(styles.line).toBe("underline");
    });
  }
});

test.describe("the Recovery Kit at 320 px", () => {
  for (const media of ["screen", "print"] as const) {
    test(`m5: a line breaks only between groups, never inside one or before a hyphen (${media})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 700 });
      await open(page);
      const code = await showKit(page);
      await page.emulateMedia({ media });
      const lines = await page.getByTestId("kit-code").evaluate((el) => {
        const groups: { text: string; tops: number[] }[] = [];
        // Each group is an element of its own; measure its characters one by one.
        for (const g of Array.from(el.children)) {
          const tops = new Set<number>();
          const t = g.firstChild as Text;
          for (let i = 0; i < t.length; i++) {
            const r = document.createRange();
            r.setStart(t, i);
            r.setEnd(t, i + 1);
            tops.add(Math.round(r.getBoundingClientRect().top));
          }
          groups.push({ text: g.textContent ?? "", tops: [...tops] });
        }
        return groups;
      });
      expect(lines.map((g) => g.text).join("")).toBe(code);
      expect(lines.length).toBeGreaterThan(1);
      for (const g of lines) expect(g.tops, g.text).toHaveLength(1);
      // The hyphen stays with the group before it: no group starts with one.
      for (const g of lines) expect(g.text.startsWith("-")).toBe(false);
      // The kit still has to wrap at 320 px for this to prove anything.
      const tops = new Set(
        await page
          .getByTestId("kit-code")
          .evaluate((el) =>
            Array.from(el.children).map((c) => Math.round(c.getBoundingClientRect().top)),
          ),
      );
      expect(tops.size).toBeGreaterThan(1);
    });
  }
});

/** Calls a method of a Pinia store of the page (the board or the sync store). */
const call = (page: Page, store: string, method: string, ...args: unknown[]) =>
  page.evaluate(
    ({ store, method, args }) => {
      const pinia = (
        document.querySelector("astro-island") as unknown as {
          __vue_app__: {
            config: {
              globalProperties: {
                $pinia: { _s: Map<string, Record<string, (...a: unknown[]) => unknown>> };
              };
            };
          };
        }
      ).__vue_app__.config.globalProperties.$pinia;
      return JSON.parse(JSON.stringify(pinia._s.get(store)![method]!(...args) ?? null));
    },
    { store, method, args },
  );

test.describe("a synced board that cannot be stored", () => {
  test("m7 / j9: no banner about the user's last change when only a remote merge did not fit", async ({
    browser,
    context,
    api,
  }) => {
    const a = await context.newPage();
    await open(a);
    await a.getByLabel("New task").fill("base");
    await a.getByLabel("New task").press("Enter");
    const kit = await turnOn(a);
    await a.keyboard.press("Escape");
    const other = await browser.newContext();
    await api.install(other);
    const b = await other.newPage();
    await open(b);
    await openDialog(b);
    await b.getByRole("button", { name: "Already syncing? Enter your Recovery Kit." }).click();
    await b.locator("#sync-join").fill(kit);
    await b.getByRole("button", { name: "Sync this device" }).click();
    await expect(b.getByTestId("sync-message")).toBeVisible();
    await b.keyboard.press("Escape");
    // B's storage is filled to the brim.
    await b.evaluate(() => {
      let i = 0;
      for (let size = 200_000; size >= 1; size = Math.floor(size / 2)) {
        for (;;) {
          try {
            localStorage.setItem(`fill${i++}`, "x".repeat(size));
          } catch {
            i--;
            break;
          }
        }
      }
    });
    // A adds a lot; B pulls it.
    const id = ((await call(a, "board", "docSnapshot")) as { tasks: { id: string }[] }).tasks[0]!
      .id;
    await call(a, "board", "editTask", id, { body: "N".repeat(9000) });
    for (let k = 0; k < 5; k++) await call(a, "board", "addTask", `big${k}`, null);
    await expect.poll(() => api.puts.length, { timeout: 8000 }).toBeGreaterThan(1);
    await call(b, "sync", "syncNow");
    await expect(b.getByTestId("sync-status")).toContainText(
      "Storage is full on this device, so the synced board can't be saved here.",
    );
    await expect(b.getByText("Storage is full, so your last change wasn't saved")).toHaveCount(0);
    await other.close();
  });
});

test.describe("waking up", () => {
  test("a page restored from the back-forward cache pulls once; an ordinary pageshow does not", async ({
    page,
    api,
  }) => {
    await page.clock.install();
    await open(page);
    await turnOn(page);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("sync-status")).toContainText("Synced");
    // The 5 s poll would be counted as a pull: from here the page's timers stand still.
    await page.clock.pauseAt(new Date(Date.now() + 1000));
    await page.waitForTimeout(500);
    const show = (persisted: boolean) =>
      page.evaluate(
        (persisted) => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted })),
        persisted,
      );
    const before = api.getsArrived;
    await show(false);
    await page.waitForTimeout(500);
    expect(api.getsArrived).toBe(before);
    await show(true);
    await expect.poll(() => api.getsArrived).toBe(before + 1);
    await page.waitForTimeout(500);
    expect(api.getsArrived).toBe(before + 1);
  });
});

test.describe("what a screen reader is told about the sync status", () => {
  test("m4: a pause, offline and the return to Synced are announced; the routine flicker is not", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() => {
      const w = window as unknown as { __said: string[] };
      w.__said = [];
      const region = document.querySelector("[data-testid=sync-announce]")!;
      new MutationObserver(() => {
        const t = region.textContent?.trim() ?? "";
        if (t) w.__said.push(t);
      }).observe(region, { childList: true, characterData: true, subtree: true });
    });
    const set = async (status: object) => {
      await page.evaluate((st) => {
        const pinia = (
          document.querySelector("astro-island") as unknown as {
            __vue_app__: {
              config: { globalProperties: { $pinia: { _s: Map<string, { status: object }> } } };
            };
          }
        ).__vue_app__.config.globalProperties.$pinia;
        pinia._s.get("sync")!.status = st;
      }, status);
      await page.waitForTimeout(60);
    };
    const said = () => page.evaluate(() => (window as unknown as { __said: string[] }).__said);
    // The pill itself is no live region.
    await expect(page.getByTestId("sync-status")).not.toHaveAttribute("aria-live", /.*/);

    await set({ kind: "syncing" });
    await set({ kind: "synced" });
    await set({ kind: "syncing" });
    await set({ kind: "synced" });
    expect(await said()).toEqual([]);
    await expect(page.getByTestId("sync-status")).toContainText("Synced");

    await set({ kind: "offline" });
    await set({ kind: "syncing" });
    await set({ kind: "synced" });
    await set({ kind: "syncing" });
    await set({ kind: "synced" });
    await set({ kind: "paused", reason: "gone" });
    await set({ kind: "synced" });
    expect(await said()).toEqual([
      "Sync status: Offline (saved on this device)",
      "Sync status: Synced",
      "Sync status: Paused: The synced board is gone.",
      "Sync status: Synced",
    ]);
  });
});

test.describe("the dialog follows the status", () => {
  test("T3: another tab turns sync off under an open manage view", async ({ context, api }) => {
    const [a, b] = await twoTabs(context);
    await turnOn(a);
    await a.keyboard.press("Escape");
    await openDialog(a);
    await expect(heading(a)).toHaveText("Synced");
    await openDialog(b);
    await b.getByRole("button", { name: "Turn off sync on this device" }).click();
    await expect(a.getByRole("button", { name: "Turn on sync" })).toBeVisible();
    await expect(heading(a)).not.toHaveText("");
    await expect(a.getByRole("button", { name: "Sync now" })).toHaveCount(0);
    expect(api.boards.size).toBe(1); // turning off keeps the server board
  });

  test("T3b: the board vanishes while Sync now is pressed: the three choices appear", async ({
    page,
    api,
  }) => {
    await open(page);
    await turnOn(page);
    for (const id of api.boards.keys()) api.drop(id);
    await page.getByRole("button", { name: "Sync now" }).click();
    await expect(
      page.getByRole("button", { name: "Upload this device's board again" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Enter a new Recovery Kit" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Turn off sync here" })).toBeVisible();
    await expect(heading(page)).not.toHaveText("");
  });

  test("M1: the gone view puts entering a new kit first and uploading again last, behind the question", async ({
    page,
    api,
  }) => {
    await open(page);
    await turnOn(page);
    for (const id of api.boards.keys()) api.drop(id);
    await page.getByRole("button", { name: "Sync now" }).click();
    const d = page.locator("dialog[open]");
    await expect(d.getByRole("button", { name: "Upload this device's board again" })).toBeVisible();
    const buttons = d.locator("section button");
    await expect(buttons).toHaveText([
      "Enter a new Recovery Kit",
      "Turn off sync here",
      "Upload this device's board again",
    ]);
    // Only the first is primary-styled.
    const primary = await buttons.evaluateAll((els) =>
      els.map((e) => e.classList.contains("action--primary")),
    );
    expect(primary).toEqual([true, false, false]);
    // The question sits directly above the last action.
    const above = await d
      .getByRole("button", { name: "Upload this device's board again" })
      .evaluate((b) => {
        let el: Element | null = b;
        while (el && !el.previousElementSibling) el = el.parentElement;
        return el?.previousElementSibling?.textContent?.trim() ?? null;
      });
    expect(above).toBe(
      "Did you replace the kit on another device? If so, enter the new kit instead.",
    );
    // Opening the view lands on the first action.
    await expect(d.getByRole("button", { name: "Enter a new Recovery Kit" })).toBeFocused();
  });

  test("M1 / j11: after another device replaces the kit, Enter on the old device leads to a kit, never a re-upload", async ({
    browser,
    context,
    api,
  }) => {
    const a = await context.newPage();
    await open(a);
    await a.getByLabel("New task").fill("base");
    await a.getByLabel("New task").press("Enter");
    const kit = await turnOn(a);
    await a.keyboard.press("Escape");

    const other = await browser.newContext();
    await api.install(other);
    const b = await other.newPage();
    await open(b);
    await openDialog(b);
    await b.getByRole("button", { name: "Already syncing? Enter your Recovery Kit." }).click();
    await b.locator("#sync-join").fill(kit);
    await b.getByRole("button", { name: "Sync this device" }).click();
    await expect(b.getByTestId("sync-message")).toBeVisible();
    await b.keyboard.press("Escape");

    await openDialog(a);
    await a.getByRole("button", { name: "Replace Recovery Kit" }).click();
    const kit2 = (await a.getByTestId("kit-code").textContent())!.trim();
    await a.getByLabel(/Third group/).fill(third(kit2));
    await a.getByRole("button", { name: "Continue" }).click();
    await expect(a.getByTestId("sync-message")).toHaveText("Recovery Kit replaced");
    const boards = [...api.boards.keys()];
    expect(boards).toHaveLength(1);
    const putsBefore = api.puts.length;

    await openDialog(b);
    await b.getByRole("button", { name: "Sync now" }).click();
    const first = b.getByRole("button", { name: "Enter a new Recovery Kit" });
    await expect(first).toBeFocused();
    await b.keyboard.press("Enter");
    await expect(b.locator("#sync-join")).toBeVisible();
    await b.locator("#sync-join").fill(kit2);
    await b.getByRole("button", { name: "Sync this device" }).click();
    await expect(b.getByTestId("sync-message")).toBeVisible();
    // Nothing was re-created: still the one new board, and B joined it.
    expect([...api.boards.keys()]).toEqual(boards);
    expect(api.puts.slice(putsBefore).every((p) => p.baseVer > 0)).toBe(true);
    await other.close();
  });

  test("T2 and M2: a kit on screen while another tab turns sync on is told it will not work", async ({
    context,
  }) => {
    const [a, b] = await twoTabs(context);
    await showKit(a);
    await turnOn(b);
    // Nobody pressed Continue here: the dialog moves on by itself.
    await expect(a.getByTestId("sync-message")).toHaveText(ELSEWHERE, { timeout: 5000 });
    await expect(a.getByRole("button", { name: "Replace Recovery Kit" })).toBeVisible();
    await expect(a.getByTestId("kit-code")).toHaveCount(0);
    await expect(heading(a)).not.toHaveText("");
  });

  test("T12: two tabs press Continue together; one wins, the other is told", async ({
    context,
  }) => {
    const [a, b] = await twoTabs(context);
    const [ca, cb] = [await showKit(a), await showKit(b)];
    await a.getByLabel(/Third group/).fill(third(ca));
    await b.getByLabel(/Third group/).fill(third(cb));
    await Promise.all([
      a.getByRole("button", { name: "Continue" }).click(),
      b.getByRole("button", { name: "Continue" }).click(),
    ]);
    await expect
      .poll(async () => {
        const texts = await Promise.all(
          [a, b].map((p) => p.getByTestId("sync-message").textContent()),
        );
        return texts.filter((t) => t === ELSEWHERE).length;
      })
      .toBe(1);
  });
});

const BUSY = "Sync is still finishing something on this device. Wait a moment, then try again.";

test.describe("tabs of one device that wait on each other", () => {
  const baseCreates = (api: MockApi) => api.puts.filter((p) => p.baseVer === 0).length;

  test("a tab open before another tab turned sync on becomes Synced by itself", async ({
    context,
    api,
  }) => {
    const [a, b] = await twoTabs(context);
    api.delayPutMs = 1500;
    await turnOn(a);
    api.delayPutMs = 0;
    await expect(b.getByTestId("sync-status")).toContainText("Synced", { timeout: 5000 });
    expect(api.boards.size).toBe(1);
    expect(baseCreates(api)).toBe(1);
  });

  test("F3: the winner's create ends while the loser's kit waits on screen", async ({
    context,
    api,
  }) => {
    const [a, b] = await twoTabs(context);
    const [ca, cb] = [await showKit(a), await showKit(b)];
    api.delayPutMs = 1500;
    await a.getByLabel(/Third group/).fill(third(ca));
    await a.getByRole("button", { name: "Continue" }).click();
    await expect.poll(() => api.putsArrived).toBe(1);
    // While the create is in flight the kit stays.
    await expect(b.getByTestId("kit-code")).toHaveText(cb);
    await expect(b.getByTestId("sync-message")).toHaveText(ELSEWHERE, { timeout: 6000 });
    await expect(b.getByRole("button", { name: "Replace Recovery Kit" })).toBeVisible();
    expect(api.boards.size).toBe(1);
    expect(baseCreates(api)).toBe(1);
  });

  test("F3: Continue pressed while the other create is in flight says busy, then the move", async ({
    context,
    api,
  }) => {
    const [a, b] = await twoTabs(context);
    const [ca, cb] = [await showKit(a), await showKit(b)];
    api.delayPutMs = 3000;
    await a.getByLabel(/Third group/).fill(third(ca));
    await a.getByRole("button", { name: "Continue" }).click();
    await expect.poll(() => api.putsArrived).toBe(1);
    await b.getByLabel(/Third group/).fill(third(cb));
    await b.getByRole("button", { name: "Continue" }).click();
    await expect(b.getByTestId("sync-message")).toHaveText(BUSY);
    await expect(b.getByTestId("kit-code")).toHaveText(cb);
    await expect(b.getByTestId("sync-message")).toHaveText(ELSEWHERE, { timeout: 8000 });
    await expect(b.getByRole("button", { name: "Replace Recovery Kit" })).toBeVisible();
    expect(api.boards.size).toBe(1);
    expect(baseCreates(api)).toBe(1);
  });

  test("F3: the winner's create fails; the loser's kit stays and creates one board", async ({
    context,
    api,
  }) => {
    const [a, b] = await twoTabs(context);
    const [ca, cb] = [await showKit(a), await showKit(b)];
    api.delayPutMs = 1500;
    api.failNextPut = { status: 507, code: "full" };
    await a.getByLabel(/Third group/).fill(third(ca));
    await a.getByRole("button", { name: "Continue" }).click();
    await expect.poll(() => api.putsArrived).toBe(1);
    await expect(a.getByTestId("sync-message")).not.toHaveText("", { timeout: 6000 });
    api.delayPutMs = 0;
    // A's create failed and sync stays off: B keeps its kit, well past the watch interval.
    await b.waitForTimeout(2500);
    await expect(b.getByTestId("kit-code")).toHaveText(cb);
    await expect(b.getByTestId("sync-message")).toHaveCount(0);
    await b.getByLabel(/Third group/).fill(third(cb));
    await b.getByRole("button", { name: "Continue" }).click();
    await expect(b.getByTestId("sync-message")).toHaveText("Sync is on.");
    expect(api.boards.size).toBe(1);
    expect(baseCreates(api)).toBe(1);
  });

  test("a replace-kit view is not moved by another tab's turn-on completing elsewhere", async ({
    context,
    api,
  }) => {
    const [a, b] = await twoTabs(context);
    await turnOn(a);
    await openDialog(b);
    await b.getByRole("button", { name: "Replace Recovery Kit" }).click();
    await expect(b.getByTestId("kit-code")).toBeVisible();
    await b.waitForTimeout(2500);
    await expect(b.getByTestId("kit-code")).toBeVisible();
    await expect(b.getByTestId("sync-message")).toHaveCount(0);
    expect(api.boards.size).toBe(1);
  });
});

test.describe("the tab that started the turn-on, and the kit watch itself", () => {
  const baseCreates = (api: MockApi) => api.puts.filter((p) => p.baseVer === 0).length;
  const msg = (p: Page) => p.getByTestId("sync-message");

  async function pair(context: BrowserContext, script?: () => void): Promise<[Page, Page]> {
    const a = await context.newPage();
    const b = await context.newPage();
    if (script) await b.addInitScript(script);
    await open(a);
    await open(b);
    return [a, b];
  }

  /** Counts the intervals of 1 s (the kit watch) and the workers that are alive in the page. */
  const probes = () => {
    const w = window as unknown as Record<string, unknown>;
    const live = new Set<number>();
    const si = window.setInterval.bind(window);
    const ci = window.clearInterval.bind(window);
    window.setInterval = ((fn: TimerHandler, ms?: number, ...a: unknown[]) => {
      const id = si(fn, ms, ...(a as []));
      if (ms === 1000) live.add(id);
      return id;
    }) as typeof setInterval;
    window.clearInterval = ((id?: number) => {
      if (id !== undefined) live.delete(id);
      ci(id);
    }) as typeof clearInterval;
    w.__watches = () => live.size;
    const workers = new Set<Worker>();
    const W = window.Worker;
    // A solver that never answers: the job lives until the dialog cancels it.
    window.Worker = class extends W {
      constructor(url: string | URL, o?: WorkerOptions) {
        super(url, o);
        workers.add(this);
      }
      postMessage(m: unknown, ...r: unknown[]) {
        if ((m as { type?: string } | null)?.type === "solve") return;
        (super.postMessage as (...a: unknown[]) => void)(m, ...r);
      }
      terminate() {
        workers.delete(this);
        super.terminate();
      }
    } as typeof Worker;
    w.__workers = () => workers.size;
    // Reads of IndexedDB can be made to throw, and key derivation to take its time.
    const tx = IDBDatabase.prototype.transaction;
    w.__idb = (broken: boolean) => {
      IDBDatabase.prototype.transaction = broken
        ? function () {
            throw new Error("blocked");
          }
        : tx;
    };
    let slow = false;
    let derives = 0;
    const derive = SubtleCrypto.prototype.deriveBits;
    SubtleCrypto.prototype.deriveBits = async function (...a: Parameters<typeof derive>) {
      derives++;
      if (slow) await new Promise((r) => setTimeout(r, 400));
      return derive.apply(this, a);
    };
    w.__slow = (on: boolean) => void (slow = on);
    w.__derives = () => derives;
  };
  const num = (p: Page, name: string) =>
    p.evaluate((n) => (window as unknown as Record<string, () => number>)[n]!(), name);

  test("503 on the winner's create: its own kit stays valid, the other tab is told", async ({
    context,
    api,
  }) => {
    const [a, b] = await pair(context);
    const [ca] = [await showKit(a), await showKit(b)];
    api.delayPutMs = 800;
    api.failNextPut = { status: 503, code: "unavailable" };
    await a.getByLabel(/Third group/).fill(third(ca));
    await a.getByRole("button", { name: "Continue" }).click();
    await expect.poll(() => api.putsArrived).toBe(1);
    api.delayPutMs = 0;
    await expect(msg(a)).toHaveText("Sync is on.", { timeout: 15000 });
    await expect(a.getByTestId("kit-code")).toHaveCount(0);
    await expect(a.getByRole("button", { name: "Replace Recovery Kit" })).toBeVisible();
    await expect(msg(b)).toHaveText(ELSEWHERE, { timeout: 8000 });
    expect(api.boards.size).toBe(1);
    expect(baseCreates(api)).toBe(1);
  });

  test("a network error on the winner's create: the same", async ({ context, api }) => {
    const [a, b] = await pair(context);
    const [ca] = [await showKit(a), await showKit(b)];
    let n = 0;
    await a.route("http://127.0.0.1:18081/**/board", async (route) => {
      if (route.request().method() === "PUT" && n++ === 0) {
        await new Promise((r) => setTimeout(r, 800));
        return route.abort("failed");
      }
      return route.fallback();
    });
    await a.getByLabel(/Third group/).fill(third(ca));
    await a.getByRole("button", { name: "Continue" }).click();
    await expect(msg(a)).toHaveText("Sync is on.", { timeout: 15000 });
    await expect(a.getByTestId("kit-code")).toHaveCount(0);
    await expect(msg(b)).toHaveText(ELSEWHERE, { timeout: 8000 });
    expect(api.boards.size).toBe(1);
    expect(baseCreates(api)).toBe(1);
  });

  test("Continue pressed after the other create ended, before the check ran, gets the same answer", async ({
    context,
    api,
  }) => {
    const a = await context.newPage();
    const b = await context.newPage();
    await b.clock.install({ time: new Date() });
    await open(a);
    await open(b);
    const [ca, cb] = [await showKit(a), await showKit(b)];
    await b.clock.pauseAt(new Date(Date.now() + 2000)); // the 1 s check can no longer fire
    await a.getByLabel(/Third group/).fill(third(ca));
    await a.getByRole("button", { name: "Continue" }).click();
    await expect(msg(a)).toHaveText("Sync is on.");
    await b.waitForTimeout(1500);
    await expect(msg(b)).toHaveCount(0); // the check is frozen: nothing moved this tab yet
    await b.getByLabel(/Third group/).fill(third(cb));
    await b.getByRole("button", { name: "Continue" }).click();
    await expect(msg(b)).toHaveText(ELSEWHERE);
    await expect(b.getByRole("button", { name: "Replace Recovery Kit" })).toBeVisible();
    expect(api.boards.size).toBe(1);
    expect(baseCreates(api)).toBe(1);
  });

  test("the watch lives only while a kit and another tab's create are both there", async ({
    context,
    api,
  }) => {
    const [a, b] = await pair(context, probes);
    const [ca] = [await showKit(a), await showKit(b)];
    await b.waitForTimeout(1500);
    expect(await num(b, "__watches")).toBe(0); // a kit but no marker
    api.delayPutMs = 2500;
    await a.getByLabel(/Third group/).fill(third(ca));
    await a.getByRole("button", { name: "Continue" }).click();
    await expect.poll(() => num(b, "__watches")).toBe(1); // the other create is in flight
    await b.keyboard.press("Escape");
    await expect.poll(() => num(b, "__watches")).toBe(0); // the dialog closed
    await openDialog(b);
    await expect(b.getByRole("button", { name: "Replace Recovery Kit" })).toBeVisible({
      timeout: 6000,
    });
    expect(await num(b, "__watches")).toBe(0);
  });

  test("after the move the watch is gone, the kit is gone and its proof job is cancelled", async ({
    context,
    api,
  }) => {
    const [a, b] = await pair(context, probes);
    const [ca, cb] = [await showKit(a), await showKit(b)];
    await expect.poll(() => num(b, "__workers")).toBe(1);
    api.delayPutMs = 800;
    await a.getByLabel(/Third group/).fill(third(ca));
    await a.getByRole("button", { name: "Continue" }).click();
    await expect.poll(() => num(b, "__watches")).toBe(1);
    await expect(msg(b)).toHaveText(ELSEWHERE, { timeout: 8000 });
    expect(await num(b, "__watches")).toBe(0);
    expect(await num(b, "__workers")).toBe(0);
    expect(await b.content()).not.toContain(cb);
  });

  test("a failing IndexedDB read leaves the kit alone; the watch keeps going", async ({
    context,
  }) => {
    const [a, b] = await pair(context, probes);
    const errors: string[] = [];
    b.on("pageerror", (e) => errors.push(String(e)));
    const [ca, cb] = [await showKit(a), await showKit(b)];
    await b.evaluate(() => (window as unknown as { __idb(b: boolean): void }).__idb(true));
    await a.getByLabel(/Third group/).fill(third(ca));
    await a.getByRole("button", { name: "Continue" }).click();
    await expect(msg(a)).toHaveText("Sync is on.");
    await b.waitForTimeout(2500);
    await expect(b.getByTestId("kit-code")).toHaveText(cb);
    await expect(msg(b)).toHaveCount(0);
    expect(errors).toEqual([]);
    await b.evaluate(() => (window as unknown as { __idb(b: boolean): void }).__idb(false));
    await expect(msg(b)).toHaveText(ELSEWHERE, { timeout: 6000 });
  });

  test("a dialog closed while the check is still deciding stays quiet", async ({ context }) => {
    const [a, b] = await pair(context, probes);
    const [ca] = [await showKit(a), await showKit(b)];
    await b.evaluate(() => (window as unknown as { __slow(b: boolean): void }).__slow(true));
    const before = await num(b, "__derives");
    await a.getByLabel(/Third group/).fill(third(ca));
    await a.getByRole("button", { name: "Continue" }).click();
    await expect.poll(() => num(b, "__derives"), { timeout: 8000 }).toBeGreaterThan(before);
    await b.keyboard.press("Escape"); // the comparison is waiting on the slow derivation
    await b.waitForTimeout(4000); // longer than the whole derivation
    await expect(msg(b)).toHaveCount(0);
  });
});

test.describe("the Data menu", () => {
  test("a sync build whose sync is off asks nothing about another device", async ({ page }) => {
    await open(page);
    await page.getByLabel("New task").fill("doomed task");
    await page.getByLabel("New task").press("Enter");
    await page.getByRole("button", { name: "Task actions" }).first().click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await page.getByText("Task deleted.").waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Data", exact: true }).click();
    await page.getByRole("button", { name: "Empty trash…" }).click();
    const ask = page.getByRole("alertdialog", { name: "Empty the trash?" });
    await expect(ask).toContainText("permanently removes 1 deleted task.");
    await expect(ask).not.toContainText("another device");
    await ask.getByRole("button", { name: "Cancel" }).click();
  });

  test("the purge confirmation tells a syncing device that an edit elsewhere comes back", async ({
    page,
  }) => {
    await open(page);
    await turnOn(page);
    await page.keyboard.press("Escape");
    await page.getByLabel("New task").fill("doomed task");
    await page.getByLabel("New task").press("Enter");
    await page.getByRole("button", { name: "Task actions" }).first().click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await page.getByText("Task deleted.").waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Data", exact: true }).click();
    await page.getByRole("button", { name: "Empty trash…" }).click();
    const ask = page.getByRole("alertdialog", { name: "Empty the trash?" });
    await expect(ask).toContainText("A task edited on another device after this comes back.");
    await ask.getByRole("button", { name: "Cancel" }).click();
  });
});

test.describe("what the dialog says out loud", () => {
  test("a replaced kit is said inside the dialog too", async ({ page }) => {
    await open(page);
    await turnOn(page);
    await page.getByRole("button", { name: "Replace Recovery Kit" }).click();
    const code = (await page.getByTestId("kit-code").textContent())!.trim();
    await page.getByLabel(/Third group/).fill(third(code));
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByTestId("sync-message")).toHaveText("Recovery Kit replaced");
  });

  test("a second, empty device that joins is only told sync is on", async ({
    browser,
    context,
    api,
  }) => {
    const page = await context.newPage();
    await open(page);
    await page.getByLabel("New task").fill("from the first device");
    await page.getByLabel("New task").press("Enter");
    const code = await turnOn(page);
    const other = await browser.newContext();
    await api.install(other);
    const second = await other.newPage();
    await open(second);
    await openDialog(second);
    await second.getByRole("button", { name: "Already syncing? Enter your Recovery Kit." }).click();
    await second.locator("#sync-join").fill(code);
    await second.getByRole("button", { name: "Sync this device" }).click();
    await expect(second.getByTestId("sync-message")).toHaveText("Sync is on.");
    await other.close();
  });

  test("a second device that already held a task is told its boards merged", async ({
    browser,
    context,
    api,
  }) => {
    const page = await context.newPage();
    await open(page);
    await page.getByLabel("New task").fill("from the first device");
    await page.getByLabel("New task").press("Enter");
    const code = await turnOn(page);
    const other = await browser.newContext();
    await api.install(other);
    const second = await other.newPage();
    await open(second);
    await second.getByLabel("New task").fill("from the second device");
    await second.getByLabel("New task").press("Enter");
    await openDialog(second);
    await second.getByRole("button", { name: "Already syncing? Enter your Recovery Kit." }).click();
    await second.locator("#sync-join").fill(code);
    await second.getByRole("button", { name: "Sync this device" }).click();
    await expect(second.getByTestId("sync-message")).toHaveText(MERGED);
    await other.close();
  });
});

test.describe("a capability probe that stalls", () => {
  const NEWER = "Sync needs a newer browser";
  const PAST_TIMEOUT = 5_500;

  /** The first open of the probe database never answers; later ones go through. */
  const stallFirstProbeOpen = () => {
    const w = window as unknown as { __probeOpens: number };
    w.__probeOpens = 0;
    const real = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (name: string, version?: number) {
      if (name !== "prune-probe") return real.call(this, name, version);
      w.__probeOpens += 1;
      if (w.__probeOpens === 1) return {} as IDBOpenDBRequest;
      return real.call(this, name, version);
    };
  };
  const probeOpens = (page: Page) =>
    page.evaluate(() => (window as unknown as { __probeOpens: number }).__probeOpens);
  const close = async (page: Page) => {
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
  };

  test("is tried again at the next open, and sync turns on without a reload", async ({ page }) => {
    await page.addInitScript(stallFirstProbeOpen);
    await open(page);
    await openDialog(page);
    await page.waitForTimeout(PAST_TIMEOUT);
    expect(await probeOpens(page)).toBe(1);
    await expect(page.getByText(NEWER)).toHaveCount(0);
    await close(page);
    await openDialog(page);
    await expect.poll(() => probeOpens(page)).toBe(2);
    await page.waitForTimeout(500);
    await expect(page.getByText(NEWER)).toHaveCount(0);
    await page.getByRole("button", { name: "Turn on sync" }).click();
    await expect(page.getByTestId("kit-code")).toBeVisible();
    const code = (await page.getByTestId("kit-code").textContent())!.trim();
    await page.getByLabel(/Third group/).fill(third(code));
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByTestId("sync-message")).toHaveText("Sync is on.");
  });

  test("two opens while the first probe is still running share it", async ({ page }) => {
    await page.addInitScript(stallFirstProbeOpen);
    await open(page);
    await openDialog(page);
    await close(page);
    await openDialog(page);
    await close(page);
    await openDialog(page);
    expect(await probeOpens(page)).toBe(1);
  });

  for (const [label, press] of [
    ["Turn on sync", async (p: Page) => p.getByRole("button", { name: "Turn on sync" }).click()],
    ["Join", async (p: Page) => p.getByRole("button", { name: /Already syncing/ }).click()],
  ] as const) {
    test(`pressing ${label} tries a probe that is still unknown again, without waiting for it`, async ({
      page,
    }) => {
      await page.addInitScript(() => {
        const w = window as unknown as { __probeOpens: number };
        w.__probeOpens = 0;
        const real = IDBFactory.prototype.open;
        IDBFactory.prototype.open = function (name: string, version?: number) {
          if (name !== "prune-probe") return real.call(this, name, version);
          w.__probeOpens += 1;
          return {} as IDBOpenDBRequest; // every probe open stalls
        };
      });
      await open(page);
      await openDialog(page);
      await page.waitForTimeout(PAST_TIMEOUT);
      expect(await probeOpens(page)).toBe(1);
      await press(page);
      await expect.poll(() => probeOpens(page)).toBe(2);
      // The probe is stalled again, yet the next view is already there.
      await expect(page.locator("dialog[open] h3").first()).not.toHaveText("Turn on sync", {
        timeout: 2_000,
      });
    });
  }

  for (const failures of [1, 3]) {
    test(`an OperationError from generateKey ${failures}x does not block turning on`, async ({
      page,
    }) => {
      await page.addInitScript((times) => {
        const real = crypto.subtle.generateKey.bind(crypto.subtle);
        let n = 0;
        (crypto.subtle as { generateKey: unknown }).generateKey = (
          alg: unknown,
          ...rest: unknown[]
        ) => {
          if (alg === "Ed25519" && n++ < times)
            return Promise.reject(new DOMException("operation failed", "OperationError"));
          return (real as (...a: unknown[]) => Promise<unknown>)(alg, ...rest);
        };
      }, failures);
      await open(page);
      await openDialog(page);
      await page.waitForTimeout(500);
      await expect(page.getByText(NEWER)).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Turn on sync" })).toBeEnabled();
      await page.getByRole("button", { name: "Turn on sync" }).click();
      await expect(page.getByTestId("kit-code")).toBeVisible();
      const code = (await page.getByTestId("kit-code").textContent())!.trim();
      await page.getByLabel(/Third group/).fill(third(code));
      await page.getByRole("button", { name: "Continue" }).click();
      await expect(page.getByTestId("sync-message")).toHaveText("Sync is on.");
    });
  }

  test("a device that already syncs is not degraded by it", async ({ context }) => {
    const first = await context.newPage();
    await open(first);
    await turnOn(first);
    await first.close();
    const page = await context.newPage();
    await page.addInitScript(stallFirstProbeOpen);
    await open(page);
    await openDialog(page);
    await page.waitForTimeout(PAST_TIMEOUT);
    await expect(page.getByText(NEWER)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Replace Recovery Kit" })).toBeEnabled();
  });
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 800 } });

  test("no field of the sync dialog is small enough for iOS to zoom in on focus", async ({
    page,
  }) => {
    await open(page);
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
    await showKit(page);
    await expect(dialog(page).getByRole("textbox").first()).toBeVisible();
    expect(await fieldsUnder16px(page)).toEqual([]);
    await page.reload();
    await openDialog(page);
    await page.getByRole("button", { name: JOIN_BUTTON }).click();
    await expect(dialog(page).getByRole("textbox").first()).toBeVisible();
    expect(await fieldsUnder16px(page)).toEqual([]);
  });
});

test.describe("a board saved by a newer version of prune", () => {
  test("sync pauses for an update, and the dialog offers Reload", async ({ page, api }) => {
    await open(page);
    const code = await turnOn(page);
    const reload = dialog(page).getByRole("button", { name: "Reload", exact: true });
    await expect(page.getByRole("button", { name: "Sync now" })).toBeVisible();
    await expect(reload).toHaveCount(0);

    // Another device on a newer build pushes: sealed here with the kit's own keys.
    const kit = await parseKit(code);
    if (!kit.ok) throw new Error("the shown kit does not parse");
    const keys = await deriveBoardKeys(kit.secret);
    const doc = await page.evaluate(() => JSON.parse(localStorage.getItem("prune:board")!));
    const ver = api.boards.get(keys.boardId)!.ver + 1;
    api.boards.set(
      keys.boardId,
      await sealBoard({
        doc: { ...doc, schemaVersion: SCHEMA_VERSION + 1 },
        dek: keys.dek,
        boardId: keys.boardId,
        ver,
      }),
    );

    await page.getByRole("button", { name: "Sync now" }).click();
    const paused = "Paused: Update prune to keep syncing";
    await expect(page.getByTestId("sync-status")).toContainText(paused);
    await expect(reload).toBeVisible();

    await page.evaluate(() => void ((window as unknown as { __tab?: number }).__tab = 1));
    await Promise.all([page.waitForEvent("load"), reload.click()]);
    expect(
      await page.evaluate(() => (window as unknown as { __tab?: number }).__tab),
      "a full page load",
    ).toBeUndefined();
    // This build is still the older one: the pause is back after the load.
    await expect(page.getByTestId("sync-status")).toContainText(paused);
  });
});
