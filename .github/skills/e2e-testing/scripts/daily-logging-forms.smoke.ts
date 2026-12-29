/**
 * Daily-logging forms: the 6 core forms a lab tech uses every day.
 * AM/PM check, feeding, water quality, chemical addition,
 * health observation (photo uploads temporarily disabled, including ISeaU patient visibility), maintenance (incl. backdated date),
 * the Today dashboard, and each form's date/time-box defaults + picked-time handling.
 * Extend this file when changing one of those forms; see ../SKILL.md for the full
 * procedure and ../references/test-accounts.md for which accounts to use.
 */
import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";
import { formatPacificDateTime } from "../../../../lib/pacific-date-time";
import {
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  BASE_URL,
  cleanupStep,
  db,
  dbQuery,
  isAbortedRscPrefetch,
  login,
  loginAs,
  signInRoleClient,
  trackServerRenders,
  TECH_EMAIL,
  TECH_PASSWORD,
  VOLUNTEER_EMAIL,
  VOLUNTEER_PASSWORD,
  VIEWER_EMAIL,
  VIEWER_PASSWORD,
  RUN_TAG,
  todayDateString,
  daysAgoDateString,
  localDateOf,
  localTimeOf,
  PICKED_TIME,
  expectDefaultDateAndTime,
  expectSavedInPlace,
  fillDailyCheckRound,
  findGrahamStar,
  logSingleFeeding,
  selectBatchScope,
  gotoHydrated,
  healthRow,
  reviewRemainingHealthRows,
} from "./helpers";

