---
title: Signing in, sessions and JWT
subtitle: How staff and clients get in, how long they stay in, how passwords are reset, and how the server knows who is calling.
---

# Part 1 — Using it

## Signing in

1. Open Pleiades. If you are not signed in you see the sign-in screen.
2. Enter your **work email or username** and your password.
3. You land on the home screen with the apps you have access to.

If the details are wrong you get *Invalid credentials*. The message is the same whether the account exists or not, on purpose. After **5 wrong passwords in a row** the account is locked for **15 minutes**, and too many attempts from one network are slowed down as well. If your account has been deactivated you are told so, but only once you have typed the right password.

## Staying signed in

A session lasts **a week of inactivity, not a week from sign-in**. Every time you use Pleiades it quietly renews, so if you open it at least once a week you stay signed in. When a session does end, the next click takes you back to the sign-in screen.

Losing access works the other way: when HQ deactivates an account or changes what someone may reach, it takes effect on **their very next click**, not when their session runs out.

## Signing out

Use the **sign-out icon** (an arrow leaving a box) at the right-hand end of any app's header. This forgets your session on that device. Sign out on shared computers. A session that is not signed out stays valid on that device until it lapses.

## Forgotten password

1. On the sign-in screen choose **Forgot password** and type your email or username.
2. You always see the same confirmation, whether or not an email was sent, so nobody can probe for accounts.
3. If the account can receive one, a **single-use link valid for 10 minutes** is emailed. Open it and choose a new password.

Where the link goes:

- To your **recovery email** if one is on file (set it under your profile).
- Otherwise to your login email, **but only if it is not a Pleiades-hosted address** (such as `@godwinausten.org`). A reset sent to a mailbox you can only read inside Pleiades would be useless while you are locked out, so those accounts need a recovery address on file.
- At most **3 requests per account per hour**. Each new request replaces the previous link.
- **Superadmin accounts cannot be reset this way.** Theirs are changed directly in the database.

## Changing your password or sign-in email

Open your profile from your avatar. Changing either needs your **current password**. A colleague who gets a few minutes at your unlocked screen cannot change them.

## The client portal

Clients have their own sign-in at **/portal**, separate from staff accounts. A client login is created by staff from the client's record (Operations → Clients). In the portal, clients see their committees and can raise and follow support tickets (document 12). It uses the same rules: lockout after 5 wrong attempts, and a session that renews with use.

# Part 2 — How it is built

## The pieces

| Piece | File |
|---|---|
| Login, profile, password reset routes | `src/routes/auth.ts` |
| Identity resolution on every request | `src/middleware/auth.ts` |
| Password hashing | `src/utils/password.ts` |
| Reset links | `src/email/password-reset.ts` |
| Rate limits | `src/utils/rate-limit.ts` (ADR 0008) |
| Browser session handling | `apps/web/src/lib/session.ts`, `lib/auth.ts` |
| Client portal auth | `src/routes/portal.ts` (`clientAuth`) |

## Login, step by step

```flow
Rate limit | 20 attempts / 15 min per IP
Look up | users_logins by email OR username
Verify | PBKDF2; unknown account costs the same
Lockout | 5 failures → locked 15 min
Sign | HS256 JWT, 8-day expiry
```

- **Unknown account and wrong password are indistinguishable**, both in the response and in time. An unknown account still runs PBKDF2 against `UNKNOWN_ACCOUNT_HASH`.
- **Passwords** are PBKDF2-HMAC-SHA256 with a per-user random salt at 100,000 iterations (the maximum WebCrypto in Workers allows), stored as `pbkdf2$<iterations>$<salt>$<hash>`. Legacy unsalted SHA-256 hashes still verify and are **upgraded in place** on the next successful login, because that is the only moment the plaintext is available.
- `failed_attempts` and `locked_until` live on `users_logins` and are reset on success. `last_login_at` is stamped, and `logAudit(LOGIN)` is written.

## What is in the token, and what is not

The JWT is signed HS256 with `JWT_SECRET`:

```
{ id, employeeId, isSuperadmin, type: 'human', iat, exp }
```

**The token is a name, not a set of claims.** `authMiddleware` re-reads `users_logins` on every request for `employee_id`, `is_superadmin` and `is_active`, and refuses a token whose account is gone or deactivated. Grants are read per request too (document 02). So revoking superadmin, relinking someone to an employee, deactivating an account or narrowing access all take effect on the next request. Read the employee link through `actorEmployeeId(c)` in `rbac.ts`, never `UserPayload.employeeId`. `test/security.test.ts` (*the token is a name, not a set of claims*) pins this.

## Sliding sessions

