# Sign-in

One quiet, email-first screen at `/login`. A returning manager gets in by code,
password or an already-linked Google account; an invited person lands in the
right restaurant with the right role; a visitor tries the sample in one tap.
Stage 1 is for the demo and the pilot. Broad rollout to owners and admins with
live billing access waits for enforced two-step sign-in, which the Enterprise
section below adds.

## Where things are

| Area | File |
|---|---|
| Screens (one layout, one flow) | `components/auth/` (`AuthLayout`, `LoginFlow`, `CodeInput`, `ResetFlow`, `auth.module.css`) |
| Route entry points | `app/login/page.tsx`, `app/join/[token]/page.tsx`, `app/reset-password/page.tsx` |
| Better Auth config and every server rule | `server/auth.ts` |
| Account mail (codes, reset links) | `server/account-mail.ts` |
| Rate limits, shared devices, security log | `server/auth-store.ts` |
| New-account setup, outbox scrub | `server/account.ts`, `app/api/account/setup` |
| Invites | `server/team.ts`, `app/api/invites/*` |
| Return destinations | `lib/auth/next.js` (`safeNext`, default `/today/`) |
| The front door (no page without a sign-in cookie) | `proxy.ts`, `lib/auth/gate.js` |
| Account menu in the app | `components/account-menu.jsx` |
| Tests | `tests/sign-in.test.ts`, `tests/team.test.ts` |

## Rules (all enforced on the server)

- **Sign-in is required.** A visitor with no session cookie is sent to
  `/login` by the server before any page of the platform is served, and comes
  back to the page they asked for. Only `/login`, `/join/<token>` and
  `/reset-password` are open. "Try the sample" on the sign-in screen is still
  the one-tap way in. With no database (the browser-only demo) there are no
  accounts and the door stays open. The door only checks that a cookie is
  there; every API route still checks the session itself.
- **Methods come from configuration.** Codes and resets need `RESEND_API_KEY` +
  `MAIL_FROM`; Google needs `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET`. A
  method that is not configured is not drawn. With no mail, password sign-in
  is the way in and the reset screen says so, with `SUPPORT_EMAIL` if set.
- **Codes:** six digits, stored hashed, one use, 10 minutes, five guesses, 30
  seconds between sends. The answer is the same for a known and an unknown
  address.
- **Existing accounts are protected.** Better Auth 1.7 strips the password and
  sessions of an unverified account on its first code sign-in. So a code is
  never sent to, or accepted for, an address that was never proved: that
  person signs in with their password, confirms the address from that session,
  and codes work from then on. An unproved address that runs a real group gets
  no reset link either (`recovery.held` in the security log; assisted recovery).
- **Passwords:** 15 characters for new and reset passwords, checked against
  known breaches. Sign-in never checks length, so existing passwords work.
- **Recovery:** the link goes by account mail, never a group's outbox; it works
  once, for an hour, and saving the new password ends every session. The
  nightly `cleanup` job removes old links from the outbox and ends any still
  open (`scrubResetSecrets`).
- **Google** signs in an account only after the person linked it from the
  account menu while signed in (`disableImplicitLinking`), same email only.
- **Invites:** an owner or admin invite must name an email. An addressed invite
  is accepted only by that verified address, inside the accept transaction;
  the wrong account can switch and reuse the same link. The join runs before
  anything that could make a sample workspace.
- **Removal:** taking someone out of a group on the Team page ends every
  session they have, in the same transaction (`removeMember`), as a removal by
  the group's identity provider does, and writes `sessions.revoked` to the
  security log. Their login stays. Leaving a group yourself keeps you signed in.
- **One tab, one group:** a tab tells the server which group it is showing
  (`x-cv-group`, sent by `components/engine.js` on everything after its first
  load). `viewerAndGate` refuses a request for a group the browser has since
  left (switched in another tab, or no longer a member) with 409
  `group_switched`, and the tab reloads; a reply that arrives after the tab
  moved is dropped. A request that names no group is served as before, and
  `/api/orgs/switch` ignores the header.
- **New accounts:** after the address is proved, name and restaurant group
  name, then one private sample workspace (`setupAccount`, idempotent under
  the same lock as the first page load). Invited people skip the group name.
- **Shared devices:** "This is a shared device" on the first screen sets the
  `cv-shared` cookie, read when the session is created by any method. The
  session is capped at 12 hours, never refreshed past it, and ended after 30
  idle minutes; `viewerFor` checks on every protected request.
