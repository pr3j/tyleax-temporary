import type { ReactNode } from "react";
import { Sidebar } from "./Sidebar";
import { TopToolbar } from "./TopToolbar";
import { RightInspector } from "./RightInspector";
import { StatusBar } from "./StatusBar";
import type { WorkspaceDef } from "../../workspaces";

interface AppShellProps {
  activeWorkspace: WorkspaceDef;
  onSelectWorkspace: (id: string) => void;
  onOpenCommandPalette: () => void;
  children: ReactNode;
}

export function AppShell({
  activeWorkspace,
  onSelectWorkspace,
  onOpenCommandPalette,
  children,
}: AppShellProps) {
  return (
    <div className="flex h-screen w-screen overflow-hidden bg-base text-ink">
      <Sidebar activeId={activeWorkspace.id} onSelect={onSelectWorkspace} />

      <div className="flex min-w-0 flex-1 flex-col">
        <TopToolbar
          workspace={activeWorkspace}
          onOpenCommandPalette={onOpenCommandPalette}
        />

        <div className="flex min-h-0 flex-1">
          <main className="min-w-0 flex-1 overflow-y-auto">{children}</main>
          <RightInspector />
        </div>

        <StatusBar />
      </div>
    </div>
  );
}