`SESSION_TTL_SECONDS` = 8 days and `SESSION_REFRESH_BELOW_SECONDS` = 7 days. Any request carrying a token with less than 7 days left is answered with a freshly signed one in the `X-Refresh-Token` header. Anyone active in the last 24 hours therefore holds at least 7 days, and a token is re-signed at most once a day. The trade, made deliberately: a stolen token stays useful longer. The portal uses the same constants.

In the browser, `lib/session.ts` wraps `window.fetch` once at startup. It stores any `X-Refresh-Token`, and on a 401 it clears the token and fires `pleiades:session-expired`, which `App.tsx` turns into a redirect to the right sign-in screen. The app makes hundreds of bare `fetch` calls, so asking each to handle the header was never going to hold.

## Where the token travels

- **`Authorization: Bearer <jwt>`** only. There is **no cookie path** (ADR 0009), so there is no CSRF surface.
- `?token=` is accepted **only** on GET `/api/assets/download/*` and `/api/email/export`. Those two are opened as plain links, which cannot set a header. A new link-opened path must be added to that list deliberately.
- The SPA keeps `ga_token` + `ga_user` (staff) and `ga_client_token` (portal) in localStorage. This is why mail HTML is rendered in a script-less sandbox (document 03): a script in the origin could read the token.

## Three ways to be somebody

`authMiddleware` resolves identity from three sources, in order. A source that is present but invalid **denies**. It never falls through to the next.

| Source | Who | Notes |
|---|---|---|
| `x-api-key` | An integration, such as the website's lead intake | `api_keys` row → the login it acts as; never superadmin. Managed at `/api/admin/api-keys` (API only, no UI) |
| `x-agent-actor` + `x-agent-secret` | An agent acting for a person | Secret must equal `AGENT_INTERNAL_SECRET`, which never leaves the Worker. Replaced the old trusted `x-slack-id` (SECURITY.md #1) |
| `Authorization: Bearer` | A person | The JWT above |

An integration login that must never sign in interactively gets `password_hash = '!no-login'`, which no hash format can match. `usr_site_intake` is the example.

## Signing out

There is **no server-side logout route**. Every page calls `signOut()` from `lib/auth.ts`, which removes `ga_token`, `ga_user` and the per-user time reminder, and keeps the theme and any client-portal session. Because the JWT is stateless, nothing is revoked on the server. What cuts someone off is deactivation, which is checked on every request. (Until 18 October 2026, most pages cleared *all* of localStorage while Ops removed the token alone.)

## Password reset internals

`POST /api/auth/request-reset` always returns the same body. One constant exists so two literals cannot drift apart, which is exactly how it once enumerated accounts. It refuses superadmins outright, applies a 3/hour per-account limit plus a per-IP limit, issues a token valid for **10 minutes**, and supersedes the previous one. Only a SHA-256 of the token is stored. `POST /api/auth/complete-reset` consumes it once.

`resetDestination()` picks `recovery_email`, otherwise the login email only if it is off a hosted domain. `PATCH /api/admin/users/:id` refuses to write a superadmin's `recovery_email` unless that account itself is the caller. Removing the old approval queue shortened the path to superadmin, and these three guards close it again.

`POST /api/admin/users/:id/reset-password` is a direct reset (8+ characters) by the account itself or its owner (`requireSelfOrOwner`), and it clears the lockout.

## Rate limits

Fixed windows in D1 (`rate_limits`, ADR 0008): one atomic upsert per guarded request, all limits declared in `LIMITS`, and the 5-minute cron sweeps expired rows. Key on `clientIp(c)` (from `cf-connecting-ip`, never a client header) for anonymous endpoints, and on the user id otherwise.

| Limit | Window |
|---|---|
| `login` | 20 / 15 min per IP |
| `portalLogin` | 20 / 15 min per IP |
| `resetRequest` | 10 / hour per IP |
| `resetComplete` | 20 / hour per IP |
| `transcribe` | 300 / hour per user |

To guard a new endpoint: `const r = await limited(c, 'name', key); if (r) return r;`. Tests share one client IP, so a file that hits a limited route repeatedly clears `rate_limits` in `beforeEach`.

## The client portal

`/api/portal` is a **separate auth world**. `clientAuth` verifies the same `JWT_SECRET` but requires `type: 'client'`, so a staff token is refused there and a client token is refused everywhere else. Client logins live in `client_logins` (PBKDF2, the same lockout) and are provisioned at `POST /api/core/clients/:id/provision-login` (password of 6+ characters).

## Changing any of this safely

- Keep the constant-response and constant-time properties on login and reset. `test/hardening.test.ts` will fail if you break them.
- Never add a permission claim to the token.
- Never add a cookie-based session.
- Read `SECURITY.md` before touching `authMiddleware`.
