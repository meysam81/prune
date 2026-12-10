import { describe, expect, test } from "vitest";
import { formatKit } from "./crypto/kit";
import { seq } from "./crypto/test-helpers";
import type { CreateRefusal, PauseReason, SyncStatus } from "./engine/engine";
import { SYNC_MSG } from "./messages";
import {
  announcement,
  isSafariBrowser,
  joinErrorText,
  noticeText,
  pauseText,
  refusalText,
  statusLabel,
  thirdGroupMatches,
  thirdGroupWrong,
  viewForStatus,
} from "./ui-logic";

const UA = {
  macSafari:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
  iphoneSafari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
  chrome:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  edge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0",
  firefox: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:127.0) Gecko/20100101 Firefox/127.0",
  criOS:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.0.0 Mobile/15E148 Safari/604.1",
  fxiOS:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/127.0 Mobile/15E148 Safari/605.1.15",
  edgiOS:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 EdgiOS/126.0 Mobile/15E148 Safari/605.1.15",
  edgA: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36 EdgA/126.0",
  opiOS:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) OPiOS/16.0 Mobile/15E148 Safari/9537.53",
  opera:
    "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 OPR/110.0.0.0",
  samsung:
    "Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36",
  androidWebkit:
    "Mozilla/5.0 (Linux; Android 9) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Safari/537.36",
  homeScreenApp:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
};

describe("isSafariBrowser", () => {
  test("true for Safari on macOS and iPhone in a tab", () => {
    expect(isSafariBrowser(UA.macSafari, false)).toBe(true);
    expect(isSafariBrowser(UA.iphoneSafari, false)).toBe(true);
  });
  test("false for a Home Screen app, standalone or without the Safari token", () => {
    expect(isSafariBrowser(UA.iphoneSafari, true)).toBe(false);
    expect(isSafariBrowser(UA.macSafari, true)).toBe(false);
    expect(isSafariBrowser(UA.homeScreenApp, false)).toBe(false);
  });
  test.each([
    "chrome",
    "edge",
    "firefox",
    "criOS",
    "fxiOS",
    "edgiOS",
    "edgA",
    "opiOS",
    "opera",
    "samsung",
    "androidWebkit",
  ] as const)("false for %s", (name) => expect(isSafariBrowser(UA[name], false)).toBe(false));
});

describe("thirdGroupMatches", async () => {
  const code = await formatKit(seq(16, 0));
  const g = (n: number) => code.split("-")[n - 1]!;
  test("accepts the group in any spelling the kit grammar allows", () => {
    expect(thirdGroupMatches(code, g(3))).toBe(true);
    expect(thirdGroupMatches(code, g(3).toLowerCase())).toBe(true);
    expect(thirdGroupMatches(code, ` ${g(3).slice(0, 3)}-${g(3).slice(3)} `)).toBe(true);
  });
  test("reads I and L as 1 and O as 0", () => {
    // Build a code whose third group has a 1 and a 0 in it.
    const probe = "ABCDEFG-HIJKMNP-1Q0RST1-VWXYZ12";
    expect(thirdGroupMatches(probe, "iQoRSTl")).toBe(true);
    expect(thirdGroupMatches(probe, "LQORSTI")).toBe(true);
    expect(thirdGroupMatches(probe, "1Q0RST1")).toBe(true);
  });
  test("refuses groups 2 and 4, a near miss, a longer text and empty input", () => {
    expect(thirdGroupMatches(code, g(2))).toBe(false);
    expect(thirdGroupMatches(code, g(4))).toBe(false);
    expect(thirdGroupMatches(code, g(3).slice(0, 6))).toBe(false);
    expect(thirdGroupMatches(code, g(3) + "0")).toBe(false);
    expect(thirdGroupMatches(code, "")).toBe(false);
    expect(thirdGroupMatches(code, " - ")).toBe(false);
    expect(thirdGroupMatches("", "")).toBe(false);
  });
});

describe("thirdGroupWrong", async () => {
  const code = await formatKit(seq(16, 0));
  const g = (n: number) => code.split("-")[n - 1]!;
  test("a partial group is not an error yet; a whole wrong one is; the right one is not", () => {
    expect(thirdGroupWrong(code, "")).toBe(false);
    expect(thirdGroupWrong(code, g(3).slice(0, 4))).toBe(false);
    expect(thirdGroupWrong(code, g(2))).toBe(true);
    expect(thirdGroupWrong(code, g(3))).toBe(false);
    expect(thirdGroupWrong(code, g(3) + "0")).toBe(true);
  });
});

