# Board and roles

**Status (2026-12-20):** roles, assignments with service dates, and the `board` query are implemented and seeded. Minutes are planned only (see the end).

## Context
The frontend's board page reads made-up placeholder data (`rpv-frontend/src/mock-data/board.ts`, with name, title, unit, email and phone). People need positions such as President or Treasurer, and new kinds will come later (committee members, …).

**Approach:** a `roles` table plus a `person_roles` link table.
- **Why a table, not an enum:** a new role (e.g. `COMMITTEE_MEMBER`) is a row, not a schema change.
- **Why a link table:** a person can hold several roles, and each term keeps its service dates.

## Decisions (user, 2026-12-20)
- **MEMBER is not stored.** Membership comes from owning a unit (`unit_owners`), shown as `Person.isMember`.
- **Service dates:** each assignment has an optional `serviceStart` and `serviceEnd`.
  - A person serves now when `serviceStart` is empty or ≤ today, and `serviceEnd` is empty or ≥ today.
  - Ending a term means setting `serviceEnd`; the record stays as history.
- **Rules enforced by the API:**
  - board roles require the person to own a unit
  - at most one current holder of President, VP and Treasurer (`maxHolders`)
- **Current board, as seeded:**
  - President: Juan D Sierra (304)
  - Treasurer: Jeremy Sapienza (203)
  - Associates: Albert Ruder (204, listed as "Alberto"), Jake Maya (306) and Stan Mincer (303)
  - There's no VP and no building supervisor yet.
  - Service dates aren't known yet, so they're empty.

## Data model
- **`Role` (`roles`):**
  - `code` (unique)
  - `name` (shown as the title)
  - `description`
  - `isBoard`
  - `maxHolders?` (empty means no limit)
  - `sortOrder`
- **`PersonRole` (`person_roles`):**
  - `personId` → Person; deleting the person deletes their assignments
  - `roleId` → Role; a role can't be deleted while it's assigned
  - `serviceStart?`, `serviceEnd?` (dates)

| Code | Name | Description | Board | Max holders | Sort order |
|---|---|---|---|---|---|
| `BOARD_PRESIDENT` | President | President of the board | yes | 1 | 1 |
| `BOARD_VP` | Vice President | Vice president of the board | yes | 1 | 2 |
| `BOARD_TREASURER` | Treasurer | Treasurer of the board | yes | 1 | 3 |
| `BOARD_ASSOCIATE` | Associate | Member who has a seat on the board | yes | none | 4 |
| `BUILDING_SUPERVISOR` | Building Supervisor | The building's supervisor and point person | no | none | 5 |

## GraphQL
- **`Role`:** `id code name description isBoard maxHolders sortOrder`, and `holders(current: Boolean = true)`
- **`RoleAssignment`:** person and role details on the record itself, like `UnitOwner`:
  - `id personId name email phone photoUrl unitNumbers`
  - `roleCode roleName isBoard serviceStart serviceEnd isCurrent`
  - `role`, `person`
- **`Person`:** `isMember` and `roles(current: Boolean = true)`
- **Queries:**
  - `roles`, `role(code)`
  - `board(asOf: Date)`: board seats serving on that day (default today), ordered by role `sortOrder`, then name. Returns `BoardMember`, a flat type with the frontend's `BoardMember` field names (`id name title unit email phone photoUrl`), plus `personId roleCode unitNumbers serviceStart serviceEnd person`.
  - `boardMember(id)`: one seat; null when the id isn't a board-role assignment.
- **Mutations:**
  - `createRole`, `updateRole`, and `deleteRole` (`CONFLICT` while assigned)
  - `assignRole(input: { personId, roleCode, serviceStart, serviceEnd })`
  - `updateRoleAssignment(id, { serviceStart, serviceEnd })`
  - `removeRoleAssignment(id)`, which deletes the record (use it for mistakes, not for ending a term)
- **Validation:** inside a transaction, on assign and on update.
  - `BAD_USER_INPUT`:
    - an unknown role code or a missing person
    - `serviceEnd` before `serviceStart`
    - a board role and the person owns no unit
  - `CONFLICT`:
    - `maxHolders` already reached by holders whose service overlaps
    - the same person already holds the same role for an overlapping period

## Not covered
- **Losing ownership later:** board membership isn't re-checked if someone stops owning a unit after being assigned.
- **Roles don't grant permissions yet:** `users.isAdmin` is still separate.

## Minutes (planned, not implemented)
Board meeting minutes become **documents**, filed under a path per year. No new table is needed.

- **Path:** `board-minutes/<year>`, e.g. `board-minutes/2027`. Folder names come from the path, so `documentFolders(namespacePrefix: "board-minutes")` returns one folder per year ("2027", "2026", …).
- **One minutes file:** a `FILE` document, title e.g. "Board Meeting – 2027-01-14". The PDF is stored at `storage/files/board-minutes/2027/2027-01-14.pdf` and served at `/files/board-minutes/2027/2027-01-14.pdf`.
- **Agendas or attachments:** use `sections` on the minutes document, or sibling documents in the same folder.
- **Needed when this is built:**
  1. **Meeting date:** an optional `documentDate` on documents, so minutes sort and filter by meeting date instead of title. This is also useful for bylaw effective dates.
  2. **Upload:** a mutation that stores the PDF in `FILES_DIR` under the document's path. Today, files only arrive through the seed.
  3. **Folder order:** newest year first for `board-minutes` (folders currently sort alphabetically, oldest first).
  4. **Who can see minutes:** owners only, or everyone logged in. This waits on the visibility and roles decisions.
- **Seeding:** add minutes PDFs to `data-assets/` and list them in `local-seeds/seed.json` like the other FILE documents.
