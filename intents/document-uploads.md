# Document uploads, archiving and deleting

**Status (2026-12-21):** **built on the API and checked locally.**
- **Done:** the upload mutation, archiving, status filters, kept deletes and safe file serving.
- **Database:** the two new `documents` columns are folded into `0_init`, and the local database was rebuilt (counts unchanged).
- **Checked:**
  - 31 end-to-end checks against a local API and the dev bucket
  - 417 unit tests
- **Still to do:** the production reset and the deploy (with the other pending `0_init` changes), and the frontend work.

## Decided by the user
- **Admins upload documents from the site, of any file type.** Each file is limited to **25 MB**.
- **The API never deletes files from S3.** A replaced file stays in the bucket too.
- **Deleting a document only marks it deleted** (`deleted_at`). The API then treats it as gone everywhere, and clients can't tell it was kept (see "API internals").
- **Documents can be archived** (`archived_at`), like people: hidden from lists by default, and shown on request.

## How an upload works
It's the same pattern as avatars ([`user-avatars.md`](user-avatars.md)): the file goes straight from the browser to S3, never through the API.
1. **Ask for permission:** `createDocumentUpload({ fileName, contentType, sizeBytes })`. The answer has an S3 `url`, the form `fields`, a `filePath` and `expiresAt` (15 minutes).
2. **Upload:** POST `multipart/form-data` to `url`: every field in `fields`, in order, then the file last, as `file`. S3 answers 204.
3. **Save:** `createDocument({ kind: FILE, url: filePath, ... })`, or `updateDocument(id, { url: filePath })` to replace the file of an existing document.

## API contract
```graphql
"Which documents a list includes, by archive status."
enum DocumentStatus { ACTIVE ARCHIVED ALL }   # ACTIVE is the default everywhere

type Document {
  # ...existing fields
  "When the document was archived; null while active."
  archivedAt: DateTime
}

input CreateDocumentUploadInput {
  "The file's name. Kept (made URL-safe) so downloads get a sensible name."
  fileName: String!
  "File.type from the browser. Any type; empty or missing means application/octet-stream."
  contentType: String
  "File.size: 1 to 26214400 (25 MB)."
  sizeBytes: Int!
}

type DocumentUpload {
  url: String!
  fields: [UploadField!]!
  "Save this as the document's url (kind FILE) once the upload is done."
  filePath: String!
  expiresAt: DateTime!
}

type Query {
  documents(namespacePrefix: String, filterByStatus: DocumentStatus = ACTIVE): [Document!]!
  documentFolders(namespacePrefix: String, filterByStatus: DocumentStatus = ACTIVE): [DocumentFolder!]!
  resourceDocuments(resourceType: DocumentResourceType!, resourceId: ID!, type: DocumentType,
                    filterByStatus: DocumentStatus = ACTIVE): [Document!]!
  "Archived documents included; null when there is none."
  document(id: ID!): Document
}
# Unit.documents, Person.documents, Building.documents and Committee.documents also take
# filterByStatus: DocumentStatus = ACTIVE.

type Mutation {
  createDocumentUpload(input: CreateDocumentUploadInput!): DocumentUpload!
  "Removes the document. Afterwards it appears nowhere, and its id answers NOT_FOUND."
  deleteDocument(id: ID!): Document!
  "Hides it from lists. archivedAt defaults to now, can't be in the future; re-archiving keeps the first date."
  archiveDocument(id: ID!, archivedAt: DateTime): Document!
  unarchiveDocument(id: ID!): Document!
}
```

**Errors:**
- **`createDocumentUpload`:** BAD_USER_INPUT when the size is over 25 MB or below 1 byte, or the type isn't `type/subtype`.
- **`createDocument` / `updateDocument` with a `/files/...` url:** BAD_USER_INPUT unless it's a `filePath` from `createDocumentUpload` whose upload has finished. Outside links (kind LINK) aren't checked. An unchanged url isn't re-checked, so the seeded bylaws keep working.
- **A deleted or unknown document id:** NOT_FOUND ("Record not found.") from `updateDocument`, `deleteDocument`, `archiveDocument`, `unarchiveDocument` and the section mutations.
- **Who:** admins only, like every mutation.

