/**
 * History page (app/protected/history, components/history/, lib/history/ and the
 * core.v_history_* / core.v_profile_names views). Covers filter, sort, and paging; the
 * out-of-range filter; CSV export (row count equals the on-screen total, BOM, formula
 * prefix); Star treatments hidden from viewers; and a volunteer seeing another user's
 * recorder name; delete, Undo, and restore for Admins/Technicians (not Volunteers); and the
 * same-day "already recorded" notice on a form. Rows are seeded through SQL and tagged with RUN_TAG notes so every
 * assertion targets exactly this run's data. Tier 3 (reads views over RLS-protected tables).
 */
import { expect, test, type Page } from "@playwright/test";
import { loadExistingEntries } from "../../../../lib/daily-operations/existing-entries";
import { formatHistoryTime } from "../../../../lib/history/datasets";
import {
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  anonRoleClient,
  cleanupStep,
  dbQuery,
  findGrahamStar,
  gotoHydrated,
  loginAs,
  RUN_TAG,
  signInRoleClient,
  sqlLiteral,
  TECH_EMAIL,
  TECH_PASSWORD,
  todayDateString,
  VIEWER_EMAIL,
  VIEWER_PASSWORD,
  VOLUNTEER_EMAIL,
  VOLUNTEER_PASSWORD,
} from "./helpers";

const TAG = `${RUN_TAG}-history`;
const CHECK_COUNT = 60;
const FORMULA_NOTE = `=${TAG} formula`;
const NOTE_SEARCH = `?q=${encodeURIComponent(TAG)}&range=90`;

let systemName = "";
let createdTargetId: number | null = null;
let technicianName = "";

function showingText(page: Page) {
  return page.getByText(/^Showing /).first();
}

async function totalOnScreen(page: Page) {
  const text = (await showingText(page).textContent()) ?? "";
  return Number(text.match(/of ([\d,]+)/)?.[1].replaceAll(",", ""));
}

test.beforeAll(() => {
  const [system] = dbQuery("select id, name from core.systems order by id limit 1");
  const [animal] = dbQuery("select id, tank_id from core.animals order by id limit 1");
  const [technician] = dbQuery(`select id, display_name from core.profiles where email = ${sqlLiteral(TECH_EMAIL)}`);
  const [volunteer] = dbQuery(`select id from core.profiles where email = ${sqlLiteral(VOLUNTEER_EMAIL)}`);
  systemName = String(system.name);
  technicianName = String(technician.display_name);

  // Technician-recorded rows: 60 AM checks (distinct temperatures for sorting), one formula note.
  dbQuery(`
    insert into core.daily_checks (system_id, check_type, water_running, temperature, checked_at, recorded_by, notes)
    select ${system.id}, 'AM', true, 10 + g / 10.0, now() - (g || ' hours')::interval, ${technician.id},
      case when g = 1 then ${sqlLiteral(FORMULA_NOTE)} else ${sqlLiteral(TAG + " check ")} || g end
    from generate_series(1, ${CHECK_COUNT}) g`);
  // One out-of-range ammonia reading (recorded by the volunteer) and one within range. Only
  // ammonia is set so other targets already in a shared database can't flag these rows.
  dbQuery(`
    insert into core.water_quality_readings (system_id, tested_at, recorded_by, ammonia, notes) values
      (${system.id}, now() - interval '3 hours', ${volunteer.id}, 9999, ${sqlLiteral(TAG + " ammonia high")}),
      (${system.id}, now() - interval '4 hours', ${volunteer.id}, 0, ${sqlLiteral(TAG + " ammonia fine")})`);
  const inserted = dbQuery(`
    insert into core.water_quality_target_ranges (system_id, parameter_key, max_value)
    values (${system.id}, 'ammonia', 1000) on conflict do nothing returning id`);
  createdTargetId = inserted.length ? Number(inserted[0].id) : null;
  dbQuery(`
    insert into core.star_treatments (animal_id, tank_id, treatment_type, amount, unit, administered_at, recorded_by, notes)
    values (${animal.id}, ${animal.tank_id}, 'Probiotic', 5, 'mL', now() - interval '2 hours', ${technician.id}, ${sqlLiteral(TAG + " star")})`);
});

test.afterAll(async () => {
  await cleanupStep("delete history fixtures", () => {
    dbQuery(`delete from core.star_treatments where notes like ${sqlLiteral(TAG + "%")}`);
    dbQuery(`delete from core.water_quality_readings where notes like ${sqlLiteral(TAG + "%")}`);
    dbQuery(`delete from core.daily_checks where notes like ${sqlLiteral(TAG + "%")} or notes = ${sqlLiteral(FORMULA_NOTE)}`);
    if (createdTargetId !== null) dbQuery(`delete from core.water_quality_target_ranges where id = ${createdTargetId}`);
  });
});

