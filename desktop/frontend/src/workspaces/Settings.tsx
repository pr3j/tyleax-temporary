import { useEffect, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faTriangleExclamation } from "@fortawesome/free-solid-svg-icons";
import { isEnabled as isAutostartEnabled, enable as enableAutostart, disable as disableAutostart } from "@tauri-apps/plugin-autostart";
import { invoke } from "@tauri-apps/api/core";
import { describeError } from "../core/describeError";
import { Toggle } from "../components/ui/Toggle";
import { WINDOW_SIZE_OPTIONS } from "../core/windowPrefs";
import { ThemeSection } from "../components/themes/ThemeSection";
import { useI18n } from "../core/i18n";
import type { Theme } from "../core/themes";

interface SettingsProps {
  closeToTray: boolean;
  onSetCloseToTray: (value: boolean) => void;
  startMinimized: boolean;
  onSetStartMinimized: (value: boolean) => void;
  windowSize: string;
  onSetWindowSize: (value: string) => void;
  customThemes: Theme[];
  activeCustomId: string;
  onSaveCustomTheme: (theme: Theme) => void;
  onDeleteCustomTheme: (id: string) => void;
  onActivateCustomTheme: (id: string) => void;
}

export function Settings({
  closeToTray,
  onSetCloseToTray,
  startMinimized,
  onSetStartMinimized,
  windowSize,
  onSetWindowSize,
  customThemes,
  activeCustomId,
  onSaveCustomTheme,
  onDeleteCustomTheme,
  onActivateCustomTheme,
}: SettingsProps) {
  const { t } = useI18n();
  const [launchAtLogin, setLaunchAtLogin] = useState<boolean | null>(null);
  const [autostartError, setAutostartError] = useState<string | null>(null);
  const [appVersion, setAppVersion] = useState<string>("0.1.0");

  useEffect(() => {
    isAutostartEnabled()
      .then(setLaunchAtLogin)
      .catch(() => setLaunchAtLogin(false));

    invoke<string>("get_app_version").then(setAppVersion).catch(() => {});
  }, []);

  const changingAutostart = useRef(false);

  async function handleToggleLaunchAtLogin(next: boolean) {
    if (changingAutostart.current) return;
    changingAutostart.current = true;
    setAutostartError(null);
    try {
      if (next) await enableAutostart();
      else await disableAutostart();
      setLaunchAtLogin(next);
    } catch (err) {
      setAutostartError(`${t("common.error")}: ${describeError(err)} (This needs a full desktop build, not a dev preview.)`);
    } finally {
      changingAutostart.current = false;
    }
  }

  return (
    <div className="mx-auto max-w-2xl px-8 py-8">
      <header className="mb-6">
        <h1 className="text-lg font-semibold text-ink">Settings</h1>
        <p className="mt-1 text-[13px] text-ink-muted">
          Preferences persist locally via Tyleax's settings store - nothing here ever leaves your
          machine.
        </p>
      </header>

      <ThemeSection
        customThemes={customThemes}
        activeCustomId={activeCustomId}
        onSaveCustomTheme={onSaveCustomTheme}
        onDeleteCustomTheme={onDeleteCustomTheme}
        onActivateCustomTheme={onActivateCustomTheme}
      />

      <section className="mb-5 rounded-lg border border-hairline bg-surface p-5">
        <h2 className="mb-1 text-[13px] font-semibold text-ink">Startup & Window</h2>
        <p className="mb-2 text-[12px] text-ink-muted">
          Only takes effect in a full desktop build - these need the system tray and OS login
          items a browser dev preview doesn't have.
        </p>

        <div className="divide-y divide-hairline">
          <Toggle
            checked={launchAtLogin ?? false}
            onChange={handleToggleLaunchAtLogin}
            label="Launch Tyleax when you log in"
            description="Starts automatically with your computer, in the background."
          />
          <Toggle
            checked={closeToTray}
            onChange={onSetCloseToTray}
            label="Minimize to tray instead of closing"
            description="The window's close button hides it to the system tray rather than quitting Tyleax."
          />
          <Toggle
            checked={startMinimized}
            onChange={onSetStartMinimized}
            label="Start minimized to tray"
            description="Tyleax launches without showing its window - open it from the tray icon."
          />
          <div className="py-3">
            <p className="text-[12.5px] font-medium text-ink">Default window size</p>
            <p className="mt-0.5 text-[11.5px] leading-relaxed text-ink-muted">
              Pick your screen's resolution and Tyleax always opens at exactly that size - handy
              when a tall default window leaves buttons cut off below the taskbar.
            </p>
            <select
              value={windowSize}
              onChange={(e) => onSetWindowSize(e.target.value)}
              className="mt-2 w-full rounded-md border border-hairline bg-elevated px-2.5 py-1.5 text-[12.5px] text-ink outline-none transition-colors focus:border-accent"
            >
              {WINDOW_SIZE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {autostartError && (
          <p role="alert" className="mt-3 flex items-center gap-1.5 text-[11px] text-danger">
            <FontAwesomeIcon icon={faTriangleExclamation} className="text-[10px]" />
            {autostartError}
          </p>
        )}
      </section>

      <section className="rounded-lg border border-hairline bg-surface p-5">
        <h2 className="mb-4 text-[13px] font-semibold text-ink">{t("about.title")}</h2>
        
        <div className="space-y-3 text-[12px] leading-relaxed text-ink-muted">
          <p>{t("about.developer")}</p>
          
          <p className="pt-2 border-t border-hairline">{t("about.description")}</p>
          
          <div className="pt-2 border-t border-hairline space-y-1.5">
            <p className="font-medium text-ink">{t("about.buildInfo")}</p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11.5px]">
              <dt className="text-ink-muted">{t("about.version")}</dt>
              <dd className="text-ink font-mono">{appVersion}</dd>
              <dt className="text-ink-muted">{t("about.firstPublished")}</dt>
              <dd className="text-ink">2024-07-26</dd>
              <dt className="text-ink-muted">{t("about.lastUpdated")}</dt>
              <dd className="text-ink">2026-11-19</dd>
            </dl>
          </div>
        </div>
      </section>
    </div>
  );
}
