import { describe, expect, it } from "vitest";
import {
  MANAGED_SITES_DIR_NAME,
  canDeleteSiteFolderFromDisk,
  defaultSitePathForSlug,
  defaultSitesRootHint,
  isForbiddenExternalSitePath,
  isManagedSiteFolder,
} from "./sitesPath";

describe("sitesPath", () => {
  it("hints at dedicated devstack_sites, never Sites", () => {
    const hint = defaultSitesRootHint();
    expect(hint).toContain(MANAGED_SITES_DIR_NAME);
    expect(hint).not.toMatch(/(^|[/\\])Sites$/);
    expect(defaultSitePathForSlug("blog")).toContain(MANAGED_SITES_DIR_NAME);
    expect(defaultSitePathForSlug("blog")).not.toContain("/Sites/");
  });

  it("detects managed folders under absolute roots", () => {
    expect(
      isManagedSiteFolder(
        "/Users/dev/devstack_sites/blog",
        "/Users/dev/devstack_sites",
      ),
    ).toBe(true);
    expect(
      isManagedSiteFolder(
        String.raw`C:\Users\Marcin\devstack_sites\acme`,
        String.raw`C:\Users\Marcin\devstack_sites`,
      ),
    ).toBe(true);
    expect(
      isManagedSiteFolder(
        "/Users/dev/devstack_sites-evil/blog",
        "/Users/dev/devstack_sites",
      ),
    ).toBe(false);
  });

  it("flags legacy Sites / MAMP / WAMP as forbidden", () => {
    expect(isForbiddenExternalSitePath("/Users/dev/Sites/mamp-app")).toBe(true);
    expect(
      isForbiddenExternalSitePath("/Applications/MAMP/htdocs/site"),
    ).toBe(true);
    expect(
      isForbiddenExternalSitePath(String.raw`C:\wamp64\www\mysite`),
    ).toBe(true);
    expect(
      isForbiddenExternalSitePath("/Users/dev/devstack_sites/ok"),
    ).toBe(false);
  });

  it("only allows disk delete inside managed root", () => {
    expect(
      canDeleteSiteFolderFromDisk("/Users/dev/devstack_sites/ok", null, true),
    ).toBe(true);
    expect(
      canDeleteSiteFolderFromDisk("/Users/dev/Sites/mamp", null, false),
    ).toBe(false);
    expect(canDeleteSiteFolderFromDisk("/Users/dev/Sites/mamp")).toBe(false);
    expect(
      canDeleteSiteFolderFromDisk("/Users/dev/devstack_sites/ok"),
    ).toBe(true);
  });
});
