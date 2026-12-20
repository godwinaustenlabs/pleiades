import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import { getDb } from '@pleiades/database';

// Routers
import authRouter from './routes/auth';
import coreRouter from './routes/core';
import hrRouter from './routes/hr';
import financeRouter from './routes/finance';
import tasksRouter from './routes/tasks';
import legalRouter from './routes/legal';
import techRouter from './routes/tech';
import acquisitionRouter from './routes/acquisition';
import opsRouter from './routes/ops';
import adminRouter from './routes/admin';
import appointmentsRouter from './routes/appointments';
import currenciesRouter from './routes/currencies';
import crmRouter from './routes/crm';
import portalRouter from './routes/portal';
import dashboardRouter from './routes/dashboard';
import timeRouter from './routes/time';
import permissionsRouter from './routes/permissions';
import assetsRouter from './routes/assets';
import notificationsRouter from './routes/notifications';
import emailRouter from './routes/email';
import { webhooksRouter } from './routes/webhooks';
import calendarRouter from './routes/calendar';
import unsubscribeRouter from './routes/unsubscribe';
import messagesRouter from './routes/messages';
import slackAgentRouter from './agents/slack';

// Durable Object classes must be exported from the Worker entry point for
// wrangler to bind them. One export per agent.
export { SlackAgent } from './agents/slack';
export { AccountantAgent } from './agents/accountant/agent';
export { OutreachAgent } from './agents/outreach/agent';

/**
 * The Worker's environment.
 *
 * Every entry below is read somewhere in this codebase — the file is named on
 * each. Anything not read has been removed rather than left declared, since a
 * declared-but-unused binding reads as a configured integration that does not
 * exist (this type previously carried WhatsApp, Groq and Slack OAuth entries
 * for features that were never built).
 *
 * That claim used to be false and unenforceable: an `[x: string]: any` index
 * signature sat at the top of this type, so `env.ANYTHING` type-checked and six
 * dead entries (two KV namespaces, AGENT_ID, VERBOSE, CF_ACCOUNT_ID,
 * LLM_PROVIDER) went unnoticed. The index signature is gone. Do not reintroduce
 * it — it is the only thing making the sentence above checkable.
 *
 * Plaintext config lives in `wrangler.jsonc` under `vars`. Anything sensitive is
 * a Worker secret (`wrangler secret put NAME`) and is mirrored by name — never
 * by value — in `.dev.vars` for local development.
 */
