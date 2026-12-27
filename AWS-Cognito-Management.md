# AWS Cognito management

This guide explains how to set up and manage sign-in for the Royal Palm Villas site with Amazon Cognito, by hand. Each step shows the AWS console way and the AWS CLI way.

What Cognito does here: it shows the sign-in page (email + password, and "Continue with Google"), sends invitation emails, and issues the tokens the API checks. Who may use the site, and what they may do, is still decided by the API's `users` table. See [`intents/authentication.md`](intents/authentication.md).

> **Keep IDs and secrets out of git.**
> - The user pool id, client id and domain are not secrets, but they live in `.env` (git-ignored). This guide uses placeholders for them.
> - Real secrets never go in the repo or in `.env`: AWS credentials and the Google client secret.

**Placeholders used below:**

| Placeholder | Meaning | Where the real value is |
|---|---|---|
| `<POOL_ID>` | user pool id, e.g. `us-east-1_AbC123xyz` | `.env` → `COGNITO_USER_POOL_ID` |
| `<CLIENT_ID>` | `rpv-web` app client id | `.env` → `COGNITO_CLIENT_ID` |
| `<DOMAIN>` | sign-in page domain prefix (we use `royalpalmvillas`) | `.env` → `COGNITO_DOMAIN` |

Everything is in **us-east-1 (N. Virginia)**.

**Two user pools:**
- `rpv-users`: production, real people. Its id is in `deploy/production.env.example`. **For the commands below on the live site's users, use that id, not the one in your `.env`.**
- `rpv-users-dev`: local work. Your `.env` points here. Same settings, with domain `royalpalmvillas-dev`, app client `rpv-web-dev`, localhost URLs only and no Google sign-in.

---

## 1. One-time: AWS access for the CLI (IAM Identity Center)

We sign in to the CLI with short-lived credentials from IAM Identity Center. No long-lived access keys are stored on disk.

### 1.1 Console
1. **Turn on MFA for the root user:** sign in as root, then your account name (top right) → **Security credentials** → **Assign MFA device**. Use root only for billing and account recovery.
2. **Enable Identity Center:** search for **IAM Identity Center** (not "IAM") with region **us-east-1** → **Enable**. Choose **Enable with AWS Organizations**, not an account instance. This creates a free organization containing only your account.
   - **Two consoles look alike:** AWS Organizations and IAM Identity Center both have an "AWS accounts" page. Check that the left menu's title says **IAM Identity Center**.
3. **Create your user:** **Users** → **Add user**, with **Send an email to this user with password setup instructions** selected. Skip groups.
   - Accept the "Invitation to join AWS IAM Identity Center" email (it comes from `no-reply@signin.aws`, so check spam), set a password and register MFA.
   - Using the same email as the root user is allowed; the two are separate logins.
   - **No email?** Open the user → **Reset password** → send the email again.
4. **Create a permission set:** **Multi-account permissions** → **Permission sets** → **Create permission set** → **Predefined** → **PowerUserAccess**. Optionally set the session duration to 8 hours.
5. **Assign it:** **Multi-account permissions** → **AWS accounts** → tick your (management) account → **Assign users or groups** → yourself → **PowerUserAccess** → **Submit**.
6. **Copy the start URL:** **Dashboard** → copy the **AWS access portal URL** (`https://d-xxxxxxxxxx.awsapps.com/start`). Sign in there and you'll see your account with PowerUserAccess.

### 1.2 Install and configure the CLI (WSL / Ubuntu)
```bash
sudo apt-get update && sudo apt-get install -y unzip
curl -sSo /tmp/awscliv2.zip https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip
cd /tmp && unzip -qo awscliv2.zip && sudo ./aws/install
aws --version                       # aws-cli/2.x

aws configure sso --profile rpv
#   SSO session name:        rpv
#   SSO start URL:           <AWS access portal URL>
#   SSO region:              us-east-1
#   Registration scopes:     (Enter)
#   → open the printed link in your browser, check the code, Allow
#   Account / role:          picked automatically (PowerUserAccess)
#   Default client Region:   us-east-1
#   Output format:           json
#   "Configure AWS skills and the AWS MCP server…?"  → n

aws sts get-caller-identity --profile rpv     # shows your account: it works
```

