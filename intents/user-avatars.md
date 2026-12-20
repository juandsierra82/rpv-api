# Person avatars

**Status (2026-12-20):** AWS and API done, tested locally against the dev bucket (19 checks: presign, S3 size and type limits, path ownership, 401/200 on `/files/avatars`, old photo deleted on replace and on null, nothing in the production bucket, CORS only from the allowed origin). Not deployed yet. The frontend is next.
- The API, AWS and docs work is done by the agent working in rpv-api.
- The frontend is done separately by the frontend agent, working from the "Frontend" section below.
- The API contract in this file is the agreement between them: change it here first if either side needs something different.

## Context
- Admins need to add photos (avatars) to people, owners first. This is the **first admin mutation tested end to end** (`updatePerson`).
- **No migration is needed:** `people.photo_url` already exists, and `photoUrl` is already in the GraphQL `Person` type and in `UpdatePersonInput`.

**Decided by the user:**
- **Upload a file, without the image passing through the API.** The API gives a one-time upload permission, the browser uploads straight to S3, and then the API saves the URL in the database.
- **A new Admin → People section.** It lists people with name, email, phone and basic info, and each card has a drag-and-drop or click-to-choose image area.
- **A separate dev bucket.** Local development and production shared `royalpalmvillas-org` until now, so a local test upload would have landed in production. Local gets `royalpalmvillas-org-dev`.

## Flow
1. **Shrink:** the admin drops or chooses an image, and the browser shrinks it to at most 512 px. It's saved as WebP, or JPEG when the browser can't encode WebP (older Safari).
2. **Ask for permission:** `createPersonPhotoUpload(personId, contentType)` (admin only) returns a presigned S3 POST: a URL, form fields, and a `photoPath`.
   - It's valid for 5 minutes, for one object `files/avatars/<personId>/<uuid>.<ext>`, with exactly that content type, at most 2 MB, and only over HTTPS.
3. **Upload:** the browser POSTs the file to S3 directly, with a progress bar.
4. **Save:** `updatePerson(id, { photoUrl: photoPath })`.
   - The API checks that the path belongs to that person and that the file really is in S3. Then it saves the path and deletes the person's previous avatar file.
   - `photoUrl: null` removes the photo and deletes its file.
5. **Show:** `photoUrl` comes back as a full URL on the API's address. The image is served by `/files/*` behind sign-in, so the frontend loads it with the token, like PDFs.

## API contract
```graphql
"One form field of a presigned S3 upload."
type UploadField {
  name: String!
  value: String!
}

"A one-time permission to upload one photo straight to S3."
type PhotoUpload {
  "POST the file here as multipart/form-data: every field in `fields`, in order, then the file last, as the field `file`."
  url: String!
  fields: [UploadField!]!
  "After S3 answers 204, save it with updatePerson(id, input: { photoUrl: photoPath })."
  photoPath: String!
  "The permission stops working at this time (5 minutes)."
  expiresAt: DateTime!
}

type Mutation {
  "Admin accounts only. Permission to upload a photo for this person. contentType: image/webp, image/jpeg or image/png; the file must be 2 MB or less."
  createPersonPhotoUpload(personId: ID!, contentType: String!): PhotoUpload!
}
```

**Errors from `createPersonPhotoUpload`:**
- BAD_USER_INPUT for an unknown person, an unsupported content type, or uploads not set up (`FILES_STORAGE=local`)
- FORBIDDEN for non-admins, from `authPlugin`, like every mutation

**The upload to S3:** `fetch(url, { method: 'POST', body: formData })`, or `XMLHttpRequest` for progress. No Authorization header and no credentials.
- **Success** is HTTP **204** with an empty body.
- **Rejected** is HTTP 403 or 400 with an XML body: too large, wrong type, or expired.
- Constants for the frontend: max size `2 * 1024 * 1024` bytes; accepted types `image/webp`, `image/jpeg`, `image/png`.

**`updatePerson(id, input: { photoUrl })`** (already exists; admin only). `photoUrl` accepts:
- `null`: removes the photo
- the `photoPath` from `createPersonPhotoUpload` for **the same person**
- an external `https://` URL, as before

It answers BAD_USER_INPUT when the path belongs to another person, or the file wasn't uploaded. It returns the `Person`.

**Reading photos:**
- `Person.photoUrl`, and the `photoUrl` on board members, unit owners and unit residents, are full URLs for uploaded photos:
  - `http://localhost:4000/files/avatars/<personId>/<uuid>.webp` locally
  - `https://royalpalmvillas.org/files/avatars/…` in production
- External URLs are returned unchanged.
- `GET /files/avatars/...` needs `Authorization: Bearer <token>`: 401 without one, 404 if missing.

**The People list:** use the existing `people` query, which is ordered by name:
```graphql
people { id name email phone photoUrl isOwner isTenant ownedUnitNumbers residenceUnitNumbers }
```

## AWS (all $0)
- **New bucket `royalpalmvillas-org-dev`,** for local development only, with the same security as production:
  - public access blocked, owner-enforced, SSE-S3 encryption, an HTTPS-only policy
  - unfinished uploads cleaned up after 7 days
  - the 3 local PDFs copied to `files/`
