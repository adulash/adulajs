# ADR 063 — Resources choose their record features

Date: 2026-12-15. Status: accepted. This implements Phase 4 of the integrated-applications plan (issue #272):

- 4.1: «تعرض الواجهة المزايا المفعلة فقط، وترفض واجهة البرمجة ما لم يفعّله التعريف».
- 4.2: the activity log always records.
- 4.3: the owner's decision of 2026-12-08, «المعماري يقرر»:
  - the domain architect chooses each resource's features and writes the reason for each;
  - an existing system keeps its current behaviour until its architect declares them.

Every resource used to offer every record feature: comments, follow, tags, assignments, change history, the activity panel, print, saved views, import and export. A leave request showed print and import buttons it never needed, and its HTTP routes accepted tags and assignments. The application could hide a button in its own copy of the interface, but not refuse the feature.

## Decisions

1. **Declaration.** `defineResource({ features })` lists the record features the resource offers, from ten keys:
   - `comments`, `follow`, `tags`, `assignments`;
   - `history` (field change history) and `activity` (the activity panel);
   - `print`, `savedViews`, `import`, `export`.

   `defineResource` refuses an unknown key and a key listed twice. `features: []` offers none.

2. **Compatibility.** Without `features`, a resource offers all ten, so a system that upgrades behaves exactly as before. This is why the change is a minor release. `featuresOf`, `hasFeature` and `RECORD_FEATURES` are public.

3. **The services refuse, not only the interface.** Each kit service refuses a feature its resource does not offer with 404 `E_FEATURE_DISABLED`. Applications declare their own routes, so the refusal must sit where every route ends:
   - **`RecordCollaboration`:**
     - comments, edits, deletions and mentions need `comments`;
     - `follow` needs `follow`, and without it a comment neither adds its author as a follower nor notifies followers;
     - tags and tag suggestions need `tags`;
     - `state()` leaves the disabled parts empty and is refused when none of comments, follow, tags or history is offered.
   - **`Assignments`:** `assign` and `forRecord` need `assignments`.
   - **`PrintTemplates`:** `available`, `print`, `recordPrinted`, and saving or previewing a template need `print`.
   - **`SavedViews`:** `save` needs `savedViews`, and `list` returns none.
   - **`ImportBatches`:** its targets, templates, batches and starts need `import`. The OpenAPI document omits the import paths, and the list's `tag` parameter when `tags` is not offered.
   - **Export:** CSV and XLSX need `export`.
   - **The list:** the `tag` filter and tag names need `tags`.
   - **`ResourceService.activity`:** needs `activity`; details and the record page return an empty `activity`.

   Every check sits next to the service's own authorization, so a refusal never replaces a permission check and never widens access.

4. **What stays.**
   - **Logs:** the activity log, the field history rows and the audit trail record every write whatever the resource offers (4.2). `activity` and `history` only decide what users see.
   - **Workflow approval tasks:** they are created through `Assignments.create`, not `assign`, so they stay on a resource without `assignments`; My tasks lists them.
   - **Stored data:** saved views and tags already stored are kept, so offering the feature again restores them.

5. **The interface.**
   - `describe()` sends `features`, and `exportable` follows `export`. `RecordCollaborationState` sends the panel features it serves.
   - The generated record dialog mounts:
     - print, assignments and activity only when offered;
     - the collaboration panel when one of its four features is offered, and inside it only those parts.
   - The list shows saved views and import only when offered.
   - A description without `features`, sent by an earlier server, means all of them.

6. **The domain model.**
   - For a resource that declares `features`, the Record features column of `docs/domain-model.md` must name each declared feature in backticks with its reason.
   - The `domain.model` doctor check fails when the column and the definition differ.
   - "Defaults" stays valid for a resource that declares none.

## Consequences

- The reference `leave_requests` declares `comments`, `history`, `activity`, `savedViews` and `export`, with the reasons in its domain model. Functional and browser tests show:
  - its dialog without follow, tags, assignments or print;
  - its list without import;
  - its routes refusing those features;
  - a supplier, which declares no features, keeping them all.
- A system upgrading from 2.x keeps its behaviour. Its architect reviews each resource and declares `features` when the owner wants a narrower record.
