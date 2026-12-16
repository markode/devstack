import { useEffect, useState, type ReactNode } from "react";
import { PageHeader } from "./components/PageHeader";
import { NavRail, type PrimaryNavId } from "./components/NavRail";
import { ServicesPage } from "./pages/ServicesPage";
import { SitesPage } from "./pages/SitesPage";
import { MailpitPage } from "./pages/MailpitPage";
import {
  isSettingsSection,
  SettingsPage,
  type SettingsSectionId,
} from "./pages/SettingsPage";
import { AppDataProvider, useAppData } from "./store/AppData";
import * as client from "./client";
import { detectPlatform, type AppPlatform } from "./platform";
import type { DeveloperSettings, SectionId } from "./types";

const PRIMARY: PrimaryNavId[] = ["sites", "services", "mail", "settings"];

const TITLES: Record<PrimaryNavId, string> = {
  sites: "DevStack",
  services: "DevStack",
  mail: "DevStack",
  settings: "DevStack",
};

/** Legacy top-level hashes that now live under Settings. */
const LEGACY_TO_SETTINGS: Record<string, SettingsSectionId> = {
  general: "general",
  php: "php",
  javascript: "javascript",
  logs: "logs",
  dumps: "dumps",
  backups: "backups",
  performance: "performance",
  sharing: "sharing",
  hosting: "hosting",
  about: "about",
  ai: "ai",
  pro: "pro",
  shortcuts: "shortcuts",
};

