import { useEffect, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faPlus, faTrash } from "@fortawesome/free-solid-svg-icons";
import type { ConditionNode } from "../../core/automationTypes";

const OPERATORS: { value: NonNullable<ConditionNode["operator"]>; label: string }[] = [
  { value: "eq", label: "is" },
  { value: "neq", label: "is not" },
  { value: "lt", label: "<" },
  { value: "lte", label: "≤" },
  { value: "gt", label: ">" },
  { value: "gte", label: "≥" },
  { value: "contains", label: "contains" },
  { value: "in", label: "is one of" },
];

function isGroup(node: ConditionNode): boolean {
  return node.op !== undefined;
}

function emptyLeaf(): ConditionNode {
  return { field: "", operator: "eq", value: "" };
}

function emptyGroup(op: "and" | "or" | "not"): ConditionNode {
  return { op, children: [emptyLeaf()] };
}

function coerceValue(raw: string): unknown {
  if (raw === "true") return true;
  if (raw === "false") return false;
  const asNumber = Number(raw);
  if (raw.trim() !== "" && !Number.isNaN(asNumber)) return asNumber;
  return raw;
}

/** What the value box holds, as the value the condition stores. "Is one of" needs a LIST - the core tests
 * `actual in expected`, which for a plain string is a substring test ("lat" would match "latin") and for numbers never matches. */
function parseValue(raw: string, operator: ConditionNode["operator"]): unknown {
  if (operator === "in") {
    return raw
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== "")
      .map(coerceValue);
  }
  return coerceValue(raw);
}