test.describe("ISeaU patient classification", () => {
  test.describe.configure({ mode: "serial" });

  const tag = `${RUN_TAG}-iseau`;
  const foodCheckNote = `${tag} consumption observation`;
  const names = ["current", "recovered", "past", "healthy"].map((kind) => `${tag}-${kind}`);
  const animalIds: number[] = [];
  const observationIds: number[] = [];
  let systemId: number | undefined;
  let tankId: number | undefined;

  test.beforeAll(() => {
    const prerequisites = dbQuery(`select
      (select id from core.species where category = 'star' order by id limit 1) as species_id,
      (select id from core.profiles where role = 'technician' and status = 'active' limit 1) as profile_id`)[0];
    for (const value of Object.values(prerequisites)) expect(value).not.toBeNull();
    systemId = Number(dbQuery(`insert into core.systems (slug, name, category)
      values (${sqlLiteral(tag)}, ${sqlLiteral(tag)}, 'quarantine') returning id`)[0].id);
    tankId = Number(dbQuery(`insert into core.tanks (system_id, name, tank_type)
      values (${systemId}, ${sqlLiteral(tag)}, 'main') returning id`)[0].id);
    for (const name of names) {
      animalIds.push(Number(dbQuery(`insert into core.animals
        (tank_id, species_id, name, tracking_type, date_added)
        values (${tankId}, ${Number(prerequisites.species_id)}, ${sqlLiteral(name)},
          'individual', current_date - 100) returning id`)[0].id));
    }
    for (const [patient, days, severity] of [
      [0, 1, 2], [1, 10, 2], [1, 1, 1], [2, 90, 2], [2, 1, 1], [3, 1, 1],
    ]) {
      const issues = patient === 0 ? ["balding", "flattening", "lesion", "other"] : [];
      observationIds.push(Number(dbQuery(`insert into core.health_observations
        (animal_id, tank_id, observed_at, severity, issues, notes, recorded_by)
        values (${animalIds[patient]}, ${tankId}, statement_timestamp() - interval '${days} days',
          ${severity}, array[${issues.map(sqlLiteral).join(", ")}]::text[], ${sqlLiteral(tag)}, ${Number(prerequisites.profile_id)})
        returning id`)[0].id));
    }
    dbQuery(`insert into core.water_quality_target_ranges (system_id, parameter_key, min_value, max_value)
      values (${systemId}, 'salinity', 32, 35)`);
    dbQuery(`insert into core.water_quality_readings (system_id, tested_at, salinity, notes, recorded_by)
      values
        (${systemId}, statement_timestamp() - interval '2 days', 36, ${sqlLiteral(`${tag} water`)}, ${Number(prerequisites.profile_id)}),
        (${systemId}, statement_timestamp() - interval '2 days', 34, ${sqlLiteral(`${tag} in-range water`)}, ${Number(prerequisites.profile_id)})`);
    dbQuery(`insert into core.chemical_additions (system_id, added_at, chemical_name, amount, unit, reason, recorded_by)
      values (${systemId}, statement_timestamp() - interval '2 days', 'Timeline buffer', 2, 'g',
        ${sqlLiteral(`${tag} chemical`)}, ${Number(prerequisites.profile_id)})`);
  });

  test.afterAll(() => {
    if (animalIds.length) {
      dbQuery(`delete from core.health_observations where animal_id in (${animalIds.join(",")})
        and notes in (${[tag, foodCheckNote, `${tag} roster`].map(sqlLiteral).join(",")})`);
      dbQuery(`delete from core.feeding_logs
        where animal_id in (${animalIds.join(",")}) and notes = ${sqlLiteral(tag)}`);
      dbQuery(`delete from core.animals
        where id in (${animalIds.join(",")}) and name in (${names.map(sqlLiteral).join(",")}) returning id`);
    }
    if (tankId !== undefined) {
      expect(dbQuery(`delete from core.tanks where id = ${tankId}
        and name = ${sqlLiteral(tag)} and not exists
          (select 1 from core.animals where tank_id = ${tankId}) returning id`)).toHaveLength(1);
    }
    if (systemId !== undefined) {
      dbQuery(`delete from core.chemical_additions where system_id = ${systemId} and reason = ${sqlLiteral(`${tag} chemical`)}`);
      dbQuery(`delete from core.water_quality_readings where system_id = ${systemId}
        and notes in (${sqlLiteral(`${tag} water`)}, ${sqlLiteral(`${tag} in-range water`)})`);
      dbQuery(`delete from core.water_quality_target_ranges where system_id = ${systemId} and parameter_key = 'salinity'`);
      expect(dbQuery(`delete from core.systems where id = ${systemId} and slug = ${sqlLiteral(tag)} returning id`)).toHaveLength(1);
    }
    expect(dbQuery(`select id from core.animals where name in (${names.map(sqlLiteral).join(",")})`)).toHaveLength(0);
  });

  for (const [role, email, password] of [
    ["technician", TECH_EMAIL, TECH_PASSWORD],
    ["viewer", VIEWER_EMAIL, VIEWER_PASSWORD],
  ]) {
    test(`${role} sees lifetime score 2+ patients split by qualifying sightings`, async ({ page }) => {
      const observations = dbQuery(`select animal_id, severity from core.health_observations
        where id in (${observationIds.join(",")})`);
      expect(observations).toHaveLength(6);
      expect(observations.filter((row) => Number(row.severity) === 2)).toHaveLength(3);
      await loginAs(page, email, password);
      await gotoHydrated(page, "/protected/iseau");
      const renders = trackServerRenders(page);
      const card = (index: number) => page.locator(`a[href="/protected/iseau?star=${animalIds[index]}"]`);
      await expect(card(0)).toBeVisible();
      await expect(card(1)).toBeVisible();
      await expect(card(2)).toHaveCount(0);
      await expect(card(3)).toHaveCount(0);
      await page.getByRole("combobox", { name: "Patient status" }).selectOption("past");
      await expect(card(2)).toBeVisible();
      await expect(card(0)).toHaveCount(0);
      await expect(card(1)).toHaveCount(0);
      await expect(card(3)).toHaveCount(0);
      await card(2).click();
      await expect(page).toHaveURL(new RegExp(`\\?star=${animalIds[2]}$`));
      await expect(page.getByRole("heading", { name: names[2], exact: true })).toBeVisible();
      await expect(page.getByText("No score of 2 or higher in the past 14 days.", { exact: true })).toBeVisible();
      // Star views pick from data already loaded, so moving between them must not re-render on the server.
      await page.getByRole("link", { name: "All stars" }).click();
      await expect(card(2)).toBeVisible();
      await page.goBack();
      await expect(page.getByRole("heading", { name: names[2], exact: true })).toBeVisible();
      expect(renders).toEqual([]);
    });
  }

  test("comparison groups and exported health history use the same live patients", async ({ page }) => {
    await login(page);
    await gotoHydrated(page, `/protected/iseau/compare?stars=${animalIds.join(",")}`);
    const firstColumn = page.getByLabel("Star 1", { exact: true });
    await expect(firstColumn).toHaveValue(String(animalIds[0]));
    for (const index of [0, 1]) {
      await expect(firstColumn.locator(`optgroup[label="Current patients"] option[value="${animalIds[index]}"]`)).toHaveCount(1);
    }
    await expect(firstColumn.locator(`optgroup[label="Past patients"] option[value="${animalIds[2]}"]`)).toHaveCount(1);
    await expect(firstColumn.locator(`option[value="${animalIds[3]}"]`)).toHaveCount(0);
    await gotoHydrated(page, `/protected/iseau?star=${animalIds[1]}`);
    await expect(page.getByRole("combobox", { name: "Patient status" })).toHaveValue("current");
    const downloading = page.waitForEvent("download");
    await page.getByRole("button", { name: `Export ${names[1]} as CSV`, exact: true }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe(`iseau-${animalIds[1]}-14days.csv`);
    const stream = await download.createReadStream();
    if (!stream) throw new Error("CSV download did not provide a readable stream.");
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    const csv = Buffer.concat(chunks).toString("utf8");
    expect(csv).toContain("Severity 2");
    expect(csv).toContain("Severity 1");
    expect(csv).toContain(tag);
    expect(csv).toContain('"chemical_addition"');
    expect(csv).toContain("Timeline buffer");
    expect(csv).not.toContain('"food_check"');
    expect(csv).not.toContain('"sample"');
  });

  test("timeline dates and water flags stay in sync and mobile details toggle", async ({ page }) => {
    const readings = dbQuery(`select tested_at, salinity from core.water_quality_readings
      where system_id = ${systemId} and notes = ${sqlLiteral(`${tag} water`)}`);
    expect(readings).toHaveLength(1);
    expect(Number(readings[0].salinity)).toBe(36);
    const readingTime = String(readings[0].tested_at);
    const dateName = formatPacificDateTime(readingTime, { dateStyle: "long" });
    const heading = formatPacificDateTime(readingTime, { month: "short", day: "numeric" });

    await page.setViewportSize({ width: 1280, height: 900 });
    await login(page);
    await gotoHydrated(page, `/protected/iseau?star=${animalIds[1]}`);
    const timeline = page.getByRole("table", { name: "Star and system timeline" });
    const inspector = page.getByRole("complementary", { name: "Selected day" });
    const otherIssues = timeline.getByRole("row", { name: /^Other issues/ });
    await expect(otherIssues.getByRole("button")).toHaveCount(0);
    await expect(inspector.getByRole("button", { name: /Health observation/ })).toBeVisible();
    const date = timeline.getByRole("button", { name: dateName, exact: true });
    const flag = timeline.getByRole("button", { name: /Water out of range: Sal ↑/ });
    const initialDate = timeline.locator("thead button[aria-pressed=true]");
    await expect(initialDate).not.toHaveAccessibleName(dateName);
    await date.press("Enter");
    await expect(date).toBeFocused();
    await expect(inspector.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    await timeline.locator("thead button[aria-pressed=false]").first().click();
    await flag.click();
    await expect(date).toHaveAttribute("aria-pressed", "true");
    await expect(inspector.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    await expect(inspector.getByText("36 ppt", { exact: true })).toBeVisible();
    await expect(inspector.getByText("Not tested", { exact: true })).toHaveCount(8);

    await page.setViewportSize({ width: 375, height: 900 });
    await expect(inspector).toHaveCount(0);
    await date.click();
    const additional = page.getByRole("region", { name: "Additional records" });
    await additional.getByRole("button", { name: /Water test/ }).click();
    await expect(additional.getByText("34 ppt", { exact: true })).toBeVisible();
    await expect(additional.getByText(`${tag} in-range water`, { exact: true })).toBeVisible();
    await flag.click();
    await expect(additional.getByText("34 ppt", { exact: true })).toHaveCount(0);
    await expect(flag).toHaveAttribute("aria-expanded", "true");
    await expect(timeline.getByText(`${tag} water`, { exact: true })).toBeVisible();
    await flag.click();
    await expect(flag).toHaveAttribute("aria-expanded", "false");
    await expect(timeline.getByText(`${tag} water`, { exact: true })).toHaveCount(0);
    await flag.click();
    await expect(timeline.getByText(`${tag} water`, { exact: true })).toBeVisible();
    await date.click();
    await expect(timeline.getByText(`${tag} water`, { exact: true })).toHaveCount(0);

    await gotoHydrated(page, `/protected/iseau?star=${animalIds[1]}`);
    await additional.getByRole("button", { name: /Health observation/ }).click();
    await expect(additional.getByText("Severity 1", { exact: true })).toBeVisible();

    await gotoHydrated(page, `/protected/iseau?star=${animalIds[0]}`);
    await expect(otherIssues.getByRole("button")).toHaveText("B F L");
  });

  test("ISeaU shows food marked eaten by a volunteer on the health observation date", async ({ page }) => {
    const animalId = animalIds[0];
    const offeredAt = `${daysAgoDateString(1)}T20:00:00Z`;
    const insertFeeding = (amount: number) => Number(dbQuery(`insert into core.feeding_logs
      (animal_id, tank_id, food_catalog_id, amount_value, fed_at, notes, recorded_by)
      select ${animalId}, ${tankId}, food.id, ${amount}, ${sqlLiteral(offeredAt)}, ${sqlLiteral(tag)}, observation.recorded_by
      from core.food_catalog food, core.health_observations observation
      where food.name = 'Krill' and food.is_active and observation.id = ${observationIds[0]} returning id`)[0].id);
    const eatenId = insertFeeding(2);
    const keptId = insertFeeding(1);
    const foodBox = (id: number) => page.locator(`#health-observation-${animalId}-food-${id}`);

    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAs(page, VOLUNTEER_EMAIL, VOLUNTEER_PASSWORD);
    await gotoHydrated(page, `/protected/daily-operations?type=health-observation&system=${systemId}`);
    await expect(foodBox(eatenId)).toBeVisible();
    await expect(foodBox(eatenId)).not.toBeChecked();
    await foodBox(keptId).check();
    await page.getByLabel("Your initials (optional)", { exact: true }).fill("QC");
    await healthRow(page, animalId).getByLabel("Notes").fill(foodCheckNote);
    await reviewRemainingHealthRows(page, tag);
    await page.getByRole("button", { name: /^Save \d+ observations?$/ }).click();
    await expectSavedInPlace(page, "health-observation", /^Saved \d+ health observations?\.$/);

    const [eaten] = dbQuery(`select consumption_status, consumption_checked_at, consumption_recorder_initials,
      consumption_checked_at = observed_at as checked_at_observation
      from core.feeding_logs join core.health_observations using (animal_id)
      where feeding_logs.id = ${eatenId} and health_observations.notes = ${sqlLiteral(foodCheckNote)}`);
    expect(eaten).toMatchObject({
      consumption_status: "full", consumption_recorder_initials: "QC", checked_at_observation: true,
    });
    expect(dbQuery(`select consumption_status, consumption_checked_at from core.feeding_logs where id = ${keptId}`))
      .toEqual([{ consumption_status: null, consumption_checked_at: null }]);

    const dayLabel = (time: string) => formatPacificDateTime(time, { month: "short", day: "numeric" });
    const checkDate = dayLabel(String(eaten.consumption_checked_at));
    await gotoHydrated(page, `/protected/iseau?star=${animalId}`);
    const timeline = page.getByRole("table", { name: "Star and system timeline" });
    await expect(timeline.getByRole("button", { name: new RegExp(`^${dayLabel(offeredAt)}, Food offered: .*Krill$`) })).toHaveCount(2);
    await expect(timeline.getByRole("row", { name: /^Food check/ }).getByRole("button")).toHaveCount(1);
    const marker = timeline.getByRole("button", { name: `${checkDate}, Food check: Krill eaten`, exact: true });
    await marker.click();
    const inspector = page.getByRole("complementary", { name: "Selected day" });
    await expect(inspector.getByRole("heading", { name: "Food check: Krill" })).toBeVisible();
    await expect(inspector.getByText("Marked eaten", { exact: true })).toBeVisible();
    await expect(inspector.getByText(/Recorded by QC$/)).toBeVisible();
    const downloading = page.waitForEvent("download");
    await page.getByRole("button", { name: `Export ${names[0]} as CSV`, exact: true }).click();
    const csv = await readFile(await (await downloading).path(), "utf8");
    const checkRows = csv.split("\r\n").filter((line) => line.includes('"food_check"'));
    expect(checkRows).toEqual([
      `"${names[0]}","${new Date(String(eaten.consumption_checked_at)).toISOString()}","food_check","","","QC","Krill","Marked eaten; offered ${new Date(offeredAt).toISOString()}"`,
    ]);

    await page.setViewportSize({ width: 375, height: 900 });
    await gotoHydrated(page, `/protected/iseau?star=${animalId}`);
    await marker.click();
    await expect(marker).toHaveAttribute("aria-expanded", "true");
    await expect(timeline.getByRole("heading", { name: "Food check: Krill" })).toBeVisible();
  });
});

function sqlLiteral(value: string) {
  return `'${value.replaceAll("'", "''")}'`;
}

test.describe("e2e smoke", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(!TECH_PASSWORD, "E2E_TEST_TECH_PASSWORD not set");

  let grahamSystemId: number;
  let starAnimalId: number;
  let starTankId: number;
  let starSystemId: number;
  let starName: string;
  let diTraceCatalogId: number;

  test.afterAll(async () => {
    let photoPaths: string[] = [];
    await cleanupStep("list daily-form attachment paths", () => {
      photoPaths = dbQuery(
        "select attachment.storage_path from core.attachments attachment " +
          "join core.health_observations observation " +
          "on attachment.parent_table = 'health_observations' " +
          "and attachment.parent_id = observation.id where observation.notes like " +
          sqlLiteral(`${RUN_TAG}%`),
      ).map((row) => String(row.storage_path));
    });
    for (const storagePath of photoPaths) {
      await cleanupStep(`remove daily-form photo ${storagePath}`, async () => {
        if (!db) {
          console.warn("E2E cleanup skipped daily-form photo removal: db client is null.");
          return;
        }
        const { error } = await db.storage.from("attachments").remove([storagePath]);
        if (error) throw error;
      });
    }
    await cleanupStep("delete daily-form attachments", () => dbQuery(
      "delete from core.attachments where storage_path like " +
        sqlLiteral(`${RUN_TAG}%`) + " OR (parent_table = 'health_observations' " +
        "AND parent_id IN (select id from core.health_observations where notes like " +
        sqlLiteral(`${RUN_TAG}%`) + ")) returning id",
    ));
    for (const [table, column] of [
      ["core.daily_checks", "notes"],
      ["core.feeding_logs", "notes"],
      ["core.water_quality_readings", "notes"],
      ["core.chemical_additions", "reason"],
      ["core.health_observations", "notes"],
      ["core.maintenance_logs", "notes"],
      ["core.star_treatments", "notes"],
    ]) {
      await cleanupStep(`delete tagged rows from ${table}`, () => dbQuery(
        "delete from " + table + " where " + column + " like " +
          sqlLiteral(`${RUN_TAG}%`) + " returning id",
      ));
    }
    await cleanupStep("delete tagged food catalog rows", () => dbQuery(
      "delete from core.food_catalog where name like " +
        sqlLiteral(`${RUN_TAG}%`) + " returning id",
    ));
  });

  test.beforeAll(async () => {
    // Must use dbQuery (not db.from) here — schema `core` 403s "permission denied for
    // schema core" against the service-role client, see the gotcha in ../SKILL.md.
    const systemRows = dbQuery(`select id from core.systems where name = 'Graham'`);
    grahamSystemId = Number(systemRows[0]?.id);
    const star = findGrahamStar();
    starAnimalId = star.id;
    starTankId = star.tankId;
    starSystemId = star.systemId;
    starName = star.name;
    const catalogRows = dbQuery(
      `select id from core.chemical_addition_catalog where name = 'DI-Trace'`,
    );
    diTraceCatalogId = Number(catalogRows[0]?.id);
  });

  test("technician can sign in", async ({ page }) => {
    await login(page);
  });

  test("daily-operation tabs render centrally and clear stale check state", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const failedRequests: string[] = [];
    const errorResponses: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("requestfailed", (request) => {
      // Forms abort their existing-entries lookup on unmount, so switching tabs cancels it.
      const abortedEntryLookup =
        request.method() === "GET" &&
        request.failure()?.errorText === "net::ERR_ABORTED" &&
        new URL(request.url()).pathname.startsWith("/rest/v1/v_history_");
      if (!isAbortedRscPrefetch(request) && !abortedEntryLookup) {
        failedRequests.push(request.url());
      }
    });
    page.on("response", (response) => {
      if (response.status() >= 400) {
        errorResponses.push(`${response.status()} ${response.url()}`);
      }
    });

    await login(page);
    const operationSelect = page.getByRole("combobox", { name: "Operation" });
    await gotoHydrated(page, "/protected/daily-operations");
    await expect(operationSelect).toHaveValue("daily-check");
    await page.goto("/protected/daily-operations?type=daily-check&check=PM");
    await expect(page.locator("form")).toBeVisible();

    const operations = [
      ["Daily check", "daily-check"],
      ["Health observation", "health-observation"],
      ["Feeding", "feeding"],
      ["Water quality", "water-quality"],
      ["System chemical addition", "chemical-addition"],
      ["Star treatment", "star-treatment"],
      ["Maintenance", "maintenance-log"],
    ] as const;
    await expect(operationSelect.locator("option")).toHaveText(
      operations.map(([name]) => name),
    );

    // Daily check is already selected (with a stale check=PM), so revisit it last.
    for (const [name, type] of [...operations.slice(1), operations[0]]) {
      await operationSelect.selectOption({ label: name });
      await expect(page).toHaveURL(
        `${BASE_URL}/protected/daily-operations?type=${type}`,
      );
      await expect(page.locator("form")).toBeVisible();
    }

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(failedRequests).toEqual([]);
    expect(errorResponses).toEqual([]);
  });

  test("daily check stays disabled until hydration and preserves entered values", async ({ page }) => {
    await login(page);
    const scriptPattern = "**/_next/static/**/*.js";
    let releaseScripts!: () => void;
    const scriptGate = new Promise<void>((resolve) => { releaseScripts = resolve; });
    let heldScripts = 0;
    await page.route(scriptPattern, async (route) => {
      heldScripts += 1;
      await scriptGate;
      await route.continue();
    });

    try {
      await page.goto(
        "/protected/daily-operations?type=daily-check&check=AM",
        { waitUntil: "commit" },
      );
      await expect(page.getByLabel("Graham notes")).toBeDisabled();
      await expect(page.getByLabel("Graham temperature (°F)")).toBeDisabled();
      await expect(page.getByRole("button", { name: /^Save \d+ checks?$/ })).toBeDisabled();
      expect(heldScripts).toBeGreaterThan(0);
      releaseScripts();
      await expect(page.getByLabel("Graham notes")).toBeEnabled();
      // Unchecked is a deliberate "not running" answer, so the box must start empty.
      await expect(page.getByRole("checkbox", { name: "Graham water running" })).not.toBeChecked();
      await expect(page.getByRole("button", { name: "°F", exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      const systemCount = await fillDailyCheckRound(page, { notes: `${RUN_TAG} hydration check` });
      const grahamTemperature = page.getByLabel("Graham temperature (°F)");
      const otherFahrenheitTemperature = page.locator(
        'input[aria-label$=" temperature (°F)"]:not([aria-label="Graham temperature (°F)"])',
      ).first();
      const otherCelsiusTemperature = page.locator(
        'input[aria-label$=" temperature (°C)"]:not([aria-label="Graham temperature (°C)"])',
      ).first();
      await expect(page.getByText("→ 12.50 °C").first()).toBeVisible();
      await grahamTemperature.fill("55.1");
      await page.getByRole("button", { name: "°C", exact: true }).click();
      await expect(page.getByLabel("Graham temperature (°C)")).toHaveValue("12.833333");
      await page.getByRole("button", { name: "°F", exact: true }).click();
      await expect(grahamTemperature).toHaveValue("55.1");
      await grahamTemperature.fill("32.0989999");
      await page.getByRole("button", { name: "°C", exact: true }).click();
      await expect(page.getByLabel("Graham temperature (°C)")).toHaveValue("0.0549999");
      await expect(page.getByText("→ 0.05 °C")).toBeVisible();
      await page.getByRole("button", { name: "°F", exact: true }).click();
      await expect(grahamTemperature).toHaveValue("32.0989999");
      await grahamTemperature.fill("32.099");
      await expect(page.getByText("→ 0.06 °C")).toBeVisible();
      await grahamTemperature.fill("31.9");
      await page.getByRole("button", { name: "°C", exact: true }).click();
      await expect(page.getByRole("button", { name: "°F", exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(page.getByText("Enter a temperature in °F between 32 and 122")).toBeVisible();
      await grahamTemperature.fill("");
      await expect(page.getByText("Enter a temperature in °F between 32 and 122")).toHaveCount(0);
      await page.getByRole("button", { name: "°C", exact: true }).click();
      const grahamCelsiusTemperature = page.getByLabel("Graham temperature (°C)");
      await grahamCelsiusTemperature.fill("12.5");
      await expect(grahamCelsiusTemperature).toHaveAttribute("aria-invalid", "false");
      await page.getByRole("button", { name: "°F", exact: true }).click();
      await expect(grahamTemperature).toHaveValue("54.5");
      await otherFahrenheitTemperature.fill("");
      await page.getByRole("button", { name: "°C", exact: true }).click();
      await expect(grahamCelsiusTemperature).toHaveValue("12.5");
      await expect(otherCelsiusTemperature).toHaveValue("");
      await page.getByRole("button", { name: "°F", exact: true }).click();
      await expect(grahamTemperature).toHaveValue("54.5");
      await expect(otherFahrenheitTemperature).toHaveValue("");
      await otherFahrenheitTemperature.fill("32.0989999");
      await page.getByRole("button", { name: "°C", exact: true }).click();
      await expect(otherCelsiusTemperature).toHaveValue("0.0549999");
      await grahamCelsiusTemperature.fill("12.345");
      const saveRequest = page.waitForRequest((request) =>
        request.method() === "POST" && new URL(request.url()).pathname === "/rest/v1/daily_checks",
      );
      await page.getByRole("button", { name: /^Save \d+ checks?$/ }).click();
      const payload = (await saveRequest).postDataJSON();
      expect(payload).toHaveLength(systemCount);
      expect(payload).toContainEqual(expect.objectContaining({
        system_id: grahamSystemId,
        notes: `${RUN_TAG} hydration check`,
        temperature: 12.35,
        water_running: true,
      }));
      expect(payload).toContainEqual(expect.objectContaining({ temperature: 0.05 }));
      await expectSavedInPlace(page, "daily-check", "Daily check saved.");
      await expect(page.getByLabel("Graham notes")).toHaveValue("");
      await expect(page.getByRole("checkbox", { name: "Graham water running" })).not.toBeChecked();
      const rows = dbQuery(`select system_id, notes, temperature from core.daily_checks
        where notes = ${sqlLiteral(`${RUN_TAG} hydration check`)}`);
      expect(rows).toHaveLength(systemCount);
      const grahamRow = rows.find((row) => Number(row.system_id) === grahamSystemId);
      expect(grahamRow).toBeDefined();
      expect(Number(grahamRow?.temperature)).toBe(12.35);
      expect(rows.filter((row) => Number(row.temperature) === 0.05)).toHaveLength(1);
    } finally {
      releaseScripts();
      await page.unroute(scriptPattern);
    }
  });

  test("AM check round lists every configured system and lands one row per system", async ({ page }) => {
    await login(page);
    await gotoHydrated(page, "/protected/daily-operations?type=daily-check&check=AM");
    const systems = dbQuery(`select name, requires_temperature from core.systems order by name, id`)
      .map((row) => ({ name: String(row.name), requiresTemperature: row.requires_temperature === true }));
    const systemNames = systems.map(({ name }) => name);
    for (const name of ["Header", "Nursery", "Micro-Algae"]) expect(systemNames).toContain(name);
    expect(systems.find(({ name }) => name === "Micro-Algae")?.requiresTemperature).toBe(false);
    for (const { name, requiresTemperature } of systems) {
      const row = page.getByRole("group", { name, exact: true });
      const temperature = row.getByLabel(`${name} temperature (°F)`, { exact: true });
      if (requiresTemperature) {
        await expect(temperature).toBeVisible();
      } else {
        await expect(temperature).toHaveCount(0);
        await expect(row.getByText("Not required")).toBeVisible();
      }
    }
    const systemCount = await fillDailyCheckRound(page, { notes: `${RUN_TAG} AM check` });
    expect(systemCount).toBe(systemNames.length);
    // An unchecked box saves as "not running" for that system only. Leave Graham running:
    // the Home smoke test expects "All clear: Graham".
    const stoppedName = systemNames.find((name) => name !== "Graham");
    expect(stoppedName).toBeDefined();
    await page.getByRole("checkbox", { name: `${stoppedName} water running` }).uncheck();
    const grahamSump = page.getByRole("checkbox", { name: "Graham sump level checked" });
    await expect(grahamSump).not.toBeChecked();
    await grahamSump.check();
    const initials = page.getByLabel("Your initials (optional)");
    await initials.fill("CdJ");
    await page.getByRole("button", { name: `Save ${systemCount} checks` }).click();
    await expectSavedInPlace(page, "daily-check", "Daily check saved.");
    await expect(page.getByLabel("Graham notes")).toHaveValue("");
    await expect(initials).toHaveValue("");

    const rows = dbQuery(`
      select sys.name, dc.system_id, dc.check_type, dc.water_running,
        dc.temperature, dc.checked_at, dc.sump_level_checked, dc.recorder_initials
      from core.daily_checks as dc
      join core.systems as sys on sys.id = dc.system_id
      where dc.notes = '${RUN_TAG} AM check'
    `);
    expect(rows).toHaveLength(systemCount);
    expect(rows.every((row) => row.recorder_initials === "CdJ")).toBe(true);
    expect(new Set(rows.map((row) => row.checked_at)).size).toBe(1);
    const check = rows.find((row) => Number(row.system_id) === grahamSystemId);
    expect(check?.check_type).toBe("AM");
    expect(check?.water_running).toBe(true);
    expect(rows.filter((row) => row.sump_level_checked === true).map((row) => row.name)).toEqual(["Graham"]);
    expect(rows.filter((row) => row.sump_level_checked === false)).toHaveLength(systemCount - 1);
    expect(Number(check?.temperature)).toBe(12.5);
    expect(localDateOf(String(check?.checked_at))).toBe(todayDateString());
    expect(rows.filter((row) => row.water_running === false).map((row) => row.name)).toEqual([
      stoppedName,
    ]);
    expect(rows.find((row) => row.name === "Micro-Algae")?.temperature).toBeNull();
    for (const name of ["Header", "Nursery"]) {
      expect(Number(rows.find((row) => row.name === name)?.temperature)).toBe(12.5);
    }

    // The reset form saves a fresh round on the same page; check type stays preselected.
    await expect(page.getByRole("button", { name: "AM", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(grahamSump).not.toBeChecked();
    await fillDailyCheckRound(page, { notes: `${RUN_TAG} AM check again` });
    await page.getByRole("button", { name: `Save ${systemCount} checks` }).click();
    await expectSavedInPlace(page, "daily-check", "Daily check saved.");
    const secondRows = dbQuery(`select id, check_type, recorder_initials from core.daily_checks
      where notes = ${sqlLiteral(`${RUN_TAG} AM check again`)}`);
    expect(secondRows).toHaveLength(systemCount);
    expect(secondRows.every((row) => row.check_type === "AM" && row.recorder_initials === null)).toBe(true);
    expect(dbQuery(`select id from core.daily_checks
      where notes = ${sqlLiteral(`${RUN_TAG} AM check`)}`)).toHaveLength(systemCount);
  });

  test("PM round saves its own sump checklist", async ({ page }) => {
    await login(page);
    await gotoHydrated(page, "/protected/daily-operations?type=daily-check&check=PM");
    const notes = `${RUN_TAG} PM sump`;
    const count = await fillDailyCheckRound(page, { notes });
    await page.getByLabel("Date").fill(daysAgoDateString(3));
    await page.getByRole("checkbox", { name: "Nursery sump level checked" }).check();
    await page.getByRole("button", { name: `Save ${count} checks` }).click();
    await expectSavedInPlace(page, "daily-check", "Daily check saved.");
    const rows = dbQuery(`select s.name, dc.check_type, dc.sump_level_checked
      from core.daily_checks dc join core.systems s on s.id = dc.system_id
      where dc.notes = ${sqlLiteral(notes)}`);
    expect(rows).toHaveLength(count);
    expect(rows.every((row) => row.check_type === "PM" && row.sump_level_checked === (row.name === "Nursery"))).toBe(true);
  });

  test("maintenance rejects initials with non-letters and saves nothing", async ({ page }) => {
    const notes = `${RUN_TAG} invalid initials`;
    await login(page);
    await gotoHydrated(page, "/protected/daily-operations?type=maintenance-log");
    await page.getByLabel("System", { exact: true }).selectOption(String(grahamSystemId));
    await page.getByLabel("Sump flush").check();
    await page.getByLabel("Notes").fill(notes);
    await page.getByLabel("Your initials (optional)").fill("C.J");
    await page.getByRole("button", { name: "Save maintenance log" }).click();
    await expect(page.getByText("Use letters only, like IN or CdJ", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Your initials (optional)")).toHaveValue("C.J");
    expect(dbQuery(`select id from core.maintenance_logs where notes = ${sqlLiteral(notes)}`)).toHaveLength(0);
  });

  test("daily check blocks the round until every system has a temperature", async ({ page }) => {
    const notes = `${RUN_TAG} incomplete round`;
    await login(page);
    await gotoHydrated(page, "/protected/daily-operations?type=daily-check&check=AM");
    await fillDailyCheckRound(page, { notes });
    await page.getByLabel("Graham temperature (°F)").fill("");
    await page.getByRole("button", { name: /^Save \d+ checks?$/ }).click();
    await expect(page.getByText("Enter a temperature", { exact: true })).toBeVisible();
    await expect(page).toHaveURL(/type=daily-check/);
    expect(
      dbQuery(`select id from core.daily_checks where notes = ${sqlLiteral(notes)}`),
    ).toHaveLength(0);
  });

  test("feeding log for a Graham star lands in feeding_logs", async ({ page }) => {
    await login(page);
    await page.goto("/protected/daily-operations?type=feeding");
    await expect(page.getByLabel("Food name")).toHaveCount(0);
    await logSingleFeeding(page, {
      systemId: starSystemId,
      tankId: starTankId,
      animalId: starAnimalId,
      food: "Krill",
      amount: "2.5",
      unit: "pieces",
      notes: `${RUN_TAG} feeding`,
    });

    const rows = dbQuery(`
      select feeding.id, feeding.animal_id, feeding.food_catalog_id,
        catalog.name as food_name, catalog.default_unit as catalog_default_unit,
        feeding.amount_value, feeding.consumption_status, feeding.fed_at
      from core.feeding_logs as feeding
      join core.food_catalog as catalog on catalog.id = feeding.food_catalog_id
      where feeding.notes = '${RUN_TAG} feeding'
    `);
    expect(rows).toHaveLength(1);
    const feeding = rows[0];
    const catalogRows = dbQuery(`
      select id from core.food_catalog where name = 'Krill' and is_active
    `);
    expect(catalogRows).toHaveLength(1);
    expect(Number(feeding.animal_id)).toBe(starAnimalId);
    expect(Number(feeding.food_catalog_id)).toBe(Number(catalogRows[0].id));
    expect(feeding.food_name).toBe("Krill");
    expect(feeding.catalog_default_unit).toBe("pieces");
    expect(Number(feeding.amount_value)).toBe(2.5);
    expect(feeding.consumption_status).toBeNull();
    expect(localDateOf(String(feeding.fed_at))).toBe(todayDateString());
  });

  test("water quality reading for Graham lands in water_quality_readings", async ({
    page,
  }) => {
    const systemRows = dbQuery(`select id from core.systems where name = 'Graham'`);
    const waterQualitySystemId = Number(systemRows[0]?.id);
    expect(waterQualitySystemId).toBeGreaterThan(0);

    await login(page);
    await page.goto(
      `/protected/daily-operations?type=water-quality&system=${waterQualitySystemId}`,
    );
    await expect(page.getByLabel("Nitrate")).toBeVisible();
    await expect(page.getByLabel("Nitrite")).toBeVisible();
    await page.getByRole("button", { name: "Apex probe" }).click();
    await page.getByLabel("pH (unitless)", { exact: true }).fill("8.1");
    await page.getByLabel("Magnesium").fill("1300");
    await page.getByLabel("Ammonia").fill("0");
    await page.getByLabel("Alkalinity").fill("9");
    await page.getByLabel("Calcium").fill("420");
    await page.getByLabel("Phosphate").fill("0.02");
    await page.getByLabel("Salinity").fill("32");
    await page.getByLabel("Nitrate").fill("7.13");
    await page.getByLabel("Nitrite").fill("41");
    await page.getByLabel("Notes").fill(`${RUN_TAG} water quality`);
    await page.getByRole("button", { name: "Save reading" }).click();
    await expectSavedInPlace(page, "water-quality", "Water quality saved.");
    await expect(page.getByLabel("Notes")).toHaveValue("");

    const rows = dbQuery(`
      select system_id, ph_source, ph, salinity, nitrate, nitrite, tested_at
      from core.water_quality_readings
      where notes = '${RUN_TAG} water quality'
    `);
    expect(rows).toHaveLength(1);
    const reading = rows[0];
    expect(Number(reading.system_id)).toBe(waterQualitySystemId);
    expect(reading.ph_source).toBe("apex_probe");
    expect(Number(reading.ph)).toBe(8.1);
    expect(Number(reading.salinity)).toBe(32);
    expect(Number(reading.nitrate)).toBe(7.13);
    expect(Number(reading.nitrite)).toBe(41);
    expect(localDateOf(String(reading.tested_at))).toBe(todayDateString());
  });

  test("water quality rejects infinite readings without inserting a row", async ({
    page,
  }) => {
    await login(page);
    await page.goto(
      `/protected/daily-operations?type=water-quality&system=${grahamSystemId}`,
    );
    await page.getByLabel("pH (unitless)", { exact: true }).fill("Infinity");
    await page.getByLabel("Notes").fill(`${RUN_TAG} water quality invalid`);
    await page.getByRole("button", { name: "Save reading" }).click();

    await expect(page.getByText("Enter a valid number for pH")).toBeVisible();
    await expect(page).toHaveURL(
      /\/protected\/daily-operations\?type=water-quality/,
    );
    expect(
      dbQuery(
        `select id from core.water_quality_readings where notes = ${sqlLiteral(`${RUN_TAG} water quality invalid`)}`,
      ),
    ).toHaveLength(0);
  });

  test("chemical addition for Graham lands in chemical_additions", async ({
    page,
  }) => {
    const systemRows = dbQuery(`select id from core.systems where name = 'Graham'`);
    const chemicalSystemId = Number(systemRows[0]?.id);
    expect(chemicalSystemId).toBeGreaterThan(0);

    await login(page);
    await page.goto("/protected/daily-operations?type=chemical-addition");
    await expect(page.getByRole("heading", { name: "Daily Operations" })).toBeVisible();

    const form = page.locator("form");
    const chemicalChoices = form.getByRole("group", { name: "Quick pick" }).getByRole("radio");
    await expect(chemicalChoices).toHaveCount(4);
    for (const choice of ["C-Balance", "DI-Trace", "Mg", "Other"]) {
      await expect(form.getByRole("radio", { name: choice, exact: true })).toBeVisible();
    }
    await expect(
      form.getByRole("link", { name: /star treatment/i }),
    ).toHaveCount(0);

    await expect(form.getByLabel("Chemical/product name")).toHaveCount(0);
    await form.getByRole("radio", { name: "Other", exact: true }).click();
    await expect(form.getByLabel("Chemical/product name")).toBeVisible();
    await form.getByLabel("Chemical/product name").fill("   ");
    await form.getByRole("button", { name: "Save system addition" }).click();
    await expect(form.getByText("Enter a chemical name")).toBeVisible();
    await expect(page).toHaveURL(/\/protected\/daily-operations\?type=chemical-addition$/);

    await form.getByLabel("System").selectOption(String(chemicalSystemId));
    await page.waitForLoadState("networkidle");
    await form.getByRole("radio", { name: "DI-Trace", exact: true }).click();
    await expect(form.getByLabel("Chemical/product name")).toHaveCount(0);
    await expect(form.getByLabel("Unit")).toHaveValue("mL");
    await page.getByLabel("Amount").fill("50");
    await page.getByLabel("Reason").fill(`${RUN_TAG} chemical addition`);
    await page.getByRole("button", { name: "Save system addition" }).click();
    await expectSavedInPlace(page, "chemical-addition", "Chemical addition saved.");
    await expect(page.getByLabel("Reason")).toHaveValue("");

    const rows = dbQuery(`
      select system_id, catalog_id, chemical_name, amount, unit, reason, added_at
      from core.chemical_additions
      where reason = '${RUN_TAG} chemical addition'
    `);
    expect(rows).toHaveLength(1);
    const addition = rows[0];
    expect(Number(addition.system_id)).toBe(chemicalSystemId);
    expect(Number(addition.catalog_id)).toBe(diTraceCatalogId);
    expect(addition.chemical_name).toBe("DI-Trace");
    expect(Number(addition.amount)).toBe(50);
    expect(addition.unit).toBe("mL");
    expect(addition.reason).toBe(`${RUN_TAG} chemical addition`);
    expect(localDateOf(String(addition.added_at))).toBe(todayDateString());
  });

  test("health observation saves only after every animal is reviewed, in one request", async ({
    page,
  }) => {
    const tag = `${RUN_TAG} health obs reviewed`;
    await login(page);
    await gotoHydrated(
      page,
      `/protected/daily-operations?type=health-observation&system=${starSystemId}`,
    );
    const periodGroup = page.getByRole("group", { name: "Observation period" });
    const am = periodGroup.getByRole("button", { name: "AM", exact: true });
    const pm = periodGroup.getByRole("button", { name: "PM", exact: true });
    await expect(am).toHaveAttribute("aria-pressed", "true");
    await expect(pm).toHaveAttribute("aria-pressed", "false");
    const row = healthRow(page, starAnimalId);
    const severity = row.getByRole("radiogroup", { name: /severity/i });
    await expect(severity.getByRole("radio")).toHaveCount(5);
    for (const score of [1, 2, 3, 4, 5]) {
      await expect(severity.getByRole("radio", { name: String(score), exact: true })).not.toBeChecked();
    }
    const save = page.getByRole("button", { name: /^Save \d+ observations?$/ });
    await expect(save).toBeDisabled();

    // Mark remaining healthy skips a row with issues but no severity.
    await row.getByLabel("Lesion").check();
    await row.getByLabel("Notes").fill(tag);
    await reviewRemainingHealthRows(page, tag);
    await expect(row.getByText("Unreviewed")).toBeVisible();
    await expect(page.getByText("Review 1 more animal to save.")).toBeVisible();
    await expect(save).toBeDisabled();
    expect(dbQuery(
      `select id from core.health_observations where notes like ${sqlLiteral(`${tag}%`)}`,
    )).toHaveLength(0);

    await severity.getByRole("radio", { name: "3", exact: true }).locator("..").click();
    await expect(save).toBeEnabled();
    await pm.click();
    const rosterSize = await page.locator('input[id^="health-observation-"][id$="-notes"]').count();
    const posts: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().includes("/rest/v1/health_observations")) {
        posts.push(request.url());
      }
    });
    await save.click();
    await expectSavedInPlace(page, "health-observation", `Saved ${rosterSize} health observation${rosterSize === 1 ? "" : "s"}.`);
    expect(posts).toHaveLength(1);
    await expect(am).toHaveAttribute("aria-pressed", "true");
    await expect(pm).toHaveAttribute("aria-pressed", "false");

    const rows = dbQuery(`
      select animal_id, severity, observed_at, observation_period, to_json(issues) as issues
      from core.health_observations
      where notes like ${sqlLiteral(`${tag}%`)}
    `);
    expect(rows).toHaveLength(rosterSize);
    expect(new Set(rows.map((saved) => String(saved.observed_at))).size).toBe(1);
    expect(new Set(rows.map((saved) => saved.observation_period))).toEqual(new Set(["PM"]));
    const target = rows.find((saved) => Number(saved.animal_id) === starAnimalId);
    expect(Number(target?.severity)).toBe(3);
    expect(target?.issues).toEqual(["lesion"]);
    for (const other of rows.filter((saved) => Number(saved.animal_id) !== starAnimalId)) {
      expect(Number(other.severity)).toBe(1);
      expect(other.issues).toEqual([]);
    }
  });

  test("health observation requires an arm-curling percentage", async ({ page }) => {
    const tag = `${RUN_TAG} arm curl percentage required`;
    await login(page);
    await gotoHydrated(
      page,
      `/protected/daily-operations?type=health-observation&system=${starSystemId}`,
    );
    const row = healthRow(page, starAnimalId);
    const armCurling = row.getByLabel("Arm curling", { exact: true });
    const percentage = row.getByLabel(/Arms curling/);
    await row.getByRole("radiogroup", { name: /severity/i })
      .getByRole("radio", { name: "2", exact: true }).locator("..").click();
    await armCurling.check();
    await row.getByLabel("Notes").fill(tag);
    await reviewRemainingHealthRows(page, tag);
    await expect(percentage).toHaveValue("");
    await expect(percentage.locator("option")).toHaveText(["Select…", "10%", "25%", "50%", "75%", "100%"]);
    await percentage.selectOption("75");
    await armCurling.uncheck();
    await expect(percentage).toHaveCount(0);
    await armCurling.check();
    await expect(percentage).toHaveValue("");
    await page.getByRole("button", { name: /^Save \d+ observations?$/ }).click();
    await expect(row.getByText("Select the percentage of arms curling")).toBeVisible();
    expect(dbQuery(
      `select id from core.health_observations where notes like ${sqlLiteral(`${tag}%`)}`,
    )).toHaveLength(0);
  });

  test("health observation saves without photo upload and remains visible in ISeaU", async ({
    page,
  }) => {
    await login(page);
    await gotoHydrated(page, "/protected/daily-operations?type=health-observation");
    await expect(
      page.getByText("Photo uploads are temporarily unavailable."),
    ).toBeVisible();
    await expect(page.locator('input[type="file"]')).toHaveCount(0);
    await page.getByLabel("System", { exact: true }).selectOption(String(starSystemId));
    const row = healthRow(page, starAnimalId);
    const severity = row.getByRole("radiogroup", { name: /severity/i });
    await severity.getByRole("radio", { name: "1", exact: true }).locator("..").click();
    await severity.getByRole("radio", { name: "3", exact: true }).locator("..").click();
    await expect(severity.getByRole("radio", { name: "1", exact: true })).not.toBeChecked();
    await expect(severity.getByRole("radio", { name: "3", exact: true })).toBeChecked();
    await row.getByLabel("Lesion").check();
    await row.getByLabel("Arm curling", { exact: true }).check();
    await row.getByLabel(/Arms curling/).selectOption("50");
    await row.getByLabel("Notes").fill(`${RUN_TAG} health obs without photo`);
    await reviewRemainingHealthRows(page, `${RUN_TAG} health obs without photo`);
    await page.getByRole("button", { name: /^Save \d+ observations?$/ }).click();
    await expectSavedInPlace(page, "health-observation", /^Saved \d+ health observations?\.$/);
    await expect(row.getByLabel("Notes")).toHaveValue("");
    await expect(row.getByText("Unreviewed")).toBeVisible();
    await expect(page.getByLabel("System", { exact: true })).toHaveValue(String(starSystemId));

    const observations = dbQuery(`
      select id, animal_id, severity, has_photo, observed_at, observation_period, arm_curling_percent, to_json(issues) as issues
      from core.health_observations
      where notes = '${RUN_TAG} health obs without photo'
    `);
    expect(observations).toHaveLength(1);
    const observation = observations[0];
    expect(Number(observation.animal_id)).toBe(starAnimalId);
    expect(Number(observation.severity)).toBe(3);
    expect(observation.observation_period).toBe("AM");
    expect(observation.has_photo).toBe(false);
    expect(observation.issues).toEqual(["lesion", "arm_curling"]);
    expect(Number(observation.arm_curling_percent)).toBe(50);
    expect(localDateOf(String(observation.observed_at))).toBe(todayDateString());

    const attachments = dbQuery(`
      select storage_path, parent_table, parent_id
      from core.attachments
      where parent_table = 'health_observations'
        and parent_id = ${Number(observation.id)}
    `);
    await page.setViewportSize({ width: 1280, height: 900 });
    await gotoHydrated(page, "/protected/iseau");
    const patientCard = page.locator(`a[href="/protected/iseau?star=${starAnimalId}"]`);
    await expect(patientCard).toBeVisible();
    await patientCard.click();
    await expect(page.getByRole("heading", { name: starName, exact: true })).toBeVisible();
    const timeline = page.getByRole("table", { name: "Star and system timeline" });
    const inspector = page.getByRole("complementary", { name: "Selected day" });
    await timeline.getByRole("button", { name: /Arm curling: 50%$/ }).last().click();
    await expect(inspector.getByText(`${RUN_TAG} health obs without photo`, { exact: true })).toBeVisible();
    await expect(inspector.getByText("50%", { exact: true })).toBeVisible();
    expect(attachments).toHaveLength(0);
  });

  test("health observation saves Balding and an optional Spines found count", async ({ page }) => {
    await login(page);
    await gotoHydrated(
      page,
      `/protected/daily-operations?type=health-observation&system=${starSystemId}`,
    );
    const row = healthRow(page, starAnimalId);
    const severity = row.getByRole("radiogroup", { name: /severity/i });
    const spinesFound = row.getByLabel("Spines found");

    await severity.getByRole("radio", { name: "2", exact: true }).locator("..").click();
    await expect(spinesFound).toHaveCount(0);
    await row.getByLabel("Spine drop").check();
    await expect(spinesFound).toBeVisible();
    await expect(spinesFound).toHaveAttribute("placeholder", "Unknown");
    await spinesFound.fill("5");
    await row.getByLabel("Spine drop").uncheck();
    await expect(spinesFound).toHaveCount(0);
    await row.getByLabel("Spine drop").check();
    await expect(spinesFound).toHaveValue("");
    await spinesFound.fill("3");
    await row.getByLabel("Balding").check();
    await row.getByLabel("Notes").fill(`${RUN_TAG} health obs spines counted`);
    await reviewRemainingHealthRows(page, `${RUN_TAG} health obs spines counted`);
    await page.getByRole("button", { name: /^Save \d+ observations?$/ }).click();
    await expectSavedInPlace(page, "health-observation", /^Saved \d+ health observations?\.$/);
    await expect(spinesFound).toHaveCount(0);

    await severity.getByRole("radio", { name: "2", exact: true }).locator("..").click();
    await row.getByLabel("Spine drop").check();
    await row.getByLabel("Notes").fill(`${RUN_TAG} health obs spines blank`);
    await reviewRemainingHealthRows(page, `${RUN_TAG} health obs spines blank`);
    await page.getByRole("button", { name: /^Save \d+ observations?$/ }).click();
    await expectSavedInPlace(page, "health-observation", /^Saved \d+ health observations?\.$/);

    const rows = dbQuery(`
      select notes, spine_count, to_json(issues) as issues
      from core.health_observations
      where notes in (${sqlLiteral(`${RUN_TAG} health obs spines counted`)},
        ${sqlLiteral(`${RUN_TAG} health obs spines blank`)})
    `);
    expect(rows).toHaveLength(2);
    const counted = rows.find((row) => row.notes === `${RUN_TAG} health obs spines counted`);
    expect(counted?.issues).toHaveLength(2);
    expect(counted?.issues).toEqual(expect.arrayContaining(["balding", "spine_drop"]));
    expect(Number(counted?.spine_count)).toBe(3);
    const blank = rows.find((row) => row.notes === `${RUN_TAG} health obs spines blank`);
    expect(blank?.issues).toEqual(["spine_drop"]);
    expect(blank?.spine_count).toBeNull();

    await page.setViewportSize({ width: 1280, height: 900 });
    await gotoHydrated(page, `/protected/iseau?star=${starAnimalId}`);
    const timeline = page.getByRole("table", { name: "Star and system timeline" });
    const inspector = page.getByRole("complementary", { name: "Selected day" });
    await timeline.getByRole("button", { name: /Spines found: 3$/ }).last().click();
    await expect(inspector.getByText(`${RUN_TAG} health obs spines counted`, { exact: true })).toBeVisible();
    await expect(inspector.getByText("3", { exact: true })).toBeVisible();
  });

  test("one maintenance submission creates one row with the selected task_type", async ({
    page,
  }) => {
    await login(page);
    await page.goto("/protected/daily-operations?type=maintenance-log");
    await expect(page.getByLabel("Date")).toHaveValue(todayDateString());
    await page
      .getByLabel("System", { exact: true })
      .selectOption(String(grahamSystemId));
    await page.getByLabel("Sump flush").check();
    await page.getByLabel("Notes").fill(`${RUN_TAG} maintenance default date`);
    await page.getByRole("button", { name: "Save maintenance log" }).click();
    await expectSavedInPlace(page, "maintenance-log", "Maintenance saved.");
    await expect(page.getByLabel("Notes")).toHaveValue("");

    const rows = dbQuery(`
      select system_id, task_type, performed_at
      from core.maintenance_logs
      where notes = '${RUN_TAG} maintenance default date'
    `);
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].system_id)).toBe(grahamSystemId);
    expect(rows[0].task_type).toBe("sump_flush");
    expect(localDateOf(String(rows[0].performed_at))).toBe(todayDateString());
  });

  test("maintenance log with a backdated date stores the picked date, not today, in performed_at", async ({
    page,
  }) => {
    const pickedDate = daysAgoDateString(3);
    await login(page);
    await page.goto("/protected/daily-operations?type=maintenance-log");
    await page.getByLabel("Date").fill(pickedDate);
    await page
      .getByLabel("System", { exact: true })
      .selectOption(String(grahamSystemId));
    await page.getByLabel("Other").check();
    await page.getByLabel("Notes").fill(`${RUN_TAG} maintenance backdated`);
    await page.getByRole("button", { name: "Save maintenance log" }).click();
    await expectSavedInPlace(page, "maintenance-log", "Maintenance saved.");

    const rows = dbQuery(`
      select system_id, task_type, performed_at
      from core.maintenance_logs
      where notes = '${RUN_TAG} maintenance backdated'
    `);
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].system_id)).toBe(grahamSystemId);
    expect(rows[0].task_type).toBe("other");
    expect(localDateOf(String(rows[0].performed_at))).toBe(pickedDate);
    expect(localDateOf(String(rows[0].performed_at))).not.toBe(todayDateString());
  });

  // On hold: no test files Graham's PM check any more, so Graham stays open.
  test.fixme("Today dashboard reflects everything logged for Graham", async ({
    page,
  }) => {
    await login(page);
    await page.goto("/protected/home");
    await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
    await expect(page.getByText("All clear: Graham", { exact: true })).toBeVisible();
  });

  // Covers the date+time box added to all six daily-logging forms: default value
  // (today / now) and that a deliberately-picked time (not "now" at submit) lands
  // correctly combined into the row's event timestamp.
  test("AM check date/time box defaults correctly and a picked time is saved to daily_checks.checked_at", async ({
    page,
  }) => {
    await login(page);
    await gotoHydrated(page, "/protected/daily-operations?type=daily-check&check=AM");
    await expectDefaultDateAndTime(page);
    await page.getByLabel("Time").fill(PICKED_TIME);
    await fillDailyCheckRound(page, { notes: `${RUN_TAG} AM check picked time` });
    await page.getByRole("button", { name: /^Save \d+ checks?$/ }).click();
    await expectSavedInPlace(page, "daily-check", "Daily check saved.");
    await expectDefaultDateAndTime(page);

    const checkRows = dbQuery(
      `select checked_at from core.daily_checks
       where notes = ${sqlLiteral(`${RUN_TAG} AM check picked time`)}
         and system_id = ${grahamSystemId}`,
    );
    expect(checkRows).toHaveLength(1);
    expect(localDateOf(String(checkRows[0].checked_at))).toBe(todayDateString());
    expect(localTimeOf(String(checkRows[0].checked_at))).toBe(PICKED_TIME);
  });

  test("feeding log date/time box defaults correctly and a picked time is saved to feeding_logs.fed_at", async ({
    page,
  }) => {
    await login(page);
    await page.goto("/protected/daily-operations?type=feeding");
    await expectDefaultDateAndTime(page);
    await page.getByLabel("Time").fill(PICKED_TIME);
    await selectBatchScope(page, { systemId: starSystemId, tankId: starTankId, animalId: starAnimalId });
    await page.getByRole("radio", { name: "Krill", exact: true }).check();
    await page.getByLabel("Amount per animal (optional)", { exact: true }).fill("2");
    await page.getByLabel("Notes", { exact: true }).fill(`${RUN_TAG} feeding picked time`);
    await page.getByRole("button", { name: "Save 1 feeding", exact: true }).click();
    await expect(page.getByText("1 feeding logged.", { exact: true })).toBeVisible();

    const feedingRows = dbQuery(
      `select fed_at from core.feeding_logs where notes = ${sqlLiteral(`${RUN_TAG} feeding picked time`)}`,
    );
    expect(feedingRows).toHaveLength(1);
    expect(localDateOf(String(feedingRows[0].fed_at))).toBe(todayDateString());
    expect(localTimeOf(String(feedingRows[0].fed_at))).toBe(PICKED_TIME);
  });

  test("water quality date/time box defaults correctly and a picked time is saved to water_quality_readings.tested_at", async ({
    page,
  }) => {
    await login(page);
    await page.goto(
      `/protected/daily-operations?type=water-quality&system=${grahamSystemId}`,
    );
    await expectDefaultDateAndTime(page);
    await page.getByLabel("Time").fill(PICKED_TIME);
    await page.getByRole("button", { name: "Apex probe" }).click();
    await page.getByLabel("pH (unitless)", { exact: true }).fill("8.1");
    await page.getByLabel("Salinity").fill("32");
    await page.getByLabel("Notes").fill(`${RUN_TAG} water quality picked time`);
    await page.getByRole("button", { name: "Save reading" }).click();
    await expectSavedInPlace(page, "water-quality", "Water quality saved.");
    await expectDefaultDateAndTime(page);

    const readingRows = dbQuery(
      `select tested_at from core.water_quality_readings where notes = ${sqlLiteral(`${RUN_TAG} water quality picked time`)}`,
    );
    expect(readingRows).toHaveLength(1);
    expect(localDateOf(String(readingRows[0].tested_at))).toBe(todayDateString());
    expect(localTimeOf(String(readingRows[0].tested_at))).toBe(PICKED_TIME);
  });

  test("chemical addition date/time box defaults correctly and a picked time is saved to chemical_additions.added_at", async ({
    page,
  }) => {
    const systemRows = dbQuery(`select id from core.systems where name = 'Graham'`);
    const chemicalSystemId = Number(systemRows[0]?.id);
    expect(chemicalSystemId).toBeGreaterThan(0);

    await login(page);
    await page.goto("/protected/daily-operations?type=chemical-addition");
    await expectDefaultDateAndTime(page);
    await page.getByLabel("Time").fill(PICKED_TIME);
    await page.getByLabel("System", { exact: true }).selectOption(String(chemicalSystemId));
    await page.getByRole("radio", { name: "C-Balance", exact: true }).click();
    await page.getByLabel("Amount").fill("50");
    await page.getByLabel("Unit", { exact: true }).selectOption("mL");
    await page.getByLabel("Reason").fill(`${RUN_TAG} chemical addition picked time`);
    await page.getByRole("button", { name: "Save system addition" }).click();
    await expectSavedInPlace(page, "chemical-addition", "Chemical addition saved.");
    await expectDefaultDateAndTime(page);

    const rows = dbQuery(`
      select added_at
      from core.chemical_additions
      where reason = '${RUN_TAG} chemical addition picked time'
    `);
    expect(rows).toHaveLength(1);
    expect(localDateOf(String(rows[0].added_at))).toBe(todayDateString());
    expect(localTimeOf(String(rows[0].added_at))).toBe(PICKED_TIME);
  });

  test("health observation date/time box defaults correctly and a picked time is saved to health_observations.observed_at", async ({
    page,
  }) => {
    await login(page);
    await gotoHydrated(
      page,
      `/protected/daily-operations?type=health-observation&system=${starSystemId}`,
    );
    await expectDefaultDateAndTime(page);
    await page.getByLabel("Time").fill(PICKED_TIME);
    const row = healthRow(page, starAnimalId);
    await row.getByRole("radiogroup", { name: /severity/i }).getByRole("radio", { name: "2", exact: true }).locator("..").click();
    await row.getByLabel("Notes").fill(`${RUN_TAG} health obs picked time`);
    await reviewRemainingHealthRows(page, `${RUN_TAG} health obs picked time`);
    await page.getByRole("button", { name: /^Save \d+ observations?$/ }).click();
    await expectSavedInPlace(page, "health-observation", /^Saved \d+ health observations?\.$/);
    await expectDefaultDateAndTime(page);

    const rows = dbQuery(`
      select animal_id, severity, observed_at, to_json(issues) as issues
      from core.health_observations
      where notes = '${RUN_TAG} health obs picked time'
    `);
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].animal_id)).toBe(starAnimalId);
    expect(Number(rows[0].severity)).toBe(2);
    expect(rows[0].issues).toEqual([]);
    expect(localDateOf(String(rows[0].observed_at))).toBe(todayDateString());
    expect(localTimeOf(String(rows[0].observed_at))).toBe(PICKED_TIME);
  });

  test("maintenance log date/time box defaults correctly and a picked time is saved to maintenance_logs.performed_at", async ({
    page,
  }) => {
    await login(page);
    await page.goto("/protected/daily-operations?type=maintenance-log");
    await expectDefaultDateAndTime(page);
    await page.getByLabel("Time").fill(PICKED_TIME);
    await page.getByLabel("System", { exact: true }).selectOption(String(grahamSystemId));
    await page.getByLabel("Filter change").check();
    await page.getByLabel("Notes").fill(`${RUN_TAG} maintenance picked time`);
    await page.getByRole("button", { name: "Save maintenance log" }).click();
    await expectSavedInPlace(page, "maintenance-log", "Maintenance saved.");
    await expectDefaultDateAndTime(page);

    const rows = dbQuery(`
      select task_type, performed_at
      from core.maintenance_logs
      where notes = '${RUN_TAG} maintenance picked time'
    `);
    expect(rows).toHaveLength(1);
    expect(rows[0].task_type).toBe("filter_change");
    expect(localDateOf(String(rows[0].performed_at))).toBe(todayDateString());
    expect(localTimeOf(String(rows[0].performed_at))).toBe(PICKED_TIME);
  });
});

