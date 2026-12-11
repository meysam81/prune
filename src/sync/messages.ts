// Every sentence of the sync UI. Kept apart from `board/lib/messages.ts` so that the default
// build (no `PUBLIC_API_URL`) ships none of it. `V` rows are fixed by the spec; the rest is
// draft copy the owner reviews (listed in the PR).
export const SYNC_MSG = {
  // Header and dialog chrome (draft).
  button: "Sync",
  title: "Sync",
  close: "Close",
  back: "Back",
  status: {
    synced: "Synced", // V
    syncing: "Syncing", // V
    offline: "Offline (saved on this device)", // V
    paused: "Paused: ",
    stopped: "Sync stopped on this device; enter your Recovery Kit", // V
    label: "Sync status",
  },
  pause: {
    "too-large":
      "Your board is too large to sync. Empty the trash from the Data menu or shorten long notes.", // V
    update: "Update prune to keep syncing", // V
    integrity: "The synced data failed its integrity check", // V
    replaced: "Another device replaced the Recovery Kit: enter its kit.", // V
    clock: "This device's clock and the sync server disagree by more than a day.", // V
    readonly: "editing is off",
    unreadable: "This version of prune can't read the synced board.",
    gone: "The synced board is gone.",
    "storage-full": "Storage is full on this device, so the synced board can't be saved here.",
    blocked: "This browser isn't letting prune save.",
    error: "Sync hit an unexpected error. Your board is safe on this device.",
  },
  intro:
    "Sync keeps the same board on every device you use. Your board is encrypted on this device before it leaves it. The server can't read it and we can't recover it for you: the Recovery Kit is the only way back in.",
  privacy: {
    before: "How sync handles your data is on the ",
    link: "privacy page",
    after: ".",
    opensNew: " (opens in a new tab)",
  },
  safari:
    "Safari clears this device's data after 7 days unused. Your synced board stays safe; you need your Recovery Kit to restore it. Keep the kit somewhere other than this device.", // V
  unsupported: "Sync needs a newer browser", // V
  buttons: {
    turnOn: "Turn on sync", // V
    turnOff: "Turn off sync on this device", // V
    deleteBoard: "Delete my synced board", // V
    enterNewKit: "Enter a new Recovery Kit", // V
    turnOffHere: "Turn off sync here", // V
    reupload: "Upload this device's board again", // V
    syncNow: "Sync now",
    replaceKit: "Replace Recovery Kit",
    tryAgain: "Try again",
  },
  kit: {
    title: "Your Recovery Kit",
    body: "This code opens your synced board. Save it somewhere other than this device. Anyone who has it can read and change your board, and nobody can get it back for you.",
    confirm: "Type the third group to confirm you saved it.", // V
    thirdGroup: "Third group",
    mismatch: "That isn't the third group.",
    continue: "Continue",
    print: "Print",
    download: "Download",
    fileHint: "Keep this file somewhere other than this device.",
    fileHint2: "Anyone who has this code can read and change your synced board.",
    printHeading: "prune Recovery Kit",
  },
  join: {
    heading: "Already syncing? Enter your Recovery Kit.", // V
    field: "Recovery Kit",
    button: "Sync this device",
    length: "A Recovery Kit has 28 characters.",
    chars: "Use letters and digits only.",
    check: "That code has a typo. Check it against your kit.",
    notFound: "No board matches this code. Check the code, or the board may have been deleted.",
    same: "This device already syncs that board.",
  },
  switch: {
    question: "Switch to this board? This device will merge its board into it.", // V
    confirm: "Switch",
    cancel: "Cancel",
  },
  gone: {
    question: "Did you replace the kit on another device? If so, enter the new kit instead.", // V
  },
  out: {
    replaced: "Recovery Kit replaced", // V
    clockOff: "This device's clock is off; prune is correcting for it.", // V
    on: "Sync is on.",
    merged: "Sync is on. Your synced board is now on this device, merged with what was here.",
    turnedOnElsewhere:
      "Sync was turned on from another tab, with that tab's Recovery Kit. The kit shown here was not used and will not work: keep the other one, or replace the Recovery Kit below.",
    rollback:
      "The synced board went back to an earlier version. prune restored it from this device.",
    restart: "That code was already in use, so prune made a new Recovery Kit. Save the new one.",
    slow: "This device is too slow to finish the check. Try again.",
    refused: "The server didn't accept the check. Try again.",
    full: "This server isn't taking new boards right now. Try again later.",
    rate: "Too many attempts. Try again in a few minutes.",
    offlineCreate:
      "Couldn't reach the server. prune will finish turning on sync when you're back online.",
    replaceIntro:
      "Replace the Recovery Kit if a device is lost or someone may have seen the kit. Your other devices will need the new kit.",
    resumeRefused: "Sync couldn't be turned on. Open Sync to try again.",
    offline: "Couldn't reach the server. Nothing was changed. Try again when you're back online.",
    replacePending:
      "Couldn't reach the server. prune will finish replacing the Recovery Kit when you're back online.",
    error: "Sync hit an unexpected error. Your board is safe on this device.",
    busy: "Sync is still finishing something on this device. Wait a moment, then try again.",
    storage:
      "prune couldn't save sync data on this device. Allow site data for this site, then try again.",
    delete:
      "Type delete to remove your synced board from the server. Other devices will stop syncing; the board stays on every device.",
    deleteField: "Type delete to confirm",
  },
} as const;
