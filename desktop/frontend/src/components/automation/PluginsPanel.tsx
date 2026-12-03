import { useCallback, useEffect, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faMagnifyingGlass, faPuzzlePiece, faTriangleExclamation } from "@fortawesome/free-solid-svg-icons";
import { callCore } from "../../core/client";
import { describeError } from "../../core/describeError";
import { EmptyState } from "../ui/EmptyState";
import type { PluginInfo } from "../../core/automationTypes";

const PERMISSION_DESCRIPTIONS: Record<string, string> = {
  "automation.actions": "Register actions that workflows can use",
  "database.read": "Read data from your library",
  "database.write": "Modify data in your library",
};

export function PluginsPanel() {
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The plugin whose change is being saved: its boxes are locked meanwhile, so a second click can't be worked out
  // from the old list and silently undo the first.
  const [busySlug, setBusySlug] = useState<string | null>(null);
  const busyRef = useRef<string | null>(null); // the same lock, readable at once (state lags a render behind)

  const refresh = useCallback(async () => {
    try {
      const result = await callCore<{ plugins: PluginInfo[] }>("plugin.list");
      setPlugins(result.plugins);
    } catch (err) {
      setError(describeError(err));
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  async function handleDiscover() {
    setScanning(true);
    setError(null);
    try {
      await callCore("plugin.discover");
      await refresh();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setScanning(false);
    }
  }

  async function togglePermission(plugin: PluginInfo, permission: string) {
    const next = plugin.permissionsGranted.includes(permission)
      ? plugin.permissionsGranted.filter((p) => p !== permission)
      : [...plugin.permissionsGranted, permission];
    if (busyRef.current === plugin.slug) return;
    busyRef.current = plugin.slug;
    setBusySlug(plugin.slug);
    setError(null);
    try {
      await callCore("plugin.setPermissions", { slug: plugin.slug, permissions: next });
      await refresh();
    } catch (err) {
      setError(describeError(err));
    } finally {
      busyRef.current = null;
      setBusySlug(null);
    }
  }

  async function toggleEnabled(plugin: PluginInfo) {
    if (busyRef.current === plugin.slug) return;
    busyRef.current = plugin.slug;
    setBusySlug(plugin.slug);
    setError(null);
    try {
      await callCore("plugin.setEnabled", { slug: plugin.slug, enabled: !plugin.enabled });
      await refresh();
    } catch (err) {
      setError(describeError(err));
    } finally {
      busyRef.current = null;
      setBusySlug(null);
    }
  }

  const banner = error && (
    <p role="alert" className="mb-4 rounded-md border border-danger/30 bg-danger/10 p-3 text-[12px] text-danger">
      {error}
    </p>
  );

  const header = (
    <header className="mb-6 flex items-center justify-between">
      <div>
        <h1 className="text-lg font-semibold text-ink">Plugins</h1>
        <p className="mt-1 text-[13px] text-ink-muted">
          Local extensions that add automation actions. Each permission a plugin requests needs your explicit
          approval before its code can run - installing or discovering it never grants anything on its own.
        </p>
      </div>
      <button
        onClick={handleDiscover}
        disabled={scanning}
        className="flex items-center gap-1.5 rounded-md border border-hairline px-3 py-1.5 text-[12px] text-ink-muted hover:text-ink disabled:opacity-50"
      >
        <FontAwesomeIcon icon={faMagnifyingGlass} className="text-[10px]" />
        {scanning ? "Scanning…" : "Scan for plugins"}
      </button>
    </header>
  );

  if (plugins.length === 0) {
    return (
      <div className="mx-auto max-w-2xl px-8 py-8">
        {header}
        {banner}
        <EmptyState
          icon={faPuzzlePiece}
          title="No plugins found"
          description="Drop a folder with a manifest.json and an entry file into Tyleax's plugins directory, then scan again."
        />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl px-8 py-8">
      {header}

      {banner}

      <ul className="space-y-2.5">
        {plugins.map((plugin) => (
          <li key={plugin.id} className="rounded-lg border border-hairline bg-surface p-4">
            <div className="mb-2 flex items-start justify-between">
              <div>
                <p className="text-[13px] font-medium text-ink">
                  {plugin.name} <span className="text-[11px] font-normal text-ink-muted">v{plugin.version}</span>
                </p>
                {plugin.author && <p className="text-[11px] text-ink-muted">by {plugin.author}</p>}
                {plugin.description && <p className="mt-1 text-[12px] text-ink-muted">{plugin.description}</p>}
              </div>
              <label className="flex shrink-0 items-center gap-1.5 text-[11px] text-ink-muted">
                <input type="checkbox" checked={plugin.enabled} disabled={busySlug === plugin.slug} onChange={() => toggleEnabled(plugin)} />
                Enabled
              </label>
            </div>

            {plugin.loadError && (
              <div className="mb-2 flex items-start gap-1.5 rounded-md border border-danger/30 bg-elevated p-2 text-[11px] text-danger">
                <FontAwesomeIcon icon={faTriangleExclamation} className="mt-0.5 text-[10px]" />
                {plugin.loadError}
              </div>
            )}

            {plugin.permissionsRequested.length > 0 && (
              <div className="rounded-md border border-hairline bg-elevated p-2.5">
                <p className="mb-1.5 text-[11px] font-medium text-ink-muted">Requested permissions</p>
                <div className="space-y-1">
                  {plugin.permissionsRequested.map((permission) => (
                    <label key={permission} className="flex items-center gap-2 text-[12px] text-ink">
                      <input
                        type="checkbox"
                        checked={plugin.permissionsGranted.includes(permission)}
                        disabled={busySlug === plugin.slug}
                        onChange={() => togglePermission(plugin, permission)}
                      />
                      {PERMISSION_DESCRIPTIONS[permission] ?? permission}
                    </label>
                  ))}
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
