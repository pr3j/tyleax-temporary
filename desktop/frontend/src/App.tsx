import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AppShell } from "./components/layout/AppShell";
import { CommandPalette } from "./components/CommandPalette";
import { UnhandledErrorBanner } from "./components/layout/UnhandledErrorBanner";
import { BrandSystems } from "./workspaces/BrandSystems";
import { Automation } from "./workspaces/Automation";
import { AI } from "./workspaces/AI";
import { Collections } from "./workspaces/Collections";
import { Comparison } from "./workspaces/Comparison";
import { Dashboard } from "./workspaces/Dashboard";
import { FontManager } from "./workspaces/FontManager";
import { Journal } from "./workspaces/Journal";
import { KnowledgeBase } from "./workspaces/KnowledgeBase";
import { Moodboards } from "./workspaces/Moodboards";
import { Organizer } from "./workspaces/Organizer";
import { PerformanceProfiler } from "./workspaces/PerformanceProfiler";
import { RecoveryCenter } from "./workspaces/RecoveryCenter";
import { Settings } from "./workspaces/Settings";
import { Templates } from "./workspaces/Templates";
import { WORKSPACES, getWorkspace } from "./workspaces";
import { SelectionProvider } from "./core/SelectionContext";
import { BasketProvider } from "./core/BasketContext";
import { onOpenWorkspace } from "./core/libraryFocus";
import { useSettings, getSetting } from "./core/useSettings";
import { DEFAULT_ACCENT_ID, getAccent } from "./core/accent";
import { applyThemeIcon } from "./core/themeIcon";
import importedThemes from "./assets/themes/imported-themes.json";
import { LicenseScreen } from "./components/LicenseScreen";
import {
  applyTheme,
  applyBuiltinPalette,
  parseCustomThemes,
  serializeCustomThemes,
} from "./core/themes";
import {
  applyWindowSize,
  parseWindowSize,
  setWindowPrefs,
  applyStartMinimized,
} from "./core/windowPrefs";

