/**
 * Sidebar navigation and Appearance settings. UI-only (Tier 1 per
 * docs/testing-strategy.md); theme choice is stored locally, not in Supabase.
 */
import { test, expect } from "@playwright/test";
import { gotoHydrated, login, TECH_PASSWORD, trackServerRenders } from "./helpers";

test.describe("sidebar navigation and appearance", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(!TECH_PASSWORD, "E2E_TEST_TECH_PASSWORD not set");

  test("Logo navigates Home and sidebar has no separate Home or theme action", async ({
    page,
  }) => {
    await login(page);
    await gotoHydrated(page, "/protected/daily-operations");

    const homeLogo = page.getByRole("link", { name: "Home" });
    const expectLogoLoaded = async () => {
      const image = homeLogo.locator("img");
      await expect(image).toBeVisible();
      await expect
        .poll(() =>
          image.evaluate((element) =>
            element instanceof HTMLImageElement ? element.naturalWidth : 0,
          ),
        )
        .toBeGreaterThan(0);
    };
    await expect(homeLogo).toBeVisible();
    await expect(homeLogo).toHaveAttribute("href", "/protected/home");
    await expectLogoLoaded();
    await expect(
      page.getByRole("button", { name: /switch to \w+ mode/i }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Home" }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Home" })).toBeVisible();
    await expectLogoLoaded();
    await expect(
      page.getByRole("button", { name: /switch to \w+ mode/i }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Expand sidebar" }).click();

    const urlsVisited: string[] = [];
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) urlsVisited.push(frame.url());
    });
    await homeLogo.click();
    await expect(page).toHaveURL(/\/protected\/home$/);
    expect(
      urlsVisited.filter(
        (url) => /\/protected\/?$/.test(new URL(url).pathname) && !url.includes("/protected/home"),
      ),
    ).toEqual([]);
  });

  // Each server render counts against the Workers CPU limit; loading or hovering the
  // sidebar must not prefetch, and re-clicking the current page must not re-render it.
  test("sidebar links render on the server only when a new page is opened", async ({ page }) => {
    await login(page);
    const renders = trackServerRenders(page);
    await gotoHydrated(page, "/protected/daily-operations");
    const nav = page.getByRole("navigation", { name: "Main" });
    const links = nav.getByRole("link");
    for (let index = 0; index < (await links.count()); index += 1) {
      await links.nth(index).hover();
      await links.nth(index).focus();
    }
    await page.waitForTimeout(1000);
    expect(renders).toEqual(["GET /protected/daily-operations"]);
    renders.length = 0;

    await nav.getByRole("link", { name: "Daily Operations" }).click();
    await page.waitForTimeout(500);
    expect(renders).toEqual([]);

    await nav.getByRole("link", { name: "History" }).click();
    await expect(page).toHaveURL(/\/protected\/history$/);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(renders.filter((render) => render.includes("/protected/history"))).toHaveLength(1);
    expect(renders.filter((render) => !render.includes("/protected/history"))).toEqual([]);
  });

  test("phone layout uses a top bar and modal navigation", async ({ page }) => {
    await login(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoHydrated(page, "/protected/daily-operations");
    await expect(page.getByRole("combobox", { name: "Operation" })).toBeVisible();
    await page.getByRole("combobox", { name: "Operation" }).selectOption("water-quality");
    await expect(page).toHaveURL(/type=water-quality/);

    const aside = page.locator("aside");
    const asideBox = await aside.boundingBox();
    const mainBox = await page.locator("main").boundingBox();
    expect(asideBox?.width).toBe(390);
    expect(asideBox?.height).toBe(56);
    expect(mainBox?.y).toBe(56);
    await expect(
      aside.getByRole("navigation", { name: "Main" }),
    ).toBeHidden();

    const menuToggle = page.getByRole("button", { name: "Expand sidebar" });
    await menuToggle.click();
    const menu = page.locator("dialog[open]");
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("button", { name: "Collapse sidebar" })).toHaveAttribute("aria-expanded", "true");
    await expect(menu.getByRole("navigation", { name: "Main" })).toBeVisible();
    await expect(
      menu.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Home" }),
    ).toHaveCount(0);

    await page.keyboard.press("Escape");
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(menuToggle).toBeFocused();
    await menuToggle.click();
    await menu.getByRole("link", { name: "History" }).click();
    await expect(page).toHaveURL(/\/protected\/history$/);
    await expect(page.locator("dialog[open]")).toHaveCount(0);
  });

  for (const viewport of [
    { name: "phone", size: { width: 390, height: 844 } },
    { name: "desktop", size: { width: 1440, height: 600 } },
  ]) {
    test(`${viewport.name} daily checks cannot scroll past the form`, async ({ page }) => {
      await page.setViewportSize(viewport.size);
      await login(page);
      await gotoHydrated(page, "/protected/daily-operations?type=daily-check");

      const notes = page.getByLabel(/ notes$/).last();
      const waterRunning = page.getByRole("checkbox", { name: / water running$/ }).last();
      await notes.fill("Unsaved draft");
      await notes.blur();
      await waterRunning.check();
      await waterRunning.blur();

      const main = page.locator("main");
      await main.evaluate((element) => { element.scrollTop = element.scrollHeight; });
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      const bounds = await main.evaluate((element) => {
        const content = element.firstElementChild;
        if (!content) throw new Error("Daily Operations content is missing");
        return {
          documentHeight: document.documentElement.scrollHeight,
          viewportHeight: document.documentElement.clientHeight,
          documentScrollTop: document.documentElement.scrollTop,
          mainScrollTop: element.scrollTop,
          mainMaxScroll: element.scrollHeight - element.clientHeight,
          bottomGap: element.getBoundingClientRect().bottom - content.getBoundingClientRect().bottom,
          bottomPadding: parseFloat(getComputedStyle(element).paddingBottom),
        };
      });

      expect(bounds.mainMaxScroll).toBeGreaterThan(0);
      expect(Math.abs(bounds.mainScrollTop - bounds.mainMaxScroll)).toBeLessThanOrEqual(1);
      expect(bounds.documentHeight).toBeLessThanOrEqual(bounds.viewportHeight + 1);
      expect(bounds.documentScrollTop).toBe(0);
      expect(Math.abs(bounds.bottomGap - bounds.bottomPadding)).toBeLessThanOrEqual(1);
      await expect(page.getByRole("button", { name: /^Save \d+ checks?$/ })).toBeInViewport({ ratio: 1 });
      await expect(notes).toHaveValue("Unsaved draft");
      await expect(waterRunning).toBeChecked();
    });
  }

  test("Appearance setting applies immediately and persists after reload", async ({ page }) => {
    await login(page);
    await gotoHydrated(page, "/protected/settings");

    const light = page.getByRole("radio", { name: "Light" });
    const dark = page.getByRole("radio", { name: "Dark" });
    const system = page.getByRole("radio", { name: "System" });
    await expect(light).toBeVisible();
    await expect(dark).toBeVisible();
    await expect(system).toBeVisible();
    await expect(
      page.getByText("System follows your device setting. Your choice is saved on this device."),
    ).toBeVisible();

    await page.getByText("Light", { exact: true }).click();
    await expect(light).toBeChecked();
    expect(await page.evaluate(() => localStorage.getItem("theme"))).toBe("light");
    expect(
      await page.evaluate(() => document.documentElement.classList.contains("dark")),
    ).toBe(false);

    await light.focus();
    await page.keyboard.press("ArrowRight");
    await expect(dark).toBeChecked();
    expect(await page.evaluate(() => localStorage.getItem("theme"))).toBe("dark");
    expect(
      await page.evaluate(() => document.documentElement.classList.contains("dark")),
    ).toBe(true);

    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("radio", { name: "Dark" })).toBeChecked();
    expect(
      await page.evaluate(() => document.documentElement.classList.contains("dark")),
    ).toBe(true);

    await page.getByText("System", { exact: true }).click();
    await expect(page.getByRole("radio", { name: "System" })).toBeChecked();
    expect(await page.evaluate(() => localStorage.getItem("theme"))).toBe("system");
  });
});
