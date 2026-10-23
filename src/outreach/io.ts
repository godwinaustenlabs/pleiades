import { generateText } from 'ai';
import { createWorkersAI } from 'workers-ai-provider';
import type { LanguageModel } from 'ai';
import { Env } from '../index';
import { gatewaySettings } from '../utils/model';

/**
 * Everything the emailer does that leaves the Worker, behind one interface.
 *
 * The pipeline functions take a `Deps` and the routes pass `realDeps(env)`. Tests
 * pass fakes instead — the suite must never spend Places quota, Tavily credits or
 * the shared Workers AI allowance, and must never mail a stranger. `vitest.config`
 * blanks the provider keys as a second line of defence, as it does for Resend.
 */

export interface LlmResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

export interface Deps {
  /** Outbound HTTP: websites, search and maps APIs, DNS-over-HTTPS. */
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  /** One tool-less model call. */
  llm: (model: string, system: string, prompt: string) => Promise<LlmResult>;
  /** Embeddings, one vector per input. */
  embed: (model: string, texts: string[]) => Promise<number[][]>;
  now: () => number;
}

/** The AI Gateway the emailer's model calls are logged and rate-limited under. */
export const OUTREACH_GATEWAY = 'pleiades-outreach-agent';

/** Language model for a task, through the emailer's gateway. Used by the chat agent too. */
export function outreachModel(env: Env, modelId: string): LanguageModel {
  const workersai = createWorkersAI({ binding: env.AI as any });
  return workersai(modelId as any, gatewaySettings(env, env.AI_GATEWAY_OUTREACH ?? OUTREACH_GATEWAY)) as LanguageModel;
}

/**
 * Runs a model call through the emailer's gateway, and once more straight at Workers
 * AI if the gateway itself refused (missing, misconfigured, its own rate limit). The
 * gateway is for logs and limits; an absent one must not stop the emailer — the same
 * choice utils/model.ts makes when the gateway token is unset. Loud when it happens.
 */
async function viaGateway<T>(env: Env, run: (withGateway: boolean) => Promise<T>): Promise<T> {
  try {
    return await run(true);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/gateway|AiGateway|2001|2002|2009/i.test(msg)) throw err;
    console.warn(`[outreach] AI Gateway "${env.AI_GATEWAY_OUTREACH ?? OUTREACH_GATEWAY}" refused the call (${msg.slice(0, 160)}); calling Workers AI directly.`);
    return run(false);
  }
}

export function realDeps(env: Env): Deps {
  return {
    fetch: (input, init) => fetch(input, init),
    now: () => Date.now(),
    async llm(model, system, prompt) {
      const result = await viaGateway(env, (gw) => generateText({
        model: gw ? outreachModel(env, model) : createWorkersAI({ binding: env.AI as any })(model as any) as LanguageModel,
        system,
        prompt,
        temperature: 0.2,
        // Workers AI's default is 256 tokens, which cut a fit judgement (one quote per
        // criterion) off mid-object: "unterminated JSON" on most score jobs in production.
        maxOutputTokens: 2048,
        providerOptions: { 'workers-ai': { reasoning_effort: 'low' } },
      }));
      return {
        // gpt-oss sometimes ends a turn with its whole answer in the reasoning channel
        // and an empty `text` — which read as "the model returned no JSON" and failed
        // 30 enrich jobs in production. The JSON parser finds the object either way.
        text: result.text?.trim() ? result.text : (result.reasoningText ?? ''),
        inputTokens: result.usage?.inputTokens ?? 0,
        outputTokens: result.usage?.outputTokens ?? 0,
      };
    },
    async embed(model, texts) {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += 25) {
        const batch = texts.slice(i, i + 25);
        const res: any = await viaGateway(env, (gw) => (env.AI as any).run(
          model, { text: batch }, gw ? gatewaySettings(env, env.AI_GATEWAY_OUTREACH ?? OUTREACH_GATEWAY) : {},
        ));
        out.push(...((res?.data ?? []) as number[][]));
      }
      return out;
    },
  };
}