function parseHash(): {
  primary: PrimaryNavId;
  settingsSection: SettingsSectionId;
  siteId: string | null;
} {
  const raw = window.location.hash.replace(/^#\/?/, "");
  const parts = raw.split("/").filter(Boolean);
  const top = (parts[0] || "sites").toLowerCase();

  if (top === "settings") {
    const sub = (parts[1] || "general").toLowerCase();
    return {
      primary: "settings",
      settingsSection: isSettingsSection(sub) ? sub : "general",
      siteId: null,
    };
  }
  if (PRIMARY.includes(top as PrimaryNavId)) {
    return {
      primary: top as PrimaryNavId,
      settingsSection: "general",
      siteId: top === "sites" && parts[1] ? parts[1] : null,
    };
  }
  if (LEGACY_TO_SETTINGS[top]) {
    return {
      primary: "settings",
      settingsSection: LEGACY_TO_SETTINGS[top],
      siteId: null,
    };
  }
  return { primary: "sites", settingsSection: "general", siteId: null };
}

function hashFor(
  primary: PrimaryNavId,
  opts?: { settingsSection?: SettingsSectionId; siteId?: string | null },
): string {
  if (primary === "settings") {
    return `#/settings/${opts?.settingsSection ?? "general"}`;
  }
  if (primary === "sites" && opts?.siteId) {
    return `#/sites/${opts.siteId}`;
  }
  return `#/${primary}`;
}

function KeepAlivePane({
  id,
  active,
  visited,
  children,
}: {
  id: PrimaryNavId;
  active: PrimaryNavId;
  visited: ReadonlySet<PrimaryNavId>;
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

function AppShell() {
  const initial = parseHash();
  const [primary, setPrimary] = useState<PrimaryNavId>(initial.primary);
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>(
    initial.settingsSection,
  );
  const [siteDeepLink, setSiteDeepLink] = useState<string | null>(initial.siteId);
  const [visited, setVisited] = useState<Set<PrimaryNavId>>(
    () => new Set<PrimaryNavId>([initial.primary]),
  );
  const [developer, setDeveloper] = useState<DeveloperSettings>({
    showLogsTab: true,
    redactSecrets: false,
  });
  const [logErrors, setLogErrors] = useState(0);
  const [platform, setPlatform] = useState<AppPlatform>(() => detectPlatform());
  const [version, setVersion] = useState("0.4.1");
  const { sites } = useAppData();
  const sitesBusy = sites.refreshing || sites.probing;

  useEffect(() => {
    void client
      .getAppInfo()
      .then((info) => {
        if (info.version) setVersion(info.version);
        const os = (info.os || "").toLowerCase();
        if (os.includes("win")) setPlatform("windows");
        else if (os.includes("mac") || os.includes("darwin")) setPlatform("macos");
        else if (os.includes("linux")) setPlatform("linux");
        else setPlatform(detectPlatform());
      })
      .catch(() => setPlatform(detectPlatform()));
  }, []);

  useEffect(() => {
    void client.getDeveloperSettings().then(setDeveloper).catch(() => {});
    void client.getAppLogErrorCount().then(setLogErrors).catch(() => {});
    let unlisten = () => {};
    void client
      .onAppLog((entry) => {
        if (entry.level === "error") {
          setLogErrors((n) => n + 1);
        }
      })
      .then((fn) => {
        unlisten = fn;
      });
    return () => unlisten();
  }, []);

  useEffect(() => {
    const onHash = () => {
      const next = parseHash();
      // Rewrite legacy hashes into the Settings tree.
      if (LEGACY_TO_SETTINGS[window.location.hash.replace(/^#\/?/, "").split("/")[0]?.toLowerCase() ?? ""]) {
        const target = hashFor("settings", {
          settingsSection: next.settingsSection,
        });
        if (window.location.hash !== target) {
          window.location.hash = target;
          return;
        }
      }
      setPrimary(next.primary);
      setSettingsSection(next.settingsSection);
      setSiteDeepLink(next.siteId);
      setVisited((prev) => {
        if (prev.has(next.primary)) return prev;
        const copy = new Set(prev);
        copy.add(next.primary);
        return copy;
      });
    };
    window.addEventListener("hashchange", onHash);
    if (!window.location.hash) {
      window.location.hash = hashFor(primary, {
        settingsSection,
        siteId: siteDeepLink,
      });
    } else {
      onHash();
    }
    return () => window.removeEventListener("hashchange", onHash);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- boot once
  }, []);

  const selectPrimary = (id: PrimaryNavId) => {
    void client
      .appendAppLog("info", "ui", `rail select ${id}`)
      .catch(() => {});
    setPrimary(id);
    setVisited((prev) => {
      if (prev.has(id)) return prev;
      const copy = new Set(prev);
      copy.add(id);
      return copy;
    });
    window.location.hash = hashFor(id, {
      settingsSection: id === "settings" ? settingsSection : undefined,
    });
  };

  const selectSettings = (id: SettingsSectionId) => {
    void client
      .appendAppLog("info", "ui", `settings select ${id}`)
      .catch(() => {});
    setSettingsSection(id);
    setPrimary("settings");
    window.location.hash = hashFor("settings", { settingsSection: id });
  };

  // Expose for deep-links from site detail (Install PHP → settings/php).
  useEffect(() => {
    (window as unknown as { __devstackNavigate?: (s: SectionId) => void }).__devstackNavigate =
      (section: SectionId) => {
        if (section === "sites" || section === "services" || section === "mail") {
          selectPrimary(section);
          return;
        }
        if (isSettingsSection(section)) {
          selectSettings(section);
        }
      };
    return () => {
      delete (window as unknown as { __devstackNavigate?: unknown }).__devstackNavigate;
    };
  });

  return (
    <div
      className={`app-shell platform-${platform}`}
      data-platform={platform}
      data-testid="app-shell"
    >
      <PageHeader
        title={TITLES[primary]}
        meta={
          primary === "sites" && sites.loaded
            ? `${sites.details.length} ${
                sites.details.length === 1 ? "site" : "sites"
              }`
            : undefined
        }
        refreshing={sitesBusy}
        platform={platform}
        showWindowControls={platform === "windows"}
      />
      <div className="app-body">
        <NavRail
          active={primary}
          onSelect={selectPrimary}
          version={version}
          platform={platform}
        />
        <main className="content">
          <div
            className={`content-body ${primary === "sites" ? "content-body-flush" : ""}`}
          >
            <KeepAlivePane id="sites" active={primary} visited={visited}>
              <SitesPage
                initialSiteId={siteDeepLink}
                active={primary === "sites"}
              />
            </KeepAlivePane>
            <KeepAlivePane id="services" active={primary} visited={visited}>
              <ServicesPage />
            </KeepAlivePane>
            <KeepAlivePane id="mail" active={primary} visited={visited}>
              <MailpitPage active={primary === "mail"} />
            </KeepAlivePane>
            <KeepAlivePane id="settings" active={primary} visited={visited}>
              <SettingsPage
                section={settingsSection}
                onSelectSection={selectSettings}
                showLogsTab={developer.showLogsTab}
                logErrorCount={primary === "settings" && settingsSection === "logs" ? 0 : logErrors}
                onDeveloperChange={setDeveloper}
                onLogsOpened={() => setLogErrors(0)}
              />
            </KeepAlivePane>
          </div>
        </main>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <AppDataProvider>
      <AppShell />
    </AppDataProvider>
  );
}

export function siteIdFromHash(): string | null {
  return parseHash().siteId;
}
