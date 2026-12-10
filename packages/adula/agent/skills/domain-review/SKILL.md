---
name: domain-review
description: Review a change against docs/domain-model.md and the decision ladder as an independent reviewer of the domain architect's decisions before merging.
---

Run as a reviewer that did not write the change. Read `docs/domain-model.md`, the output of
`node ace adula:capabilities`, GAPS.md and the diff. Check, citing file and line:

- `node ace adula:doctor` reports no `domain.model` failure: every registered resource is in
  the Resources table and no concept has two owner resources.
- Every new application, resource and page records its decision ladder rung and why each
  earlier rung is not enough, and the reasons hold: existing data shown in a new place, a field
  in the owner resource, or a page or resource in an existing application would not suffice.
- A new concept has one owner application and resource; an existing concept is referenced
  (`belongsTo`, `user`) and never stored again.
- A field that repeats a value of another resource cites a registered GAPS.md entry that
  justifies it; otherwise it is blocking.
- A raw read of another application's tables is recorded under Application interfaces of the
  owner. Once `node ace adula:capabilities` lists declared application interfaces, such a read
  outside the owner's declared interface is blocking.
- Any workaround of an AdulaJS limit carries its GAPS.md number; otherwise it is blocking.
- Each new resource lists its record features with a reason for each one.
- No navigation title is disabled or «قريبًا»; planned pages stay in the model.
- "Owner decision" appears only with the owner's quoted words and the date; anything else is
  marked as a proposal. A change of a concept's owner has the owner's recorded approval.

Verdict: accept, or a numbered list of blocking findings, each with the rung or owner the
change should use instead.
