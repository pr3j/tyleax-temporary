"""
Tyleax Core - Automation Condition Evaluator (Stage 8)

Part 12 asks conditions to support "AND / OR / NOT / Nested Groups...
unlimited depth." A condition tree is either a leaf comparison or a
boolean group:

    leaf:  {"field": "isVariableFont", "operator": "eq", "value": true}
    group: {"op": "and" | "or" | "not", "children": [ ... ]}

Groups nest to any depth - a child of a group can itself be a group.
`not` negates the AND of its children, so a single-child NOT (the
common case) behaves exactly as expected without forcing the caller to
invent a wrapper for it.

Evaluation never raises for a field the context doesn't have. An
unknown field, or a field that doesn't apply to this trigger's context
(e.g. `license` when the trigger is a scheduled time, not a font),
simply evaluates to None - see _compare for how each operator treats
that. A font missing a computed measurement is a normal case, not a
bug, and a condition tree shouldn't crash a workflow run over it.

Every evaluate() call returns not just True/False but a trace of the
field/operator/expected/actual comparisons that produced it. That's
Part 5's "explainable results" principle applied here: it's also
exactly what a workflow_run_steps row stores as `output` for a
condition step, so the Visual Debugger can show *why* a run branched
the way it did, not just that it did.
"""

from __future__ import annotations

from typing import Any


class ConditionError(Exception):
    """A malformed condition tree (unknown operator, empty group, missing
    field on a leaf). Callers at the RPC boundary catch this and convert
    it to InvalidParamsError - kept as a plain exception here so this
    module has no dependency on core.engine.errors and can be unit
    tested in isolation."""


_LEAF_OPERATORS = {"eq", "neq", "lt", "lte", "gt", "gte", "contains", "in"}
_GROUP_OPERATORS = {"and", "or", "not"}


def _compare(operator: str, actual: Any, expected: Any) -> bool:
    if operator == "eq":
        return actual == expected
    if operator == "neq":
        return actual != expected
    if operator in ("lt", "lte", "gt", "gte"):
        # An ordering comparison against a missing value is never true -
        # "healthScore < 80" shouldn't match a font whose health score
        # couldn't be computed at all; that's a different situation than
        # a low score, and conflating them would silently mislead whoever
        # is reading the condition, not just the code evaluating it.
        if actual is None or expected is None:
            return False
        if operator == "lt":
            return actual < expected
        if operator == "lte":
            return actual <= expected
        if operator == "gt":
            return actual > expected
        return actual >= expected
    if operator == "contains":
        # actual is expected to be a list (e.g. tagNames, collectionIds).
        if actual is None:
            return False
        try:
            return expected in actual
        except TypeError:
            return False
    if operator == "in":
        # The mirror of `contains`: expected is the list this time.
        if expected is None:
            return False
        try:
            return actual in expected
        except TypeError:
            return False
    raise ConditionError(f'Unknown condition operator "{operator}".')


def validate(node: dict[str, Any] | None) -> None:
    """Raises ConditionError if the tree is malformed. Called at
    workflow.create/update time so a bad condition tree is rejected up
    front rather than failing partway through some future run."""
    if node is None:
        return
    if not isinstance(node, dict):
        raise ConditionError("Each condition node must be an object.")

    if "op" in node:
        op = node["op"]
        if op not in _GROUP_OPERATORS:
            raise ConditionError(f'Unknown condition group operator "{op}".')
        children = node.get("children")
        if not isinstance(children, list) or not children:
            raise ConditionError(f'Condition group "{op}" needs at least one child.')
        for child in children:
            validate(child)
        return

    field = node.get("field")
    operator = node.get("operator")
    if not field or not isinstance(field, str):
        raise ConditionError(f"Condition leaf is missing a field name: {node!r}")
    if operator not in _LEAF_OPERATORS:
        raise ConditionError(f'Unknown condition operator "{operator}" on field "{field}".')


def evaluate(node: dict[str, Any] | None, context: dict[str, Any]) -> tuple[bool, dict[str, Any]]:
    """Evaluates a condition tree against a context dict built by
    core.automation.context.build_context(). Returns (result, trace).

    A None tree (a workflow with no conditions configured - Part 12's
    "conditions are optional; a trigger with no conditions always
    proceeds") always matches.
    """
    if node is None:
        return True, {"type": "always", "result": True}

    if "op" in node:
        op = node["op"]
        if op not in _GROUP_OPERATORS:
            raise ConditionError(f'Unknown condition group operator "{op}".')
        children = node.get("children") or []
        if not children:
            raise ConditionError(f'Condition group "{op}" needs at least one child.')

        child_results = [evaluate(child, context) for child in children]
        child_traces = [trace for _, trace in child_results]
        values = [result for result, _ in child_results]

        if op == "and":
            result = all(values)
        elif op == "or":
            result = any(values)
        else:  # "not" - negates the AND of its children
            result = not all(values)

        return result, {"type": op, "result": result, "children": child_traces}

    field = node.get("field")
    operator = node.get("operator")
    if not field or operator not in _LEAF_OPERATORS:
        raise ConditionError(f"Malformed condition leaf: {node!r}")

    expected = node.get("value")
    actual = context.get(field)
    result = _compare(operator, actual, expected)
    return result, {
        "type": "leaf",
        "field": field,
        "operator": operator,
        "expected": expected,
        "actual": actual,
        "result": result,
    }