- **Limits** are counted in Postgres under an advisory lock, so they hold
  across Vercel instances.
- **Security log:** sign-in, failure, recovery and revocation per account,
  before any group exists (`securityEvent`, kept 180 days). Never a code, link,
  password, token or address.

## Enterprise

For groups that need more than a code or a password. One migration
(`0018`), additive only. Stage 1's rules above all still hold.

| Area | File |
|---|---|
| Two-step, passkeys, company sign-in (Better Auth plugins) and the hooks that hold them | `server/auth.ts` |
| A group's rules and the check on every request | `server/security.ts` (`gateFor`), `server/session.ts` (`viewerFor`) |
| Setting up a group's identity provider | `server/company-sso.ts`, `app/api/org/sso` |
| Sealed provider settings | `server/db/sealed.ts` (`CREDENTIALS_KEY`) |
| Your own security, the group's | `app/api/account/security`, `app/api/org/security` |
| Screens | `components/auth/LoginFlow.jsx`, `components/auth/TwoStepSetup.jsx`, `components/screens/pages/security.jsx` (Settings, Security) |
| The provider adding and removing people (SCIM) | `server/scim.ts`, `app/api/scim/v2/[...path]`, `app/api/org/scim` |
| Tests | `tests/enterprise-sign-in.test.ts`, `tests/provisioning.test.ts` (SAML end to end, single logout, the two-step reset, SCIM) |

- **Two-step sign-in:** an authenticator app (TOTP) and ten one-time backup
  codes. No emailed second step: the mailbox is already a way in. No
  "remember this device". The library only challenges a password sign-in, so
  every session records how it got in (`sessions.auth_method`) and when it
  passed the second step (`two_step_at`). A session that owes the second step
  can do nothing but finish it, sign out or start over: `viewerFor` refuses it
  (401, `reason: two_step`) and so do Better Auth's own account endpoints.
- **Passkeys** always check the person (user verification required), so a
  passkey sign-in is complete on its own.
- **Changing how you sign in** (two-step on or off, new backup codes, adding or
  removing a passkey, password, linked accounts) needs a sign-in or second step
  in the last 30 minutes (`CONFIRM_IDENTITY`).
- **A group's rules** (`org_security`, owners only): who must use two-step
  (nobody, owners and admins, everyone), the longest a session may last, company
  sign-in only, and whether a colleague with no invite waits or joins as a
  floor manager or GM. Checked on every protected request; the browser is sent
  to the step that is owed (`reason`: `enroll`, `sso`, `two_step`). An owner
  cannot save a rule their own session does not meet, and nobody can turn
  two-step off while a group they belong to requires it.
- **Company sign-in** (OIDC or SAML, `@better-auth/sso`): an owner adds the
  provider from Settings; the library's own admin endpoints are closed to
  browsers. The provider's secret is stored sealed and never returned. Nobody
  is signed in through it until a DNS TXT record proves the email domain, one
  group per domain, and public mail domains can't be claimed. The server only
  calls providers on the public internet over https (`SSO_TRUSTED_ORIGINS`
  lists exceptions for development). On the sign-in screen, an address on a
  proved domain is offered the company sign-in first; the answer is the same
  whether or not the address has an account. "Company sign-in only" holds for
  everyone but owners, so a broken provider can't lock a group out, and it
  turns itself off when the last proved provider is removed.
- **An account that already exists.** Someone with a Coversight account at a
  group's proved domain signs in to that same account through the company
  (`resolveUser` in `server/auth.ts`): only when the provider's domain is
  proved, the address is on it and the account's own address was proved. An
  account that never proved its address is not handed over
  (`account_not_linked`). This runs in one database transaction with the
  session, so the auth adapter uses real transactions (`transaction: true`).
- **Single logout (SAML):** when the provider posts a signed logout request to
  the group's single logout address, the session that sign-in started ends.
  Unsigned requests are refused. Use the HTTP-POST binding: the library cannot
  check a signature sent on the redirect binding. Signing out in Coversight
  does not sign the person out of the provider.
- **A lost phone:** an owner can reset a member's two-step sign-in from
  Settings, Security (`resetMemberTwoStep`). It needs a sign-in in the last 30
  minutes, never works on yourself, and is refused for someone who runs another
  group. The member is signed out everywhere, told by account mail, and sets it
  up again at the next sign-in if the group requires it.
