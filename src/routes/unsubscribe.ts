import { Hono } from 'hono';
import { Env } from '../index';
import { verifyUnsubscribeToken, applyUnsubscribe } from '../outreach/suppress';
import { clientIp, limited } from '../utils/rate-limit';

/**
 * /api/public/unsubscribe/:token — the AI emailer's opt-out.
 *
 * Unauthenticated by necessity: the law requires an opt-out that works without an
 * account, and mail clients' one-click unsubscribe (RFC 8058) POSTs here with no
 * session. The HMAC in the token (suppress.ts) is the whole authorization, exactly
 * as the Svix signature is for the Resend webhook — the only other unauthenticated
 * write in the system. It can do one thing: opt the lead it names out. It reveals
 * nothing (the page never shows the address), and a bad token gets the same calm
 * page as a good one, so it cannot be used to probe for leads.
 *
 * GET shows a confirm button rather than acting, because link scanners in mail
 * gateways fetch every URL in a message; POST (the button, or the one-click header)
 * acts.
 */
const unsubscribeRouter = new Hono<{ Bindings: Env }>();

const page = (title: string, body: string, form?: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>body{font-family:-apple-system,Helvetica,Arial,sans-serif;background:#f6f6f8;color:#222;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center}
main{background:#fff;max-width:420px;margin:16px;padding:32px;border-radius:12px;box-shadow:0 2px 12px rgba(0,0,0,.06)}
h1{font-size:20px;margin:0 0 12px}p{line-height:1.5;color:#555}button{background:#222;color:#fff;border:0;border-radius:8px;padding:12px 20px;font-size:15px;cursor:pointer}</style>
</head><body><main><h1>${title}</h1><p>${body}</p>${form ?? ''}</main></body></html>`;

unsubscribeRouter.get('/:token', async (c) => {
  const limitedRes = await limited(c, 'unsubscribe', clientIp(c));
  if (limitedRes) return limitedRes;
  return c.html(page(
    'Unsubscribe',
    'Press the button to stop receiving these emails from Godwin Austen Labs.',
    `<form method="post"><button type="submit">Unsubscribe</button></form>`,
  ));
});

unsubscribeRouter.post('/:token', async (c) => {
  const limitedRes = await limited(c, 'unsubscribe', clientIp(c));
  if (limitedRes) return limitedRes;
  try {
    const contactId = await verifyUnsubscribeToken(c.env, c.req.param('token'));
    if (contactId) await applyUnsubscribe(c.env, contactId, 'unsubscribe link');
    else console.warn('[unsubscribe] a token that was not ours was presented');
  } catch (err) {
    console.error('[unsubscribe] failed:', err);
    return c.html(page('Something went wrong', 'We could not record that just now. Please try again, or reply "stop" to the email.'), 500);
  }
  return c.html(page('You are unsubscribed', 'You will not receive further emails like this from us. Sorry for the bother.'));
});

export default unsubscribeRouter;
