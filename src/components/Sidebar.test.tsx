import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sidebar } from "./Sidebar";

afterEach(cleanup);

describe("Sidebar / NavRail", () => {
  it("lists only the four primary rail items", () => {
    const onSelect = vi.fn();
    render(<Sidebar active="sites" onSelect={onSelect} />);
    for (const label of ["Sites", "Services", "Mailpit", "Settings"]) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: /Dumps$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Backups$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Sharing$/ })).toBeNull();
  });

  it("routes clicks to the primary ids", () => {
    const onSelect = vi.fn();
    render(<Sidebar active="sites" onSelect={onSelect} />);
    fireEvent.click(screen.getByRole("button", { name: "Mailpit" }));
    fireEvent.click(screen.getByRole("button", { name: "Services" }));
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(onSelect.mock.calls.map((c) => c[0])).toEqual([
      "mail",
      "services",
      "settings",
    ]);
  });

  it("marks the active rail item", () => {
    render(<Sidebar active="settings" onSelect={() => {}} />);
    const settings = screen.getByRole("button", { name: "Settings" });
    expect(settings.className).toContain("on");
  });
});