test.describe("food catalog quick picks", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(!ADMIN_PASSWORD || !TECH_PASSWORD, "Admin and technician test accounts required");

  const techFoodName = `${RUN_TAG} tech food`;
  const renamedName = `${RUN_TAG} renamed tech food`;
  const disposableName = `${RUN_TAG} disposable food`;
  const notesPrefix = `${RUN_TAG} catalog`;
  const feedingNotes = `${notesPrefix} feeding`;
  let catalogId: number;
  let starAnimalId: number;
  let starTankId: number;
  let starSystemId: number;
  let krillCatalogId: number;
  let brineShrimpCatalogId: number;

  const feedingCatalogCard = (page: Page) =>
    page.getByText("Feeding", { exact: true }).locator("../..");

  test.beforeAll(() => {
    const animal = findGrahamStar();
    starAnimalId = animal.id;
    starTankId = animal.tankId;
    starSystemId = animal.systemId;
    const foods = dbQuery(`select id, name from core.food_catalog
      where name in ('Krill', 'Brine shrimp') and is_active`);
    krillCatalogId = Number(foods.find((row) => row.name === "Krill")?.id);
    brineShrimpCatalogId = Number(foods.find((row) => row.name === "Brine shrimp")?.id);
    expect(starAnimalId).toBeGreaterThan(0);
    expect(krillCatalogId).toBeGreaterThan(0);
    expect(brineShrimpCatalogId).toBeGreaterThan(0);
  });

  test.afterAll(() => {
    return Promise.all([
      cleanupStep("delete food-catalog feeding rows", () => dbQuery(
        `delete from core.feeding_logs where notes like ${sqlLiteral(`${notesPrefix}%`)}`,
      )),
      cleanupStep("delete food-catalog entries", () => dbQuery(
        `delete from core.food_catalog where name like ${sqlLiteral(`${RUN_TAG}%`)}`,
      )),
    ]);
  });

  test("feeding form lists active catalog foods and shows the selected default unit", async ({
    page,
  }) => {
    const active = dbQuery(`select name, default_unit from core.food_catalog where is_active`)
      .map((row) => ({ name: String(row.name), unit: String(row.default_unit) }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    expect(active.length).toBeGreaterThan(0);
    expect(dbQuery(`select name, default_unit from core.food_catalog
      where name = 'Microalgae'`)).toEqual([{ name: "Microalgae", default_unit: "mL" }]);
    expect(dbQuery(`select count(*)::int as n from core.food_catalog
      where name <> 'Microalgae' and name not like 'e2e-%' and default_unit <> 'pieces'`))
      .toEqual([{ n: 0 }]);

    await login(page);
    await page.goto("/protected/daily-operations?type=feeding");
    const radios = page.getByRole("group", { name: "Food quick pick", exact: true }).getByRole("radio");
    await expect(radios).toHaveCount(active.length);
    const labels = await radios.evaluateAll((items) =>
      items.map((item) => item.parentElement?.textContent?.trim() ?? ""),
    );
    expect(labels).toEqual(active.map((item) => item.name));
    await expect(radios.first()).toBeChecked();
    await expect(page.getByLabel("Food name")).toHaveCount(0);
    await expect(page.getByLabel("Unit", { exact: true })).toHaveCount(0);
    const amountControl = page.getByLabel("Amount per animal (optional)").locator("..");
    await expect(amountControl.getByText(active[0].unit, { exact: true })).toBeVisible();
    await page.getByRole("radio", { name: "Microalgae", exact: true }).check();
    await expect(amountControl.getByText("mL", { exact: true })).toBeVisible();
  });

  test("selected food name and default unit come from the catalog", async ({ page }) => {
    await login(page);
    await page.goto("/protected/daily-operations?type=feeding");
    await selectBatchScope(page, { systemId: starSystemId, tankId: starTankId, animalId: starAnimalId });
    await page.getByRole("radio", { name: "Brine shrimp", exact: true }).check();
    await page.getByLabel("Amount per animal (optional)", { exact: true }).fill("3");
    await page.getByLabel("Notes", { exact: true }).fill(`${notesPrefix} catalog selected`);
    await page.getByRole("button", { name: "Save 1 feeding", exact: true }).click();
    await expect(page.getByText("1 feeding logged.", { exact: true })).toBeVisible();

    expect(dbQuery(`select feeding.animal_id, feeding.food_catalog_id,
        catalog.name as food_name, catalog.default_unit as catalog_default_unit,
        feeding.amount_value::float8 as amount_value
      from core.feeding_logs as feeding
      join core.food_catalog as catalog on catalog.id = feeding.food_catalog_id
      where feeding.notes = ${sqlLiteral(`${notesPrefix} catalog selected`)}`)).toEqual([
      {
        animal_id: starAnimalId,
        food_catalog_id: brineShrimpCatalogId,
        food_name: "Brine shrimp",
        catalog_default_unit: "pieces",
        amount_value: 3,
      },
    ]);
  });

  test("amount is optional and the database rejects nonpositive amounts", async ({ page }) => {
    await login(page);
    await page.goto("/protected/daily-operations?type=feeding");
    await selectBatchScope(page, { systemId: starSystemId, tankId: starTankId, animalId: starAnimalId });
    await page.getByRole("radio", { name: "Krill", exact: true }).check();
    await expect(page.getByLabel("Amount per animal (optional)", { exact: true })).toHaveValue("");
    const amountControl = page.getByLabel("Amount per animal (optional)").locator("..");
    await expect(amountControl.getByText("pieces", { exact: true })).toBeVisible();
    await page.getByLabel("Notes", { exact: true }).fill(`${notesPrefix} no amount`);
    await page.getByRole("button", { name: "Save 1 feeding", exact: true }).click();
    await expect(page.getByText("1 feeding logged.", { exact: true })).toBeVisible();

    expect(dbQuery(`select feeding.food_catalog_id, catalog.name as food_name,
        catalog.default_unit as catalog_default_unit, feeding.amount_value
      from core.feeding_logs as feeding
      join core.food_catalog as catalog on catalog.id = feeding.food_catalog_id
      where feeding.notes = ${sqlLiteral(`${notesPrefix} no amount`)}`)).toEqual([
      {
        food_catalog_id: krillCatalogId,
        food_name: "Krill",
        catalog_default_unit: "pieces",
        amount_value: null,
      },
    ]);

    const technician = await signInRoleClient(TECH_EMAIL, TECH_PASSWORD);
    const { error: zeroAmount } = await technician.from("feeding_logs").insert({
      tank_id: starTankId,
      animal_id: starAnimalId,
      food_catalog_id: krillCatalogId,
      amount_value: 0,
      notes: `${notesPrefix} db zero`,
    });
    expect(zeroAmount?.code).toBe("23514");
  });

  test("Technician adds and retires a food; retired food leaves the form but keeps history", async ({
    page,
  }) => {
    await loginAs(page, TECH_EMAIL, TECH_PASSWORD);
    await page.goto("/protected/settings/quick-picks");
    const feedingCatalog = feedingCatalogCard(page);
    await expect(feedingCatalog.getByLabel("Default unit", { exact: true })).toHaveValue("pieces");
    await feedingCatalog.getByLabel("Name").fill(techFoodName);
    await feedingCatalog.getByLabel("Default unit", { exact: true }).selectOption("mL");
    await feedingCatalog.getByRole("button", { name: "Add food" }).click();
    await expect(feedingCatalog.getByText(`${techFoodName} added.`)).toBeVisible();
    const created = dbQuery(`select id, name, default_unit, is_active
      from core.food_catalog where name = ${sqlLiteral(techFoodName)}`);
    expect(created).toHaveLength(1);
    catalogId = Number(created[0].id);
    expect(created[0]).toMatchObject({ name: techFoodName, default_unit: "mL", is_active: true });

    const foodRow = feedingCatalog.getByText(techFoodName, { exact: true }).locator("../..");
    await foodRow.getByRole("button", { name: "Edit" }).click();
    const foodEditor = feedingCatalog.locator("form[aria-busy]");
    await foodEditor.getByLabel("Name").fill(renamedName);
    await foodEditor.getByLabel("Default unit", { exact: true }).selectOption("L");
    await foodEditor.getByRole("button", { name: "Save", exact: true }).click();
    await expect(feedingCatalog.getByText(`${renamedName} saved.`)).toBeVisible();
    expect(dbQuery(`select name, default_unit from core.food_catalog where id = ${catalogId}`))
      .toEqual([{ name: renamedName, default_unit: "L" }]);

    await page.goto("/protected/daily-operations?type=feeding");
    await selectBatchScope(page, { systemId: starSystemId, tankId: starTankId, animalId: starAnimalId });
    await page.waitForLoadState("networkidle");
    await page.getByRole("radio", { name: renamedName, exact: true }).check();
    await expect(page.getByLabel("Food name")).toHaveCount(0);
    await expect(page.getByLabel("Unit", { exact: true })).toHaveCount(0);
    const amountControl = page.getByLabel("Amount per animal (optional)").locator("..");
    await expect(amountControl.getByText("L", { exact: true })).toBeVisible();
    await page.getByLabel("Amount per animal (optional)", { exact: true }).fill("1.5");
    await page.getByLabel("Notes", { exact: true }).fill(feedingNotes);
    await page.getByRole("button", { name: "Save 1 feeding", exact: true }).click();
    await expect(page.getByText("1 feeding logged.", { exact: true })).toBeVisible();
    expect(dbQuery(`select feeding.food_catalog_id, catalog.name as food_name,
        catalog.default_unit as catalog_default_unit,
        feeding.amount_value::float8 as amount_value
      from core.feeding_logs as feeding
      join core.food_catalog as catalog on catalog.id = feeding.food_catalog_id
      where feeding.notes = ${sqlLiteral(feedingNotes)}`)).toEqual([
      { food_catalog_id: catalogId, food_name: renamedName, catalog_default_unit: "L", amount_value: 1.5 },
    ]);

    await page.goto("/protected/settings/quick-picks");
    const referencedRow = feedingCatalogCard(page)
      .getByText(renamedName, { exact: true })
      .locator("../..");
    page.once("dialog", (dialog) => dialog.accept());
    await referencedRow.getByRole("button", { name: "Delete" }).click();
    await expect(
      feedingCatalogCard(page).getByText(
        `${renamedName} is used by saved feeding logs, so it cannot be deleted. Retire it instead.`,
      ),
    ).toBeVisible();
    expect(dbQuery(`select id from core.food_catalog where id = ${catalogId}`)).toHaveLength(1);

    await referencedRow.getByRole("button", { name: "Retire" }).click();
    await expect(feedingCatalogCard(page).getByText(`${renamedName} retired.`)).toBeVisible();
    await expect(referencedRow.getByText("Retired", { exact: true })).toBeVisible();
    expect(dbQuery(`select is_active from core.food_catalog where id = ${catalogId}`))
      .toEqual([{ is_active: false }]);

    await page.goto("/protected/daily-operations?type=feeding");
    await expect(page.getByRole("radio", { name: "Other", exact: true })).toHaveCount(0);
    await expect(page.getByRole("radio", { name: renamedName, exact: true })).toHaveCount(0);
    expect(dbQuery(`select feeding.food_catalog_id, catalog.name as food_name,
        catalog.default_unit as catalog_default_unit
      from core.feeding_logs as feeding
      join core.food_catalog as catalog on catalog.id = feeding.food_catalog_id
      where feeding.notes = ${sqlLiteral(feedingNotes)}`)).toEqual([
      { food_catalog_id: catalogId, food_name: renamedName, catalog_default_unit: "L" },
    ]);

    const technician = await signInRoleClient(TECH_EMAIL, TECH_PASSWORD);
    const { error: retiredPick } = await technician.from("feeding_logs").insert({
      tank_id: starTankId,
      animal_id: starAnimalId,
      food_catalog_id: catalogId,
      notes: `${notesPrefix} retired pick`,
    });
    expect(retiredPick?.code).toBe("23514");
    expect(retiredPick?.message).toBe("Select an active food quick pick.");
    const { error: missingCatalog } = await technician.from("feeding_logs").insert({
      tank_id: starTankId,
      animal_id: starAnimalId,
      notes: `${notesPrefix} missing catalog`,
    });
    expect(missingCatalog?.code).toBe("23514");
    expect(dbQuery(`select id from core.feeding_logs
      where notes = ${sqlLiteral(`${notesPrefix} missing catalog`)}`)).toHaveLength(0);

    await page.goto("/protected/settings/quick-picks");
    await feedingCatalogCard(page)
      .getByText(renamedName, { exact: true })
      .locator("../..")
      .getByRole("button", { name: "Reactivate" })
      .click();
    await expect(feedingCatalogCard(page).getByText(`${renamedName} reactivated.`)).toBeVisible();
    expect(dbQuery(`select is_active from core.food_catalog where id = ${catalogId}`))
      .toEqual([{ is_active: true }]);
  });

  test("Technician can delete an unused custom food", async ({ page }) => {
    await loginAs(page, TECH_EMAIL, TECH_PASSWORD);
    await page.goto("/protected/settings/quick-picks");
    const feedingCatalog = feedingCatalogCard(page);
    await feedingCatalog.getByLabel("Name").fill(disposableName);
    await feedingCatalog.getByRole("button", { name: "Add food" }).click();
    await expect(feedingCatalog.getByText(`${disposableName} added.`)).toBeVisible();
    expect(dbQuery(`select default_unit from core.food_catalog
      where name = ${sqlLiteral(disposableName)}`)).toEqual([{ default_unit: "pieces" }]);
    page.once("dialog", (dialog) => dialog.accept());
    await feedingCatalog.getByText(disposableName, { exact: true }).locator("../..")
      .getByRole("button", { name: "Delete" }).click();
    await expect(feedingCatalog.getByText(`${disposableName} deleted.`)).toBeVisible();
    expect(dbQuery(`select id from core.food_catalog
      where name = ${sqlLiteral(disposableName)}`)).toHaveLength(0);
  });

  test("active roles can read food; Volunteer and Viewer cannot modify it", async () => {
    const krill = dbQuery(`select id, name from core.food_catalog
      where name = 'Krill' and is_active`);
    expect(krill).toHaveLength(1);
    for (const [email, password] of [
      [VOLUNTEER_EMAIL, VOLUNTEER_PASSWORD],
      [VIEWER_EMAIL, VIEWER_PASSWORD],
    ]) {
      const client = await signInRoleClient(email, password);
      const { data, error } = await client.from("food_catalog").select("id, name")
        .eq("name", "Krill").eq("is_active", true);
      expect(error).toBeNull();
      expect(data).toEqual(krill);
      const { error: insertError } = await client.from("food_catalog")
        .insert({ name: `${RUN_TAG} unauthorized food` });
      expect(insertError).not.toBeNull();
      const { error: updateError } = await client.from("food_catalog")
        .update({ name: `${RUN_TAG} unauthorized rename` }).eq("id", krill[0].id);
      expect(updateError).not.toBeNull();
      const { error: deleteError } = await client.from("food_catalog")
        .delete().eq("id", krill[0].id);
      expect(deleteError).not.toBeNull();
    }
    expect(dbQuery(`select id, name from core.food_catalog
      where name = 'Krill' and is_active`)).toEqual(krill);
    expect(dbQuery(`select id from core.food_catalog
      where name = ${sqlLiteral(`${RUN_TAG} unauthorized food`)}`)).toHaveLength(0);
  });
});

test.describe("P1 database-owned systems and Chemical addition quick picks", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(!TECH_PASSWORD, "E2E_TEST_TECH_PASSWORD not set");
  test.skip(!ADMIN_PASSWORD, "E2E_TEST_ADMIN_PASSWORD not set");

  const tag = `${RUN_TAG} P1 chemical`;
  let systems: { id: number; name: string; hasActiveAnimals: boolean }[] = [];
  let grahamSystemId: number;
  let cBalanceCatalogId: number;
  let referencedAdditionId: number;

  test.beforeAll(() => {
    systems = dbQuery(`select s.id, s.name, exists (
      select 1 from core.animals a join core.tanks t on t.id = a.tank_id
      where t.system_id = s.id and a.status = 'active'
    ) as has_active_animals
    from core.systems s order by s.daily_operations_order nulls last, s.name, s.id`).map(
      (row) => ({ id: Number(row.id), name: String(row.name), hasActiveAnimals: row.has_active_animals === true }),
    );
    grahamSystemId = systems.find((system) => system.name === "Graham")?.id ?? 0;
    cBalanceCatalogId = Number(
      dbQuery(`select id from core.chemical_addition_catalog where name = 'C-Balance'`)[0]
        ?.id,
    );
    expect(systems.length).toBeGreaterThan(0);
    expect(grahamSystemId).toBeGreaterThan(0);
    expect(cBalanceCatalogId).toBeGreaterThan(0);
  });

  test.afterAll(() => {
    return Promise.all([
      cleanupStep("delete tagged chemical additions", () => dbQuery(
        `delete from core.chemical_additions where reason like ${sqlLiteral(`${tag}%`)}`,
      )),
      cleanupStep("restore C-Balance catalog entry", () => {
        if (cBalanceCatalogId > 0) {
          dbQuery(`update core.chemical_addition_catalog
            set name = 'C-Balance', default_unit = 'mL'
            where id = ${cBalanceCatalogId}`);
        }
      }),
    ]);
  });

  test("Daily Operations uses the configured system order and preserves picker eligibility", async ({
    page,
  }) => {
    expect(systems.slice(0, 9).map(({ name }) => name)).toEqual([
      "Header", "Nursery", "Indoor Quarantine", "Wholey", "Graham", "Larval",
      "Yum Yum", "Snack Shack", "Outdoor Quarantine",
    ]);
    expect(systems.slice(9).map(({ name }) => name)).toContain("Micro-Algae");

    await login(page);
    for (const type of [
      "water-quality",
      "chemical-addition",
      "maintenance-log",
      "health-observation",
    ]) {
      await page.goto(`/protected/daily-operations?type=${type}`);
      const options = await page
        .getByLabel("System", { exact: true })
        .locator("option:not([value=''])")
        .evaluateAll((items) =>
          items.map((item) => ({
            id: Number((item as HTMLOptionElement).value),
            name: item.textContent?.trim() ?? "",
          })),
        );
      expect(options).toEqual(systems
        .filter((system) => type !== "health-observation" || system.hasActiveAnimals)
        .map(({ id, name }) => ({ id, name })));
    }

    // Daily check has no selector: it lists one row per system in the same order.
    await page.goto("/protected/daily-operations?type=daily-check");
    const rowNames = await page
      .getByLabel(/ notes$/)
      .evaluateAll((inputs) => inputs.map((input) => input.getAttribute("aria-label")));
    expect(rowNames).toEqual(systems.map(({ name }) => `${name} notes`));
  });

  test("daily forms reject a nonexistent Pacific spring-forward time before writing", async ({
    page,
  }) => {
    const notes = `${tag} spring gap`;
    await login(page);
    await gotoHydrated(page, "/protected/daily-operations?type=daily-check&check=AM");
    await expectDefaultDateAndTime(page);
    await page.getByLabel("Date").fill("2026-03-08");
    await page.getByLabel("Time").fill("02:30");
    await fillDailyCheckRound(page, { notes });
    await page.getByRole("button", { name: /^Save \d+ checks?$/ }).click();

    await expect(page.getByText(/does not exist in Pacific time/)).toBeVisible();
    expect(
      dbQuery(`select id from core.daily_checks where notes = ${sqlLiteral(notes)}`),
    ).toHaveLength(0);
  });

  test("exact Chemical seeds provide defaults and persist catalog plus snapshots", async ({
    page,
  }) => {
    const catalog = dbQuery(`select id, name, default_unit
      from core.chemical_addition_catalog
      order by id`);
    expect(catalog.map(({ name, default_unit }) => ({ name, default_unit }))).toEqual([
      { name: "C-Balance", default_unit: "mL" },
      { name: "Mg", default_unit: "mL" },
      { name: "DI-Trace", default_unit: "mL" },
    ]);

    await login(page);
    await page.goto(
      `/protected/daily-operations?type=chemical-addition&system=${grahamSystemId}`,
    );
    await expect(page.getByRole("radio", { name: "C-Balance", exact: true })).toBeChecked();
    await expect(page.getByLabel("Chemical/product name")).toHaveCount(0);
    await expect(page.getByLabel("Unit", { exact: true })).toHaveValue("mL");
    await page.getByLabel("Amount").fill("2.5");
    await page.getByLabel("Unit", { exact: true }).selectOption({ label: "Other" });
    await page.getByLabel("Other unit").fill("drops");
    await page.getByLabel("Reason").fill(`${tag} referenced`);
    await page.getByRole("button", { name: "Save system addition" }).click();
    await expectSavedInPlace(page, "chemical-addition", "Chemical addition saved.");

    const row = dbQuery(`select id, catalog_id, chemical_name, amount, unit
      from core.chemical_additions
      where reason = ${sqlLiteral(`${tag} referenced`)}`)[0];
    referencedAdditionId = Number(row?.id);
    expect(referencedAdditionId).toBeGreaterThan(0);
    expect(Number(row.catalog_id)).toBe(cBalanceCatalogId);
    expect(row.chemical_name).toBe("C-Balance");
    expect(Number(row.amount)).toBe(2.5);
    expect(row.unit).toBe("drops");
  });

  test("free-text Chemical addition persists a null catalog reference", async ({ page }) => {
    await login(page);
    await page.goto(
      `/protected/daily-operations?type=chemical-addition&system=${grahamSystemId}`,
    );
    await page.getByRole("radio", { name: "Other", exact: true }).click();
    await expect(page.getByLabel("Chemical/product name")).toBeVisible();
    await page.getByLabel("Chemical/product name").fill("  Custom   Buffer  ");
    await page.getByLabel("Amount").fill("3");
    await page.getByLabel("Unit", { exact: true }).selectOption({ label: "Other" });
    await page.getByLabel("Other unit").fill(" g ");
    await page.getByLabel("Reason").fill(`${tag} free text`);
    await page.getByRole("button", { name: "Save system addition" }).click();
    await expectSavedInPlace(page, "chemical-addition", "Chemical addition saved.");

    const row = dbQuery(`select catalog_id, chemical_name, unit
      from core.chemical_additions
      where reason = ${sqlLiteral(`${tag} free text`)}`)[0];
    expect(row.catalog_id).toBeNull();
    expect(row.chemical_name).toBe("Custom Buffer");
    expect(row.unit).toBe("g");
  });

  test("renaming a referenced Chemical quick pick preserves history and deletion is blocked", async () => {
    const adminClient = await signInRoleClient(ADMIN_EMAIL, ADMIN_PASSWORD);
    const renamed = `${RUN_TAG} C-Balance renamed`;

    try {
      const { data: updated, error: updateError } = await adminClient
        .from("chemical_addition_catalog")
        .update({ name: renamed, default_unit: "L" })
        .eq("id", cBalanceCatalogId)
        .select("id, name, default_unit")
        .single();
      expect(updateError).toBeNull();
      expect(updated).toMatchObject({
        id: cBalanceCatalogId,
        name: renamed,
        default_unit: "L",
      });

      const historical = dbQuery(`select catalog_id, chemical_name, unit
        from core.chemical_additions where id = ${referencedAdditionId}`)[0];
      expect(Number(historical.catalog_id)).toBe(cBalanceCatalogId);
      expect(historical.chemical_name).toBe("C-Balance");
      expect(historical.unit).toBe("drops");

      const { data: deleted, error: deleteError } = await adminClient
        .from("chemical_addition_catalog")
        .delete()
        .eq("id", cBalanceCatalogId)
        .select("id")
        .maybeSingle();
      expect(deleteError).not.toBeNull();
      expect(deleted).toBeNull();
      expect(
        dbQuery(`select id from core.chemical_addition_catalog where id = ${cBalanceCatalogId}`),
      ).toHaveLength(1);
    } finally {
      dbQuery(`update core.chemical_addition_catalog
        set name = 'C-Balance', default_unit = 'mL'
        where id = ${cBalanceCatalogId}`);
    }
  });
});

