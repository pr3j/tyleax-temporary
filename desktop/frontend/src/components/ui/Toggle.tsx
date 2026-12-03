interface ToggleProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
}

/** A whole-row switch rather than a label-wrapping-a-control: clicking
 * anywhere in the row toggles it, and being a single real <button>
 * with role="switch" + aria-checked means it's keyboard-operable and
 * screen-reader-announced correctly with no extra wiring. */
export function Toggle({ checked, onChange, label, description }: ToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex w-full items-start justify-between gap-4 py-2 text-left"
    >
      <span>
        <span className="block text-[12.5px] text-ink">{label}</span>
        {description && (
          <span className="mt-0.5 block text-[11px] text-ink-muted">{description}</span>
        )}
      </span>
      <span
        className={`relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors ${
          checked ? "bg-accent" : "bg-elevated"
        }`}
      >
        <span
          className={`absolute top-0.5 h-4 w-4 rounded-full bg-base shadow transition-transform ${
            checked ? "translate-x-[18px]" : "translate-x-0.5"
          }`}
        />
      </span>
    </button>
  );
}