test.describe("History page as a technician", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeEach(async ({ page }) => {
    await loginAs(page, TECH_EMAIL, TECH_PASSWORD);
  });

  test("timestamps hydrate without browser errors", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoHydrated(page, `/protected/history?dataset=daily_check&q=${encodeURIComponent(TAG)}&range=90`);
    await expect(showingText(page)).toHaveText(new RegExp(`Showing 1–50 of ${CHECK_COUNT}`));
    expect(errors).toEqual([]);
  });

  test("filters, sorts, and pages", async ({ page }) => {
    await gotoHydrated(page, `/protected/history?dataset=daily_check&q=${encodeURIComponent(TAG)}&range=90&source=legacy`);
    await expect(page.getByRole("heading", { name: "History", level: 1 })).toBeVisible();
    await expect(showingText(page)).toHaveText(new RegExp(`Showing 1–50 of ${CHECK_COUNT}`));
    await expect(page.locator("tbody tr")).toHaveCount(50);
    await expect(page.getByRole("columnheader", { name: "Source", exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: "Next", exact: true }).click();
    await expect(showingText(page)).toHaveText(new RegExp(`Showing 51–${CHECK_COUNT} of ${CHECK_COUNT}`));
    await expect(page).not.toHaveURL(/[?&]source=/);
    await expect(page.locator("tbody tr")).toHaveCount(CHECK_COUNT - 50);
    await page.getByRole("button", { name: "Previous", exact: true }).click();
    await expect(showingText(page)).toHaveText(/Showing 1–50/);

    // The lowest temperature is 10.1 (g = 1); ascending puts it first and sets aria-sort.
    await page.getByRole("button", { name: "Temperature (°C)" }).click();
    await expect(page).toHaveURL(/sort=temperature&dir=asc/);
    const header = page.getByRole("columnheader", { name: "Temperature (°C)" });
    await expect(header).toHaveAttribute("aria-sort", "ascending");
    await expect(page.locator("tbody tr").first()).toContainText("10.1");

    await page.getByRole("combobox", { name: "System" }).selectOption({ label: systemName });
    await expect(page.getByRole("list", { name: "Active filters" }).getByText(systemName)).toBeVisible();
    await expect(page).toHaveURL(/system=\d+/);
    await page.getByRole("button", { name: "Clear all" }).click();
    await expect(page).not.toHaveURL(/system=/);
    await expect(page.getByRole("list", { name: "Active filters" })).toBeHidden();

    const search = page.getByRole("searchbox");
    await search.fill(`${TAG} check 7`);
    await search.press("Enter");
    await expect(page).toHaveURL(/check(\+|%20)7/);
    await expect(showingText(page)).toHaveText(/of 1\b/);

    await page.setViewportSize({ width: 390, height: 844 });
    const moreFilters = page.getByRole("button", { name: /filters/i });
    await expect(moreFilters).toBeVisible();
    await page.getByRole("combobox", { name: "System" }).selectOption({ label: systemName });
    await expect(page.getByRole("list", { name: "Active filters" }).getByText(systemName)).toBeVisible();
    const outOfRange = page.getByRole("checkbox", { name: "Out of range only" });
    await expect(outOfRange).toBeHidden();
    await moreFilters.click();
    await outOfRange.click();
    await expect(page).toHaveURL(/oor=1/);
    await expect(moreFilters).toHaveAttribute("aria-expanded", "true");
    await expect(outOfRange).toBeChecked();
    await expect(moreFilters).toContainText("1");
    await outOfRange.click();
    await expect(page).not.toHaveURL(/oor=1/);
    await expect(moreFilters).toHaveAttribute("aria-expanded", "false");
    await expect(outOfRange).toBeHidden();
    const dimensions = await page.evaluate(() => ({
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth + 1);
  });

  test("the out-of-range filter keeps only flagged water tests", async ({ page }) => {
    await gotoHydrated(page, `/protected/history${NOTE_SEARCH}&oor=1`);
    await expect(page.getByRole("combobox", { name: "Dataset" })).toHaveValue("Water quality");
    await expect(page.getByText("1 water test out of range.")).toBeVisible();
    await expect(page.locator("tbody tr")).toHaveCount(1);
    await expect(page.locator("tbody td", { hasText: "(outside target)" })).toHaveCount(1);
  });

  test("CSV export has every matching row, a BOM, and formula-safe cells", async ({ page }) => {
    await gotoHydrated(page, `/protected/history?dataset=daily_check&q=${encodeURIComponent(TAG)}&range=90`);
    const total = await totalOnScreen(page);
    expect(total).toBe(CHECK_COUNT);

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: /^Export / }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^history-daily_check-\d{4}-\d{2}-\d{2}-\d{4}-\d{2}-\d{2}\.csv$/);
    let text = "";
    for await (const chunk of await download.createReadStream()) text += chunk.toString("utf8");

    expect(text.charCodeAt(0)).toBe(0xfeff);
    const lines = text.slice(1).split("\r\n");
    expect(lines[0]).toBe('"Time","System","Check","Water running","Sump level checked","Temperature (°C)","Recorded by","Initials","Notes"');
    expect(lines.length - 1).toBe(total);
    expect(lines.slice(1).every((line) => line.includes(',"Yes","Not recorded",'))).toBe(true);
    expect(lines.some((line) => line.endsWith(`"'${FORMULA_NOTE}"`))).toBe(true);
    expect(lines.slice(1).every((line) => line.includes(`"${technicianName}"`))).toBe(true);
  });

  test("the API views are readable but not writable", async () => {
    const technician = await signInRoleClient(TECH_EMAIL, TECH_PASSWORD);
    const events = await technician.from("v_history_events").select("id").limit(1);
    expect(events.error).toBeNull();
    const update = await technician.from("v_profile_names").update({ display_name: "hacked" }).eq("id", 1);
    expect(update.error).not.toBeNull();
    const [{ name }] = dbQuery(`select display_name as name from core.profiles where email = ${sqlLiteral(TECH_EMAIL)}`);
    expect(name).toBe(technicianName);
  });
});

