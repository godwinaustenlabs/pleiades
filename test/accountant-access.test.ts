import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { env } from 'cloudflare:test';
import { resetDatabase, reseed } from './helpers';
import { mayUseAccountant } from '../src/agents/accountant/access';

/**
 * Who may drive the accountant, on the path that has no request context (Slack).
 *
 * It used to read `user_app_permissions` only. Since migration 0047 grants
 * normally live on POSTS, so a person holding `finance/agent` through their
 * appointment was refused here while the Finance UI — which goes through rbac.ts —
 * let them in. One resolver for both.
 */

beforeAll(async () => {
  await resetDatabase();
});

beforeEach(async () => {
  await reseed();
});

describe('mayUseAccountant', () => {
  it('admits finance/agent edit held through an active post', async () => {
    await env.DB.prepare(
      `INSERT INTO appointment_app_permissions (id,appointment_id,app_name,feature,can_view,can_edit,can_delete,created_at,updated_at)
       VALUES ('aap_cmo_agent','ap_cmo','finance','agent',1,1,0,0,0)`,
    ).run();
    expect(await mayUseAccountant(env, 'u_dual')).toEqual({ allowed: true });
  });

  it('does not count a post that has ended', async () => {
    await env.DB.prepare(
      `INSERT INTO appointment_app_permissions (id,appointment_id,app_name,feature,can_view,can_edit,can_delete,created_at,updated_at)
       VALUES ('aap_ended_agent','ap_ended','finance','agent',1,1,0,0,0)`,
    ).run();
    expect((await mayUseAccountant(env, 'u_dual')).allowed).toBe(false);
  });

  it('admits a grant on the person, and refuses view-only', async () => {
    await env.DB.prepare(
      `INSERT INTO user_app_permissions (id,user_id,app_name,feature,can_view,can_edit,can_delete,created_at,updated_at)
       VALUES ('uap_hold_agent','u_hold','finance','agent',1,0,0,0,0)`,
    ).run();
    expect((await mayUseAccountant(env, 'u_hold')).allowed).toBe(false);
    await env.DB.prepare(`UPDATE user_app_permissions SET can_edit = 1 WHERE id = 'uap_hold_agent'`).run();
    expect((await mayUseAccountant(env, 'u_hold')).allowed).toBe(true);
  });

  it('refuses an inactive account whatever it holds', async () => {
    await env.DB.prepare(
      `INSERT INTO user_app_permissions (id,user_id,app_name,feature,can_view,can_edit,can_delete,created_at,updated_at)
       VALUES ('uap_hold_agent2','u_hold','finance','agent',1,1,1,0,0)`,
    ).run();
    await env.DB.prepare(`UPDATE users_logins SET is_active = 0 WHERE id = 'u_hold'`).run();
    expect((await mayUseAccountant(env, 'u_hold')).allowed).toBe(false);
  });
});