**Opening files:**
- Files are served at `/files/...` and need the Bearer token, as before.
- PDF, PNG, JPEG, GIF, WebP and plain text open in the browser.
- **Every other type downloads** (`Content-Disposition: attachment`). Files come from the site's own address, so this stops an uploaded HTML or SVG file from running as part of the site. Every file is also sent with `X-Content-Type-Options: nosniff`.

## API internals (not part of the contract)
**Kept deletes:**
- `deleteDocument` sets `documents.deleted_at`. The row, its sections and its file all stay.
- **Hidden everywhere:** every list, `document(id)`, the per-request batch loader and the "has documents" check before deleting a unit, person, building or committee all leave deleted documents out.
- **Mutations:** each one answers exactly as for an id that never existed.
- **Restoring:** only through the database (clear `deleted_at`); there is no API for it.

**Other details:**
- **Paths:** uploads live at `files/documents/<uuid>/<safe file name>` in the bucket. Nothing in the API deletes them.
- **Code:** `src/graphql/resolvers/documents.ts` (`notDeleted`, `documentStatusWhere`, `withStatus`, `liveDocument`, `createDocumentUpload`, `checkStoredFile`, `safeFileName`); serving rules in `src/fileStore.ts` (`opensInBrowser`).
- **AWS:** nothing new. The API's user can already write `files/`, and both buckets already allow browser POST uploads from the site's address (CORS).

## Frontend (rpv-frontend)
Built by the frontend agent from the "API contract" above.
- **Upload:**
  - a file picker or drop zone with no type restriction
  - check the 25 MB limit before asking for permission
  - progress while uploading to S3, then `createDocument` or `updateDocument` with `filePath`
  - if the upload fails, nothing is saved
- **Adding a folder (2026-12-22, built in rpv-frontend, no API change):** File | Folder | Link on the committee documents form (`AddFolder.tsx`, `utils/pickedFiles.ts`).
  - Choose or drop a folder, or several files; subfolders become the path (`Minutes/2027/Jan.pdf` → `minutes/2027`), optionally inside another folder.
  - One type for all; titles come from the file names and can be edited first.
  - Up to 100 files at a time, 3 uploading at once (each takes two API requests, within the 600 per 5 minutes limit). System files are left out, and repeated titles get a warning.
  - Each file is saved on its own; failed ones stay listed to try again.
- **Nested folders (2026-12-22):** folders show inside their parents, from the path (`minutes/2027` inside Minutes).
- **Edit mode (2026-12-22, `DocumentManager.tsx`):**
  - pencil (title, type, description) and trash on the right of each document
  - documents are dragged to reorder them or into another folder; only the changed `sortOrder` / `namespacePrefix` values are saved
  - dropped outside every folder: asks for a new folder's name. Dropped in a folder that has others inside: asks whether to leave it there or create a folder inside
  - folders exist only through their documents: they can't be moved, created empty or deleted for now (the user's decision), and one that loses its last document disappears
  - the add form only shows in edit mode, under the "Edit documents" button
- **Word and Excel previews (2026-12-22, `OfficePreview.tsx`):** `.docx` files are converted in the browser with `docx-preview` (sandboxed frame), `.xlsx` and `.xls` with SheetJS (`xlsx`; values as Excel shows them, no styles). SheetJS is installed from cdn.sheetjs.com at an exact version: the npm copy is unmaintained and has known vulnerabilities, so never switch to it, and check that site for updates. Other Office formats (e.g. `.doc`) only download.
- **Lists:** `filterByStatus` is ACTIVE by default. Admin screens can offer "Archived" (`ARCHIVED`) or "All".
- **Actions:** **Archive** or **Unarchive**, and **Delete** (confirm first: "Delete this document? This can't be undone."). After delete, remove it from the cache. NOT_FOUND means it's already gone: refresh the list.
- **Accessibility and responsive:** as in AGENTS.md (keyboard-usable drop zone, 44 px targets, checked from 320 px).
