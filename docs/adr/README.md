# Architecture Decision Records

One file per decision, numbered, never renumbered. A changed decision gets a new ADR that
supersedes the old one; the old one keeps its text and gets status "Superseded by ADR-NNN".
Owner: architect. Every Shopify or UCP fact links to the docs/research file it came from.

## Index

| ADR                        | Title                               | Status   |
| -------------------------- | ----------------------------------- | -------- |
| [001](001-architecture.md) | Architecture and package interfaces | Proposed |

## Template

Copy into `NNN-short-title.md`.

```markdown
# ADR-NNN: Title

- Status: Proposed | Accepted | Superseded by ADR-NNN
- Date: YYYY-MM-DD
- Author: <agent or person>
- Task: <task id>

## Summary

Two to five sentences: what is decided and why it matters.

## Decision 1: <name>

### Context

Facts and constraints. Link each Shopify or UCP fact to docs/research/R-0x.

### Decision

What we do. Concrete values (limits, names, defaults).

### Alternatives considered

Each option and why it was rejected or kept as a fallback.

### Consequences

What becomes easier, what becomes harder, follow-up work.

## Open questions

Q-n (owner): question.
```
