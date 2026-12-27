# Invites: giving people their own sign-in

**Status (2026-12-21):** **built on the API; AWS is set up.**
- **Done:**
  - the three mutations and `Person.access`
  - archived people can't sign in
  - the AWS setup (see "AWS" below)
- **Checked:** locally with mock sign-in, which sends no email. All the invite, resend and remove cases passed, and `access` for 37 people takes 6 queries.
- **Still to do:** deploy the backend, then send one real invite to a test address and sign in with it.
- The API, AWS and docs are done by the agent working in rpv-api.
- The frontend (Admin → People) is done by the frontend agent from the "Frontend" section.
- The contract below is the agreement between them: change it here first if either side needs something different.

## Context
- **The `users` table is the invite list.** Cognito proves who someone is (Google, or email and password), and the API only lets in emails that have a `users` row. Until now admins added those rows, and any Cognito password accounts, by hand.
- **Invites make this one click** from Admin → People.
- **Sign-in links stay as they are:** temporary, view-only guest access for people without an account.

**Decided by the user:**
- **Delivery:** Cognito's own invitation email, with our text: a temporary password, plus the option of signing in with Google using the same email. It's free.
  - Cognito's built-in email allows 50 emails a day for the whole pool: invites, resends and password-reset codes together. That's plenty for 38 people. Switching Cognito to Amazon SES later raises it, without code changes.
- **Who can be invited:** any active (not archived) person with an email, as a regular user, or as an admin when the admin chooses so.
- **Expiry:** the temporary password works for **7 days**. After that, the admin resends the invite.
- **Scope:** the API and AWS work here; the frontend agent builds the UI from this file.

## How it works
1. **Invite:** an admin invites a person. The API, in one step:
   - creates their `users` row (email from the person, linked to them, admin or not, `inviteSentAt` now)
   - asks Cognito to create a sign-in account for that email, which makes Cognito send the invitation email
2. **First sign-in:** the person signs in at royalpalmvillas.org/login, either:
   - with the email and the temporary password, after which Cognito makes them choose their own password, or
   - with Google using that email, ignoring the password
3. **Linking:** that first sign-in links their identity to the `users` row (`user_identities`). Their status becomes **ACTIVE**, and they see shared data plus their own units' private data.
4. **Resend:** Cognito sends a new temporary password, valid 7 more days.
5. **Remove access** (changed 2026-12-26, not deployed yet): turns off the sign-in at once, in the API and in Cognito. The `users` row, its invite date and its notes are kept, with when and by whom (`deactivated_at`, `deactivated_by_id`). **Restore access** undoes it.
6. **Archiving a person also blocks their sign-in:** the API treats their account as not invited.

## Status of a person's access
| Status | Meaning |
|---|---|
| `NOT_INVITED` | No account. |
| `INVITED` | Account created; hasn't signed in yet; invite still valid (or added by hand without an invite). |
| `EXPIRED` | Invited more than 7 days ago and never signed in. Resend it. |
| `ACTIVE` | Has signed in at least once. |
| `DEACTIVATED` | Access removed. The account is kept; restore it. |

## API contract
```graphql
enum AccessStatus {
  NOT_INVITED
  INVITED
  EXPIRED
  ACTIVE
  DEACTIVATED
}

"A person's sign-in access. Admins only; null for everyone else."
type PersonAccess {
  status: AccessStatus!
  "The email the account uses; null when NOT_INVITED."
  email: String
  isAdmin: Boolean!
  "When the last invite was sent; null when NOT_INVITED or added by hand."
  invitedAt: DateTime
  "When the temporary password stops working (invitedAt + 7 days); null when not INVITED or EXPIRED."
  inviteExpiresAt: DateTime
  "When access was removed; null unless DEACTIVATED."
  deactivatedAt: DateTime
  "The admin who removed it; null unless DEACTIVATED, or when that account was deleted."
  deactivatedBy: User
}

type Person {
  # ...existing fields
  "Admins only (null otherwise)."
  access: PersonAccess
}

type Mutation {
  "Admin only. Creates the person's account and sends Cognito's invitation email. Returns the person."
  invitePerson(personId: ID!, isAdmin: Boolean = false): Person!
  "Admin only. Sends a new invitation email (new temporary password, 7 more days). Only while INVITED or EXPIRED."
  resendInvite(personId: ID!): Person!
  "Admin only. Turns off the person's sign-in. The account is kept."
  removeAccess(personId: ID!): Person!
  "Admin only. Undoes removeAccess. Only while DEACTIVATED."
  restoreAccess(personId: ID!): Person!
}
```

**Errors:**
- **`invitePerson`:**
  - BAD_USER_INPUT: an unknown person, an archived person, or a person without an email
  - CONFLICT: the person already has an account (use `resendInvite`), or the email is already used by another account
- **`resendInvite`:**
  - BAD_USER_INPUT: an unknown person
  - CONFLICT: the person has no account (`NOT_INVITED`, use `invitePerson`), or is `ACTIVE` (already signed in; they can use "Forgot password" on the sign-in page)
- **`removeAccess`:**
  - BAD_USER_INPUT: an unknown person
  - CONFLICT: the person has no account, the account is the caller's own (you can't remove yourself), or access was already removed
- **`restoreAccess`:**
  - BAD_USER_INPUT: an unknown or archived person
  - CONFLICT: access hasn't been removed