test.describe("History page for other roles", () => {
  test.describe.configure({ mode: "serial" });

  test("a viewer reads star treatments", async ({ page }) => {
    await loginAs(page, VIEWER_EMAIL, VIEWER_PASSWORD);
    await gotoHydrated(page, `/protected/history?dataset=star_treatment&q=${encodeURIComponent(TAG)}&range=90`);
    await expect(page.getByRole("combobox", { name: "Dataset" })).toHaveValue("Star treatments");
    await expect(page.locator("tbody tr").first()).toContainText(technicianName);
    await gotoHydrated(page, `/protected/history${NOTE_SEARCH}`);
    await expect(page.locator("tbody td", { hasText: "Star treatments" }).first()).toBeVisible();

    const viewer = await signInRoleClient(VIEWER_EMAIL, VIEWER_PASSWORD);
    const stars = await viewer.from("v_history_star_treatments").select("id").limit(1);
    expect(stars.error).toBeNull();
    const events = await viewer.from("v_history_events").select("id").limit(1);
    expect(events.error).toBeNull();
    const anon = await anonRoleClient().from("v_history_events").select("id").limit(1);
    expect(anon.error).not.toBeNull();
  });

  test("a volunteer sees who recorded other people's entries", async ({ page }) => {
    await loginAs(page, VOLUNTEER_EMAIL, VOLUNTEER_PASSWORD);
    await gotoHydrated(page, `/protected/history?dataset=daily_check&q=${encodeURIComponent(TAG)}&range=90`);
    await expect(page.locator("tbody tr").first()).toContainText(technicianName);
    await expect(page.locator("tbody td", { hasText: "Unknown" })).toHaveCount(0);

    // Star treatments are visible to volunteers, and the technician's name is on them.
    await gotoHydrated(page, `/protected/history?dataset=star_treatment&q=${encodeURIComponent(TAG)}&range=90`);
    await expect(page.getByRole("combobox", { name: "Dataset" })).toHaveValue("Star treatments");
    await expect(page.locator("tbody tr").first()).toContainText(technicianName);
  });
});

