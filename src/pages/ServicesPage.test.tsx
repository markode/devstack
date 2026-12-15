import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ManagedServiceStatus, PackageInfo } from "../types";
import { SERVICES_SNAPSHOT_KEY, writeServicesSnapshot } from "./servicesHub";

const services: ManagedServiceStatus[] = [
  {
    id: "nginx",
    name: "Nginx",
    running: false,
    installed: true,
    version: "1.28.0",
    ports: [8081],
  },
  {
    id: "mariadb",
    name: "MariaDB",
    running: true,
    installed: true,
    version: "11.4.5",
    ports: [3307],
  },
  {
    id: "phpmyadmin",
    name: "phpMyAdmin",
    running: false,
    installed: true,
    version: "5.2",
    ports: [],
    uiUrl: "https://phpmyadmin.test",
  },
];

const packages: PackageInfo[] = [
  {
    id: "php",
    name: "PHP",
    description: "PHP runtime",
    category: "runtime",
    installReady: true,
  },
  {
    id: "node",
    name: "Node.js",
    description: "Node runtime",
    category: "runtime",
    installReady: true,
  },
  {
    id: "nginx",
    name: "Nginx",
    description: "Web server",
    category: "service",
    installReady: true,
  },
  {
    id: "mariadb",
    name: "MariaDB",
    description: "Database",
    category: "service",
    installReady: true,
  },
  {
    id: "phpmyadmin",
    name: "phpMyAdmin",
    description: "DB UI",
    category: "service",
    installReady: true,
  },
];

const listPackages = vi.fn(async () => packages);
const listManagedServices = vi.fn(async () => services);
const startManagedService = vi.fn(async (id: string) => {
  const svc = services.find((s) => s.id === id)!;
  svc.running = true;
  return svc;
});
const stopManagedService = vi.fn(async (id: string) => {
  const svc = services.find((s) => s.id === id)!;
  svc.running = false;
  return svc;
});
const checkServicePorts = vi.fn(async () => ({
  ok: true,
  serviceId: "nginx",
  conflicts: [],
}));
const getAppInfo = vi.fn(async () => ({
  name: "DevStack",
  version: "0.4.0",
  dataDir: "/tmp/devstack-data",
  os: "macos",
  arch: "aarch64",
  phpManifestUrl: null,
  stack: null,
  developer: null,
}));
const listPackageVersions = vi.fn(async (packageId: string) => ({
  packageId,
  versions:
    packageId === "php"
      ? [
          { version: "8.4.0", channel: "8.4", label: "8.4.0", lts: false, downloadUrl: "https://x" },
          { version: "8.3.0", channel: "8.3", label: "8.3.0", lts: true, downloadUrl: "https://x" },
        ]
      : packageId === "node"
        ? [
            { version: "22.0.0", channel: "22", label: "22.0.0", lts: true, downloadUrl: "https://x" },
          ]
        : [],
  fromCache: false,
  refreshing: false,
}));
const listInstalled = vi.fn(async (packageId: string) =>
  packageId === "php"
    ? [
        {
          packageId: "php",
          version: "8.4.0",
          channel: "8.4",
          path: "/php/8.4",
          installedAt: "2026-01-01",
        },
      ]
    : [],
);
const getServiceLog = vi.fn(async () => "log line");
const getSites = vi.fn(async () => []);
const onInstallProgress = vi.fn(async () => () => {});
const onVersionsUpdated = vi.fn(async () => () => {});

vi.mock("../client", () => ({
  listPackages,
  listManagedServices,
  startManagedService,
  stopManagedService,
  checkServicePorts,
  applyNextFreePorts: vi.fn(),
  setCoexistenceMode: vi.fn(),
  getAppInfo,
  listPackageVersions,
  listInstalled,
  getServiceLog,
  getSites,
  setReverbSite: vi.fn(),
  installPackage: vi.fn(),
  uninstallPackage: vi.fn(),
  onInstallProgress,
  onVersionsUpdated,
  useMock: () => true,
}));

vi.mock("../open", () => ({
  openInBrowser: vi.fn(async () => {}),
  openInFileManager: vi.fn(async () => {}),
}));

describe("ServicesPage hub", () => {
  beforeEach(() => {
    localStorage.clear();
    services.forEach((s) => {
      if (s.id === "nginx") s.running = false;
      if (s.id === "mariadb") s.running = true;
    });
    listPackages.mockClear();
    listManagedServices.mockClear();
    startManagedService.mockClear();
    stopManagedService.mockClear();
    checkServicePorts.mockClear();
    getAppInfo.mockClear();
  });

  afterEach(() => cleanup());

  it("renders hub title, PHP chips, and isolated ports", async () => {
    const { ServicesPage } = await import("./ServicesPage");
    render(<ServicesPage />);
    expect(screen.getByText("Services & Runtimes")).toBeTruthy();
    expect(
      screen.getByText(/never touch MAMP PRO or WAMP/),
    ).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByTestId("service-row-nginx")).toBeTruthy(),
    );
    expect(screen.getByTestId("runtime-row-php")).toBeTruthy();
    expect(screen.getByTestId("runtime-row-node")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByText(/PHP 8\.4/)).toBeTruthy(),
    );
    // nginx 8081 + mariadb 3307 — never claim 80/443 as assigned service ports
    const ports = screen.getByTestId("isolated-ports").textContent ?? "";
    expect(ports).toContain("8081");
    expect(ports).toContain("3307");
    expect(ports).toContain("Nginx");
    expect(ports).toContain("MariaDB");
    expect(ports).not.toMatch(/Nginx 80\b/);
    expect(ports).not.toMatch(/:\s*80\b/);
  });

  it("hydrates from localStorage snapshot before refresh", async () => {
    writeServicesSnapshot(
      [
        {
          id: "redis",
          name: "Redis",
          running: false,
          installed: false,
          ports: [6379],
        },
      ],
      packages,
    );
    listManagedServices.mockImplementation(
      () =>
        new Promise((resolve) => {
          setTimeout(() => resolve(services), 40);
        }),
    );
    const { ServicesPage } = await import("./ServicesPage");
    render(<ServicesPage />);
    expect(screen.getByTestId("service-row-redis")).toBeTruthy();
    expect(localStorage.getItem(SERVICES_SNAPSHOT_KEY)).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByTestId("service-row-nginx")).toBeTruthy(),
    );
  });

  it("starts a stopped service optimistically", async () => {
    const { ServicesPage } = await import("./ServicesPage");
    render(<ServicesPage />);
    await waitFor(() =>
      expect(screen.getByTestId("service-row-nginx")).toBeTruthy(),
    );
    const row = screen.getByTestId("service-row-nginx");
    const start = Array.from(row.querySelectorAll("button")).find((b) =>
      /Start/i.test(b.textContent ?? ""),
    );
    expect(start).toBeTruthy();
    fireEvent.click(start!);
    await waitFor(() => expect(checkServicePorts).toHaveBeenCalledWith("nginx"));
    await waitFor(() => expect(startManagedService).toHaveBeenCalledWith("nginx"));
  });

  it("expands PHP install versions via Install", async () => {
    const { ServicesPage } = await import("./ServicesPage");
    render(<ServicesPage />);
    await waitFor(() =>
      expect(screen.getByTestId("runtime-install-php")).toBeTruthy(),
    );
    fireEvent.click(screen.getByTestId("runtime-install-php"));
    await waitFor(() =>
      expect(screen.getByText("Version")).toBeTruthy(),
    );
  });
});
