import { expect, test } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = (name: string) =>
  path.join(here, "..", "docs", "screenshots-v0.4.0", `${name}.png`);

test.describe("v0.4 screenshot captures", () => {
  test("Sites overview", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/e2e/fixtures/shell-sites.html");
    await expect(page.getByTestId("sites-workspace")).toBeVisible();
    await page.screenshot({ path: out("app-sites-overview"), fullPage: true });
  });

  test("Services hub", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/e2e/fixtures/shell-services.html");
    await expect(page.getByTestId("services-hub")).toBeVisible();
    await page.screenshot({ path: out("app-services-hub"), fullPage: true });
  });

  test("Add site wizard", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/e2e/fixtures/shell-add-site.html");
    await expect(page.getByTestId("add-site-modal")).toBeVisible();
    await page.screenshot({ path: out("app-add-site-wizard"), fullPage: true });
  });

  test("Site tabs Database Tools Logs", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/e2e/fixtures/shell-sites.html");
    for (const label of ["Database", "Tools", "Logs"]) {
      await page.getByRole("button", { name: label, exact: true }).click();
      await page.screenshot({
        path: out(`app-site-tab-${label.toLowerCase()}`),
        fullPage: true,
      });
    }
  });
});
