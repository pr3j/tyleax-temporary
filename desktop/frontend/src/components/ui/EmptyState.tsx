import type { IconDefinition } from "@fortawesome/free-solid-svg-icons";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import type { ReactNode } from "react";

interface EmptyStateProps {
  icon: IconDefinition;
  title: string;
  description: string;
  action?: ReactNode;
}

/**
 * Part 3's empty-state philosophy: never a blank void. Every empty state
 * explains what the space is for, in one sentence, with an icon that
 * matches the workspace it belongs to.
 */
export function EmptyState({ icon, title, description, action }: EmptyStateProps) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 px-8 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-xl bg-elevated text-ink-muted">
        <FontAwesomeIcon icon={icon} className="text-xl" />
      </div>
      <div className="max-w-sm">
        <h2 className="text-sm font-semibold text-ink">{title}</h2>
        <p className="mt-1.5 text-[13px] leading-relaxed text-ink-muted">{description}</p>
      </div>
      {action}
    </div>
  );
}