export type Env = {
  // ── Bindings (wrangler.jsonc) ──────────────────────────────────────────────
  /** D1 `pleiades-db`. The only database. */
  DB: D1Database;
  /** Static assets: the built SPA in apps/web/dist, with SPA fallback. */
  ASSETS: Fetcher;
  /**
   * This Worker, bound to itself, so agent tools re-enter the API in-process.
   * Optional because `executors.ts` falls back to a plain fetch when it is
   * absent — which is what makes a first deploy of a renamed script possible,
   * since a self-referential service binding cannot name a script that does
   * not exist yet.
   */
  SELF?: Fetcher;
  /**
   * This Worker's public origin, for runs with no inbound request to read it
   * from (the cron path). Required: an unset origin used to fall back to a
   * hardcoded literal, which meant a renamed or preview deployment silently
   * called back into production.
   * Read by: src/index.ts (scheduled)
   */
  WORKER_ORIGIN: string;
  /** R2 `pleiades-docs`. Every uploaded document and photo — src/routes/assets.ts. */
  CRM_BUCKET?: R2Bucket;
  /**
   * Source documents for the accountant's knowledge base.
   * Alias of CRM_BUCKET — both point at pleiades-docs. Knowledge-base files
   * are stored under the compliance-docs/ prefix within that bucket.
   */
  COMPLIANCE_BUCKET?: R2Bucket;
  /**
   * Vectorize index over those documents. Optional on purpose: an absent
   * binding degrades to "no knowledge base configured", the same way an unset
   * rate produces a refusal rather than a guess.
   *
   * The index carries three metadata indexes — `namespace`, `doc_id` and
   * `section` — without which the `filter:` clauses in knowledge.ts and
   * journal.ts silently stop narrowing. They exist only on the live index;
   * recreating it means recreating all three.
   */
  VECTORIZE?: VectorizeIndex;
  /**
   * Workers AI. Optional only so tests can stub it absent; every read site
   * calls it unguarded, so at runtime it is effectively required.
   * Read by: src/utils/model.ts, agents/accountant/{knowledge,journal}.ts
   */
  AI?: Ai;
  /** The Slack agent Durable Object — one instance per Slack conversation. */
  SLACK_AGENT: DurableObjectNamespace;
  /** The accountant agent Durable Object — one instance per conversation. */
  ACCOUNTANT_AGENT: DurableObjectNamespace;
  /** The Acquisition AI emailer's chat agent — one instance per operator conversation. Read by: src/routes/emailer.ts */
  OUTREACH_AGENT: DurableObjectNamespace;

  // ── Secrets (wrangler secret put / .dev.vars) ──────────────────────────────
  /**
   * Signs and verifies staff and client-portal JWTs.
   * Read by: src/middleware/auth.ts, src/routes/auth.ts, src/routes/portal.ts
   */
  JWT_SECRET: string;
  /**
   * Gates the internal `x-agent-actor` identity header. It never leaves the
   * Worker, which is what makes that header unforgeable from outside.
   *
   * Required. It was optional, and both senders defaulted it to `''`, so a
   * missing secret surfaced as "every agent tool call 401s" rather than as a
   * misconfigured Worker. (It never opened a bypass — auth.ts refuses an empty
   * expected value — but it was a confusing way to fail.)
   * Read by: src/middleware/auth.ts, agents/accountant/executors.ts,
   *          agents/slack/agent.ts
   */
  AGENT_INTERNAL_SECRET: string;
  /**
   * Slack's app signing secret. Verifies the HMAC over the raw request body
   * before any Slack payload is trusted.
   * Read by: src/agents/slack/lib/slack.ts
   */
  SLACK_SIGNING_SECRET?: string;
  /**
   * Slack bot OAuth token, for posting messages back into Slack.
   * Read by: src/agents/slack/index.ts, src/utils/slack.ts
   */
  SLACK_BOT_OAUTH_TOKEN?: string;
  /**
   * Resend API key. The only way mail leaves this Worker.
   *
   * **The sixth secret, and the reason there are now six.** CLAUDE.md said five for
   * a long time and the count was load-bearing — it is how you notice an integration
   * appearing.
   *
   * There was briefly a `send_email` binding alongside it for Cloudflare Email
   * Sending. On the Workers Free plan that reaches only verified destination
   * addresses, and once the apex MX moved into Cloudflare every staff address became
   * an own-domain address, which cannot be one — so it could reach almost nobody and
   * was never verified anyway. Removed rather than left declared.
   *
   * Unset, `transport.ts` logs the message and reports success, so a missing key is
   * "mail is not going out, loudly in the logs" rather than a throw inside whatever
   * handler was sending.
   * Read by: src/email/transport.ts
   */
  RESEND_API_KEY?: string;
  /**
   * Svix signing secret for Resend's delivery webhook (`whsec_...`), from the webhook's
   * page in the Resend dashboard.
   *
   * Unlike `RESEND_API_KEY`, an unset value here does NOT degrade gracefully: the route
   * refuses every request. It is the only authorization an unauthenticated write has, and
   * a signature check that accepts anything when misconfigured would let a stranger mark
   * a bounced message delivered.
   * Read by: src/routes/webhooks.ts, src/email/webhook.ts
   */
  RESEND_WEBHOOK_SECRET?: string;
  /**
   * AI Gateway auth token. Both gateways have Authenticated Gateway enabled,
   * so it is sent as `cf-aig-authorization` on every model call. Unset, the
   * agents log a warning and call the AI binding directly.
   * Read by: src/utils/model.ts
   */
  CF_AIG_TOKEN?: string;
  /**
   * Encrypts the provider API keys an operator saves in the AI emailer's Settings
   * (AES-GCM, key = SHA-256 of this). Unset, keys cannot be saved there; changing it
   * makes saved keys unreadable, so they must be entered again.
   * Read by: src/outreach/config.ts
   */
  OUTREACH_CONFIG_KEY?: string;
  /**
   * Signs the one-click unsubscribe links in the AI emailer's footers (HMAC-SHA256).
   * The signature is the whole authorization of that unauthenticated route.
   * Read by: src/outreach/suppress.ts
   */
  OUTREACH_UNSUB_SECRET?: string;
  /** Tavily web search, used when no key has been saved in Settings. Read by: src/outreach/config.ts */
  TAVILY_API_KEY?: string;
  /** Google Places API (New), used when no key has been saved in Settings. Read by: src/outreach/config.ts */
  GOOGLE_PLACES_API_KEY?: string;

  // ── Plaintext config (wrangler.jsonc `vars`) ───────────────────────────────
  /** AI Gateway for the accountant. Read by: agents/accountant/agent.ts */
  AI_GATEWAY_ACCOUNTANT?: string;
  /** AI Gateway for the Slack assistant. Read by: agents/slack/agent.ts */
  AI_GATEWAY_SLACK?: string;
  /** AI Gateway for the Acquisition AI emailer. Read by: src/outreach/io.ts */
  AI_GATEWAY_OUTREACH?: string;
  /** Model for the agent pipeline. Read by: src/utils/model.ts */
  LLM_MODEL?: string;
};

