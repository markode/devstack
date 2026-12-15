import { expect, test } from "@playwright/test";

test.describe("WP Admin auto-login", () => {
  test("creates a WP site, clicks WP Admin, lands logged in", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 720 });
    await page.goto("/e2e/fixtures/wp-auto-login.html");

    await page.getByTestId("create-wp").click();
    await expect(page.getByTestId("site-row")).toBeVisible();
    await expect(page.getByTestId("site-wp-auto-login-toggle")).toHaveAttribute(
      "aria-checked",
      "true",
    );

    await page.getByTestId("site-wp-admin").click();
    await expect(page).toHaveURL(/\/wp-admin\/?$/);
    await expect(page.getByTestId("wp-admin-dashboard")).toBeVisible();
    await expect(page.getByTestId("wp-admin-user")).toHaveText(
      "Logged in as admin",
    );
  });
});