/** The text shown for a stored value (a list as "a, b, c"). */
function displayValue(value: unknown): string {
  if (Array.isArray(value)) return value.map(String).join(", ");
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

/** Switching the operator re-shapes the value to suit it, so nothing typed is lost and nothing stays the wrong kind. */
function valueForOperator(value: unknown, operator: ConditionNode["operator"]): unknown {
  if (operator === "in") {
    if (Array.isArray(value)) return value;
    return value === "" || value == null ? [] : [value];
  }
  return Array.isArray(value) ? displayValue(value) : value;
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The value box. It keeps its own text (so typing "1." is not rewritten to "1" mid-keystroke), but whenever the
 * condition's real value stops matching what the text means - another row was removed and this box was reused for a
 * different condition, or the operator changed - it shows the real value. What you see is what the workflow has.
 */
function ValueInput({ value, operator, onChange }: { value: unknown; operator: ConditionNode["operator"]; onChange: (value: unknown) => void }) {
  const [text, setText] = useState(() => displayValue(value));
  useEffect(() => {
    if (!sameValue(parseValue(text, operator), value)) setText(displayValue(value));
    // Only when the stored value or operator changes - not on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, operator]);
  return (
    <input
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(parseValue(e.target.value, operator));
      }}
      placeholder="value"
      title={operator === "in" ? "Separate the options with commas" : undefined}
      className="w-28 rounded border border-hairline bg-surface px-2 py-1 text-[12px] text-ink placeholder:text-ink-muted"
    />
  );
}

interface NodeProps {
  node: ConditionNode;
  onChange: (node: ConditionNode) => void;
  onRemove?: () => void;
  depth: number;
}

/**
 * Recursively renders one condition node - a leaf comparison, or a
 * group with its own list of (possibly nested) children. This
 * component IS that recursive structure - mirroring
 * core/automation/conditions.py's tree shape exactly, node for node -
 * rather than a flattened UI approximation of unlimited nesting.
 */
export function ConditionNodeEditor({ node, onChange, onRemove, depth }: NodeProps) {
  if (isGroup(node)) {
    const children = node.children ?? [];
    return (
      <div className="rounded-md border border-hairline bg-elevated p-2.5" style={{ marginLeft: depth > 0 ? 14 : 0 }}>
        <div className="mb-2 flex items-center justify-between">
          <select
            value={node.op}
            onChange={(e) => onChange({ ...node, op: e.target.value as ConditionNode["op"] })}
            className="rounded border border-hairline bg-surface px-1.5 py-1 text-[11px] font-medium text-ink"
          >
            <option value="and">All of (AND)</option>
            <option value="or">Any of (OR)</option>
            <option value="not">None of (NOT)</option>
          </select>
          {onRemove && (
            <button onClick={onRemove} className="text-ink-muted hover:text-danger" aria-label="Remove group">
              <FontAwesomeIcon icon={faTrash} className="text-[10px]" />
            </button>
          )}
        </div>

        <div className="space-y-2">
          {children.map((child, i) => (
            <ConditionNodeEditor
              key={i}
              node={child}
              depth={depth + 1}
              onChange={(updated) => {
                const next = [...children];
                next[i] = updated;
                onChange({ ...node, children: next });
              }}
              onRemove={() => {
                const next = children.filter((_, idx) => idx !== i);
                onChange({ ...node, children: next.length > 0 ? next : [emptyLeaf()] });
              }}
            />
          ))}
        </div>

        <div className="mt-2 flex gap-1.5">
          <button
            onClick={() => onChange({ ...node, children: [...children, emptyLeaf()] })}
            className="flex items-center gap-1 rounded border border-hairline px-2 py-1 text-[11px] text-ink-muted hover:text-ink"
          >
            <FontAwesomeIcon icon={faPlus} className="text-[9px]" /> Condition
          </button>
          <button
            onClick={() => onChange({ ...node, children: [...children, emptyGroup("and")] })}
            className="flex items-center gap-1 rounded border border-hairline px-2 py-1 text-[11px] text-ink-muted hover:text-ink"
          >
            <FontAwesomeIcon icon={faPlus} className="text-[9px]" /> Nested group
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5" style={{ marginLeft: depth > 0 ? 14 : 0 }}>
      <input
        value={node.field ?? ""}
        onChange={(e) => onChange({ ...node, field: e.target.value })}
        placeholder="field (e.g. healthScore)"
        className="w-44 rounded border border-hairline bg-surface px-2 py-1 text-[12px] text-ink placeholder:text-ink-muted"
      />
      <select
        value={node.operator ?? "eq"}
        onChange={(e) => {
          const operator = e.target.value as ConditionNode["operator"];
          onChange({ ...node, operator, value: valueForOperator(node.value, operator) });
        }}
        className="rounded border border-hairline bg-surface px-1.5 py-1 text-[11px] text-ink"
      >
        {OPERATORS.map((op) => (
          <option key={op.value} value={op.value}>
            {op.label}
          </option>
        ))}
      </select>
      <ValueInput value={node.value} operator={node.operator} onChange={(value) => onChange({ ...node, value })} />
      {onRemove && (
        <button onClick={onRemove} className="text-ink-muted hover:text-danger" aria-label="Remove condition">
          <FontAwesomeIcon icon={faTrash} className="text-[10px]" />
        </button>
      )}
    </div>
  );
}

interface TreeProps {
  tree: ConditionNode | null;
  onChange: (tree: ConditionNode | null) => void;
}

/** The top-level wrapper - a workflow's condition_tree is optional
 * (Part 12: a trigger with no conditions always proceeds), so this
 * handles the null case with a clear "add a condition" affordance
 * rather than forcing an empty group into existence. */
export function ConditionTreeEditor({ tree, onChange }: TreeProps) {
  if (tree === null) {
    return (
      <button
        onClick={() => onChange(emptyGroup("and"))}
        className="flex items-center gap-1.5 rounded-md border border-dashed border-hairline px-3 py-2 text-[12px] text-ink-muted hover:text-ink"
      >
        <FontAwesomeIcon icon={faPlus} className="text-[10px]" />
        Add a condition - optional, runs every time without one
      </button>
    );
  }
  return <ConditionNodeEditor node={tree} onChange={onChange} onRemove={() => onChange(null)} depth={0} />;
}
