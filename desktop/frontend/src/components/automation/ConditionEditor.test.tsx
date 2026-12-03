import { describe, it, expect } from "vitest";
import { render, screen, fireEvent, act, cleanup } from "@testing-library/react";
import { useState } from "react";
import { afterEach } from "vitest";

import { ConditionTreeEditor } from "./ConditionEditor";
import type { ConditionNode } from "../../core/automationTypes";

afterEach(() => cleanup());

let latest: ConditionNode | null = null;
function Harness({ initial }: { initial: ConditionNode | null }) {
  const [tree, setTree] = useState<ConditionNode | null>(initial);
  latest = tree;
  return <ConditionTreeEditor tree={tree} onChange={setTree} />;
}
const leaf = (field: string, value: unknown, operator: any = "eq"): ConditionNode => ({ field, operator, value });
const group = (children: ConditionNode[], op: any = "and"): ConditionNode => ({ op, children });
const click = async (el: Element) => { await act(async () => { fireEvent.click(el); }); };
const type = async (el: Element, value: string) => { await act(async () => { fireEvent.change(el, { target: { value } }); }); };
const fields = () => screen.getAllByPlaceholderText(/field/) as HTMLInputElement[];
const values = () => screen.getAllByPlaceholderText("value") as HTMLInputElement[];
const ops = () => screen.getAllByDisplayValue(/^(is|is not|<|≤|>|≥|contains|is one of)$/) as HTMLSelectElement[];
const kids = () => (latest!.children ?? []) as ConditionNode[];

describe("ConditionEditor - editing a condition", () => {
  it("with no tree it offers to add one; adding gives an AND group with one empty condition; removing the group clears it", async () => {
    render(<Harness initial={null} />);
    await click(screen.getByText(/Add a condition/));
    expect(latest).toEqual({ op: "and", children: [{ field: "", operator: "eq", value: "" }] });
    await click(screen.getByLabelText("Remove group"));
    expect(latest).toBeNull();
    await screen.findByText(/Add a condition/);
  });

  it("turns typed values into numbers and booleans, and keeps text as text", async () => {
    render(<Harness initial={group([leaf("", "")])} />);
    await type(fields()[0], "healthScore");
    await type(values()[0], "42");
    expect(kids()[0]).toEqual({ field: "healthScore", operator: "eq", value: 42 });
    await type(values()[0], "true");
    expect(kids()[0].value).toBe(true);
    await type(values()[0], "serif");
    expect(kids()[0].value).toBe("serif");
    await type(values()[0], "");
    expect(kids()[0].value).toBe("");
  });

  it("lets you type a decimal number (the box must not rewrite '1.' to '1' under your fingers)", async () => {
    render(<Harness initial={group([leaf("size", "")])} />);
    await type(values()[0], "1");
    await type(values()[0], "1.");
    expect(values()[0].value).toBe("1.");                                          // still "1." - the dot you just typed is not taken away
    await type(values()[0], "1.5");
    expect(values()[0].value).toBe("1.5");
    expect(kids()[0].value).toBe(1.5);
    await type(values()[0], "1e3");                                                // the value changes (to 1000) but means what was typed
    expect(values()[0].value).toBe("1e3");
    expect(kids()[0].value).toBe(1000);
  });

  it("adds a condition and a nested group; the group's operator can be changed without losing its children", async () => {
    render(<Harness initial={group([leaf("a", 1)])} />);
    await click(screen.getByRole("button", { name: /Condition/ }));
    await click(screen.getByRole("button", { name: /Nested group/ }));
    expect(kids().length).toBe(3);
    expect(kids()[2].op).toBe("and");
    await type(screen.getAllByDisplayValue("All of (AND)")[0], "or");
    expect(latest!.op).toBe("or");
    expect(kids().length).toBe(3);
  });
});

describe("ConditionEditor - removing conditions", () => {
  it("removing a MIDDLE condition leaves every other row showing its own value (a reused box used to show the deleted row's text)", async () => {
    render(<Harness initial={group([leaf("a", 1), leaf("b", 2), leaf("c", 3)])} />);
    expect(values().map((v) => v.value)).toEqual(["1", "2", "3"]);
    await click(screen.getAllByLabelText("Remove condition")[1]);                  // delete "b"
    expect(kids().map((k) => k.field)).toEqual(["a", "c"]);
    expect(values().map((v) => v.value)).toEqual(["1", "3"]);                       // what you SEE is what the workflow HAS
    expect(fields().map((f) => f.value)).toEqual(["a", "c"]);
    expect(kids().map((k) => k.value)).toEqual([1, 3]);
  });

  it("removing the first condition does the same", async () => {
    render(<Harness initial={group([leaf("a", "x"), leaf("b", "y")])} />);
    await click(screen.getAllByLabelText("Remove condition")[0]);
    expect(values().map((v) => v.value)).toEqual(["y"]);
    expect(kids()[0].value).toBe("y");
  });

  it("removing the last remaining condition leaves one empty row, never an empty group", async () => {
    render(<Harness initial={group([leaf("a", 1)])} />);
    await click(screen.getByLabelText("Remove condition"));
    expect(kids()).toEqual([{ field: "", operator: "eq", value: "" }]);
    expect(values()[0].value).toBe("");
  });

  it("a value typed in one row stays in that row after another row is removed", async () => {
    render(<Harness initial={group([leaf("a", ""), leaf("b", "")])} />);
    await type(values()[1], "typed in b");
    await click(screen.getAllByLabelText("Remove condition")[0]);
    expect(values()[0].value).toBe("typed in b");
    expect(kids()[0]).toMatchObject({ field: "b", value: "typed in b" });
  });
});

describe("ConditionEditor - 'is one of' needs a LIST (the core tests `actual in expected`)", () => {
  it("turns 'a, b, 3' into the list ['a', 'b', 3]", async () => {
    render(<Harness initial={group([leaf("script", "", "in")])} />);
    await type(values()[0], "latin, persian, 3");
    expect(kids()[0].value).toEqual(["latin", "persian", 3]);
  });

  it("shows an existing list as comma-separated text", () => {
    render(<Harness initial={group([leaf("script", ["latin", "persian"], "in")])} />);
    expect(values()[0].value).toBe("latin, persian");
  });

  it("ignores stray commas and spaces", async () => {
    render(<Harness initial={group([leaf("script", "", "in")])} />);
    await type(values()[0], " latin ,, persian , ");
    expect(kids()[0].value).toEqual(["latin", "persian"]);
  });

  it("switching the operator converts the value to fit: to 'is one of' makes a list, away from it makes a plain value", async () => {
    render(<Harness initial={group([leaf("script", "latin")])} />);
    await type(ops()[0], "in");
    expect(kids()[0]).toMatchObject({ operator: "in", value: ["latin"] });
    expect(values()[0].value).toBe("latin");
    await type(values()[0], "latin, persian");
    await type(ops()[0], "eq");
    expect(kids()[0]).toMatchObject({ operator: "eq", value: "latin, persian" });
    expect(values()[0].value).toBe("latin, persian");
  });

  it("an empty value for 'is one of' is an empty list, not an empty string", async () => {
    render(<Harness initial={group([leaf("script", "x")])} />);
    await type(ops()[0], "in");
    await type(values()[0], "");
    expect(kids()[0].value).toEqual([]);
  });
});
