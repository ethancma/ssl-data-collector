/**
 * System schedules: Settings > System schedules (components/settings/system-schedule-manager.tsx,
 * feeding-schedule-editor.tsx, app/protected/settings/system-schedules/), core.feeding_schedules and
 * core.system_activity_schedules RLS, and where schedules show up (Home due items, Systems lineup
 * and detail). Works on a throwaway system with three tanks so real lab schedules are never touched.
 * Tier 3 per docs/testing-strategy.md. Extend this file for further schedule changes.
 */
import { test, expect } from "@playwright/test";
import {
  anonRoleClient,
  cleanupStep,
  dbQuery,
  login,
  loginAs,
  RUN_TAG,
  signInRoleClient,
  sqlLiteral,
  TECH_PASSWORD,
  todayDateString,
  VIEWER_EMAIL,
  VIEWER_PASSWORD,
  VOLUNTEER_EMAIL,
  VOLUNTEER_PASSWORD,
} from "./helpers";

const SYSTEM_NAME = `E2E Feeding ${RUN_TAG}`;
const SYSTEM_SLUG = `e2e-feeding-${RUN_TAG}`;
const WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

// ISO weekday (1 = Monday) of today in Pacific time, shifted by whole days.
function isoWeekdayOffset(days: number) {
  const [year, month, day] = todayDateString().split("-").map(Number);
  return ((new Date(Date.UTC(year, month - 1, day + days)).getUTCDay() + 6) % 7) + 1;
}

const TODAY = isoWeekdayOffset(0);
const TOMORROW = isoWeekdayOffset(1);
const YESTERDAY = isoWeekdayOffset(-1);

let systemId: number;

function activityRows() {
  return dbQuery(
    `select activity, weekdays from core.system_activity_schedules where system_id = ${systemId} order by activity`,
  );
}

function scheduleRows() {
  return dbQuery(
    `select tank_position, size_liters, weekdays from core.feeding_schedules where system_id = ${systemId}
     order by tank_position nulls first, size_liters nulls first`,
  );
}

