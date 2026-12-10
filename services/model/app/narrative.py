"""Fixed English spending summary, formatted from totals the app has already verified."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

EMPTY = "No expenses in the last 30 days."


@dataclass(frozen=True)
class CategoryTotal:
    category: str
    total_minor: int


def money(minor: int) -> str:
    """Integer cents as euros with a thousands separator and exactly two decimals."""
    return f"€{minor // 100:,}.{minor % 100:02d}"


def narrative(expense_count: int, total_minor: int, categories: Sequence[CategoryTotal]) -> str:
    if expense_count == 0:
        return EMPTY
    noun = "expense" if expense_count == 1 else "expenses"
    text = f"{expense_count} {noun} in the last 30 days totalled {money(total_minor)}."
    if categories:
        # Largest total first; ties broken alphabetically by category code.
        leader = min(categories, key=lambda c: (-c.total_minor, c.category))
        text += f" {leader.category.title()} led at {money(leader.total_minor)}."
    return text
