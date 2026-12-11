import { beforeEach, expect, test } from "vitest";
import { answer, confirm, pending, type ConfirmRequest } from "./confirm";

const R: ConfirmRequest = { title: "Delete?", body: "Gone for good.", action: "Delete" };
const R2: ConfirmRequest = { title: "Again?", body: "Still gone.", action: "Delete" };

beforeEach(() => answer(false));

test("a request is pending until it is answered, and resolves with the answer", async () => {
  const yes = confirm(R);
  expect(pending.value).toBe(R);
  answer(true);
  expect(await yes).toBe(true);
  expect(pending.value).toBeNull();

  const no = confirm(R);
  answer(false);
  expect(await no).toBe(false);
  expect(pending.value).toBeNull();
});

test("a second request answers the first one no", async () => {
  const first = confirm(R);
  const second = confirm(R2);
  expect(await first).toBe(false);
  expect(pending.value).toBe(R2);
  answer(true);
  expect(await second).toBe(true);
});

test("an answer with nothing pending does nothing", () => {
  answer(true);
  expect(pending.value).toBeNull();
});

test("a late answer for a replaced request leaves the new one pending", async () => {
  const first = confirm(R);
  const second = confirm(R2);
  expect(await first).toBe(false);
  // The first dialog's close event, arriving after the second request.
  answer(false, R);
  expect(pending.value).toBe(R2);
  answer(true, R2);
  expect(await second).toBe(true);
});