- **CORS:** each bucket allows `POST` from exactly one origin, with no credentials.
  - production `royalpalmvillas-org`: `https://royalpalmvillas.org`
  - dev `royalpalmvillas-org-dev`: `http://localhost:5173`
- **Credentials:**
  - Locally the API signs uploads with the developer's AWS sign-in (`AWS_PROFILE=rpv`).
  - In production it uses the bucket user `/rpv/rpv-api-files`, which already may write and delete `files/*`.

## API work (rpv-api)
- **`src/fileStore.ts`:** an S3 storage object with one client:
  - `createUpload` (presigned POST with `@aws-sdk/s3-presigned-post`; conditions on size and content type)
  - `exists` (HeadObject) and `remove`
  - It's in the GraphQL context as `fileStorage` (null with `FILES_STORAGE=local`).
- **`resolvers/people.ts`:**
  - `createPersonPhotoUpload`
  - the `updatePerson` photo checks, and deleting the old file
  - `Person.photoUrl` as a full URL
- **Shared helper `fileUrl(path, apiUrl)`,** taken from `Document.url`, also used for the board and contact `photoUrl` (`resolvers/personFields.ts`).
- **Config:**
  - local `.env` and `.env.example` use `S3_BUCKET=royalpalmvillas-org-dev`; production keeps `royalpalmvillas-org`
  - `yarn files:sync:dev` and `files:sync:prod` replace `files:sync`
- **Docs:** README, `deploy/README.md`, and `deployment-plan.md` (bucket split, CORS).

## Frontend (rpv-frontend)
- **GraphQL documents:** `src/graphql/people.ts`
  - `ADMIN_PEOPLE_QUERY` (fields above)
  - `CREATE_PERSON_PHOTO_UPLOAD_MUTATION`
  - `UPDATE_PERSON_PHOTO_MUTATION` (`updatePerson(id, input: { photoUrl })` returning `id photoUrl`)
  - then `yarn codegen` once the local API has the new schema
- **`src/utils/resizeImage.ts`:**
  - `createImageBitmap`, then a canvas at most 512 px on its longest side, then `toBlob('image/webp', 0.85)`, falling back to `image/jpeg`
  - a clear error for files it can't read, e.g. HEIC outside Safari: "Couldn't read this image. Use a JPG, PNG or WebP."
- **`src/hooks/usePersonPhoto.ts`:**
  - upload: resize → `createPersonPhotoUpload` → S3 POST with progress → `updatePerson`
  - remove: `updatePerson(photoUrl: null)`
  - status (idle, resizing, uploading with percent, saving, error), with the API or S3 errors as readable messages
  - the Apollo cache updates from the mutation result
- **`src/components/PhotoDropzone/`:**
  - the drop area is also a button that opens `<input type="file" accept="image/*">`
  - a drag-over state, a preview, a progress bar (`role="progressbar"`), "Remove photo", and errors in `role="alert"`
  - keyboard accessible, visible focus, targets 44 px or larger
- **`src/pages/AdminPeoplePage.tsx` at `/admin/people`:**
  - a search box (name, email, unit number)
  - person cards: avatar with dropzone, name, email, phone, "Owner of 203 · Lives in 203", with owners first, then by name
  - loading, error and empty states
  - mobile first, with an intrinsic grid
- **Admin navigation:** links between "Sign-in links" (`/admin`) and "People" (`/admin/people`); the route goes under `RequireAuth` → `RequireAdmin` in `App.tsx`.
- **`Avatar`:** a photo on the API's address (origin of `env.graphqlUrl`, path starting `/files/`) loads through `useAuthorizedFileUrl(url, { requiresAuth: true })`, showing the initials icon while loading or on error. Other URLs work as before.

## Order
1. AWS: the dev bucket, the PDFs, CORS on both buckets.
2. API, tested locally against the dev bucket.
3. Frontend, which can start in parallel against the contract above. Run codegen once the API is ready.
4. The user commits. Deploy the backend, then the frontend.
5. Separately, the CloudFront DNS switch is still pending (distribution `E8Z18TIW43UM4` is ready).

## Verification
- **Checks:** both repos pass `yarn typecheck`, `lint` and `format:check`; the frontend also `yarn build`. No tests unless the user asks. Likely affected: `people.test.ts`, `Avatar.test.tsx`, `AdminPage.test.tsx`.
- **API, locally:**
  - bad type or unknown person rejected; non-admin FORBIDDEN
  - presigned POST of a small WebP gives 204, with the object in the **dev** bucket; files over 2 MB or with the wrong type are rejected by S3
  - `updatePerson` with another person's path or a missing file is rejected
  - `/files/avatars/...` gives 401 without a token and 200 with one
  - replacing or clearing the photo deletes the old file
  - nothing lands in the production bucket
- **Browser, locally:**
  - Admin → People lists and searches people
  - drag-and-drop and click both upload, with progress
  - the avatar shows on the card, the board and contact cards; remove works
  - checked at 320, 375, 768, 1024 and 1280 px
- **Production:** one real photo, start to finish; uploads work only from `https://royalpalmvillas.org`.
