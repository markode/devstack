import {
  IconMail,
  IconServices,
  IconSettings,
  IconSites,
} from "./icons";
import type { AppPlatform } from "../platform";

export type PrimaryNavId = "sites" | "services" | "mail" | "settings";

const ITEMS: {
  id: PrimaryNavId;
  label: string;
  Icon: typeof IconSites;
}[] = [
  { id: "sites", label: "Sites", Icon: IconSites },
  { id: "services", label: "Services", Icon: IconServices },
  { id: "mail", label: "Mailpit", Icon: IconMail },
  { id: "settings", label: "Settings", Icon: IconSettings },
];

export function NavRail({
  active,
  onSelect,
  version = "0.4.1",
  platform = "web",
}: {
  active: PrimaryNavId;
  onSelect: (id: PrimaryNavId) => void;
  version?: string;
  platform?: AppPlatform;
}) {
  return (
    <aside
      className={`nav-rail platform-${platform}`}
      data-testid="sidebar"
      data-nav-rail
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        className="nav-rail-brand"
        data-tauri-drag-region
        data-testid="sidebar-drag"
      >
        {platform === "macos" ? (
          <div className="traffic-light-spacer" aria-hidden />
        ) : null}
        <div className="nav-rail-logo" aria-hidden>
          <IconServices size={22} />
        </div>
        <div className="nav-rail-name">DevStack</div>
      </div>
      <nav className="nav-rail-nav" aria-label="Main">
        {ITEMS.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            className={`nav-rail-item ${active === id ? "on" : ""}`}
            data-nav={id}
            data-testid={`nav-${id}`}
            onClick={() => onSelect(id)}
          >
            <Icon />
            <span>{label}</span>
          </button>
        ))}
      </nav>
      <div className="nav-rail-sp" />
      <div className="nav-rail-ver" data-testid="app-version">
        v{version}
      </div>
    </aside>
  );
}
