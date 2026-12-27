# Authentication and permissions

**Status (2026-12-20): built and checked live.**
- **AWS side:** the AWS CLI (profile `rpv`), Cognito user pool `rpv-users`, sign-in domain `royalpalmvillas`, app client `rpv-web` and Google sign-in. Manual steps: [`AWS-Cognito-Management.md`](../AWS-Cognito-Management.md).
- **API:** Cognito tokens (behind `AUTH_PROVIDER=cognito`), permissions, and 30-minute sign-in links. How it works: README section 9.
- **Still on mock:** `.env` uses `AUTH_PROVIDER=mock` until the frontend signs in through Cognito.

## Context
The API had mock auth only: any email logged in as one built-in admin. Before real people use the site, we need:
1. **Authentication (who):** sign-in through Amazon Cognito (Google, or email + password), handled entirely on Cognito's own pages. Passwords never reach the API.
2. **Authorization (what):** limits on what each signed-in person can do. Sign-in alone doesn't decide that; the API does.

## Decisions (user, 2026-12-20)
- **Cognito:** in `us-east-1`. Google sign-in plus email + password. The AWS CLI signs in through IAM Identity Center with profile `rpv`.
- **One user for now:** Juan D Sierra (`juandsierra82@gmail.com`), the only admin, linked to his person record in unit 304. The `users` table is the allow list: a Cognito sign-in with any other email is rejected.
- **Invites (2026-12-21):** admins invite people from Admin → People (`invitePerson`). The API creates the `users` row and has Cognito email a temporary password. See [`invites.md`](invites.md). Earlier, users were added by hand.
- **Sign-in links instead of invites:** an admin creates a link. Whoever opens it is signed in for 30 minutes as a **guest**: not an admin, can view the whole site (including files), can't change anything. Proper roles come later.
- **Writes:** admin accounts only, for every mutation.
- **Reads:** admins and sign-in link guests see everything.
  - Other signed-in users see shared data (directory, board, generic documents, announcements).
  - They see the ledger, balances, and unit or person documents only for their own units and their own person.
  - A user with no linked person sees shared data only.
- **Tokens, not cookies:** the frontend signs in with Cognito itself (authorization code + PKCE, on the callback page `/auth/callback`) and sends Cognito's **access token** as `Bearer`. The API keeps no sessions.

## How it was built
**Cognito in the API** (`src/auth/cognitoAuthService.ts`, chosen with `AUTH_PROVIDER=cognito`):
- **Token check:** `aws-jwt-verify` checks the access token: signature, issuer (our pool), client id (`rpv-web`), `token_use=access` and expiry.
- **First time a Cognito identity (`sub`) is seen:**
  - the API asks Cognito, using the same token, for the email and whether it's verified: the `/oauth2/userInfo` endpoint for Google sign-ins (`openid` scope), and `GetUser` for the website's email + password form, whose tokens `userInfo` refuses (fixed 2026-12-26, not deployed yet)
  - it requires a verified email and finds the matching `users` row
  - it stores the pair in `user_identities` (`sub` → `user_id`)
  - after that, one lookup by `sub`
- **Same email, same user:** Google and email + password sign-ins with the same email map to the same user.
- **Everything else:** no matching row → `UNAUTHENTICATED`.
- **No re-login needed:** the user is re-read on every request, so deleting a user or removing `isAdmin` takes effect at once.
- **Mock login turned off:** in Cognito mode, `login` is `FORBIDDEN`.

**Mock** (`AUTH_PROVIDER=mock`, local only; the server refuses it in production): `login(email)` signs in any email in `users`, without a password.

**Sign-in links** (`src/auth/signInLinks.ts`, table `sign_in_links`):
- **Creating one:** admin-only `createSignInLink(input: { recipientEmail, note })` returns `url` (shown once) and the link record.
  - The token is 32 random bytes; only its SHA-256 hash is stored.
  - The token sits in the URL fragment: `<FRONTEND_URL>/sign-in-link#token=…`.
  - The admin sends the link themselves. Sending email from the API would need Amazon SES.
