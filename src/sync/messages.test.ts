import { expect, test } from "vitest";
import { SYNC_MSG as M } from "./messages";

// The rows the spec fixes word for word (V in the plan's copy table).
test("every verbatim string is exactly as the spec has it", () => {
  expect(M.status).toMatchObject({
    synced: "Synced",
    syncing: "Syncing",
    offline: "Offline (saved on this device)",
    stopped: "Sync stopped on this device; enter your Recovery Kit",
  });
  expect(M.pause["too-large"]).toBe(
    "Your board is too large to sync. Empty the trash from the Data menu or shorten long notes.",
  );
  expect(M.pause.update).toBe("Update prune to keep syncing");
  expect(M.pause.integrity).toBe("The synced data failed its integrity check");
  expect(M.pause.replaced).toBe("Another device replaced the Recovery Kit: enter its kit.");
  expect(M.pause.clock).toBe(
    "This device's clock and the sync server disagree by more than a day.",
  );
  expect(M.safari).toBe(
    "Safari clears this device's data after 7 days unused. Your synced board stays safe; you need your Recovery Kit to restore it. Keep the kit somewhere other than this device.",
  );
  expect(M.unsupported).toBe("Sync needs a newer browser");
  expect(M.buttons).toMatchObject({
    turnOn: "Turn on sync",
    turnOff: "Turn off sync on this device",
    deleteBoard: "Delete my synced board",
    enterNewKit: "Enter a new Recovery Kit",
    turnOffHere: "Turn off sync here",
    reupload: "Upload this device's board again",
  });
  expect(M.kit.confirm).toBe("Type the third group to confirm you saved it.");
  expect(M.join.heading).toBe("Already syncing? Enter your Recovery Kit.");
  expect(M.switch.question).toBe("Switch to this board? This device will merge its board into it.");
  expect(M.gone.question).toBe(
    "Did you replace the kit on another device? If so, enter the new kit instead.",
  );
  expect(M.out.replaced).toBe("Recovery Kit replaced");
  expect(M.out.clockOff).toBe("This device's clock is off; prune is correcting for it.");
});

test("the rows the owner added after the review", () => {
  expect(M.out.turnedOnElsewhere).toBe(
    "Sync was turned on from another tab, with that tab's Recovery Kit. The kit shown here was not used and will not work: keep the other one, or replace the Recovery Kit below.",
  );
  expect(M.out.merged).toBe(
    "Sync is on. Your synced board is now on this device, merged with what was here.",
  );
  expect(M.privacy.before + M.privacy.link + M.privacy.after).toBe(
    "How sync handles your data is on the privacy page.",
  );
  expect(M.privacy.link).toBe("privacy page");
});

test("the drafted rows match the plan's table", () => {
  expect(M.intro).toBe(
    "Sync keeps the same board on every device you use. Your board is encrypted on this device before it leaves it. The server can't read it and we can't recover it for you: the Recovery Kit is the only way back in.",
  );
  expect(M.out.offlineCreate).toBe(
    "Couldn't reach the server. prune will finish turning on sync when you're back online.",
  );
  expect(M.out.offline).toBe(
    "Couldn't reach the server. Nothing was changed. Try again when you're back online.",
  );
  expect(M.out.busy).toBe(
    "Sync is still finishing something on this device. Wait a moment, then try again.",
  );
  expect(M.out.storage).toBe(
    "prune couldn't save sync data on this device. Allow site data for this site, then try again.",
  );
  expect(M.out.delete).toBe(
    "Type delete to remove your synced board from the server. Other devices will stop syncing; the board stays on every device.",
  );
  expect(M.join.notFound).toBe(
    "No board matches this code. Check the code, or the board may have been deleted.",
  );
});
