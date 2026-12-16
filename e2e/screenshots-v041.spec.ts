import { expect, test } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = (name: string) =>
  path.join(here, "..", "docs", "screenshots-v0.4.1", `${name}.png`);

test.describe("v0.4.1 screenshot captures", () => {
  test("Sites overview", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.goto("/e2e/fixtures/shell-sites.html");
    await expect(page.getByTestId("sites-workspace")).toBeVisible();
    await page.screenshot({ path: out("app-sites-overview"), fullPage: true });
  });

  test("Services hub chips wrap horizontally", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.goto("/e2e/fixtures/shell-services.html");
    await expect(page.getByTestId("services-hub")).toBeVisible();
    const chips = page.locator(".svc-hub-chips").first();
    const box = await chips.boundingBox();
    // Chips must use the wide middle column (not a ~30px collapsed grid cell).
    expect(box?.width ?? 0).toBeGreaterThan(420);
    await page.screenshot({ path: out("app-services-hub"), fullPage: true });
  });

  test("Add site form labels above fields", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.goto("/e2e/fixtures/shell-add-site.html");
    await expect(page.getByTestId("add-site-modal")).toBeVisible();
    await expect(page.getByTestId("add-site-name")).toBeVisible();
    await expect(page.getByTestId("add-site-domain-preview")).toBeVisible();
    await expect(page.getByTestId("add-site-path")).toBeVisible();
    // At minimum window size the wizard still scrolls and keeps Create Site reachable.
    await page.setViewportSize({ width: 1024, height: 680 });
    await expect(page.getByRole("button", { name: "Create Site" })).toBeVisible();
    await page.screenshot({ path: out("app-add-site-wizard-min"), fullPage: true });
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.screenshot({ path: out("app-add-site-wizard"), fullPage: true });
  });
});
