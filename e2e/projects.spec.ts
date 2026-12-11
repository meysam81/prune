import { expect, test } from "./fixtures";

const picker = (page) => page.getByLabel("Project", { exact: true });
const dialog = (page) => page.getByRole("dialog", { name: "Projects" });

async function openDialog(page) {
  await page.getByRole("button", { name: "Projects", exact: true }).click();
  await expect(dialog(page)).toBeVisible();
}

async function create(page, name) {
  await openDialog(page);
  await dialog(page).getByLabel("New project").fill(name);
  await dialog(page).getByRole("button", { name: "Add", exact: true }).click();
}

test("a click outside closes Projects and focus returns to its button", async ({ page }) => {
  await page.goto("/app/");
  await openDialog(page);
  // The dialog is a centred card at this width: the top-left corner is the dimmed area.
  await page.mouse.click(10, 10);
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByRole("button", { name: "Projects", exact: true })).toBeFocused();
});

test("a new project is created and selected, and the dialog closes", async ({ page }) => {
  await page.goto("/app/");
  await create(page, "Work");
  await expect(dialog(page)).toBeHidden();
  await expect(picker(page).locator("option:checked")).toHaveText("Work");
  await expect(page.getByRole("button", { name: "Projects", exact: true })).toBeFocused();
});

test("a taken or empty name shows its error and keeps the typed text", async ({ page }) => {
  await page.goto("/app/");
  await create(page, "Work");
  await openDialog(page);
  const field = dialog(page).getByLabel("New project");
  await field.fill("work");
  await dialog(page).getByRole("button", { name: "Add", exact: true }).click();
  await expect(dialog(page).getByText("You already have a project with this name.")).toBeVisible();
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(field).toHaveValue("work");
  await field.fill("");
  await dialog(page).getByRole("button", { name: "Add", exact: true }).click();
  await expect(dialog(page).getByText("Enter a name.")).toBeVisible();
  await field.fill("x".repeat(61));
  await dialog(page).getByRole("button", { name: "Add", exact: true }).click();
  await expect(dialog(page).getByText("Use 60 characters or fewer.")).toBeVisible();
});

test("renaming a project updates the picker; an invalid rename keeps its draft", async ({
  page,
}) => {
  await page.goto("/app/");
  await create(page, "Work");
  await create(page, "Home");
  await openDialog(page);
  const work = dialog(page).getByLabel("Rename Work");
  await work.fill("home");
  await work.press("Enter");
  await expect(dialog(page).getByText("You already have a project with this name.")).toBeVisible();
  await expect(work).toHaveValue("home");
  await work.fill("Job");
  await work.press("Enter");
  await expect(dialog(page).getByLabel("Rename Job")).toHaveValue("Job");
  await expect(picker(page).locator("option", { hasText: "Job" })).toHaveCount(1);
  await expect(picker(page).locator("option", { hasText: "Work" })).toHaveCount(0);
});

test("Esc on the confirmation closes only it: Projects stays open with its draft", async ({
  page,
}) => {
  await page.goto("/app/");
  await create(page, "Job");
  await create(page, "Home");
  await openDialog(page);
  // A taken name keeps its draft and its error.
  await dialog(page).getByLabel("Rename Home").fill("Job");
  await dialog(page)
    .locator("li", { has: page.getByLabel("Rename Job") })
    .getByRole("button", { name: "Delete" })
    .click();
  const ask = page.getByRole("alertdialog", { name: 'Delete "Job"?' });
  await expect(ask).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(ask).toBeHidden();
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByLabel("Rename Job")).toBeVisible();
  await expect(dialog(page).getByText("You already have a project with this name.")).toBeVisible();
});

test("a 60-character project name keeps its confirmation inside a phone screen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/app/");
  const name = "p".repeat(60);
  await create(page, name);
  await openDialog(page);
  await dialog(page).getByRole("button", { name: "Delete" }).click();
  const ask = page.getByRole("alertdialog");
  await expect(ask).toBeVisible();
  // The name wraps inside the card: nothing is cut and nothing scrolls sideways in it.
  expect(await ask.evaluate((d) => d.scrollWidth - d.clientWidth)).toBeLessThanOrEqual(0);
  const heading = (await ask.getByRole("heading").boundingBox())!;
  const box = (await ask.boundingBox())!;
  expect(heading.x + heading.width).toBeLessThanOrEqual(box.x + box.width);
  await expect(ask.getByRole("button", { name: "Delete project" })).toBeInViewport({ ratio: 1 });
});

test("deleting a project moves its tasks to Inbox, and Undo restores it", async ({ page }) => {
  await page.goto("/app/");
  await create(page, "Job");
  for (const title of ["first task", "second task"]) {
    await page.getByLabel("New task").fill(title);
    await page.getByRole("button", { name: "Add task" }).click();
  }
  await expect(page.getByText("first task")).toBeVisible();

  page.on("dialog", (d) => {
    throw new Error(`browser dialog: ${d.message()}`);
  });
  await openDialog(page);
  await dialog(page)
    .locator("li", { has: page.getByLabel("Rename Job") })
    .getByRole("button", { name: "Delete" })
    .click();
  const ask = page.getByRole("alertdialog", { name: 'Delete "Job"?' });
  await expect(ask).toContainText("Its 2 tasks move to Inbox. You can undo this right after.");
  await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
  await ask.getByRole("button", { name: "Delete project" }).click();
  await expect(ask).toBeHidden();
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByRole("button", { name: "Projects", exact: true })).toBeFocused();

  await expect(page.getByText("Project deleted. Its tasks moved to Inbox.")).toBeVisible();
  await expect(picker(page).locator("option", { hasText: "Job" })).toHaveCount(0);
  await picker(page).selectOption({ label: "Inbox" });
  await expect(page.getByText("first task")).toBeVisible();
  await expect(page.getByText("second task")).toBeVisible();

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(picker(page).locator("option", { hasText: "Job" })).toHaveCount(1);
  await picker(page).selectOption({ label: "Job" });
  await expect(page.getByText("first task")).toBeVisible();
  await expect(page.getByText("second task")).toBeVisible();

  await page.reload();
  await expect(picker(page).locator("option", { hasText: "Job" })).toHaveCount(1);
  await picker(page).selectOption({ label: "Job" });
  await expect(page.getByText("first task")).toBeVisible();
  await expect(page.getByText("second task")).toBeVisible();
});
