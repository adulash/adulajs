# ADR 060 — Related records in the record dialog

Date: 2026-12-12. Status: accepted. It implements item 2.4 of the integrated-applications plan
(issue #241): «قوائم مرتبطة داخل نافذة السجل … عبر الصلاحيات نفسها». The response shape for a
hidden or missing parent follows the owner's decision on #234 (2026-12-10): no existence
oracle. The other details are the security architect's decisions under that plan.

An application showed a record's linked records of another resource (an employee's leaves, a
supplier's evaluations) only by writing its own page, or by declaring an inline `hasMany`,
which is meant for lines owned and saved with the parent form. Records with a life of their
own had no place in the parent's dialog.

## Decisions

1. **Declaration.** The dependent resource marks its link: a `belongsTo` field takes
   `related: { label }`, and the target's record dialog shows a section with that label. The
   declaration lives on the dependent side, so a module adds a section to another module's
   resource without changing it. Only `belongsTo` fields accept it, the label is validated as
   any label, and the registry refuses a `related` link that repeats an inline `hasMany` of the
   target over the same foreign key.
2. **The list option.** `list(..., { related: { field, id } })`, and `?related[field]=id` on the
   list route, the export and the count, narrow the dependent's normal list to the records
   linking to one parent. The filter is applied before, and in addition to, the list's
   authorization (rules, relation conditions of ADR 059, organization scope); it never
   replaces or widens any of them.
3. **Authorizing the filter.** The option is accepted only on a `belongsTo` field declared
   `related` (422 `E_FILTER` for any other field), which the actor may view at the field level
   and by rule (403 `E_FIELD_FORBIDDEN` otherwise). The
   parent must be a record the actor may view through its own resource's read path; a parent
   the actor cannot see, a parent that does not exist, a malformed id and an actor without the
   parent resource's view permission all answer the same 404 (`E_NOT_FOUND`, the same message).
   A query built with the option but without this check throws.
4. **Field rules.** When a conditional field rule decides, record by record, whether the actor
   may read the link field, the filter is refused (403 `E_FIELD_FORBIDDEN`) and no section is
   sent: leaving those rows out of a page would still let the count, the export limit and the
   cursor reveal links the list hides.
5. **Sections.** `details()`, `record()` and the record page carry `relatedRecords`: one section
   per dependent resource and field, built by calling `list()` with the option, newest first
   by `id` whatever the dependent's default sort, at most `RELATED_SECTION_LIMIT` (10) rows, with the page's permissions and title rows,
   `hasMore`, and `canCreate` (create granted on the resource and the link field, the field in
   the form and not a sequence). A section is omitted when the actor cannot view the dependent
   resource or its link field. The payload key is `relatedRecords`; `related` already names
   the title rows of every list and record.
6. **Interface.** The record dialog renders each section after the inline lines, deferred with
   the other details. A row's first cell opens its record as a page, so Back returns to the
   parent. «عرض الكل» opens the dependent's list with `?related[field]=id`, shown as a
   removable chip. «إضافة سجل» opens its create form with `?defaults[field]=id&return=related`,
   which the editor authorizes as any default.
7. **Returning to the parent.** After that create saves, the form returns to the parent record
   opened over its list. The address carries only the fixed token `return=related`, never a
   path: the target is the `related` belongsTo field's own resource and the id is the default
   the server authorized (`relatedReturn` in the UI registry). Any other `return` value
   (an absolute URL, `//host`, a scheme, a path), a field without `related`, or two defaults are
   ignored, and the form ends as any create does, on its own list. There is no open redirect.

## Consequences

The section is the dependent's list, so anything that narrows the list narrows the section.
No new endpoint exists: the filtered list is the list. An application that needs more than ten
rows in the dialog, or another order, writes its own page as before.