test.describe("History correction", () => {
  const tag = `${RUN_TAG}-correction`;
  const ids: Record<string, number> = {};

  test.beforeAll(() => {
    const star = findGrahamStar();
    const [system] = dbQuery("select id from core.systems order by id limit 1");
    const [tech] = dbQuery(`select id from core.profiles where email = ${sqlLiteral(TECH_EMAIL)}`);
    const [volunteer] = dbQuery(`select id from core.profiles where email = ${sqlLiteral(VOLUNTEER_EMAIL)}`);
    const [food] = dbQuery("select id from core.food_catalog where name = 'Krill' and is_active");
    const [catalog] = dbQuery("select id from core.star_treatment_catalog where name = 'Probiotics' and is_active");
    expect(system && tech && volunteer && food && catalog).toBeTruthy();

    for (const [name, recorder, temperature] of [
      ["tech", tech.id, 15],
      ["legacy", tech.id, 99],
      ["own", volunteer.id, 15],
      ["other", tech.id, 15],
      ["error", tech.id, 15],
    ] as const) {
      const [row] = dbQuery(`insert into core.daily_checks
        (system_id, check_type, water_running, temperature, checked_at, recorded_by, notes)
        values (${system.id}, 'AM', true, ${temperature}, now() - interval '1 hour',
          ${recorder}, ${sqlLiteral(`${tag} ${name}`)}) returning id`);
      ids[name] = Number(row.id);
    }
    const [feeding] = dbQuery(`insert into core.feeding_logs
      (tank_id, animal_id, food_catalog_id, amount_value, fed_at, recorded_by, notes)
      values (${star.tankId}, ${star.id}, ${food.id}, 1, now() - interval '1 hour',
        ${tech.id}, ${sqlLiteral(`${tag} feeding`)}) returning id`);
    ids.feeding = Number(feeding.id);
    const [treatment] = dbQuery(`insert into core.star_treatments
      (animal_id, tank_id, catalog_id, treatment_type, amount, unit, administered_at, recorded_by, notes)
      values (${star.id}, ${star.tankId}, ${catalog.id}, 'probiotics', 5, 'mL',
        now() - interval '1 hour', ${tech.id}, ${sqlLiteral(`${tag} star`)}) returning id`);
    ids.star = Number(treatment.id);
    console.log("History correction fixture IDs:", JSON.stringify(ids));
  });

  test.afterAll(() => {
    for (const table of ["star_treatments", "feeding_logs", "daily_checks"]) {
      dbQuery(`delete from core.${table} where notes like ${sqlLiteral(`${tag}%`)}`);
      expect(dbQuery(`select id from core.${table} where notes like ${sqlLiteral(`${tag}%`)}`)).toHaveLength(0);
    }
    if (ids.tech && ids.legacy && ids.own && ids.other && ids.error && ids.feeding && ids.star) {
      const audit = dbQuery(`select table_name, count(*)::int as count from core.operational_log_audit
        where (table_name = 'daily_checks' and row_id in (${ids.tech}, ${ids.legacy}, ${ids.own}, ${ids.other}, ${ids.error}))
          or (table_name = 'feeding_logs' and row_id = ${ids.feeding})
          or (table_name = 'star_treatments' and row_id = ${ids.star})
        group by table_name order by table_name`);
      console.log("Retained correction fixture audit rows:", JSON.stringify(audit));
    }
  });

  function dailyRow(name: string) {
    return dbQuery(`select id, system_id, check_type, checked_at, recorded_by,
      entered_at, water_running, temperature, notes from core.daily_checks where id = ${ids[name]}`)[0];
  }

  async function openEntry(page: Page, dataset: string, name: string) {
    await gotoHydrated(page, `/protected/history?dataset=${dataset}&q=${encodeURIComponent(`${tag} ${name}`)}&range=90`);
    const row = page.locator("tbody tr");
    await expect(row).toHaveCount(1);
    await row.getByRole("button").click();
    await expect(page.getByRole("dialog")).toBeVisible();
  }

  test("technician corrects one row and preserves provenance", async ({ page }) => {
    const before = dailyRow("tech");
    const otherBefore = dailyRow("other");
    await loginAs(page, TECH_EMAIL, TECH_PASSWORD);
    await openEntry(page, "daily_check", "tech");
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Edit record" }).click();
    await dialog.getByLabel("Water running").selectOption({ label: "No" });
    await dialog.getByLabel("Temperature (°C)").fill("16");
    await dialog.getByLabel("Notes").fill(`${tag} tech corrected`);
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(dialog.getByRole("button", { name: "Edit record" })).toBeVisible();
    const after = dailyRow("tech");
    expect(Number(after.temperature)).toBe(16);
    expect({ ...after, temperature: before.temperature }).toEqual({
      ...before, water_running: false, notes: `${tag} tech corrected`,
    });
    expect(dailyRow("other")).toEqual(otherBefore);
  });

  test("notes-only correction preserves historical out-of-range temperature", async ({ page }) => {
    const before = dailyRow("legacy");
    await loginAs(page, TECH_EMAIL, TECH_PASSWORD);
    await openEntry(page, "daily_check", "legacy");
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Edit record" }).click();
    await expect(dialog.getByLabel("Temperature (°C)")).toHaveValue("99");
    await dialog.getByLabel("Notes").fill(`${tag} legacy corrected`);
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(dialog.getByRole("button", { name: "Edit record" })).toBeVisible();
    expect(dailyRow("legacy")).toEqual({ ...before, notes: `${tag} legacy corrected` });
  });

  test("volunteer edits own row but cannot mutate another user's row", async ({ page }) => {
    const ownBefore = dailyRow("own");
    const otherBefore = dailyRow("other");
    await loginAs(page, VOLUNTEER_EMAIL, VOLUNTEER_PASSWORD);
    await openEntry(page, "daily_check", "own");
    let dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Edit record" }).click();
    await dialog.getByLabel("Notes").fill(`${tag} own corrected`);
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(dialog.getByRole("button", { name: "Edit record" })).toBeVisible();
    expect(dailyRow("own")).toEqual({ ...ownBefore, notes: `${tag} own corrected` });
    await dialog.getByRole("button", { name: "Close" }).click();
    await openEntry(page, "daily_check", "other");
    dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Recorded by", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Edit record" })).toHaveCount(0);

    const volunteer = await signInRoleClient(VOLUNTEER_EMAIL, VOLUNTEER_PASSWORD);
    const read = await volunteer.from("daily_checks").select("id").eq("id", ids.other).single();
    expect(read.error).toBeNull();
    expect(read.data?.id).toBe(ids.other);
    const { data, error } = await volunteer.from("daily_checks")
      .update({ notes: `${tag} forbidden` }).eq("id", ids.other).select("id");
    if (error) expect(error.message).toMatch(/volunteers may update only their own|permission denied|row.level security/i);
    expect(data ?? []).toHaveLength(0);
    expect(dailyRow("other")).toEqual(otherBefore);
  });

  test("viewer cannot edit a History record", async ({ page }) => {
    const before = dailyRow("other");
    await loginAs(page, VIEWER_EMAIL, VIEWER_PASSWORD);
    await openEntry(page, "daily_check", "other");
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Recorded by", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Edit record" })).toHaveCount(0);
    expect(dailyRow("other")).toEqual(before);
  });

  test("save failure keeps the entered correction and leaves the row unchanged", async ({ page }) => {
    const before = dailyRow("error");
    await loginAs(page, TECH_EMAIL, TECH_PASSWORD);
    await openEntry(page, "daily_check", "error");
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Edit record" }).click();
    const notes = dialog.getByLabel("Notes");
    await notes.fill(`${tag} error unsaved`);
    let blocked = 0;
    await page.route("**/rest/v1/daily_checks*", async (route) => {
      if (route.request().method() === "PATCH") {
        blocked++;
        await route.fulfill({ status: 503, contentType: "application/json", body: '{"message":"Synthetic save failure"}' });
      } else {
        await route.continue();
      }
    });
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect.poll(() => blocked).toBe(1);
    await expect(notes).toHaveValue(`${tag} error unsaved`);
    await expect(dialog.getByRole("alert")).toHaveText(
      "The correction could not be saved. Your changes are still here; try again.",
    );
    expect(dailyRow("error")).toEqual(before);
  });

  test("feeding consumption sets, preserves, and clears the checked timestamp", async ({ page }) => {
    const feedingRow = () => dbQuery(`select id, tank_id, animal_id, food_catalog_id, amount_value,
      fed_at, recorded_by, entered_at, consumption_status, consumption_checked_at, notes
      from core.feeding_logs where id = ${ids.feeding}`)[0];
    const before = feedingRow();
    expect(before.consumption_status).toBeNull();
    expect(before.consumption_checked_at).toBeNull();
    await loginAs(page, TECH_EMAIL, TECH_PASSWORD);
    await openEntry(page, "feeding", "feeding");
    const dialog = page.getByRole("dialog");
    async function setConsumption(label: string) {
      await dialog.getByRole("button", { name: "Edit record" }).click();
      await dialog.getByLabel("Consumption").selectOption({ label });
      await dialog.getByRole("button", { name: "Save changes" }).click();
      await expect(dialog.getByRole("button", { name: "Edit record" })).toBeVisible();
    }
    const started = Date.now();
    await setConsumption("Full");
    const checked = feedingRow();
    expect(checked.consumption_status).toBe("full");
    const checkedTime = Date.parse(String(checked.consumption_checked_at));
    expect(checkedTime).toBeGreaterThanOrEqual(started - 10_000);
    expect(checkedTime).toBeLessThanOrEqual(Date.now() + 10_000);
    expect({ ...checked, consumption_status: null, consumption_checked_at: null }).toEqual(before);
    await setConsumption("Partial");
    const corrected = feedingRow();
    expect(corrected).toEqual({ ...checked, consumption_status: "partial" });
    await setConsumption("Not checked");
    expect(feedingRow()).toEqual(before);
    expect(dbQuery(`select id from core.feeding_logs where notes = ${sqlLiteral(`${tag} feeding`)}`)).toHaveLength(1);
  });

  test("Star correction uses the RPC and preserves catalog and provenance", async ({ page }) => {
    const treatmentRow = () => dbQuery(`select id, animal_id, tank_id, catalog_id, treatment_type,
      amount, unit, concentration, concentration_unit, administered_at, recorded_by,
      entered_at, notes from core.star_treatments where id = ${ids.star}`)[0];
    const before = treatmentRow();
    const catalogBefore = dbQuery(`select * from core.star_treatment_catalog where id = ${before.catalog_id}`)[0];
    await loginAs(page, TECH_EMAIL, TECH_PASSWORD);
    await openEntry(page, "star_treatment", "star");
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Edit record" }).click();
    await dialog.getByLabel("Amount", { exact: true }).fill("6");
    await dialog.getByLabel("Notes").fill(`${tag} star corrected`);
    const request = page.waitForRequest((req) => req.method() === "POST"
      && new URL(req.url()).pathname === "/rest/v1/rpc/update_star_treatment");
    await dialog.getByRole("button", { name: "Save changes" }).click();
    const rpc = await request;
    expect(rpc.postDataJSON().p_treatment_id).toBe(ids.star);
    await expect(dialog.getByRole("button", { name: "Edit record" })).toBeVisible();
    const after = treatmentRow();
    expect(Number(after.amount)).toBe(6);
    expect({ ...after, amount: before.amount }).toEqual({ ...before, notes: `${tag} star corrected` });
    expect(dbQuery(`select * from core.star_treatment_catalog where id = ${before.catalog_id}`)[0]).toEqual(catalogBefore);
  });
});