// Exported so test/manifest.test.ts can enumerate the registered routes. The
// route table is the thing a big refactor silently breaks — a router that stops
// being mounted still compiles, still deploys, and just 404s.
export const app = new Hono<{ Bindings: Env }>();

// ── Global Middleware ───────────────────────────────────────────
app.use('*', logger());
/*
 * CORS: the app's own origin only. It was `*`, which let any website drive this API
 * from a visitor's browser. Nothing needs cross-origin browser access — the SPA is
 * served from this Worker, and the marketing site's lead intake is server to server
 * (x-api-key), where CORS does not apply.
 */
app.use('*', async (c, next) => cors({
  origin: (origin) => (origin === c.env.WORKER_ORIGIN ? origin : null),
  allowHeaders: ['Content-Type', 'Authorization', 'x-api-key'],
  allowMethods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  exposeHeaders: ['X-Refresh-Token', 'Retry-After'],
})(c, next));

/*
 * Security headers on every API response. The SPA's static files are served by the
 * assets layer without running this Worker, so they get the same set (plus a CSP)
 * from apps/web/public/_headers. API responses are JSON or downloads, never pages,
 * so they get the strictest policy available.
 */
app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  // Files are previewed in same-origin frames and opened in tabs (PDFs, images), so
  // they may be framed by this app and are not sandboxed — a sandbox CSP stops the
  // browser's PDF viewer. What keeps them safe is assets.ts: nosniff, and anything
  // not on its inline-safe list is forced to an attachment.
  const file = c.req.path.startsWith('/api/assets/download/') || (c.req.method === 'GET' && c.req.path.startsWith('/api/assets/')) || c.req.path === '/api/email/export';
  if (file) {
    c.header('X-Frame-Options', 'SAMEORIGIN');
    c.header('Content-Security-Policy', "frame-ancestors 'self'");
  } else if (c.req.path.startsWith('/api/public/unsubscribe/')) {
    // The one API path that is a page: it must be able to submit its own form, and
    // nothing else — no scripts, no other origins.
    c.header('X-Frame-Options', 'DENY');
    c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; sandbox allow-forms");
    c.header('Cache-Control', 'no-store');
  } else if (c.req.path.startsWith('/api/')) {
    c.header('X-Frame-Options', 'DENY');
    c.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; sandbox");
    if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store');
  } else {
    c.header('X-Frame-Options', 'DENY');
  }
});

// ── Health Check (monitoring / uptime pings) ────────────────────
app.get('/api/health', (c) => c.json({
  status: 'ok',
  service: 'Pleiades API',
  version: '2.0.0',
  timestamp: new Date().toISOString(),
  endpoints: ['/auth', '/core', '/hr', '/finance', '/legal', '/tech', '/acquisition', '/admin', '/crm', '/portal', '/dashboard'],
}));

// ── Route Registry ──────────────────────────────────────────────
// Auth — login + whoami (no module gate, only auth middleware inside)
app.route('/api/auth', authRouter);

// Core — employees, labs, clients, committees, monthly-reports, docs (auth only)
app.route('/api/core', coreRouter);

// Departmental APIs — each gated by requireAppAccess(module)
app.route('/api/hr', hrRouter);
app.route('/api/tasks', tasksRouter);
app.route('/api/finance', financeRouter);
app.route('/api/legal', legalRouter);
app.route('/api/tech', techRouter);
app.route('/api/acquisition', acquisitionRouter);
app.route('/api/ops', opsRouter);



// Admin — roles, permissions, users, API keys, audit logs (ops gate)
app.route('/api/admin', adminRouter);
/**
 * Posts. Top level rather than inside `/api/admin`, because four different grants
 * legitimately read the list and only one of them is an admin feature — see the note
 * in routes/appointments.ts.
 */
