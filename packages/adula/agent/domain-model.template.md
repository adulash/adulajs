# Domain model

This file belongs to the project. The domain architect
(`.agents/skills/adula-domain-architect/SKILL.md`) writes it, and the owner approves it before
the first application and at every change of a concept's owner. `node ace adula:doctor` fails
when a registered resource is missing from Resources, or when a concept does not have exactly
one owner resource.

Status: draft, not yet approved by the owner.

## Concepts

One row per concept the applications share, such as a person, a unit, a post or a specialty.
The owner resource names exactly one resource in backticks: the only place that stores the
concept. Core concepts name the core table, such as `users` or `org_units`, with the
application `core`.

| Concept | Owner application | Owner resource | Read by | Notes |
|---|---|---|---|---|

## Resources

Every registered resource, once, in backticks. Rung is the decision ladder rung (1 to 5) that
justified the resource, with why the earlier rungs were not enough. Record features names each
feature the resource declares in `features`, in backticks with why it is needed (for example
`comments`: decisions are discussed on the record), or "Defaults" for a resource that declares
none (ADR 063).

| Resource | Application | Concept | Record features | Rung and reason |
|---|---|---|---|---|

## Application interfaces

What each application offers the others: values others read, events others consume, links
and related records. Another application reads only what is listed here.

| Application | Offers | Used by |
|---|---|---|

## Planned pages and applications

Pages and applications decided but not built yet. They stay here, and never appear in the
navigation as disabled or «قريبًا» titles, until they are built.

| Planned | Application | Concept | Status |
|---|---|---|---|

## Decisions

An owner decision carries the owner's quoted words and the date of the message. Anything the
agent or the architect suggests is a proposal until the owner approves it explicitly.

| Date | Decision or proposal | Source |
|---|---|---|
