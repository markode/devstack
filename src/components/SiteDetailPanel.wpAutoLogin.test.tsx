import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SiteDetails, StackStatus } from "../types";
import { SiteDetailPanel } from "./SiteDetailPanel";

const openInBrowser = vi.fn(async (_url: string) => undefined);

vi.mock("../open", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../open")>();
  return {
    ...actual,
    openInBrowser: (url: string) => openInBrowser(url),
  };
});

vi.mock("../client", () => ({
  getBackupsDir: vi.fn(async () => "/tmp/backups"),
  listWpAdminUsers: vi.fn(async () => [
    {
      id: 1,
      userLogin: "admin",
      displayName: "Admin",
      userEmail: "admin@blog.test",
    },
  ]),
  mintWpAutoLoginUrl: vi.fn(
    async () =>
      "https://blog.test:8443/?devstack_auto_login=unit-token&redirect_to=https%3A%2F%2Fblog.test%3A8443%2Fwp-admin%2F",
  ),
  setSiteWpAutoLogin: vi.fn(async (_id: string, enabled: boolean) => ({
    id: "blog",
    name: "blog",
    path: "~/devstack_sites/blog",
    domain: "blog.test",
    https: true,
    framework: "wordpress",
    wpAutoLogin: enabled,
    wpAutoLoginUser: "admin",
  })),
  mintPhpmyadminSignonUrl: vi.fn(async () => "https://phpmyadmin.test/t"),
  getSitePhpIni: vi.fn(async () => ({
    siteId: "blog",
    iniPath: "",
    mergedIniPath: "",
    overrides: {},
    global: {},
    merged: {},
    sliders: {
      memoryLimitMb: 256,
      maxExecutionTime: 30,
      uploadMaxMb: 64,
      postMaxMb: 64,
    },
    knownKeys: [],
    reloaded: false,
    notes: [],
  })),
  listSiteBackups: vi.fn(async () => []),
}));

afterEach(() => {
  cleanup();
  openInBrowser.mockClear();
});

const stack: StackStatus = {
  nginx: true,
  apache: true,
  dns: true,
  database: true,
  databaseEngine: "mariadb",
  httpPort: 8080,
  httpsPort: 8443,
  apacheHttpPort: 8088,
  apacheHttpsPort: 8443,
  mysqlPort: 3306,
  mariadbPort: 3307,
  postgresqlPort: 5432,
  mongodbPort: 27017,
  phpFpmPort: 9000,
  coexistenceMode: true,
  phpVersions: ["8.4"],
};

const details: SiteDetails = {
  site: {
    id: "blog",
    name: "blog",
    path: "~/devstack_sites/blog",
    domain: "blog.test",
    https: true,
    phpVersion: "8.4",
    webServer: "apache",
    framework: "wordpress",
    status: "running",
    wpAutoLogin: true,
    wpAutoLoginUser: "admin",
  },
  framework: "wordpress",
  frameworkIcon: "WP",
  absolutePath: "/Users/dev/devstack_sites/blog",
  url: "http://blog.test:8088",
  httpsUrl: "https://blog.test:8443",
  hasWpConfig: true,
  databaseName: "blog",
};

describe("SiteDetailPanel WP auto-login", () => {
  it("WP Admin mints a one-time auto-login URL", async () => {
    const client = await import("../client");
    render(
      <SiteDetailPanel
        details={details}
        stack={stack}
        phpInstalled={[]}
        nodeInstalled={[]}
        busy={false}
        lastBackup={null}
        hostsOk
        tab="overview"
        onTab={() => undefined}
        stackRunning
        starting={false}
        stackBusy={false}
        onToggleStack={() => undefined}
        onPatch={() => undefined}
        onMarkTemplate={() => undefined}
        onDuplicate={() => undefined}
        onBackup={() => undefined}
        onRestore={() => undefined}
        onOpenInBrowser={() => undefined}
        onFixHosts={() => undefined}
        onToast={() => undefined}
        onXdebug={() => undefined}
        onTerminal={() => undefined}
        onRefresh={() => undefined}
        onMobilePreview={() => undefined}
        onDeleted={() => undefined}
      />,
    );

    fireEvent.click(screen.getByTestId("site-wp-admin"));
    await waitFor(() => expect(client.mintWpAutoLoginUrl).toHaveBeenCalledWith("blog"));
    await waitFor(() =>
      expect(openInBrowser).toHaveBeenCalledWith(
        expect.stringContaining("devstack_auto_login=unit-token"),
      ),
    );
  });

  it("Tools tab exposes auto-login toggle", async () => {
    render(
      <SiteDetailPanel
        details={details}
        stack={stack}
        phpInstalled={[]}
        nodeInstalled={[]}
        busy={false}
        lastBackup={null}
        hostsOk
        tab="tools"
        onTab={() => undefined}
        stackRunning
        starting={false}
        stackBusy={false}
        onToggleStack={() => undefined}
        onPatch={() => undefined}
        onMarkTemplate={() => undefined}
        onDuplicate={() => undefined}
        onBackup={() => undefined}
        onRestore={() => undefined}
        onOpenInBrowser={() => undefined}
        onFixHosts={() => undefined}
        onToast={() => undefined}
        onXdebug={() => undefined}
        onTerminal={() => undefined}
        onRefresh={() => undefined}
        onMobilePreview={() => undefined}
        onDeleted={() => undefined}
      />,
    );

    expect(await screen.findByTestId("site-wp-auto-login-toggle")).toBeTruthy();
    expect(
      screen.getByTestId("site-wp-auto-login-toggle").getAttribute("aria-checked"),
    ).toBe("true");
  });
});
