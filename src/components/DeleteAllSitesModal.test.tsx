import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { SiteDetails } from "../types";

vi.mock("../client", () => ({
  deleteAllSites: vi.fn(async () => ({ warnings: ["skipped external"] })),
  onJobProgress: vi.fn(async () => () => undefined),
}));

import * as client from "../client";
import { DeleteAllSitesModal } from "./DeleteAllSitesModal";

function site(
  id: string,
  absolutePath: string,
  canDeleteFolder: boolean,
): SiteDetails {
  return {
    site: {
      id,
      name: id,
      path: absolutePath,
      domain: `${id}.test`,
      https: true,
      parked: !canDeleteFolder,
    },
    framework: "other",
    frameworkIcon: "?",
    absolutePath,
    url: `http://${id}.test`,
    httpsUrl: `https://${id}.test`,
    hasWpConfig: false,
    canDeleteFolder,
  };
}

afterEach(() => {
  cleanup();
  document.body.classList.remove("modal-open");
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("DeleteAllSitesModal", () => {
  it("centers in the viewport and keeps disk delete opt-in / gated", async () => {
    const onDeleted = vi.fn();
    const sites = [
      site("ok", "/Users/dev/devstack_sites/ok", true),
      site("mamp", "/Users/dev/Sites/mamp-app", false),
    ];
    render(
      <DeleteAllSitesModal
        sites={sites}
        managedSitesRoot="/Users/dev/devstack_sites"
        onClose={() => undefined}
        onDeleted={onDeleted}
      />,
    );

    const backdrop = await screen.findByTestId("modal-backdrop");
    expect(backdrop.parentElement).toBe(document.body);
    expect(screen.getByTestId("delete-all-sites-modal")).toBeTruthy();

    const folder = screen.getByTestId("delete-all-opt-folder") as HTMLInputElement;
    expect(folder.checked).toBe(false);
    expect(folder.disabled).toBe(false);

    expect(screen.getByTestId("delete-all-external-list").textContent).toMatch(
      /Sites\/mamp-app/,
    );

    fireEvent.click(folder);
    expect(screen.getByTestId("delete-all-folder-list").textContent).toMatch(
      /devstack_sites\/ok/,
    );

    fireEvent.click(screen.getByTestId("delete-all-confirm"));
    expect(await screen.findByTestId("delete-all-warnings")).toBeTruthy();
    expect(client.deleteAllSites).toHaveBeenCalledWith({
      removeFromDevstack: true,
      dropDatabase: false,
      deleteFolder: true,
    });
    fireEvent.click(screen.getByTestId("delete-all-done"));
    await waitFor(() =>
      expect(onDeleted).toHaveBeenCalledWith(["skipped external"]),
    );
  });
});