### 1.3 Every day
```bash
aws sso login --profile rpv          # when a command says the token expired (every few hours)
```
The credentials are cached in `~/.aws/`, outside the repo. The API's `.env` only holds `AWS_PROFILE=rpv`.

---

## 2. The user pool (`rpv-users`)

A user pool is Cognito's list of accounts.

**Our settings:**
- **Sign-in:** users sign in with their **email** (not case-sensitive), and emails are verified automatically.
- **Invite-only:** only admins create users (`AllowAdminCreateUserOnly`), and nobody can sign up on their own.
- **Passwords:** at least 12 characters, with upper case, lower case and numbers. Temporary passwords last 7 days.
- **No MFA for residents (for now).** Account recovery goes through the verified email.
- **Email:** sent by Cognito itself (about 50 emails a day; enough for invites). Amazon SES is needed for more, or for a custom "from" address.
- **Tier:** Essentials, free for up to 10,000 monthly active users.
- **Deletion protection:** on.

### 2.1 Console
**Amazon Cognito** → **User pools** → **Create user pool**:
- **Application type:** Single-page application (SPA), named `rpv-web`. This creates the app client from section 4 at the same time. Afterwards, check its settings against section 4.
- **Sign-in identifiers:** Email.
- **Self-registration:** off.
- **Required attributes:** email.
- **Return URL:** `http://localhost:5173/auth/callback`.

After it's created, open the pool and change the defaults the wizard doesn't ask about:
- **Authentication methods** → **Password policy**: the settings above.
- **Sign-up**: confirm self-registration is off.
- **Messaging** → **Message templates** → **Invitation message**: the text from 2.2.
- **Settings** → **Deletion protection**: on.

### 2.2 CLI
Save as `pool.json`, outside the repo:
```json
{
  "PoolName": "rpv-users",
  "UsernameAttributes": ["email"],
  "AutoVerifiedAttributes": ["email"],
  "UsernameConfiguration": { "CaseSensitive": false },
  "Policies": { "PasswordPolicy": {
    "MinimumLength": 12, "RequireUppercase": true, "RequireLowercase": true,
    "RequireNumbers": true, "RequireSymbols": false, "TemporaryPasswordValidityDays": 7 } },
  "MfaConfiguration": "OFF",
  "DeletionProtection": "ACTIVE",
  "UserPoolTier": "ESSENTIALS",
  "AccountRecoverySetting": { "RecoveryMechanisms": [{ "Priority": 1, "Name": "verified_email" }] },
  "AdminCreateUserConfig": {
    "AllowAdminCreateUserOnly": true,
    "InviteMessageTemplate": {
      "EmailSubject": "Your Royal Palm Villas account",
      "EmailMessage": "You have been invited to the Royal Palm Villas residents site.<br><br>Email: {username}<br>Temporary password: {####}<br><br>Sign in within 7 days and choose your own password. If you use Google with this same email, you can also choose \"Continue with Google\"."
    }
  },
  "EmailConfiguration": { "EmailSendingAccount": "COGNITO_DEFAULT" },
  "UserPoolTags": { "project": "rpv" }
}
```
```bash
aws cognito-idp create-user-pool --profile rpv --region us-east-1 \
  --cli-input-json file://pool.json --query 'UserPool.Id' --output text
# → <POOL_ID>: put it in .env as COGNITO_USER_POOL_ID
```
The invite email must contain `{username}` and `{####}`, which Cognito fills in.

---

## 3. The sign-in page domain (managed login)

Cognito hosts the sign-in page at `https://<DOMAIN>.auth.us-east-1.amazoncognito.com`. Google sign-in (section 5) needs this address.

