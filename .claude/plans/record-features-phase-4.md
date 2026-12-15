# Phase 4: record features (#272, ADR 063)

Goal: `defineResource({ features })` lists the record features a resource offers. The UI shows only those, and the kit services refuse the rest. Without `features`, nothing changes.

## Keys

comments, follow, tags, assignments, history, activity, print, savedViews, import, export.

## Kit

1. types.ts: add `RecordFeature`, `RECORD_FEATURES`, and `features?` on Resource and ResourceInput. defineResource rejects unknown and duplicate keys.
2. `hasFeature(resource, feature)` and `assertFeature` (AdulaError 404 `E_FEATURE_DISABLED`).
3. describe(): `features` is the resolved list, and `exportable` follows `export`.
4. Refusals:
   • RecordCollaboration: comment, edit and delete need comments; follow needs follow; setTags and tagOptions need tags. state() empties the disabled parts and adds `features`, and throws when none of comments, follow, tags or history is on. The follower listener skips a resource without follow.
   • Assignments: assign, create and forRecord need assignments.
   • PrintTemplates: available, print and preview need print.
   • SavedViews: save needs savedViews, and list returns [].
   • ImportBatches: targets excludes the resource, and template and create need import. OpenAPI importable follows.
   • export and exportXlsx need export. The list `?tag=` filter and tagNames need tags.
   • details() and record() omit `activity`, and ResourceService.activity refuses. The audit writes are unchanged.
5. Tests: packages/adula/tests/record_features.spec.ts.

## UI (packages/ui/registry/ui)

Gate on `description.features`: the record-collaboration tabs and buttons, assignments, print, the activity block, SavedViewsBar, import, and export.

## Reference consumer

staff_leaves declares features, with the reasons in docs/domain-model.md. Add functional and browser tests.

## Docs

ADR 063, docs/resources.md and the Arabic copy, the domain architect skill, the CHANGELOG, implementation-status, capabilities, the api snapshot, and docs:reference.
