import { afterEach, describe, expect, it } from "vitest";
import type { ManagedServiceStatus, PackageVersion } from "../types";
import {
  SERVICES_SNAPSHOT_KEY,
  isolatedPortPills,
  primaryServiceAction,
  readServicesSnapshot,
  runtimeInstalledSummary,
  runtimeVersionChips,
  serviceMetaLabel,
  serviceStatusLabel,
  writeServicesSnapshot,
} from "./servicesHub";

const nginx: ManagedServiceStatus = {
  id: "nginx",
  name: "Nginx",
  running: true,
  installed: true,
  version: "1.28",
  ports: [80, 443],
};

const apache: ManagedServiceStatus = {
  id: "apache",
  name: "Apache",
  running: true,
  installed: true,
  version: "2.4",
  ports: [8080, 8443],
};

const redis: ManagedServiceStatus = {
  id: "redis",
  name: "Redis",
  running: false,
  installed: false,
  ports: [6379],
};

afterEach(() => {
  localStorage.clear();
});

describe("servicesHub helpers", () => {
  it("reads and writes the services snapshot", () => {
    writeServicesSnapshot([apache], [{ id: "apache", name: "Apache", description: "", category: "service", installReady: true }]);
    const snap = readServicesSnapshot();
    expect(snap?.v).toBe(1);
    expect(snap?.services[0]?.id).toBe("apache");
    expect(localStorage.getItem(SERVICES_SNAPSHOT_KEY)).toBeTruthy();
  });

  it("rejects invalid snapshot payloads", () => {
    localStorage.setItem(SERVICES_SNAPSHOT_KEY, "{not json");
    expect(readServicesSnapshot()).toBeNull();
    localStorage.setItem(SERVICES_SNAPSHOT_KEY, JSON.stringify({ v: 2 }));
    expect(readServicesSnapshot()).toBeNull();
  });

  it("never claims ports 80/443 in isolated pills", () => {
    const pills = isolatedPortPills([nginx, apache, redis]);
    expect(pills.map((p) => p.port)).toEqual([8080, 8443]);
    expect(pills.every((p) => p.port !== 80 && p.port !== 443)).toBe(true);
  });

  it("formats status / meta / primary action", () => {
    expect(serviceStatusLabel(apache)).toMatch(/Installed/);
    expect(serviceStatusLabel(redis)).toBe("Not installed");
    expect(serviceMetaLabel(apache)).toContain("Port 8080");
    expect(serviceMetaLabel(nginx)).toBe("");
    expect(primaryServiceAction(apache)).toBe("Active");
    expect(primaryServiceAction({ ...apache, running: false })).toBe("Start");
    expect(primaryServiceAction(redis)).toBe("Install");
  });

  it("builds runtime chips with installed first", () => {
    const versions: PackageVersion[] = [
      { version: "8.4.0", channel: "8.4", label: "8.4.0", lts: false },
      { version: "8.3.0", channel: "8.3", label: "8.3.0", lts: true },
      { version: "8.2.0", channel: "8.2", label: "8.2.0", lts: false },
    ];
    const chips = runtimeVersionChips(
      "php",
      [
        {
          packageId: "php",
          version: "8.4.0",
          channel: "8.4",
          path: "/php/8.4",
          installedAt: "2026-01-01",
        },
      ],
      versions,
      3,
    );
    expect(chips[0]?.installed).toBe(true);
    expect(chips[0]?.label).toContain("PHP 8.4");
    expect(chips.some((c) => !c.installed)).toBe(true);
    expect(runtimeInstalledSummary(1, 3)).toBe("1 of 3 versions installed");
  });
});