app.route('/api/appointments', appointmentsRouter);
/**
 * Currencies. Top level, because a payslip and a deal need to know what a symbol is
 * and neither can reach `/api/finance/*` — see routes/currencies.ts.
 */
app.route('/api/currencies', currenciesRouter);

// Agents
app.route('/api/agents/slack', slackAgentRouter(app));

// CRM — Committee CRM system (crm gate)
app.route('/api/crm', crmRouter);

// Portal — Client-facing portal (own JWT auth)
app.route('/api/portal', portalRouter);

// Dashboard — User personal dashboard (auth only)
app.route('/api/dashboard', dashboardRouter);

// Time — other people's logged time and task contributions. Top level because a
// department head or manager reads it without any HR grant; see routes/time.ts.
app.route('/api/time', timeRouter);

// Permissions — Granular access control management
app.route('/api/permissions', permissionsRouter);
app.route('/api/assets', assetsRouter);
app.route('/api/notifications', notificationsRouter);
// Mail — mailboxes, sending, templates. Top-level rather than inside a
// department: `<app>/email` gates each route, because mail is a feature of
// every department and an app of none.
app.route('/api/email', emailRouter);
/**
 * Signature-verified, unauthenticated by necessity, and deliberately NOT under
 * `/api/email` — see src/routes/webhooks.ts for why it is its own trust domain.
 */
app.route('/api/webhooks', webhooksRouter);
app.route('/api/public/calendar', calendarRouter);
/*
 * The AI emailer's opt-out. Unauthenticated because the law requires an opt-out that
 * works without an account; the HMAC in the token is its whole authorization, as the
 * Svix signature is for the webhook above. See src/routes/unsubscribe.ts.
 */
app.route('/api/public/unsubscribe', unsubscribeRouter);
app.route('/api/messages', messagesRouter);

// ── 404 Catch-all ────────────────────────────────
app.notFound(async (c) => {
  const path = new URL(c.req.url).pathname;

  // An unmatched /api path is a genuine 404 and should say so in JSON.
  if (path.startsWith('/api/')) {
    return c.json({ success: false, error: 'Route not found' }, 404);
  }

  // Everything else is a client route. Serving index.html here is what makes
  // deep links and refreshes work: /hr, /admin and /accountant match no file,
  // so without this they fell through to the JSON 404 above and every reload
  // away from `/` broke.
  const spa = await c.env.ASSETS.fetch(new Request(new URL('/', c.req.url), c.req.raw));
  return new Response(spa.body, {
    status: 200,
    headers: spa.headers,
  });
});

// ── Error Handler ───────────────────────────────────────────────
app.onError((err, c) => {
  console.error('[unhandled]', err);
  return c.json({ success: false, error: 'Internal server error' }, 500);
});

/**
 * The Worker's entrypoint.
 *
 * An object rather than the bare Hono app, because a bare app has no
 * `scheduled` handler and cron triggers would fire into nothing.
 */
