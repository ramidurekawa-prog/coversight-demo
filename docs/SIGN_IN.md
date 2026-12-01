# Sign-in (Stage 1)

One quiet, email-first screen at `/login`. A returning manager gets in by code,
password or an already-linked Google account; an invited person lands in the
right restaurant with the right role; a visitor tries the sample in one tap.
Stage 1 is for the demo and the pilot. Broad rollout to owners and admins with
live billing access waits for enforced two-step sign-in (Stage 2).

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
| Account menu in the app | `components/account-menu.jsx` |
| Tests | `tests/sign-in.test.ts`, `tests/team.test.ts` |

## Rules (all enforced on the server)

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

## No schema change

Limits, shared-device records and the security log live in Better Auth's
`verifications` table under their own prefixes (`rate:`, `cooldown:`,
`shared:`, `security:`). `tests/sign-in.test.ts` fails if Better Auth's
configuration needs a table or column the schema lacks, or if a migration is
added. Stage 2 (two-step sign-in, passkeys, a devices list) should move the
security log to its own table; that is a migration, so ask first.

## To prove on a database-backed preview

Real delivery to Gmail and Outlook inboxes; two instances throttling one
address; two tabs redeeming one code; provider and database outages; iPhone
Safari and Android Chrome code autofill.