export default function App() {
  const [activeId, setActiveId] = useState("dashboard");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [licenseChecked, setLicenseChecked] = useState(false);
  const [licensed, setLicensed] = useState(false);
  const { settings, set: setSetting, loaded } = useSettings();

  // Theme mode and accent are both persisted settings now (Stage 2's theme
  // engine), not local-only state - they survive a restart. A custom
  // theme (Settings -> Themes) overrides both mode and accent wholesale:
  // it carries its own mode and all twelve color tokens.
  const customThemes = parseCustomThemes(getSetting(settings, "theme.customThemes", ""));
  const activeCustomId = getSetting(settings, "theme.activeCustom", "");
  const activeTheme = customThemes.find((t) => t.id === activeCustomId) ?? null;
  const theme = (activeTheme
    ? activeTheme.mode
    : getSetting(settings, "theme.mode", "dark")) as "dark" | "light";
  const accentId = getSetting(settings, "theme.accent", DEFAULT_ACCENT_ID);
  const closeToTray = getSetting(settings, "window.closeToTray", "false") === "true";
  const startMinimized = getSetting(settings, "window.startMinimized", "false") === "true";
  const windowSize = getSetting(settings, "window.size", "remember");

  // Check license on startup
  useEffect(() => {
    let mounted = true;
    invoke<{ licensed: boolean; show_license_screen: boolean }>("check_license_on_startup")
      .then((result) => {
        if (mounted) {
          setLicensed(result.licensed);
          setLicenseChecked(true);
        }
      })
      .catch(() => {
        if (mounted) {
          setLicensed(false);
          setLicenseChecked(true);
        }
      });
    return () => {
      mounted = false;
    };
  }, []);

  // Don't render anything until license is checked

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  // Custom theme wins as a whole; otherwise the built-in palette for the
  // selected mode with the selected accent swatch. Inline vars override
  // index.css's [data-theme] defaults, so switching from a custom theme
  // back to built-in must write the built-in values explicitly rather
  // than just deleting the custom ones.
  useEffect(() => {
    if (activeTheme) {
      applyTheme(activeTheme);
    } else {
      applyBuiltinPalette(theme, accentId);
    }
  }, [activeTheme, theme, accentId]);

  // The title bar, taskbar, and tray icon are rasterized from the same
  // mark as the sidebar logo, in the same resolved accent color - so a
  // theme or accent change repaints them exactly like the logo. Depends
  // on the color string, not the theme object, so it only fires when the
  // color actually changes.
  const accentColor = activeTheme ? activeTheme.colors.accent : getAccent(accentId).color;
  useEffect(() => {
    applyThemeIcon(accentColor).catch(() => {
      /* Outside the Tauri shell (browser-only dev preview) there is no
         window or tray icon to recolor. */
    });
  }, [accentColor]);

  // Keeps Rust's copy of these two preferences current - see
  // src-tauri/src/tray.rs for why Rust needs its own copy at all rather
  // than asking Python for it directly. Runs on every change, including
  // the first one right after settings load.
  useEffect(() => {
    setWindowPrefs(closeToTray, startMinimized).catch(() => {
      /* Tauri commands aren't available outside the desktop shell (e.g.
         a browser-only dev preview) - nothing to do about that here. */
    });
  }, [closeToTray, startMinimized]);

  // Unlike the sync above, this one must fire only once, right after
  // the very first settings load - not every time startMinimized
  // changes later in the same session, which would yank the window out
  // from under whoever's using it right then instead of waiting for
  // the next real launch.
  useEffect(() => {
    if (loaded && startMinimized) {
      applyStartMinimized(true).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  // Same once-per-launch rule for the chosen default window size:
  // resize to it right after the first settings load. Picking a new
  // resolution in Settings applies immediately from that page instead
  // (see onSetWindowSize below) - only the launch-time application
  // lives here. The 600ms retry defeats a startup race: the
  // window-state plugin restores the previous session's size in
  // window_ready, which can land *after* our first resize and
  // overwrite it, so the chosen resolution must win twice.
  useEffect(() => {
    if (!loaded) return;
    const size = parseWindowSize(windowSize);
    if (!size) return;
    const apply = () => applyWindowSize(size.width, size.height).catch(() => {});
    apply();
    const retry = window.setTimeout(apply, 600);
    return () => window.clearTimeout(retry);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  // Auto-import bundled themes on first run
  useEffect(() => {
    if (!loaded) return;
    const imported = importedThemes as any[];
    if (!imported || imported.length === 0) return;
    const existing = parseCustomThemes(getSetting(settings, "theme.customThemes", ""));
    // Remove old broken imported themes (with "unknown" names)
    const cleaned = existing.filter((t) => !t.id.startsWith("imported-unknown"));
    const existingIds = new Set(cleaned.map((t) => t.id));
    const toAdd = imported.filter((t) => !existingIds.has(t.id));
    if (toAdd.length === 0 && cleaned.length === existing.length) return;
    const next = [...cleaned, ...toAdd];
    setSetting("theme.customThemes", serializeCustomThemes(next));
  }, [loaded]);
  useEffect(() => {
    if (loaded) {
      const last = settings["ui.lastWorkspace"];
      if (last && WORKSPACES.some((w) => w.id === last)) setActiveId(last);
    }
    // Only ever run this restoration once, right after the initial load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  const selectWorkspace = useCallback(
    (id: string) => {
      setActiveId(id);
      setSetting("ui.lastWorkspace", id);
    },
    [setSetting],
  );

  // Dashboard / Organizer "Use in Font Manager" buttons ask to look at a
  // library there (see core/libraryFocus). Only switch when the workspace
  // exists; the Font Manager itself picks up the follow-up focus event.
  useEffect(() => {
    return onOpenWorkspace((id) => {
      if (WORKSPACES.some((w) => w.id === id)) {
        setActiveId(id);
        setSetting("ui.lastWorkspace", id);
      }
    });
  }, [setSetting]);

  const toggleTheme = useCallback(() => {
    // A custom theme locks its own mode - the toggle only affects the
    // built-in Dark/Light pairing.
    if (activeTheme) return;
    setSetting("theme.mode", theme === "dark" ? "light" : "dark");
  }, [setSetting, theme, activeTheme]);

  // Global keyboard shortcuts: Cmd/Ctrl+K for the command palette,
  // Cmd/Ctrl+1-9 to jump straight to a workspace by its position in the nav.
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const meta = e.metaKey || e.ctrlKey;
      if (!meta) return;

      if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }

      const digit = Number(e.key);
      if (digit >= 1 && digit <= 9 && WORKSPACES[digit - 1]) {
        e.preventDefault();
        selectWorkspace(WORKSPACES[digit - 1].id);
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectWorkspace]);

  const workspace = getWorkspace(activeId);

  // Workspaces stay mounted - hidden with CSS, never unmounted - so each
  // one keeps its own state (Font Manager's page/filter/search position,
  // the Organizer's plan, etc.) when the user switches away and back.
  // The previous conditional rendering unmounted the workspace on every
  // switch, which reset deep pagination and filters to zero each time.
  const mountedWorkspaces: Record<string, React.ReactNode> = {
    dashboard: <Dashboard />,
    journal: <Journal />,
    manager: <FontManager active={activeId === "manager"} />,
    organizer: <Organizer active={activeId === "organizer"} />,
    comparison: <Comparison active={activeId === "comparison"} />,
    collections: <Collections active={activeId === "collections"} />,
    templates: <Templates active={activeId === "templates"} />,
    moodboards: <Moodboards />,
    "brand-systems": <BrandSystems />,
    "knowledge-base": <KnowledgeBase active={activeId === "knowledge-base"} />,
    recovery: <RecoveryCenter active={activeId === "recovery"} />,
    automation: <Automation />,
    ai: <AI />,
    performance: <PerformanceProfiler active={activeId === "performance"} />,
    settings: (
      <Settings
        closeToTray={closeToTray}
        onSetCloseToTray={(v) => setSetting("window.closeToTray", String(v))}
        startMinimized={startMinimized}
        onSetStartMinimized={(v) => setSetting("window.startMinimized", String(v))}
        windowSize={windowSize}
        onSetWindowSize={(v) => {
          setSetting("window.size", v);
          const size = parseWindowSize(v);
          if (size) {
            applyWindowSize(size.width, size.height).catch(() => {});
          }
        }}
        customThemes={customThemes}
        activeCustomId={activeCustomId}
        onSaveCustomTheme={(t) => {
          const next = customThemes.some((x) => x.id === t.id)
            ? customThemes.map((x) => (x.id === t.id ? t : x))
            : [...customThemes, t];
          setSetting("theme.customThemes", serializeCustomThemes(next));
        }}
        onDeleteCustomTheme={(id) => {
          const next = customThemes.filter((x) => x.id !== id);
          setSetting("theme.customThemes", serializeCustomThemes(next));
          if (activeCustomId === id) setSetting("theme.activeCustom", "");
        }}
        onActivateCustomTheme={(id) => setSetting("theme.activeCustom", id)}
      />
    ),
  };

  // License gate - must come after all hooks (Rules of Hooks)
  if (!licenseChecked) {
    return null;
  }

  if (!licensed) {
    return <LicenseScreen />;
  }

  return (
    <SelectionProvider>
      <BasketProvider>
        <AppShell
          activeWorkspace={workspace}
          onSelectWorkspace={selectWorkspace}
          onOpenCommandPalette={() => setPaletteOpen(true)}
        >
          {Object.entries(mountedWorkspaces).map(([id, node]) => (
            <div key={id} className={id === activeId ? "contents" : "hidden"}>
              {node}
            </div>
          ))}
        </AppShell>

        <UnhandledErrorBanner />

        <CommandPalette
          open={paletteOpen}
          onClose={() => setPaletteOpen(false)}
          onSelectWorkspace={selectWorkspace}
          onToggleTheme={toggleTheme}
        />
      </BasketProvider>
    </SelectionProvider>
  );
}