export default {
  fetch: app.fetch,

  /**
   * Inbound mail.
   *
   * Invoked for every message a Cloudflare Email Routing rule aims at this
   * script. That rule lives only in the dashboard, so nothing in this repository
   * can tell you whether mail is actually being received — `wrangler.jsonc` shows
   * the outbound binding and says nothing about this handler being reachable.
   *
   * It must never throw. Email Routing keeps no copy of a message, so an
   * exception here does not retry into a queue — it bounces or loses somebody's
   * real mail. `handleInbound` guards every step and writes the raw bytes to R2
   * before parsing anything, so a message survives even when reading it fails;
   * this outer catch is the last line of that defence, not the only one.
   *
   * Not awaited via waitUntil: the handler IS the work, and returning before it
   * finishes lets the platform cancel it halfway — the same reasoning as
   * `scheduled` below.
   */
  async email(message: ForwardableEmailMessage, env: Env, _ctx: ExecutionContext): Promise<void> {
    try {
      const { handleInbound } = await import('./email/inbound');
      await handleInbound(message, env);
    } catch (err) {
      console.error('[email] inbound handler threw at the top level:', err);
    }
  },

  /**
   * The accountant's scheduled check.
   *
   * `ctx.waitUntil` is not used: the run *is* the work, and returning before it
   * finishes would let the platform cancel it halfway. A failure is logged and
   * swallowed — a scheduled handler that throws is retried, and a retried agent
   * turn would post the same suggestion twice.
   */
  async scheduled(event: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    // Retention first, and outside the runner: the index must stay bounded
    // whether or not `daily_runner_actor` is set. Once a day, not twice — a
    // second sweep six hours later has nothing left to find.
    if (event.cron === '0 6 * * *') {
      try {
        const { pruneJournalVectors } = await import('./agents/accountant/journal');
        const { pruned, cutoff } = await pruneJournalVectors(env);
        if (pruned > 0) console.log(`[journal] pruned ${pruned} vector(s) older than ${cutoff}`);
      } catch (err) {
        console.error('[journal] retention sweep failed:', err);
      }

      // Mail retention, on the daily cron rather than the five-minute one: it deletes
      // R2 objects and there is nothing to gain from doing that 288 times a day.
      try {
        const { prune } = await import('./email/outbox');
        const r = await prune(env);
        if (r.messages || r.drafts) {
          console.log(`[email] pruned ${r.messages} message(s), ${r.drafts} stale draft(s), ${r.objects} object(s)`);
        }
      } catch (err) {
        console.error('[email] retention sweep failed:', err);
      }
    }

    // Guarded on the cron expression, and it has to be.
    //
    // This block used to run for EVERY cron event, which was harmless while the
    // only two were twelve hours apart. The email sweep below fires every five
    // minutes, so leaving it unguarded would post an agent turn 288 times a day
    // — the same suggestion, over and over, to the same Slack channel.
    if (event.cron === '0 6 * * *' || event.cron === '0 17 * * *') {
      try {
        const { runDailyCheck } = await import('./agents/accountant/daily-runner');
        // A scheduled run has no request to take an origin from. The var keeps a
        // preview deployment from calling back into production.
        const result = await runDailyCheck(env, env.WORKER_ORIGIN);
        console.log(
          `[daily-runner] ${event.cron}:`,
          result.ran ? `posted ${result.messageId}` : `skipped — ${result.reason}`,
        );
      } catch (err) {
        console.error('[daily-runner] failed:', err);
      }
    }

    // The outbox reaper. An enqueue already sends immediately through
    // ctx.waitUntil, so everything here is a message that did not go out first
    // time: a retryable provider failure whose backoff has elapsed, one whose
    // Worker was evicted mid-send, or a scheduled send coming due.
    if (event.cron === '*/5 * * * *') {
      // Timers left running past the caps (16 h work, 12 h pause) are closed and
      // marked, so a forgotten timer cannot run all weekend. See src/time/store.ts.
      try {
        const { sweepForgotten } = await import('./time/store');
        const closed = await sweepForgotten(env.DB, Date.now());
        if (closed > 0) console.log(`[time] auto-closed ${closed} forgotten timer(s)`);
      } catch (err) {
        console.error('[time] sweep failed:', err);
      }

      // Rate-limit windows that ended over a day ago.
      try {
        const { sweepRateLimits } = await import('./utils/rate-limit');
        await sweepRateLimits(env.DB, Date.now());
      } catch (err) {
        console.error('[rate-limit] sweep failed:', err);
      }

      // Repeating tasks: create every occurrence that has come inside its lead
      // window. Idempotent by construction (src/tasks/recurring.ts), so a tick that
      // overlaps another, or a retried invocation, creates nothing twice.
      try {
        const { runDueSeries } = await import('./tasks/recurring');
        const created = await runDueSeries(env, Date.now());
        if (created > 0) console.log(`[recurring] created ${created} occurrence(s)`);
      } catch (err) {
        console.error('[recurring] run failed:', err);
      }

      try {
        const { sweep } = await import('./email/outbox');
        const result = await sweep(env);
        // Silent on an empty tick. This fires 288 times a day and a log line
        // saying "nothing to do" that often is a log nobody reads.
        if (result.attempted > 0) {
          console.log(`[email] swept ${result.attempted}: ${result.sent} sent, ${result.failed} failed`);
        }
      } catch (err) {
        console.error('[email] sweep failed:', err);
      }

      // The Acquisition AI emailer: discovery, send planning, the daily report, and
      // its due jobs (each run in its own invocation). Off unless switched on in
      // its Settings; idempotent by key, so an overlapping tick doubles nothing.
      try {
        const { outreachTick } = await import('./outreach/tick');
        const r = await outreachTick(env);
        if (r.ran && (r.dispatched || r.report || (Array.isArray(r.discovery) && r.discovery.length))) {
          console.log('[outreach] tick:', JSON.stringify(r));
        }
      } catch (err) {
        console.error('[outreach] tick failed:', err);
      }
    }
  },
};