- **Opening it:** public `redeemSignInLink(token)` uses one of the link's uses (`maxUses`, 1–50, chosen when it's created; default 1, added 2026-12-20). Each use gets its own session. It returns a session JWT (HS256 with `SIGN_IN_LINK_SECRET`) that expires with the link, 30 minutes after it was created.
- **Each request:**
  - `withSignInLinks` tries a link session first, then the provider (mock or Cognito)
  - it re-checks the link, so revoking it or reaching its expiry ends the session at once
  - the guest is `{ name: "Guest", isAdmin: false, readsEverything: true, signInLinkId }`, shown in the log as `user=sign-in-link:<id>`
- **Managing links:** admin-only `signInLinks` (list) and `revokeSignInLink(id)`.

**Permissions:**
- **Writes:** `src/graphql/authPlugin.ts` rejects every mutation from a non-admin with `FORBIDDEN` (403). Only `login` and `redeemSignInLink` are open.
- **Reads:** `src/graphql/access.ts` decides per request:
  - `Unit.balanceCents` is `null`, and `Unit.transactions`, `Unit.documents`, `Person.documents` and `Person.user` are empty when not allowed
  - `unitTransaction(id)` and resource `document(id)` are `FORBIDDEN`
  - `users` and `user` are admin-only (guests included)
- **Files:** `src/fileAccess.ts` applies the same rules to `/files`.

**Dev tool:** `yarn auth:token` (add `--google` to skip straight to Google).
- It prints a sign-in URL, waits on `http://localhost:4180/callback`, swaps the code for tokens with PKCE, and prints the access token to stdout.
- Use it like this: `TOKEN=$(yarn -s auth:token --google)`.

## For the frontend (its own agent does this)
- **Sign-in:** use an OIDC library (e.g. `oidc-client-ts` / `react-oidc-context`):

  | Setting | Value |
  |---|---|
  | authority | `https://cognito-idp.us-east-1.amazonaws.com/<COGNITO_USER_POOL_ID>` |
  | client_id | `<COGNITO_CLIENT_ID>` |
  | redirect_uri | `http://localhost:5173/auth/callback` |
  | scope | `openid email profile` |
  | response_type | `code` |

  Send the **access** token as `Bearer`.
- **Logout:** clear the tokens, then open `https://<COGNITO_DOMAIN>/logout?client_id=<COGNITO_CLIENT_ID>&logout_uri=http%3A%2F%2Flocalhost%3A5173%2F`.
- **`/sign-in-link` page:** read `#token=…`, call `redeemSignInLink`, and store the returned token until `expiresAt`.
- **`me`:** has `isAdmin`, `readsEverything`, `signedInWithLink` and `personId`. Show editing controls only when `isAdmin` is true.
- **Restricted data:** `balanceCents` can be `null`, some lists can be empty, and non-admin mutations get `FORBIDDEN` (403).

## Checked live (2026-12-20)
- **Mock mode:**
  - an unknown email can't log in
  - a non-admin sees only their unit's balance and gets 403 on mutations
  - a sign-in link guest sees all 21 balances, the users and the files, and gets `FORBIDDEN` on mutations and on `signInLinks`
  - a link opens at most `maxUses` times (one atomic update, so simultaneous opens can't exceed it), and stops working when revoked
- **Cognito mode:**
  - missing and fake tokens are `UNAUTHENTICATED`, and `login` is `FORBIDDEN`
  - a real Google sign-in through `yarn auth:token --google` was recognized as Juan (admin), and `user_identities` got his `sub`
  - creating a sign-in link with that token worked
  - no token appeared in the logs
- **Not checked:** a Google account that isn't in `users`. We had no second account to try. The code rejects it (no matching email).

## Later
- **Users:** done: invites from the site ([`invites.md`](invites.md)). Adding users by hand (`AWS-Cognito-Management.md` section 6) still works.
- **Roles:** role-based permissions (e.g. the treasurer edits the ledger, board members see more).
- **Email:** send sign-in links by email (Amazon SES).
- **Production:** add production URLs to the app client, and set `AUTH_PROVIDER=cognito` there.
- **Tests:** unit tests for the Cognito service, sign-in links, and the renamed resolvers. The old admin-link tests are outdated and must be updated before `yarn validate` passes again.
