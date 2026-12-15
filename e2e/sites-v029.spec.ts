import { expect, test } from "@playwright/test";

test.describe("Sites v0.4 layout", () => {
  test("nav rail lists sites, services, mailpit and settings", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 720 });
    await page.goto("/e2e/fixtures/shell-sites.html");
    for (const id of ["sites", "services", "mail", "settings"]) {
      await expect(page.locator(`[data-nav="${id}"]`)).toBeVisible();
    }
    await expect(page.locator(".nav-rail-item")).toHaveCount(4);
  });

  test("stopped banner is large, running banner is compact", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 720 });
    await page.goto("/e2e/fixtures/shell-sites.html");
    const stopped = await page.getByTestId("stack-banner").boundingBox();
    const running = await page
      .getByTestId("stack-banner-running")
      .boundingBox();
    expect(stopped!.height).toBeGreaterThan(running!.height + 20);
    expect(running!.height).toBeLessThan(40);
    await expect(page.locator(".hero-card")).toHaveCount(0);
  });

  test("detail shows domain and overview tabs", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 720 });
    await page.goto("/e2e/fixtures/shell-sites.html");
    await expect(page.getByTestId("site-tile-url")).toHaveText("blog.test:8443");
    await expect(page.locator(".sd-tab")).toHaveCount(4);
    await expect(page.getByRole("button", { name: "Open Site" })).toBeVisible();
  });
});
