import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SiteDetails, StackStatus } from "../types";

const stack: StackStatus = {
  nginx: true,
  apache: false,
  dns: true,
  database: true,
  databaseEngine: "mariadb",
  httpPort: 8080,
  httpsPort: 8443,
  apacheHttpPort: 8088,
  apacheHttpsPort: 8444,
  mysqlPort: 3306,
  mariadbPort: 3307,
  postgresqlPort: 5432,
  mongodbPort: 27017,
  phpFpmPort: 9000,
  coexistenceMode: true,
  phpVersions: ["8.3"],
};

const site: SiteDetails = {
  site: {
    id: "shop",
    name: "shop",
    path: "~/devstack_sites/shop",
    domain: "shop.test",
    https: true,
    phpVersion: "8.3",
    webServer: "apache",
    framework: "woocommerce",
    status: "running",
    wpAutoLogin: true,
    wpAutoLoginUser: "admin",
  },
  framework: "woocommerce",
  frameworkIcon: "WC",
  absolutePath: "/Users/dev/devstack_sites/shop",
  url: "http://shop.test:8080",
  httpsUrl: "https://shop.test:8443",
  hasWpConfig: true,
  databaseName: "shop",
  phpmyadminUrl: "http://127.0.0.1:8080/phpmyadmin",
  reachability: {
    state: "running",
    tcpOk: true,
    httpOk: true,
    probedUrl: "https://shop.test:8443",
    probedPort: 8443,
  },
};

vi.mock("../client", () => ({
  listSiteDetails: vi.fn(async () => [site]),
  probeAllSiteReachability: vi.fn(async () => [site]),
  listInstalled: vi.fn(async () => [{ packageId: "php", version: "8.3", path: "/php", installedAt: "" }]),
  getStackStatus: vi.fn(async () => stack),
  getTemplates: vi.fn(async () => []),
  getHostsStatus: vi.fn(async () => ({ ok: true, missing: [] })),
  onJobProgress: vi.fn(async () => () => undefined),
  getDefaultSitesRoot: vi.fn(async () => "/Users/dev/devstack_sites"),
  getBackupsDir: vi.fn(async () => "/Users/dev/backups"),
  startDevStack: vi.fn(async () => stack),
  stopDevStack: vi.fn(async () => ({ ...stack, nginx: false, database: false })),
  listSiteLogSources: vi.fn(async () => []),
  readSiteLog: vi.fn(async () => ({ source: "php", path: "", entries: [], cursor: 0, size: 0, reset: true })),
  getSitePhpIni: vi.fn(async () => ({
    siteId: "shop",
    iniPath: "",
    mergedIniPath: "",
    overrides: {},
    global: {},
    merged: {},
    sliders: { memoryLimitMb: 256, maxExecutionTime: 30, uploadMaxMb: 64, postMaxMb: 64 },
    knownKeys: [],
    reloaded: false,
    notes: [],
  })),
  listSiteBackups: vi.fn(async () => []),
  listWpAdminUsers: vi.fn(async () => [
    {
      id: 1,
      userLogin: "admin",
      displayName: "Admin",
      userEmail: "admin@shop.test",
    },
  ]),
  mintWpAutoLoginUrl: vi.fn(async () => "https://shop.test:8443/?devstack_auto_login=t"),
  setSiteWpAutoLogin: vi.fn(async () => site.site),
  listSiteStarterKinds: vi.fn(async () => [
    { kind: "wordpress", label: "WordPress", docroot: "", commands: [], starter: true },
    { kind: "woocommerce", label: "WordPress + WooCommerce", docroot: "", commands: [], starter: true },
    { kind: "laravel", label: "Laravel", docroot: "", commands: [], starter: true },
    { kind: "react", label: "React / Vite", docroot: "", commands: [], starter: true },
    { kind: "php", label: "Empty PHP", docroot: "", commands: [], starter: true },
  ]),
  useMock: vi.fn(() => true),
}));

import { SitesPage } from "./SitesPage";
import { AppDataProvider } from "../store/AppData";
import { Sidebar } from "../components/Sidebar";

afterEach(cleanup);
beforeEach(() => {
  localStorage.clear();
  window.location.hash = "#/sites";
});

describe("v0.4 Sites navigation", () => {
  it("master-detail list + Overview/Database/Tools/Logs tabs", async () => {
    render(
      <AppDataProvider>
        <SitesPage />
      </AppDataProvider>,
    );
    expect(await screen.findByTestId("sites-workspace")).toBeTruthy();
    expect(await screen.findByTestId("site-row-shop")).toBeTruthy();
    expect(await screen.findByTestId("site-detail")).toBeTruthy();
    expect(screen.getByTestId("site-tab-overview").className).toContain("on");
    fireEvent.click(screen.getByTestId("site-tab-database"));
    expect(screen.getByTestId("site-tab-database").className).toContain("on");
    fireEvent.click(screen.getByTestId("site-tab-tools"));
    expect(screen.getByTestId("site-tab-tools").className).toContain("on");
    fireEvent.click(screen.getByTestId("site-tab-logs"));
    expect(screen.getByTestId("site-tab-logs").className).toContain("on");
  });

  it("Add site opens the page wizard", async () => {
    render(
      <AppDataProvider>
        <SitesPage />
      </AppDataProvider>,
    );
    await screen.findByTestId("add-site");
    fireEvent.click(screen.getByTestId("add-site"));
    expect(await screen.findByTestId("add-site-modal")).toBeTruthy();
    expect(screen.getByText("Add New Site")).toBeTruthy();
  });

  it("primary rail has exactly four destinations", () => {
    render(<Sidebar active="sites" onSelect={() => {}} />);
    expect(screen.getByTestId("nav-sites")).toBeTruthy();
    expect(screen.getByTestId("nav-services")).toBeTruthy();
    expect(screen.getByTestId("nav-mail")).toBeTruthy();
    expect(screen.getByTestId("nav-settings")).toBeTruthy();
    expect(screen.getAllByRole("button")).toHaveLength(4);
  });
});
