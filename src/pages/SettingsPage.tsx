import { useEffect, useState, type ReactNode } from "react";
import { AboutPage } from "./AboutPage";
import { BackupsPage } from "./BackupsPage";
import { DumpsPage } from "./DumpsPage";
import { GeneralPage, PlaceholderPage } from "./GeneralPage";
import { HostingPage } from "./HostingPage";
import { JavaScriptPage } from "./JavaScriptPage";
import { LogsPage } from "./LogsPage";
import { PerformancePage } from "./PerformancePage";
import { PhpPage } from "./PhpPage";
import { SharingPage } from "./SharingPage";
import type { DeveloperSettings, SectionId } from "../types";

/** Sections nested under Settings (everything outside the 4-item rail). */
export type SettingsSectionId = Exclude<
  SectionId,
  "sites" | "services" | "mail"
>;

const SETTINGS_NAV: { id: SettingsSectionId; label: string }[] = [
  { id: "general", label: "General" },
  { id: "php", label: "PHP" },
  { id: "javascript", label: "JavaScript / Node" },
  { id: "logs", label: "App logs" },
  { id: "dumps", label: "Dumps" },
  { id: "backups", label: "Backups" },
  { id: "performance", label: "Performance" },
  { id: "sharing", label: "Sharing" },
  { id: "hosting", label: "Hosting sync" },
  { id: "shortcuts", label: "Shortcuts" },
  { id: "ai", label: "AI" },
  { id: "pro", label: "Pro" },
  { id: "about", label: "About" },
];

export function isSettingsSection(id: string): id is SettingsSectionId {
  return SETTINGS_NAV.some((n) => n.id === id);
}

export function SettingsPage({
  section,
  onSelectSection,
  showLogsTab = true,
  logErrorCount = 0,
  onDeveloperChange,
  onLogsOpened,
}: {
  section: SettingsSectionId;
  onSelectSection: (id: SettingsSectionId) => void;
  showLogsTab?: boolean;
  logErrorCount?: number;
  onDeveloperChange?: (d: DeveloperSettings) => void;
  onLogsOpened?: () => void;
}) {
  const [visited, setVisited] = useState(() => new Set<SettingsSectionId>([section]));

  useEffect(() => {
    setVisited((prev) => {
      if (prev.has(section)) return prev;
      const next = new Set(prev);
      next.add(section);
      return next;
    });
    if (section === "logs") onLogsOpened?.();
  }, [section, onLogsOpened]);

  const items = SETTINGS_NAV.filter(
    (item) => item.id !== "logs" || showLogsTab,
  );

  return (
    <div className="settings-hub" data-testid="settings-hub">
      <aside className="settings-nav" aria-label="Settings">
        <h2>Settings</h2>
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`settings-nav-item ${section === item.id ? "on" : ""}`}
            data-testid={`settings-nav-${item.id}`}
            onClick={() => onSelectSection(item.id)}
          >
            <span>{item.label}</span>
            {item.id === "logs" && logErrorCount > 0 ? (
              <span className="nav-badge" data-testid="logs-error-badge">
                {logErrorCount > 99 ? "99+" : logErrorCount}
              </span>
            ) : null}
          </button>
        ))}
      </aside>
      <div className="settings-body">
        <KeepAlive
          id="general"
          active={section}
          visited={visited}
        >
          <GeneralPage onDeveloperChange={onDeveloperChange} />
        </KeepAlive>
        <KeepAlive id="php" active={section} visited={visited}>
          <PhpPage />
        </KeepAlive>
        <KeepAlive id="javascript" active={section} visited={visited}>
          <JavaScriptPage />
        </KeepAlive>
        <KeepAlive id="logs" active={section} visited={visited}>
          <LogsPage active={section === "logs"} />
        </KeepAlive>
        <KeepAlive id="dumps" active={section} visited={visited}>
          <DumpsPage active={section === "dumps"} />
        </KeepAlive>
        <KeepAlive id="backups" active={section} visited={visited}>
          <BackupsPage active={section === "backups"} />
        </KeepAlive>
        <KeepAlive id="performance" active={section} visited={visited}>
          <PerformancePage active={section === "performance"} />
        </KeepAlive>
        <KeepAlive id="sharing" active={section} visited={visited}>
          <SharingPage />
        </KeepAlive>
        <KeepAlive id="hosting" active={section} visited={visited}>
          <HostingPage />
        </KeepAlive>
        <KeepAlive id="about" active={section} visited={visited}>
          <AboutPage />
        </KeepAlive>
        {section === "ai" ? (
          <PlaceholderPage
            title="AI"
            blurb="Placeholder — assistant integrations arrive in a later milestone."
          />
        ) : null}
        {section === "pro" ? (
          <PlaceholderPage
            title="Pro"
            blurb="Placeholder — Pro features will land here."
          />
        ) : null}
        {section === "shortcuts" ? (
          <PlaceholderPage
            title="Shortcuts"
            blurb="Placeholder — keyboard shortcuts and CLI helpers."
          />
        ) : null}
      </div>
    </div>
  );
}

function KeepAlive({
  id,
  active,
  visited,
  children,
}: {
  id: SettingsSectionId;
  active: SettingsSectionId;
  visited: ReadonlySet<SettingsSectionId>;
  children: ReactNode;
}) {
  if (!visited.has(id) && active !== id) return null;
  return (
    <div
      className="page-pane"
      data-section={id}
      data-testid={`pane-${id}`}
      hidden={active !== id}
      aria-hidden={active !== id}
    >
      {children}
    </div>
  );
}