test.describe("system schedules", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(!TECH_PASSWORD, "E2E_TEST_TECH_PASSWORD not set");
  test.skip(!VOLUNTEER_PASSWORD, "E2E_TEST_VOLUNTEER_PASSWORD not set");
  test.skip(!VIEWER_PASSWORD, "E2E_TEST_VIEWER_PASSWORD not set");

  test.beforeAll(() => {
    systemId = Number(
      dbQuery(
        `insert into core.systems (slug, name, category) values (${sqlLiteral(SYSTEM_SLUG)}, ${sqlLiteral(SYSTEM_NAME)}, 'grow_out') returning id`,
      )[0].id,
    );
    dbQuery(
      `insert into core.tanks (system_id, name, tank_type, shelf_position)
       values (${systemId}, 'Lower-14.6L', 'shelf', 'lower'), (${systemId}, 'Lower-3L', 'shelf', 'lower'),
         (${systemId}, 'Upper-30L', 'shelf', 'upper')`,
    );
  });

  test.afterAll(async () => {
    await cleanupStep("delete system schedule fixtures", () => {
      dbQuery(`delete from core.maintenance_logs where system_id = ${systemId}`);
      dbQuery(`delete from core.systems where id = ${systemId}`);
    });
  });

  test("a technician saves a system schedule and overrides by tank position and size", async ({ page }) => {
    await login(page);
    await page.goto("/protected/settings/system-schedules");
    await expect(page.getByRole("heading", { name: "System schedules", level: 1 })).toBeVisible();
    await page.getByLabel("System", { exact: true }).selectOption({ label: SYSTEM_NAME });
    await page.getByRole("button", { name: "Set up feeding" }).click();

    const systemForm = page.getByRole("form", { name: `${SYSTEM_NAME} schedule` });
    await expect(systemForm.getByRole("button", { name: "Save feeding" })).toBeDisabled();
    // Short visible labels: Mon, Tue, Wed, Thu, Fri, Sat, Sun.
    await expect(systemForm.getByText("Tue", { exact: true })).toBeVisible();
    await systemForm.getByLabel(WEEKDAY_NAMES[TODAY - 1], { exact: true }).check();
    await expect(systemForm).toContainText("Next: Today");
    await systemForm.getByRole("button", { name: "Save feeding" }).click();
    await expect(page.getByRole("status")).toContainText(`${SYSTEM_NAME} schedule saved`);
    expect(scheduleRows()).toEqual([{ tank_position: null, size_liters: null, weekdays: [TODAY] }]);

    // Saving closes the panel, like the other activities.
    await page.getByRole("button", { name: "Edit feeding" }).click();
    await expect(page.getByRole("group", { name: "Lower", exact: true })).toContainText("Follows the system schedule");

    await page.getByRole("button", { name: "Set override Upper", exact: true }).click();
    const upperForm = page.getByRole("form", { name: "Upper", exact: true });
    await upperForm.getByLabel(WEEKDAY_NAMES[TOMORROW - 1], { exact: true }).check();
    await upperForm.getByRole("button", { name: "Save override" }).click();
    await expect(page.getByRole("status")).toContainText("Upper override saved");

    // Lower has two sizes, so a size-specific override is offered.
    await page.getByRole("button", { name: "Set override Lower 3L", exact: true }).click();
    const lower3Form = page.getByRole("form", { name: "Lower 3L", exact: true });
    await lower3Form.getByLabel(WEEKDAY_NAMES[TOMORROW - 1], { exact: true }).check();
    await lower3Form.getByRole("button", { name: "Save override" }).click();
    await expect(page.getByRole("status")).toContainText("Lower 3L override saved");

    expect(scheduleRows()).toEqual([
      { tank_position: null, size_liters: null, weekdays: [TODAY] },
      { tank_position: "lower", size_liters: "3", weekdays: [TOMORROW] },
      { tank_position: "upper", size_liters: null, weekdays: [TOMORROW] },
    ]);
  });

  test("a technician schedules water quality and filter swaps with a next-date preview", async ({ page }) => {
    await login(page);
    await page.goto("/protected/settings/system-schedules");
    await page.getByLabel("System", { exact: true }).selectOption({ label: SYSTEM_NAME });

    await page.getByRole("button", { name: "Set up water quality" }).click();
    const waterForm = page.getByRole("form", { name: `Water quality schedule for ${SYSTEM_NAME}` });
    await expect(waterForm.getByRole("button", { name: "Save water quality" })).toBeDisabled();
    await waterForm.getByLabel(WEEKDAY_NAMES[TOMORROW - 1], { exact: true }).check();
    await expect(waterForm).toContainText("Next: Tomorrow");
    // Water quality takes several days, like filter swaps.
    await waterForm.getByLabel(WEEKDAY_NAMES[TODAY - 1], { exact: true }).check();
    await expect(waterForm).toContainText("Next: Today");
    await waterForm.getByRole("button", { name: "Save water quality" }).click();
    await expect(page.getByRole("status")).toContainText(`Water quality for ${SYSTEM_NAME} saved`);
    expect(activityRows()).toEqual([
      { activity: "water_quality", weekdays: [TODAY, TOMORROW].sort((a, b) => a - b) },
    ]);

    // Back to today only, so later Home checks see one due day.
    await page.getByRole("button", { name: "Edit water quality" }).click();
    await waterForm.getByLabel(WEEKDAY_NAMES[TOMORROW - 1], { exact: true }).uncheck();
    await waterForm.getByRole("button", { name: "Save water quality" }).click();
    await expect(page.getByRole("status")).toContainText(`Water quality for ${SYSTEM_NAME} saved`);

    await page.getByRole("button", { name: "Set up filter swaps" }).click();
    const filterForm = page.getByRole("form", { name: `Filter swaps schedule for ${SYSTEM_NAME}` });
    await filterForm.getByLabel(WEEKDAY_NAMES[TODAY - 1], { exact: true }).check();
    await filterForm.getByLabel(WEEKDAY_NAMES[TOMORROW - 1], { exact: true }).check();
    await filterForm.getByRole("button", { name: "Cancel" }).click();
    expect(activityRows()).toEqual([{ activity: "water_quality", weekdays: [TODAY] }]);

    await page.getByRole("button", { name: "Set up filter swaps" }).click();
    await filterForm.getByLabel(WEEKDAY_NAMES[TODAY - 1], { exact: true }).check();
    await filterForm.getByRole("button", { name: "Save filter swaps" }).click();
    await expect(page.getByRole("status")).toContainText(`Filter swaps for ${SYSTEM_NAME} saved`);
    await expect(page.getByRole("button", { name: "Edit filter swaps" })).toBeVisible();
    expect(activityRows()).toEqual([
      { activity: "filter_change", weekdays: [TODAY] },
      { activity: "water_quality", weekdays: [TODAY] },
    ]);
  });

  test("Home lists the tank groups still due today", async ({ page }) => {
    await login(page);
    await page.goto("/protected/home");
    const row = page.locator("div.p-4", { has: page.getByText(SYSTEM_NAME, { exact: true }) });
    await expect(row).toContainText("Feeding (Other tanks)");
    await expect(row.getByRole("link", { name: "Water quality", exact: true })).toHaveAttribute(
      "href",
      `/protected/daily-operations?type=water-quality&system=${systemId}`,
    );
    await expect(row.getByRole("link", { name: "Filter swap", exact: true })).toBeVisible();
  });

  test("a missed filter swap shows overdue until a filter change is logged", async ({ page }) => {
    // Backdated so the schedule already covered yesterday.
    // Re-inserted because the updated_at trigger overwrites a backdated update.
    dbQuery(`delete from core.system_activity_schedules where system_id = ${systemId} and activity = 'filter_change'`);
    dbQuery(
      `insert into core.system_activity_schedules (system_id, activity, weekdays, created_at, updated_at)
       values (${systemId}, 'filter_change', array[${YESTERDAY}]::smallint[], now() - interval '10 days', now() - interval '10 days')`,
    );
    await login(page);
    await page.goto("/protected/home");
    const row = page.locator("div.p-4", { has: page.getByText(SYSTEM_NAME, { exact: true }) });
    await expect(row.getByRole("link", { name: "Filter swap overdue" })).toHaveAttribute(
      "href",
      `/protected/daily-operations?type=maintenance-log&system=${systemId}`,
    );
    await page.goto("/protected/systems");
    await expect(page.locator(`a[href="?system=${SYSTEM_SLUG}"]`)).toContainText("Filter swap overdue");

    dbQuery(
      `insert into core.maintenance_logs (system_id, task_type, recorded_by)
       values (${systemId}, 'filter_change', (select id from core.profiles order by id limit 1))`,
    );
    await page.reload();
    await expect(page.locator(`a[href="?system=${SYSTEM_SLUG}"]`)).not.toContainText("Filter swap overdue");
  });

  test("the Systems lineup and detail show the next feeding", async ({ page }) => {
    await login(page);
    await page.goto("/protected/systems");
    const tile = page.locator(`a[href="?system=${SYSTEM_SLUG}"]`);
    await expect(tile).toContainText("Feeding due today");
    await expect(tile).not.toContainText("Feeding overdue");
    await expect(tile).toContainText("Water quality test due today");

    await page.goto(`/protected/systems?system=${SYSTEM_SLUG}`);
    await expect(page.getByText("Feeding due today")).toBeVisible();
  });

  test("a scheduled day that ended unfed shows Overdue and a worth-a-look status", async ({ page }) => {
    dbQuery(`delete from core.feeding_schedules where system_id = ${systemId}`);
    // Backdated so the schedule already covered yesterday.
    dbQuery(
      `insert into core.feeding_schedules (system_id, weekdays, created_at, updated_at)
       values (${systemId}, array[${YESTERDAY}]::smallint[], now() - interval '10 days', now() - interval '10 days')`,
    );

    await login(page);
    await page.goto("/protected/systems");
    const tile = page.locator(`a[href="?system=${SYSTEM_SLUG}"]`);
    await expect(tile).toContainText("Feeding overdue");

    await page.goto(`/protected/systems?system=${SYSTEM_SLUG}`);
    await expect(page.getByText("Feeding was missed yesterday")).toBeVisible();
  });

  test("a feeding or an unscheduled day clears Overdue", async ({ page }) => {
    dbQuery(`update core.feeding_schedules set weekdays = array[${TODAY}]::smallint[] where system_id = ${systemId}`);
    await login(page);
    await page.goto("/protected/systems");
    await expect(page.locator(`a[href="?system=${SYSTEM_SLUG}"]`)).not.toContainText("Feeding overdue");
  });

  test("Volunteer and Viewer read schedules but cannot change them", async ({ page }) => {
    await loginAs(page, VOLUNTEER_EMAIL, VOLUNTEER_PASSWORD);
    await page.goto("/protected/settings/system-schedules");
    await expect(
      page.getByRole("heading", { name: "This page doesn’t exist." }),
    ).toBeVisible();

    for (const [email, password] of [
      [VOLUNTEER_EMAIL, VOLUNTEER_PASSWORD],
      [VIEWER_EMAIL, VIEWER_PASSWORD],
    ] as const) {
      const client = await signInRoleClient(email, password);
      const { data, error } = await client.from("feeding_schedules").select("id").eq("system_id", systemId);
      expect(error).toBeNull();
      expect(data).toHaveLength(1);

      const { error: insertError } = await client
        .from("feeding_schedules")
        .insert({ system_id: systemId, tank_position: "left", weekdays: [1] });
      expect(insertError).not.toBeNull();
      const { data: updated } = await client
        .from("feeding_schedules")
        .update({ weekdays: [1] })
        .eq("system_id", systemId)
        .select("id");
      expect(updated ?? []).toHaveLength(0);

      const { data: activities, error: activityError } = await client
        .from("system_activity_schedules")
        .select("id")
        .eq("system_id", systemId);
      expect(activityError).toBeNull();
      expect(activities).toHaveLength(2);
      const { data: changedActivities } = await client
        .from("system_activity_schedules")
        .update({ weekdays: [1] })
        .eq("system_id", systemId)
        .select("id");
      expect(changedActivities ?? []).toHaveLength(0);
      const { data: deletedActivities } = await client
        .from("system_activity_schedules")
        .delete()
        .eq("system_id", systemId)
        .select("id");
      expect(deletedActivities ?? []).toHaveLength(0);
    }

    const { data: anonymous, error: anonymousError } = await anonRoleClient()
      .from("feeding_schedules")
      .select("id")
      .eq("system_id", systemId);
    expect(anonymousError !== null || (anonymous ?? []).length === 0).toBe(true);
    const { data: anonymousActivities, error: anonymousActivityError } = await anonRoleClient()
      .from("system_activity_schedules")
      .select("id")
      .eq("system_id", systemId);
    expect(anonymousActivityError !== null || (anonymousActivities ?? []).length === 0).toBe(true);
  });

  test("the database rejects empty, duplicate and out-of-range weekdays, bad positions and sizes", async () => {
    for (const weekdays of ["array[]::smallint[]", "array[1,1]::smallint[]", "array[0]::smallint[]", "array[8]::smallint[]"]) {
      expect(() =>
        dbQuery(`insert into core.feeding_schedules (system_id, tank_position, weekdays) values (${systemId}, 'left', ${weekdays})`),
      ).toThrow();
    }
    for (const [position, size] of [["'middle'", "null"], ["'left'", "0"], ["null", "-5"]]) {
      expect(() =>
        dbQuery(
          `insert into core.feeding_schedules (system_id, tank_position, size_liters, weekdays) values (${systemId}, ${position}, ${size}, array[1]::smallint[])`,
        ),
      ).toThrow();
    }
    // Days must be valid and the activity known; one row per system and activity.
    for (const [activity, weekdays] of [["water_quality", "array[]::smallint[]"], ["filter_change", "array[1,1]::smallint[]"], ["pump_check", "array[1]::smallint[]"]]) {
      expect(() =>
        dbQuery(`insert into core.system_activity_schedules (system_id, activity, weekdays) values (${systemId}, '${activity}', ${weekdays})`),
      ).toThrow();
    }
    expect(() =>
      dbQuery(`insert into core.system_activity_schedules (system_id, activity, weekdays) values (${systemId}, 'water_quality', array[3]::smallint[])`),
    ).toThrow();
    // One row per system and scope, including the system row (both NULL).
    expect(() =>
      dbQuery(`insert into core.feeding_schedules (system_id, weekdays) values (${systemId}, array[1]::smallint[])`),
    ).toThrow();
  });

  test("the System picker matches Daily Operations order", async ({ page }) => {
    await login(page);
    const picker = page.getByRole("combobox", { name: "System", exact: true });

    await page.goto("/protected/daily-operations?type=water-quality");
    await expect(picker.locator(`option[value="${systemId}"]`)).toHaveText(SYSTEM_NAME);
    const dailyOptions = await picker.locator("option:not([value=''])").allTextContents();

    await page.goto("/protected/settings/system-schedules");
    await expect(picker.locator("option")).toHaveText(dailyOptions);
  });
});