test.describe("History delete and restore", () => {
  test.describe.configure({ mode: "serial" });
  const tag = `${RUN_TAG}-delete`;
  const ids: Record<string, number> = {};
  const times: Record<string, string> = {};
  let systemId = 0;

  test.beforeAll(() => {
    const [system] = dbQuery("select id from core.systems order by id limit 1");
    const [tech] = dbQuery(`select id from core.profiles where email = ${sqlLiteral(TECH_EMAIL)}`);
    const [volunteer] = dbQuery(`select id from core.profiles where email = ${sqlLiteral(VOLUNTEER_EMAIL)}`);
    systemId = Number(system.id);
    for (const [index, [name, recorder]] of ([
      ["one", tech.id], ["multi a", tech.id], ["multi b", tech.id], ["admin", tech.id],
      ["volunteer", volunteer.id], ["forged", volunteer.id],
      ["retry a", tech.id], ["retry b", tech.id],
    ] as const).entries()) {
      const [row] = dbQuery(`insert into core.daily_checks
        (system_id, check_type, water_running, temperature, checked_at, recorded_by, notes)
        values (${system.id}, 'AM', true, 15, date_trunc('minute', now()) - interval '5 hours' - interval '${index * 7} minutes',
          ${recorder}, ${sqlLiteral(`${tag} ${name}`)}) returning id, checked_at`);
      ids[name] = Number(row.id);
      times[name] = new Date(row.checked_at as string | Date).toISOString();
    }
    dbQuery(`insert into core.water_quality_readings (system_id, tested_at, recorded_by, salinity, notes)
      values (${system.id}, now(), ${tech.id}, 33, ${sqlLiteral(`${tag} notice`)})`);
  });

  test.afterAll(async () => {
    await cleanupStep("delete history delete fixtures", () => {
      dbQuery(`delete from core.daily_checks where notes like ${sqlLiteral(`${tag}%`)}`);
      dbQuery(`delete from core.water_quality_readings where notes like ${sqlLiteral(`${tag}%`)}`);
    });
  });

  test("arm-curling percentages preserve historical corrections and restores", async ({ page }) => {
    const technician = await signInRoleClient(TECH_EMAIL, TECH_PASSWORD);
    const star = findGrahamStar();
    const [recorder] = dbQuery(`select id from core.profiles where email = ${sqlLiteral(TECH_EMAIL)}`);
    const tag = `${RUN_TAG}-arm-curling`;
    const base = {
      animal_id: star.id,
      tank_id: star.tankId,
      severity: 2,
      issues: ["arm_curling"],
      notes: tag,
    };

    try {
      for (const extra of [
        {},
        { arm_curling_percent: 15 },
        { issues: ["lesion"], arm_curling_percent: 50 },
      ]) {
        const { error } = await technician.from("health_observations").insert({ ...base, ...extra });
        expect(error?.code).toBe("23514");
      }

      let liveId = 0;
      let clearingId = 0;
      for (const percentage of [10, 25, 50, 75, 100]) {
        const { data, error } = await technician.from("health_observations")
          .insert({ ...base, arm_curling_percent: percentage, notes: `${tag} live ${percentage}` })
          .select("id, arm_curling_percent").single();
        expect(error).toBeNull();
        expect(data?.arm_curling_percent).toBe(percentage);
        liveId = Number(data?.id);
        if (percentage === 10) clearingId = liveId;
      }
      const mismatched = await technician.from("health_observations")
        .update({ issues: ["lesion"] }).eq("id", liveId);
      expect(mismatched.error?.code).toBe("23514");
      const cleared = await technician.from("health_observations")
        .update({ arm_curling_percent: null }).eq("id", clearingId)
        .select("arm_curling_percent").single();
      expect(cleared.error).toBeNull();
      expect(cleared.data?.arm_curling_percent).toBeNull();

      const [legacy] = dbQuery(`insert into core.health_observations
        (animal_id, tank_id, severity, issues, notes, recorded_by)
        values (${star.id}, ${star.tankId}, 2, array['arm_curling']::text[],
          ${sqlLiteral(`${tag} legacy`)}, ${Number(recorder.id)}) returning id`);
      const legacyId = Number(legacy.id);
      const legacyRow = () => dbQuery(`select issues, arm_curling_percent, observation_period, notes from core.health_observations
        where id = ${legacyId}`)[0];

      await loginAs(page, TECH_EMAIL, TECH_PASSWORD);
      await gotoHydrated(page, `/protected/history?dataset=health_observation&q=${encodeURIComponent(`${tag} live 100`)}&range=90`);
      const liveRow = page.locator("tbody tr");
      await expect(liveRow).toHaveCount(1);
      await liveRow.getByRole("button").click();
      const liveDialog = page.getByRole("dialog");
      await liveDialog.getByRole("button", { name: "Edit record" }).click();
      await liveDialog.getByLabel("Percentage of arms curling").selectOption("");
      await liveDialog.getByRole("button", { name: "Save changes" }).click();
      await expect(liveDialog.getByRole("button", { name: "Edit record" })).toBeVisible();
      const [live] = dbQuery(`select arm_curling_percent from core.health_observations where id = ${liveId}`);
      expect(live.arm_curling_percent).toBeNull();

      await gotoHydrated(page, `/protected/history?dataset=health_observation&q=${encodeURIComponent(`${tag} legacy`)}&range=90`);
      const row = page.locator("tbody tr");
      await expect(row).toHaveCount(1);
      await row.getByRole("button").click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "Edit record" }).click();
      const percentages = dialog.getByLabel("Percentage of arms curling");
      await expect(percentages).toHaveValue("");
      await dialog.getByLabel("Notes").fill(`${tag} legacy corrected`);
      await dialog.getByRole("button", { name: "Save changes" }).click();
      await expect(dialog.getByRole("button", { name: "Edit record" })).toBeVisible();
      expect(legacyRow()).toMatchObject({ arm_curling_percent: null, observation_period: null });

      await dialog.getByRole("button", { name: "Edit record" }).click();
      const period = dialog.getByLabel("Observation period");
      await expect(period).toHaveValue("");
      await period.selectOption("AM");
      await dialog.getByRole("button", { name: "Save changes" }).click();
      await expect(dialog.getByRole("button", { name: "Edit record" })).toBeVisible();
      expect(legacyRow().observation_period).toBe("AM");

      await dialog.getByRole("button", { name: "Edit record" }).click();
      await percentages.selectOption("75");
      await dialog.getByRole("button", { name: "Save changes" }).click();
      await expect(dialog.getByRole("button", { name: "Edit record" })).toBeVisible();
      expect(legacyRow().arm_curling_percent).toBe(75);

      await dialog.getByRole("button", { name: "Edit record" }).click();
      await percentages.selectOption("");
      await dialog.getByRole("button", { name: "Save changes" }).click();
      await expect(dialog.getByRole("button", { name: "Edit record" })).toBeVisible();
      expect(legacyRow().arm_curling_percent).toBeNull();

      await dialog.getByRole("button", { name: "Edit record" }).click();
      await dialog.getByRole("checkbox", { name: "Arm curling" }).uncheck();
      await dialog.getByRole("button", { name: "Save changes" }).click();
      await expect(dialog.getByRole("button", { name: "Edit record" })).toBeVisible();
      expect(legacyRow()).toMatchObject({ issues: [], arm_curling_percent: null });
      const addedWithoutPercentage = await technician.from("health_observations")
        .update({ issues: ["arm_curling"] }).eq("id", legacyId);
      expect(addedWithoutPercentage.error).toBeNull();
      expect(legacyRow()).toMatchObject({ issues: ["arm_curling"], arm_curling_percent: null });

      const [paper] = dbQuery(`insert into core.health_observations
        (animal_id, tank_id, severity, issues, notes, recorded_by)
        values (${star.id}, ${star.tankId}, 2, array['arm_curling']::text[],
          ${sqlLiteral(`${tag} paper`)}, ${Number(recorder.id)}) returning id`);
      const paperId = Number(paper.id);
      const snapshot = () => dbQuery(`select to_jsonb(ho) as row from core.health_observations ho
        where id = ${paperId}`)[0]?.row;
      const before = snapshot();
      expect(before).toMatchObject({ arm_curling_percent: null, observation_period: null });
      const deleted = await technician.rpc("delete_history_records", { p_table: "health_observations", p_ids: [paperId] });
      expect(deleted.error).toBeNull();
      const forged = await technician.from("health_observations")
        .insert({ ...(before as Record<string, unknown>), notes: `${tag} forged` });
      expect(forged.error?.code).toBe("23514");
      const restored = await technician.rpc("restore_deleted_record", { p_table: "health_observations", p_row_id: paperId });
      expect(restored.error).toBeNull();
      expect(snapshot()).toEqual(before);
    } finally {
      dbQuery(`delete from core.health_observations where notes like ${sqlLiteral(`${tag}%`)}`);
    }
  });

  function checkRow(name: string) {
    return dbQuery(`select id, recorded_by, entered_at, checked_at, notes
      from core.daily_checks where id = ${ids[name]}`)[0] ?? null;
  }

  async function openEntry(page: Page, name: string) {
    await gotoHydrated(page, `/protected/history?dataset=daily_check&q=${encodeURIComponent(`${tag} ${name}`)}&range=90`);
    await expect(page.locator("tbody tr")).toHaveCount(1);
    await page.locator("tbody tr").getByRole("button").click();
    await expect(page.getByRole("dialog")).toBeVisible();
    return page.getByRole("dialog");
  }

  test("technician deletes from the detail sheet and Undo restores provenance", async ({ page }) => {
    const before = checkRow("one");
    await loginAs(page, TECH_EMAIL, TECH_PASSWORD);
    const dialog = await openEntry(page, "one");
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.getByText("1 record deleted.")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(checkRow("one")).toBeNull();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => checkRow("one")).toEqual(before);
  });

  test("technician deletes several entries and restores one from Recently deleted", async ({ page }) => {
    const before = checkRow("multi a");
    await loginAs(page, TECH_EMAIL, TECH_PASSWORD);
    await gotoHydrated(page, `/protected/history?dataset=daily_check&q=${encodeURIComponent(`${tag} multi`)}&range=90`);
    await expect(page.locator("tbody tr")).toHaveCount(2);
    await page.getByLabel("Select all entries on this page").check();
    await page.getByRole("region", { name: "Selected entries" }).getByRole("button", { name: "Delete 2 entries" }).click();
    await expect(page.getByText("2 records deleted.")).toBeVisible();
    expect([checkRow("multi a"), checkRow("multi b")]).toEqual([null, null]);

    await page.getByRole("button", { name: "Recently deleted" }).click();
    const deleted = page.getByRole("list", { name: "Deleted records" })
      .getByRole("listitem").filter({ hasText: formatHistoryTime(times["multi a"]) });
    await expect(deleted).toHaveCount(1);
    await deleted.getByRole("button", { name: /^Restore / }).click();
    await expect.poll(() => checkRow("multi a")).toEqual(before);
    await expect(deleted).toHaveCount(0);
    expect(checkRow("multi b")).toBeNull();
  });

  test("admin can delete a record", async ({ page }) => {
    await loginAs(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    const dialog = await openEntry(page, "admin");
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.getByText("1 record deleted.")).toBeVisible();
    expect(checkRow("admin")).toBeNull();
  });

  test("volunteer cannot delete, even their own record", async ({ page }) => {
    const before = checkRow("volunteer");
    await loginAs(page, VOLUNTEER_EMAIL, VOLUNTEER_PASSWORD);
    const dialog = await openEntry(page, "volunteer");
    await expect(dialog.getByRole("button", { name: "Edit record" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);
    await expect(page.getByLabel("Select all entries on this page")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Recently deleted" })).toHaveCount(0);

    const volunteer = await signInRoleClient(VOLUNTEER_EMAIL, VOLUNTEER_PASSWORD);
    const { error } = await volunteer.rpc("delete_history_records", { p_table: "daily_checks", p_ids: [ids.volunteer] });
    expect(error).not.toBeNull();
    expect(checkRow("volunteer")).toEqual(before);
  });

  test("altered deleted rows cannot retain another recorder's provenance", async () => {
    const [snapshot] = dbQuery(`select row_to_json(d) as row from core.daily_checks d where id = ${ids.forged}`);
    const technician = await signInRoleClient(TECH_EMAIL, TECH_PASSWORD);
    const { error: deleteError } = await technician.rpc("delete_history_records", {
      p_table: "daily_checks", p_ids: [ids.forged],
    });
    expect(deleteError).toBeNull();
    const { error: insertError } = await technician.from("daily_checks").insert({
      ...(snapshot.row as Record<string, unknown>), temperature: 16,
    });
    expect(insertError).toBeNull();
    const restored = checkRow("forged");
    const [tech] = dbQuery(`select id from core.profiles where email = ${sqlLiteral(TECH_EMAIL)}`);
    expect(restored.recorded_by).toBe(tech.id);
    expect(Date.parse(String(restored.entered_at)))
      .toBeGreaterThan(Date.parse(String((snapshot.row as Record<string, unknown>).entered_at)));
  });

  test("a form notes entries already recorded today without blocking save", async ({ page }) => {
    const requests: URL[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/v_history_water_quality?")) requests.push(new URL(request.url()));
    });
    await loginAs(page, TECH_EMAIL, TECH_PASSWORD);
    await gotoHydrated(page, `/protected/daily-operations?type=water-quality&system=${systemId}`);
    await expect(page.getByText(/Already recorded today/)).toBeVisible();
    await page.getByRole("button", { name: "View entries" }).click();
    await expect(page.getByRole("button", { name: "Hide entries" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Save/ })).toBeEnabled();
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      expect(request.searchParams.get("system_id")).toBe(`eq.${systemId}`);
      expect(request.searchParams.get("select")).not.toContain("*");
      expect(request.searchParams.get("select")).not.toContain("out_of_range");
    }
  });

  test("partial Undo restores other records and retries only the failed record", async ({ page }) => {
    const before = [checkRow("retry a"), checkRow("retry b")];
    await loginAs(page, TECH_EMAIL, TECH_PASSWORD);
    await gotoHydrated(page, `/protected/history?dataset=daily_check&q=${encodeURIComponent(`${tag} retry`)}&range=90`);
    await page.getByLabel("Select all entries on this page").check();
    await page.getByRole("button", { name: "Delete 2 entries" }).click();
    await expect(page.getByText("2 records deleted.")).toBeVisible();
    const attempted: number[] = [];
    await page.route("**/rpc/restore_deleted_record", async (route) => {
      const id = Number(route.request().postDataJSON().p_row_id);
      attempted.push(id);
      if (id === ids["retry a"] && attempted.length === 1) {
        await route.fulfill({ status: 503, json: { message: "Retry this restore", code: "TEST_RETRY" } });
      } else {
        await route.continue();
      }
    });
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(page.getByText(/1 record restored\. Restore failed: Retry this restore/)).toBeVisible();
    expect(checkRow("retry a")).toBeNull();
    expect(checkRow("retry b")).toEqual(before[1]);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(() => checkRow("retry a")).toEqual(before[0]);
    expect(attempted).toEqual([ids["retry a"], ids["retry b"], ids["retry a"]]);
    await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveCount(0);
  });

  test("restores exact snapshots after catalog renames and retirements", async () => {
    const technician = await signInRoleClient(TECH_EMAIL, TECH_PASSWORD);
    const star = findGrahamStar();
    const [recorder] = dbQuery(`select id from core.profiles where email = ${sqlLiteral(VOLUNTEER_EMAIL)}`);
    for (const [table, catalog, unitColumn] of [
      ["feeding_logs", "food_catalog", "default_unit"],
      ["chemical_additions", "chemical_addition_catalog", "default_unit"],
      ["star_treatments", "star_treatment_catalog", "default_amount_unit"],
    ]) {
      const name = `${tag}-${table}`;
      const [pick] = dbQuery(`insert into core.${catalog} (name, ${unitColumn})
        values (${sqlLiteral(name)}, 'mL') returning id`);
      let rowId: number | null = null;
      try {
        const fields = table === "feeding_logs"
          ? `animal_id, tank_id, food_catalog_id, amount_value, notes`
          : table === "chemical_additions"
            ? `system_id, catalog_id, chemical_name, amount, unit`
            : `animal_id, tank_id, catalog_id, treatment_type, amount, unit, notes`;
        const values = table === "feeding_logs"
          ? `${star.id}, ${star.tankId}, ${pick.id}, 1, ${sqlLiteral(name)}`
          : table === "chemical_additions"
            ? `${systemId}, ${pick.id}, ${sqlLiteral(name)}, 1, 'mL'`
            : `${star.id}, ${star.tankId}, ${pick.id}, ${sqlLiteral(name)}, 1, 'mL', ${sqlLiteral(name)}`;
        const [created] = dbQuery(`insert into core.${table} (${fields}, recorded_by, entered_at)
          values (${values}, ${recorder.id}, now() - interval '1 day') returning id`);
        rowId = Number(created.id);
        const snapshot = () => dbQuery(`select to_jsonb(t) as row from core.${table} t where id = ${rowId}`)[0]?.row;
        const before = snapshot();
        for (const retired of [false, true]) {
          dbQuery(`update core.${catalog} set name = ${sqlLiteral(`${name} renamed`)},
            is_active = ${!retired} where id = ${pick.id}`);
          const deleted = await technician.rpc("delete_history_records", { p_table: table, p_ids: [rowId] });
          expect(deleted.error).toBeNull();
          expect(snapshot()).toBeUndefined();
          const restored = await technician.rpc("restore_deleted_record", { p_table: table, p_row_id: rowId });
          expect(restored.error).toBeNull();
          expect(snapshot()).toEqual(before);
          if (table !== "feeding_logs") {
            const normalizedName = name.toUpperCase().replaceAll("-", " _ ");
            const matches = await loadExistingEntries(technician,
              table === "chemical_additions" ? "chemical_addition" : "star_treatment",
              todayDateString(), table === "chemical_additions"
                ? { systemId, chemicalName: normalizedName }
                : { animalIds: [star.id], treatmentType: normalizedName });
            expect(matches.error).toBeNull();
            expect(matches.data?.map((row) => row.id)).toEqual([rowId]);
          }
        }
        if (table !== "star_treatments") {
          const live = { ...(before as Record<string, unknown>) };
          delete live.id;
          const { error } = await technician.from(table).insert(live);
          expect(error?.code).toBe("23514");
        }
      } finally {
        if (rowId !== null) dbQuery(`delete from core.${table} where id = ${rowId}`);
        dbQuery(`delete from core.${catalog} where id = ${pick.id}`);
      }
    }
  });

  test("restores water readings after targets change without weakening new-entry validation", async () => {
    const technician = await signInRoleClient(TECH_EMAIL, TECH_PASSWORD);
    const [system] = dbQuery(`insert into core.systems (slug, name, category)
      values (${sqlLiteral(`${tag}-targets`)}, ${sqlLiteral(`${tag} targets`)}, 'quarantine') returning id`);
    try {
      const [recorder] = dbQuery(`select id from core.profiles where email = ${sqlLiteral(VOLUNTEER_EMAIL)}`);
      dbQuery(`insert into core.water_quality_target_ranges (system_id, parameter_key, min_value, max_value)
        values (${system.id}, 'salinity', 0, 100)`);
      const [created] = dbQuery(`insert into core.water_quality_readings (system_id, salinity, recorded_by)
        values (${system.id}, 33, ${recorder.id}) returning id`);
      const snapshot = () => dbQuery(`select to_jsonb(t) as row from core.water_quality_readings t where id = ${created.id}`)[0]?.row;
      const before = snapshot();
      dbQuery(`update core.water_quality_target_ranges set max_value = 1 where system_id = ${system.id}`);
      const deleted = await technician.rpc("delete_history_records", { p_table: "water_quality_readings", p_ids: [created.id] });
      expect(deleted.error).toBeNull();
      const forged = await technician.from("water_quality_readings").insert({
        ...(before as Record<string, unknown>), salinity: 34,
      });
      expect(forged.error?.code).toBe("23514");
      const restored = await technician.rpc("restore_deleted_record", { p_table: "water_quality_readings", p_row_id: created.id });
      expect(restored.error).toBeNull();
      expect(snapshot()).toEqual(before);
      const updated = await technician.from("water_quality_readings").update({ salinity: 34 }).eq("id", created.id);
      expect(updated.error?.code).toBe("23514");
      expect(snapshot()).toEqual(before);
    } finally {
      dbQuery(`delete from core.water_quality_readings where system_id = ${system.id}`);
      dbQuery(`delete from core.water_quality_target_ranges where system_id = ${system.id}`);
      dbQuery(`delete from core.systems where id = ${system.id}`);
    }
  });

  test("same-day scope filters return every matching entry beyond the database row limit", async () => {
    const technician = await signInRoleClient(TECH_EMAIL, TECH_PASSWORD);
    const [system] = dbQuery(`insert into core.systems (slug, name, category)
      values (${sqlLiteral(`${tag}-paging`)}, ${sqlLiteral(`${tag} paging`)}, 'quarantine') returning id`);
    try {
      const [recorder] = dbQuery(`select id from core.profiles where email = ${sqlLiteral(TECH_EMAIL)}`);
      const expected = dbQuery(`insert into core.daily_checks (system_id, check_type, water_running, temperature, recorded_by)
        select ${system.id}, 'AM', true, 15, ${recorder.id} from generate_series(1, 1001) returning id`);
      dbQuery(`insert into core.daily_checks (system_id, check_type, water_running, temperature, recorded_by, checked_at)
        values (${system.id}, 'PM', true, 15, ${recorder.id}, now()),
          (${system.id}, 'AM', true, 15, ${recorder.id}, now() - interval '1 day')`);
      const result = await loadExistingEntries(technician, "daily_check", todayDateString(), {
        systemId: Number(system.id), checkType: "AM",
      });
      expect(result.error).toBeNull();
      expect(result.data?.map((row) => row.id)).toEqual(expected.map((row) => Number(row.id)).sort((a, b) => b - a));
      expect(result.data?.every((row) => row.system_id === Number(system.id) && row.check_type === "AM")).toBe(true);
    } finally {
      dbQuery(`delete from core.daily_checks where system_id = ${system.id}`);
      dbQuery(`delete from core.systems where id = ${system.id}`);
    }
  });
});