describe("texts", () => {
  test("statusLabel gives the verbatim strings", () => {
    expect(statusLabel({ kind: "synced" })).toBe("Synced");
    expect(statusLabel({ kind: "syncing" })).toBe("Syncing");
    expect(statusLabel({ kind: "offline" })).toBe("Offline (saved on this device)");
    expect(statusLabel({ kind: "stopped" })).toBe(
      "Sync stopped on this device; enter your Recovery Kit",
    );
    expect(statusLabel({ kind: "off" })).toBe("");
  });

  const reasons: PauseReason[] = [
    "readonly",
    "too-large",
    "update",
    "integrity",
    "unreadable",
    "gone",
    "replaced",
    "clock",
    "storage-full",
    "blocked",
    "error",
  ];
  test("a pause says Paused: and its reason, and every reason has its own sentence", () => {
    const seen = new Set<string>();
    for (const reason of reasons) {
      const s: SyncStatus = { kind: "paused", reason };
      expect(statusLabel(s)).toBe(`Paused: ${pauseText(reason)}`);
      expect(pauseText(reason)).not.toBe("");
      seen.add(pauseText(reason));
    }
    expect(seen.size).toBe(reasons.length);
    expect(pauseText("update")).toBe("Update prune to keep syncing");
    expect(pauseText("integrity")).toBe("The synced data failed its integrity check");
    expect(pauseText("readonly")).toBe("editing is off");
  });

  test("refusalText maps every CreateRefusal kind to its row", () => {
    const rows: [CreateRefusal, string][] = [
      [{ kind: "restart" }, SYNC_MSG.out.restart],
      [{ kind: "full" }, SYNC_MSG.out.full],
      [{ kind: "rate", retryAfter: 30 }, SYNC_MSG.out.rate],
      [{ kind: "rate", retryAfter: null }, SYNC_MSG.out.rate],
      [{ kind: "slow" }, SYNC_MSG.out.slow],
      [{ kind: "refused" }, SYNC_MSG.out.refused],
      [{ kind: "tooLarge" }, SYNC_MSG.pause["too-large"]],
      [{ kind: "problem", reason: "integrity" }, SYNC_MSG.pause.integrity],
      [{ kind: "problem", reason: "update" }, SYNC_MSG.pause.update],
      [{ kind: "problem", reason: "unreadable" }, SYNC_MSG.pause.unreadable],
    ];
    for (const [r, text] of rows) expect(refusalText(r)).toBe(text);
    expect(refusalText({ kind: "full" })).toBe(
      "This server isn't taking new boards right now. Try again later.",
    );
    expect(refusalText({ kind: "slow" })).toBe(
      "This device is too slow to finish the check. Try again.",
    );
  });

  test("the notice mapping: restart of a resumed create uses the resume-refused row", () => {
    expect(noticeText({ kind: "resume-refused", refusal: { kind: "restart" } })).toBe(
      "Sync couldn't be turned on. Open Sync to try again.",
    );
    expect(noticeText({ kind: "resume-refused", refusal: { kind: "full" } })).toBe(
      SYNC_MSG.out.full,
    );
    expect(noticeText({ kind: "rollback" })).toBe(SYNC_MSG.out.rollback);
    expect(noticeText({ kind: "replaced" })).toBe("Recovery Kit replaced");
  });

  test("the typed-kit errors", () => {
    expect(joinErrorText("length")).toBe("A Recovery Kit has 28 characters.");
    expect(joinErrorText("chars")).toBe("Use letters and digits only.");
    expect(joinErrorText("check")).toBe("That code has a typo. Check it against your kit.");
  });

  test("the dialog opens on the view for the status", () => {
    expect(viewForStatus({ kind: "off" })).toBe("intro");
    expect(viewForStatus({ kind: "stopped" })).toBe("join");
    expect(viewForStatus({ kind: "paused", reason: "gone" })).toBe("gone");
    expect(viewForStatus({ kind: "paused", reason: "replaced" })).toBe("join");
    for (const kind of ["synced", "syncing", "offline"] as const)
      expect(viewForStatus({ kind })).toBe("manage");
    expect(viewForStatus({ kind: "paused", reason: "clock" })).toBe("manage");
  });
});

describe("announcement", () => {
  const run = (kinds: SyncStatus[]) => {
    let recovering = false;
    return kinds.map((k) => {
      const a = announcement(k, recovering);
      recovering = a.recovering;
      return a.text;
    });
  };
  const paused: SyncStatus = { kind: "paused", reason: "gone" };

  test("the routine Syncing and Synced flicker says nothing", () => {
    expect(
      run([{ kind: "syncing" }, { kind: "synced" }, { kind: "syncing" }, { kind: "synced" }]),
    ).toEqual(["", "", "", ""]);
  });

  test("a pause, offline and stopped are announced with the status label", () => {
    for (const s of [paused, { kind: "offline" }, { kind: "stopped" }] as SyncStatus[]) {
      expect(announcement(s, false)).toEqual({
        text: `${SYNC_MSG.status.label}: ${statusLabel(s)}`,
        recovering: true,
      });
    }
  });

  test("the return to Synced is announced once, even through Syncing", () => {
    const out = run([
      paused,
      { kind: "syncing" },
      { kind: "synced" },
      { kind: "syncing" },
      { kind: "synced" },
    ]);
    expect(out[1]).toBe("");
    expect(out[2]).toBe(`${SYNC_MSG.status.label}: ${SYNC_MSG.status.synced}`);
    expect(out.slice(3)).toEqual(["", ""]);
  });

  test("turning sync off ends the recovery", () => {
    expect(run([paused, { kind: "off" }, { kind: "synced" }])).toEqual([
      expect.any(String),
      "",
      "",
    ]);
  });
});
