# Tags

**Status (2026-12-26): built and checked locally, not in production.** Ships in the same migration as [projects](projects.md) and [vendors](vendors.md). The exact contract is `src/graphql/schema.graphql`. The website doesn't use it yet.

## Decided
- **Taggable:** projects, vendors, documents and transactions. Not people or units: any signed-in user could see labels like "late payer".
- Tags replace a category on projects. `Transaction.category` stays, optional, for the accountant.
- Tags can change on transactions already sent to the accountant: they're the building's own labels.

## Model
- **`tags`:** `name` (unique, ignoring case), `description?`, `archived_at?`.
- **`taggings`:** `tag_id`, and exactly one of `project_id`, `vendor_id`, `document_id`, `transaction_id`.

**Why one table with a column per model:** real foreign keys, so the database checks each record exists and removes its tags with it, without triggers. A text list on each record splits into "Roof" and "roof", and is hard to rename. Type + id can't have foreign keys. Another taggable model needs one more column here, plus the enum value and a `tags` field.

## Rules
- Only admins create, change and assign tags. Anyone who can see a record sees its tags, and any signed-in user can list all tags, so names shouldn't be private.
- Renaming a tag renames it everywhere.
- An archived tag stays on the records it's on, but can't be added to others.
- A tag in use can't be deleted; archive it.
- Deleting a record removes its tags. Editing a group keeps the tags of the transactions that stay.
- A reversing group starts without tags.

## API
- `tags(filterByStatus)`, and `tags` on Project, Vendor, Document and Transaction.
- `tagIds` on `projects`, `vendors`, `documents` and `transactionGroups`: only records with **all** of these tags. For groups, one of its transactions must have them all.
- `createTag`, `updateTag`, `archiveTag`, `unarchiveTag`, `deleteTag`.
- `setTags(type, id, tagIds)` replaces a record's tags and returns them.