test.describe("P1 water-quality targets", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(!TECH_PASSWORD, "E2E_TEST_TECH_PASSWORD not set");

  const tag = `${RUN_TAG} P1 water target`;
  let grahamSystemId: number;
  let fallbackSystemId: number;
  let labPhTargetId: number;
  let systemPhTargetId: number;
  let labSalinityTargetId: number;
  const readingIds: number[] = [];
  // Targets that already existed (e.g. on hosted Dev): the tests edit them and afterAll restores them.
  let preexistingTargets: Record<string, unknown>[] = [];

  test.beforeAll(() => {
    const systems = dbQuery(`select id, name from core.systems order by name, id`);
    grahamSystemId = Number(systems.find((system) => system.name === "Graham")?.id);
    fallbackSystemId = Number(
      systems.find((system) => Number(system.id) !== grahamSystemId)?.id,
    );
    expect(grahamSystemId).toBeGreaterThan(0);
    expect(fallbackSystemId).toBeGreaterThan(0);
    preexistingTargets = dbQuery(`select id, min_value, max_value
      from core.water_quality_target_ranges
      where (system_id is null and parameter_key in ('ph', 'salinity'))
        or (system_id = ${grahamSystemId} and parameter_key = 'ph')`);
  });

  test.afterAll(async () => {
    await cleanupStep("delete tagged target-test readings", () => dbQuery(
      `delete from core.water_quality_readings
        where notes like ${sqlLiteral(`${tag}%`)}
          or id in (${readingIds.length > 0 ? readingIds.join(", ") : "0"})`,
    ));
    const preexistingIds = new Set(preexistingTargets.map((target) => Number(target.id)));
    const targetIds = [labPhTargetId, systemPhTargetId, labSalinityTargetId].filter(
      (id) => Number.isInteger(id) && id > 0 && !preexistingIds.has(id),
    );
    for (const id of targetIds) {
      await cleanupStep(`delete target range ${id}`, () => dbQuery(
        `delete from core.water_quality_target_ranges where id = ${id}`,
      ));
    }
    for (const target of preexistingTargets) {
      await cleanupStep(`restore target range ${target.id}`, () => dbQuery(
        `update core.water_quality_target_ranges
          set min_value = ${target.min_value ?? "null"}, max_value = ${target.max_value ?? "null"}
          where id = ${Number(target.id)}`,
      ));
    }
  });

  test("Technician creates lab-wide, system override, and one-sided targets in the UI", async ({
    page,
  }) => {
    await login(page);
    await page.goto("/protected/settings/water-quality-targets");
    await expect(page.getByRole("heading", { name: "Target ranges" })).toBeVisible();

    const labPh = page.getByRole("form", { name: "pH target for Lab-wide" });
    await labPh.getByLabel("Minimum (unitless)").fill("7.8");
    await labPh.getByLabel("Maximum (unitless)").fill("8.4");
    await labPh.getByRole("button", { name: /^(Add|Save)$/ }).click();
    await expect(page.getByRole("status")).toContainText("pH target saved for Lab-wide.");
    labPhTargetId = Number(
      dbQuery(`select id from core.water_quality_target_ranges
        where system_id is null and parameter_key = 'ph'`)[0]?.id,
    );

    await page.getByLabel("Range scope").selectOption(String(grahamSystemId));
    const systemPh = page.getByRole("form", { name: "pH target for Graham" });
    await expect(systemPh).toContainText(/Lab-wide fallback|Using this system override/);
    await systemPh.getByLabel("Minimum (unitless)").fill("8");
    await systemPh.getByLabel("Maximum (unitless)").fill("8.2");
    await systemPh.getByRole("button", { name: /^(Add|Save)$/ }).click();
    await expect(page.getByRole("status")).toContainText("pH target saved for Graham.");
    systemPhTargetId = Number(
      dbQuery(`select id from core.water_quality_target_ranges
        where system_id = ${grahamSystemId} and parameter_key = 'ph'`)[0]?.id,
    );

    await page.getByLabel("Range scope").selectOption("lab");
    const labSalinity = page.getByRole("form", {
      name: "Salinity target for Lab-wide",
    });
    await labSalinity.getByLabel("Minimum (ppt)").fill("30");
    await labSalinity.getByLabel("Maximum (ppt)").fill("");
    await labSalinity.getByRole("button", { name: /^(Add|Save)$/ }).click();
    await expect(page.getByRole("status")).toContainText(
      "Salinity target saved for Lab-wide.",
    );
    labSalinityTargetId = Number(
      dbQuery(`select id from core.water_quality_target_ranges
        where system_id is null and parameter_key = 'salinity'`)[0]?.id,
    );

    expect([labPhTargetId, systemPhTargetId, labSalinityTargetId]).toEqual(
      expect.arrayContaining([expect.any(Number), expect.any(Number), expect.any(Number)]),
    );
  });

  test("system override warns in the UI and both UI and DB require notes", async ({
    page,
  }) => {
    await login(page);
    await page.goto(
      `/protected/daily-operations?type=water-quality&system=${grahamSystemId}`,
    );
    await page.getByLabel("pH (unitless)", { exact: true }).fill("8.3");
    await expect(page.getByRole("status")).toContainText("Outside target");
    await page.getByRole("button", { name: "Save reading" }).click();
    await expect(
      page.getByText("Add notes for readings outside their target range"),
    ).toBeVisible();
    expect(
      dbQuery(`select id from core.water_quality_readings
        where system_id = ${grahamSystemId} and ph = 8.3
          and notes = ${sqlLiteral(`${tag} override`)}`),
    ).toHaveLength(0);

    const technicianClient = await signInRoleClient(
      TECH_EMAIL,
      TECH_PASSWORD,
    );
    const { error: serverError } = await technicianClient
      .from("water_quality_readings")
      .insert({ system_id: grahamSystemId, ph_source: "manual", ph: 8.3 });
    expect(serverError?.message).toContain("Notes are required when ph");

    await page.getByLabel("Notes").fill(`${tag} override`);
    await page.getByRole("button", { name: "Save reading" }).click();
    await expectSavedInPlace(page, "water-quality", "Water quality saved.");
    const row = dbQuery(`select id, system_id, ph, notes
      from core.water_quality_readings
      where notes = ${sqlLiteral(`${tag} override`)}`)[0];
    expect(Number(row.system_id)).toBe(grahamSystemId);
    expect(Number(row.ph)).toBe(8.3);
    readingIds.push(Number(row.id));
  });

  test("fallback, inclusive and one-sided bounds work while an untargeted value needs no notes", async () => {
    const technicianClient = await signInRoleClient(TECH_EMAIL, TECH_PASSWORD);
    const acceptedPayloads = [
      { system_id: fallbackSystemId, ph_source: "manual", ph: 8.3 },
      { system_id: grahamSystemId, ph_source: "manual", ph: 8 },
      { system_id: grahamSystemId, ph_source: "manual", salinity: 30 },
      { system_id: grahamSystemId, ph_source: "manual", phosphate: 999 },
    ];

    for (const payload of acceptedPayloads) {
      const { data, error } = await technicianClient
        .from("water_quality_readings")
        .insert(payload)
        .select("id")
        .single();
      expect(error).toBeNull();
      readingIds.push(Number(data?.id));
    }

    const { data: rejected, error: oneSidedError } = await technicianClient
      .from("water_quality_readings")
      .insert({ system_id: grahamSystemId, ph_source: "manual", salinity: 29 })
      .select("id")
      .maybeSingle();
    expect(oneSidedError?.message).toContain("Notes are required when salinity");
    expect(rejected).toBeNull();
  });

  test("editing a target leaves the historical reading unchanged", async ({ page }) => {
    const before = dbQuery(`select ph, notes, tested_at
      from core.water_quality_readings
      where id = ${readingIds[0]}`)[0];

    await loginAs(page, TECH_EMAIL, TECH_PASSWORD);
    await page.goto("/protected/settings/water-quality-targets");
    await page.getByLabel("Range scope").selectOption(String(grahamSystemId));
    const systemPh = page.getByRole("form", { name: "pH target for Graham" });
    await systemPh.getByLabel("Minimum (unitless)").fill("8.1");
    await systemPh.getByLabel("Maximum (unitless)").fill("8.4");
    await systemPh.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("status")).toContainText("pH target saved for Graham.");

    const target = dbQuery(`select min_value, max_value
      from core.water_quality_target_ranges where id = ${systemPhTargetId}`)[0];
    expect(Number(target.min_value)).toBe(8.1);
    expect(Number(target.max_value)).toBe(8.4);
    expect(
      dbQuery(`select ph, notes, tested_at
        from core.water_quality_readings where id = ${readingIds[0]}`)[0],
    ).toEqual(before);
  });
});
