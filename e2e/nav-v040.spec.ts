import { expect, test } from "@playwright/test";

test.describe("DevStack v0.4 navigation", () => {
  test("rail exposes Sites, Services, Mailpit, Settings only", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 720 });
    await page.goto("/e2e/fixtures/shell-sites.html");
    for (const id of ["sites", "services", "mail", "settings"]) {
      await expect(page.locator(`[data-nav="${id}"]`)).toBeVisible();
    }
    await expect(page.locator("[data-nav]")).toHaveCount(4);
    await expect(page.getByTestId("sites-workspace")).toBeVisible();
    await expect(page.locator(".sd-tab")).toHaveCount(4);
  });

  test("sites list and detail panes are side by side", async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 720 });
    await page.goto("/e2e/fixtures/shell-sites.html");
    const side = page.locator(".sites-side");
    const main = page.locator(".sites-main");
    await expect(side).toBeVisible();
    await expect(main).toBeVisible();
    const sideBox = await side.boundingBox();
    const mainBox = await main.boundingBox();
    expect(sideBox!.x).toBeLessThan(mainBox!.x);
  });
});