- **Console:** user pool → **Branding** → **Domain** → **Create Cognito domain** → prefix `royalpalmvillas` → **Managed login** (not the classic hosted UI).
- **CLI:**
  ```bash
  aws cognito-idp create-user-pool-domain --profile rpv --region us-east-1 \
    --user-pool-id <POOL_ID> --domain royalpalmvillas --managed-login-version 2
  aws cognito-idp describe-user-pool-domain --profile rpv --region us-east-1 \
    --domain royalpalmvillas --query 'DomainDescription.Status'      # ACTIVE after a minute
  ```
- **Prefix taken?** The prefix must be unique across all AWS customers in the region. If it's taken, pick another and update `COGNITO_DOMAIN`.

**Style (branding):** managed login shows the sign-in page only for app clients that have a style. Create one after the app client exists (section 4):
- **Console:** **Branding** → **Managed login** → **Create style** → choose the client → keep the defaults (you can add a logo and colors later).
- **CLI:**
  ```bash
  aws cognito-idp create-managed-login-branding --profile rpv --region us-east-1 \
    --user-pool-id <POOL_ID> --client-id <CLIENT_ID> --use-cognito-provided-values
  ```

---

## 4. The app client (`rpv-web`)

The app client is how the website talks to Cognito.

**Settings:**
- **Public client, with no client secret:** a browser app can't keep a secret.
- **Sign-in through the browser:** authorization code + PKCE, with scopes `openid email profile`.
- **Callback URLs:**
  - `http://localhost:5173/auth/callback` (the frontend's dev server)
  - `http://localhost:4180/callback` (`yarn auth:token`, the API's dev tool for getting a test token)
  - production URLs get added at deployment
- **Sign-out URL:** `http://localhost:5173/`
- **Tokens:** access and ID tokens last 15 minutes and refresh tokens 30 days. Token revocation is on, and user-existence errors are hidden.
- **Sign-in providers:** Cognito (email + password), plus Google once section 5 is done.

- **Console:** user pool → **App clients** → **Create app client** → **Single-page application** → name `rpv-web`. Then **Login pages** → **Edit**: set the callback and sign-out URLs, the scopes and the providers. **Token expiration** is under the client's **App client information** → **Edit**.
- **CLI:**
  ```bash
  aws cognito-idp create-user-pool-client --profile rpv --region us-east-1 --user-pool-id <POOL_ID> \
    --client-name rpv-web --no-generate-secret \
    --supported-identity-providers COGNITO \
    --allowed-o-auth-flows code --allowed-o-auth-flows-user-pool-client \
    --allowed-o-auth-scopes openid email profile \
    --callback-urls http://localhost:5173/auth/callback http://localhost:4180/callback \
    --logout-urls http://localhost:5173/ \
    --explicit-auth-flows ALLOW_REFRESH_TOKEN_AUTH ALLOW_USER_SRP_AUTH \
    --access-token-validity 15 --id-token-validity 15 --refresh-token-validity 30 \
    --token-validity-units AccessToken=minutes,IdToken=minutes,RefreshToken=days \
    --prevent-user-existence-errors ENABLED --enable-token-revocation \
    --query 'UserPoolClient.ClientId' --output text
  # → <CLIENT_ID>: put it in .env as COGNITO_CLIENT_ID
  ```

**Changing URLs later** (e.g. adding the production site): `update-user-pool-client` replaces **every** setting you leave out with its default. Always pass the full list:
```bash
aws cognito-idp describe-user-pool-client --profile rpv --region us-east-1 \
  --user-pool-id <POOL_ID> --client-id <CLIENT_ID>      # copy the current values first
aws cognito-idp update-user-pool-client ... (all the options above, with the new URLs added)
```
The console's **Edit** screens don't have this problem.

**Check:** open `https://<DOMAIN>.auth.us-east-1.amazoncognito.com/oauth2/authorize?client_id=<CLIENT_ID>&response_type=code&scope=openid&redirect_uri=http://localhost:4180/callback`. The sign-in page should appear.

---

## 5. Google sign-in

### 5.1 Google Cloud console (Google has no CLI for this)
1. Go to <https://console.cloud.google.com> → create a project, e.g. "Royal Palm Villas".
2. **Google Auth Platform** (or **APIs & Services** → **OAuth consent screen**):
   - app name "Royal Palm Villas", with a support email
   - audience **External**
   - scopes `openid`, `email`, `profile`
   - while it's in **Testing**, only the Google accounts listed under test users can sign in. **Publish** it to allow everyone; with only these basic scopes, Google doesn't require verification.
3. **Clients** (or **Credentials**) → **Create client** → **Web application**:
   - **Authorized JavaScript origins:** `https://<DOMAIN>.auth.us-east-1.amazoncognito.com`
   - **Authorized redirect URIs:** `https://<DOMAIN>.auth.us-east-1.amazoncognito.com/oauth2/idpresponse`
4. **Save the client id and client secret to `~/.rpv/google-oauth.json`,** outside the repo:
   ```json
   { "client_id": "….apps.googleusercontent.com", "client_secret": "…" }
   ```
   Never paste the secret into a chat, a commit or `.env`. Once Cognito has it, nothing else needs it.

### 5.2 Add Google to the user pool
- **Console:** user pool → **Authentication** → **Social and external providers** → **Add identity provider** → **Google**:
  - client id and secret from 5.1
  - authorized scopes `openid email profile`
  - attribute mapping: `email` → `email`, `email_verified` → `email_verified`, `name` → `name`

  Then the app client → **Login pages** → **Edit** → add **Google** to the identity providers.
- **CLI:**
  ```bash
  python3 - <<'PY' > /tmp/google-idp.json
  import json, os
  g = json.load(open(os.path.expanduser('~/.rpv/google-oauth.json')))
  print(json.dumps({"client_id": g["client_id"], "client_secret": g["client_secret"], "authorize_scopes": "openid email profile"}))
  PY
  aws cognito-idp create-identity-provider --profile rpv --region us-east-1 --user-pool-id <POOL_ID> \
    --provider-name Google --provider-type Google \
    --provider-details file:///tmp/google-idp.json \
    --attribute-mapping email=email,email_verified=email_verified,name=name
  rm /tmp/google-idp.json
  # then update the client: --supported-identity-providers COGNITO Google (with all other options, see section 4)
  ```

**Only invited people get in:** Cognito creates an account the first time someone uses "Continue with Google", even with self-registration off. That's fine, because the **API** only lets in Google accounts whose email is in its `users` table. Anyone else gets "This account hasn't been invited." To tidy up, delete stray Google accounts as in section 6.

---

## 6. Managing users

There's no invite flow in the site yet (one user for now). To add someone by hand: add their `users` row in the API, then, for email + password sign-in, create the Cognito user below (Google users need no Cognito step). Their first sign-in links the Cognito identity to the `users` row by email. **The API also needs a `users` row:** a person who exists only in Cognito can't use the site.

| Task | Console (user pool → **Users**) |
|---|---|
| List users | the list |
| Invite (sends the email) | **Create user** → **Send an email invitation**, email marked verified |
| Resend an expired invite | user → **Reset password** / re-send |
| Block someone (keeps the account) | user → **Actions** → **Disable** |
| Delete | **Delete user** |
| Sign someone out everywhere | user → **Sign out of all sessions** |

```bash
P="--profile rpv --region us-east-1 --user-pool-id <POOL_ID>"

# List users with their email and status
aws cognito-idp list-users $P \
  --query 'Users[].{username:Username,email:Attributes[?Name==`email`]|[0].Value,status:UserStatus,enabled:Enabled}'

# Invite (Cognito emails a temporary password)
aws cognito-idp admin-create-user $P --username person@example.com \
  --user-attributes Name=email,Value=person@example.com Name=email_verified,Value=true \
  --desired-delivery-mediums EMAIL

# Resend an expired invite
aws cognito-idp admin-create-user $P --username person@example.com --message-action RESEND \
  --desired-delivery-mediums EMAIL

# Block (keeps the account) / unblock
aws cognito-idp admin-disable-user $P --username person@example.com
aws cognito-idp admin-enable-user  $P --username person@example.com

# Sign out everywhere / delete
aws cognito-idp admin-user-global-sign-out $P --username person@example.com
aws cognito-idp admin-delete-user          $P --username person@example.com
```

**User statuses:**
- `FORCE_CHANGE_PASSWORD`: invited, but hasn't signed in yet.
- `CONFIRMED`: active.
- `EXTERNAL_PROVIDER`: signed in with Google. Their username looks like `google_1234…`; use that username in the commands above.

**Blocking someone:** remove or change their row in the API's `users` table. The API checks it on every request, so they're out at once. Disabling them in Cognito also stops new sign-ins and token refreshes.

---

## 7. Checking and troubleshooting

```bash
aws cognito-idp describe-user-pool --profile rpv --region us-east-1 --user-pool-id <POOL_ID> \
  --query 'UserPool.{Name:Name,Tier:UserPoolTier,Users:EstimatedNumberOfUsers,Deletion:DeletionProtection}'
aws cognito-idp list-user-pool-clients --profile rpv --region us-east-1 --user-pool-id <POOL_ID>
aws cognito-idp list-identity-providers --profile rpv --region us-east-1 --user-pool-id <POOL_ID>
```

| Problem | Fix |
|---|---|
| `Token has expired` / `The SSO session … has expired` | `aws sso login --profile rpv` |
| The sign-in page shows an error page | the app client needs a managed login style (section 3), and the `redirect_uri` must exactly match a callback URL |
| `redirect_mismatch` | the URL is missing from the client's callback URLs, or differs (http/https, port, trailing slash) |
| Google: `redirect_uri_mismatch` | the Google client's redirect URI must be exactly `https://<DOMAIN>.auth.us-east-1.amazoncognito.com/oauth2/idpresponse` |
| Google: "access blocked" | the consent screen is in Testing and the account isn't a test user; add it or publish the app |
| Invite email never arrives | check spam; Cognito's default sender allows about 50 emails a day; check the email address in **Users** |
| Signed in, but the API returns `UNAUTHENTICATED` | the email isn't in the API's `users` table, or the token expired (15 minutes) |

---

## 8. Costs and cleanup

- **Cost:** the Essentials tier is free for up to 10,000 monthly active users. Cognito's default email sender is free. The domain is free.
- **Deletion protection** is on, so the pool can't be deleted by accident. To really delete it:
  ```bash
  aws cognito-idp update-user-pool ... --deletion-protection INACTIVE   # careful: update-user-pool also resets unspecified settings
  aws cognito-idp delete-user-pool-domain --profile rpv --region us-east-1 --user-pool-id <POOL_ID> --domain royalpalmvillas
  aws cognito-idp delete-user-pool --profile rpv --region us-east-1 --user-pool-id <POOL_ID>
  ```
  Deleting a pool deletes every Cognito account in it. The API's `users` table is not affected.

## What exists today (2026-12-20)

| Resource | Status |
|---|---|
| IAM Identity Center user + `rpv` CLI profile (PowerUserAccess) | done |
| User pool `rpv-users` (us-east-1, Essentials, invite-only) | done |
| User pool `rpv-users-dev` for local work, with its own domain and app client | done (2026-12-26) |
| Domain `royalpalmvillas` (managed login) + default style | done |
| App client `rpv-web` (public, PKCE, localhost URLs) | done |
| Google sign-in (Google Cloud client + Cognito provider, enabled on `rpv-web`) | done (2026-12-20) |
| Production URLs on the app client | at deployment |
| Amazon SES for email | later (more volume, custom sender) |
