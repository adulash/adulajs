# ADR 062 — Related columns across one belongsTo

Date: 2026-12-13. Status: accepted. It implements item 2.5 of the integrated-applications plan
(issue #262): «أعمدة من سجل مرتبط بمستوى واحد … بدل نسخ المنشأة».

## Owner decision

Asked whether a reader who may not view an employee may still see that employee's field in
the leave list, the owner answered on 2026-12-13: «مدير المنشأة يرى موظفيه، ومدير القسم او
الاقليم يرى منشآت وملفات موظفيه». Visibility follows the organization hierarchy. A related
column shows a value only when the reader may view the linked record and its field through
the linked resource's own authorization. No path lets a developer declare a value visible
beyond it.

## Decisions

1. **Syntax.** `list` and `show` accept `'<belongsTo>.<field>'` across exactly one
   `belongsTo` of the resource: `list: ['employee', 'employee.jobTitle']`. `form`, `hidden`
   and `serialize` do not.

   `defineResource` keeps `list` and `show` as the resource's own field keys, and stores the
   declared order in `listColumns` and `showColumns`. Every existing reader of `list` and
   `show` therefore keeps working unchanged: serialization, exports, print templates and
   OpenAPI.
2. **What a column may show.** The registry refuses, at registration:
   - a target field the target resource does not itself serialize (`serialize`, or its `list`
     and `show`);
   - a target field of a type that cannot display without another lookup. Allowed types:
     string, text, email, phone, url, integer, decimal, money, percent, date, datetime,
     boolean, enum.
3. **Authorization.** The value comes from the related rows that lists and details already
   load for each `belongsTo`. Those rows pass through the target's `accessibleBy`: its rules,
   its relation conditions (ADR 059) and its organization scope. They are then serialized with
   the target's field rules and permission levels. The reader must also be allowed to read the
   link field itself.

   So a related column reveals nothing that the `related` payload did not already carry. A
   hidden linked record, a deleted one and a field the reader may not read all leave the row's
   key absent, and clients show «غير متاح». An empty link shows an empty value.

   Inline children, exports, and the record a create, update or amend returns carry the same
   values through the same path, read with the writer's own rules, so a saved record matches
   its details.
4. **Loading.** One query per relation per page, the query that loads `related`. There is no
   per-row query.
5. **Not a query key.** Related columns are display-only in this release: no sort, filter or
   search. `describe()` sends each column as a field with `relatedColumn: { link, field,
   resource }`, `sortable: false` and `filterable: false`. The column is placed right after
   its link and follows the link's visibility. A sort or filter on it is refused (422).
6. **Interface.** The generated list and details render the target field's type. They show
   «غير متاح» when the key is absent; in details, the field stays in place rather than
   disappearing.

## Consequences

An application shows a linked record's field without copying it, and the copy no longer
drifts. Readers who may not view the linked record see «غير متاح», exactly as for a record
that no longer exists.

Issue #148 asked to show a parent's title to readers who may not view the parent. The owner's
hierarchy decision rules that out, so #148 is closed as not planned with that reason.