- **`invitePerson` and `resendInvite`** are a CONFLICT while `DEACTIVATED`: restore access instead
- **Any of them:**
  - RATE_LIMITED when Cognito's daily email limit is reached ("Cognito's daily email limit is reached. Try again tomorrow.")
  - FORBIDDEN for non-admins
- **All four return the `Person`,** so `access` can be re-read from the result.

## AWS (API side)
- **IAM (done 2026-12-21):** the API's AWS user `/rpv/rpv-api-files` has a second inline policy, `rpv-cognito-invites`, limited to user pool `us-east-1_TYl72zQgn`:
  - `cognito-idp:AdminCreateUser`, `AdminDeleteUser`, `AdminGetUser`
  - **Before the next deploy:** add `cognito-idp:AdminDisableUser`, `AdminEnableUser` and `ListUsers`, or removing and restoring access fails in production. `AdminDeleteUser` is no longer used.
  - On the server, the API already has this user's keys for S3, so no new secret is needed.
- **Locally:** the API uses the developer's SSO profile (`AWS_PROFILE=rpv`) and a separate pool, `rpv-users-dev` (created 2026-12-26). The API refuses to start locally with the production pool.
- **User pool (already set, checked 2026-12-21):** invites only, 7-day validity, the subject "Your Royal Palm Villas account", and Cognito's default email (50 a day).
  - `AdminCreateUserConfig.UnusedAccountValidityDays = 7`
  - invitation email subject and text:
    > You're invited to the Royal Palm Villas website. Sign in at https://royalpalmvillas.org/login with this email and the temporary password {####} (valid 7 days; you'll choose your own password), or use "Sign in with Google" with this email. Your username is {username}.
  - The pool stays invite-only (no self sign-up).

## API work (rpv-api)
- **Database:** add `users.invite_sent_at` (nullable). It's folded into `0_init` with the reset that's already pending (`people-management.md`).
- **`src/auth/cognitoAdmin.ts` (as built):** `invite(email)`, `resend(email)`, `disable(email)` and `enable(email)`, using `@aws-sdk/client-cognito-identity-provider` (new dependency).
  - It treats "already exists" (invite) as done. `disable` and `enable` look the accounts up by email, because Google accounts have their own username.
  - `resend` creates the Cognito account if it's missing.
  - Once the person has set their own password, Cognito can't resend; that becomes CONFLICT.
  - Cognito's `LimitExceededException` becomes RATE_LIMITED.
  - Its context entry is null with `AUTH_PROVIDER=mock`: invites then only create the `users` row, enough for local mock sign-in.
- **`resolvers/invites.ts` (as built):**
  - the three mutations. The `users` row and the Cognito call run in one transaction: if Cognito fails, no account is left behind.
  - `Person.access`, loaded through the person's `user` relation with a fixed number of queries per list (no N+1)
- **Authentication:** `src/auth/authService.ts` `findAuthUser` returns null when the user's person is archived.
- **Docs:** README, `intents/authentication.md` (invites replace the "No invite flow yet" note), `deployment-plan.md` (IAM policy).

## Frontend (rpv-frontend)
- **Query:** add `access { status email isAdmin invitedAt inviteExpiresAt }` to the Admin → People query, then run `yarn codegen` once the API is ready.
- **Status badge on each person card:**
  - "Not invited"
  - "Invited · expires Mar 3"
  - "Invite expired"
  - "Active"
  - plus "Admin" when `isAdmin`
- **Actions on each card,** none for archived people:
  - **`NOT_INVITED`:**
    - an **Invite** button, which opens a small confirm dialog: "Send an invitation to ana@example.com?", with a "Make admin" checkbox (off by default)
    - with no email: the button is disabled, with the hint "Add an email to invite".
  - **`INVITED` / `EXPIRED`:** **Resend invite** and **Remove access**.
  - **`DEACTIVATED`:** a "Deactivated" badge with the date, and **Restore access**. No invite or resend.
  - **`ACTIVE`:** **Remove access**. It's hidden on your own card; the API refuses it anyway.
  - **Remove access** asks to confirm first: "Ana will no longer be able to sign in. You can restore access later." Use the person's name, and no pronouns.
- **After each action:**
  - show the result from the returned `Person` (the Apollo cache updates by id)
  - a short success message ("Invitation sent to ana@example.com")
  - errors with `getErrorMessage`, which already shows CONFLICT, BAD_USER_INPUT and RATE_LIMITED messages
- **Pending state:** while a request runs, its button shows a pending label and is disabled. Prevent double clicks.
- **Accessibility:**
  - status text, not only color
  - dialogs focus the first control and return focus to the button
  - 44 px targets
- **Responsive:** follow the Responsive Conventions in AGENTS.md.
- **Not needed:** the sign-in page needs no change. People who were removed, or never invited, already get "This account hasn't been invited" from the API, and archived people do too.

## Verification
- **API, locally (mock and real Cognito):**
  - invite, resend and remove, with each error case
  - `access` on the people list with a fixed query count
  - an archived person's token rejected
  - one real invite to a test email address, then signing in with the temporary password and with Google
- **Frontend:**
  - the badges and actions for each status, the dialogs and errors
  - checked at 320, 375, 768, 1024 and 1280 px
- **Checks:** typecheck, lint, format and build. Tests only when the user asks.