- **Adding and removing people automatically (SCIM 2.0):** an owner turns it
  on and gets a secret, shown once and stored only as a hash. The provider
  then calls `/api/scim/v2`. It can add, remove and put back people at the
  group's proved domain only; they join as floor managers, or GMs if that is
  the group's rule for colleagues with no invite. Removing someone takes them
  out of the group and ends every session they have. It never deletes an
  account, changes an email, touches an owner, gives a seat to an account that
  never proved its address, or sees anyone it does not manage. Provider groups
  are not used: roles are set in Coversight. No migration: the secret's hash
  and each managed person's record live in `verifications`. This is not a way
  to sign in, so there is no session and `gateFor` does not apply.
- **Devices:** each person sees where they are signed in (never a token) and
  can sign one device out, or all the others.
- **Security log:** its own table (`security_events`), 180 days, with device
  and address. Owners and admins read their group's and download it as CSV.
- **Passkeys and previews:** a passkey is tied to the site's host name
  (`PASSKEY_RP_ID`, default the production host), so it does not work on a
  preview link.

Not built: mapping provider groups to roles, signing out of the provider when
someone signs out here, and a hardware-key-only rule.

## Hardening (step-up, cross-site, page policy)

- **Confirm it's you before a sensitive change** (`server/step-up.ts`, words in
  `lib/auth/step-up.js`). Finalizing an invoice, approving the month's package,
  inviting someone, changing a role, removing someone, downloading the group's
  data, clearing entered data, deleting the group, connecting or disconnecting
  Toast, and changing sign-in rules or company sign-in need a sign-in, a passed
  second step or a confirm from the last 30 minutes. Otherwise the route answers
  403 with `reason: "confirm"` before reading the body. Everyday reads and saves
  never ask; leaving a group yourself never asks; the sample visitor is never
  asked. A route that guards one calls `stepUp(db, v, req.headers, '<what>')`
  right after its viewer and limit, then `done()` once the change is made, which
  writes `sensitive.<what>` to the security log (device and address, never the
  body). `tests/step-up.test.ts` fails if a listed route stops calling it.
- **How a person confirms** (`/api/account/confirm`): with two-step on, the code
  from their authenticator (Better Auth stamps the session's `twoStepAt`); else
  their password (five tries a minute, `RATE.confirm`; a miss is logged as
  `identity.failed`); with neither, they sign in again and come back to the
  page. A confirm is kept by the session's hashed token in `verifications`
  (`confirm:` rows, pruned nightly), so no migration. The browser side is one
  sheet, `components/confirm-identity.jsx`, mounted from the root layout: it
  watches the app's own API replies, asks on a `confirm` refusal and sends the
  same request again, so pages need no code of their own.
- **Cross-site requests** (`lib/auth/origin.js`, run by `proxy.ts` before every
  API route): a POST, PUT, PATCH or DELETE whose browser says another site
  started it, or whose Origin is another site, is refused with 403
  `reason: "cross_site"`. Not checked: reads, Better Auth's own routes (they
  check their own origins and take a company's SAML reply), provisioning and
  cron (secrets, no cookie).
- **Page policy** (`next.config.ts`): a Content-Security-Policy that loads
  scripts, styles, fonts and API calls from this site only, no plugins, no
  `<base>` tricks, and `frame-ancestors 'none'` plus `X-Frame-Options: DENY`
  so no other site can frame Coversight. Inline scripts stay allowed (Next.js
  page data and the theme script); a per-request nonce would make every page
  dynamic. Add a host there only when the browser itself must call it.
- **Rate limits** already covered every sign-in, code, reset, two-step and
  passkey route (Better Auth, shared in Postgres) and every costly or writing
  API route (`RATE` in `server/http.ts`, enforced by `tests/save-limit.test.ts`).
  Added: "Try the sample" (`/sign-in/anonymous`, 10 a minute per address, since
  each visit copies the whole sample group) and the password confirm.

## To prove on a database-backed preview

Real delivery to Gmail and Outlook inboxes; two instances throttling one
address; two tabs redeeming one code; provider and database outages; iPhone
Safari and Android Chrome code autofill. Enterprise: a real identity provider
(Okta, Entra, Google Workspace) over OIDC and over SAML, a real DNS record, a
real authenticator app and a real passkey on a phone; a provider's own SCIM
client (Okta and Entra each send slightly different requests) and its single
logout.
