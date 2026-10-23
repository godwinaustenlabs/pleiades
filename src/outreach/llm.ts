import { z } from 'zod';
import { Env } from '../index';
import type { Deps } from './io';
import type { OutreachConfig } from './config';
import { assertBudget, estimateNeurons, recordUsage } from './usage';

/**
 * Tool-less model calls that must come back as data.
 *
 * Every model call in the pipeline goes through here: extraction, rubric compiling,
 * fit judging, writing, reply classification. None of them has tools, and every
 * answer is parsed against a zod schema — a model reading a stranger's website or a
 * stranger's reply can at worst produce a wrong value of the right shape, never an
 * action. Recipients, senders and every decision about who is mailed are made in
 * code, from rows.
 */

export type ModelTask = 'extract' | 'judge' | 'write' | 'classify';

const MODEL_KEY: Record<ModelTask, keyof OutreachConfig> = {
  extract: 'model_extract', judge: 'model_judge', write: 'model_write', classify: 'model_classify',
};

/** The first {...} or [...] in the text, tolerating fences and prose around it. */
export function extractJson(text: string): unknown {
  const cleaned = text.replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.search(/[[{]/);
  if (start < 0) throw new Error('The model returned no JSON.');
  const open = cleaned[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === open) depth++;
    else if (ch === close && --depth === 0) return JSON.parse(cleaned.slice(start, i + 1));
  }
  throw new Error('The model returned unterminated JSON.');
}

/**
 * One call, parsed. Retries once with the parse error fed back, then throws.
 * Spends against the neuron budget before and records after.
 */
export async function llmJson<T>(
  env: Env, deps: Deps, cfg: OutreachConfig, task: ModelTask,
  system: string, prompt: string, shape: z.ZodType<T>, ref?: string,
): Promise<T> {
  const primary = String(cfg[MODEL_KEY[task]]);
  // The retry goes to the judging model when it differs: a small model that could not
  // produce the shape once usually cannot the second time either.
  const fallback = task === 'judge' ? primary : String(cfg.model_judge);
  let lastError = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const model = attempt === 0 ? primary : fallback;
    await assertBudget(env, cfg, 'neurons', deps.now(), 50);
    const res = await deps.llm(
      model,
      `${system}\n\nAnswer with JSON only — no prose, no code fence.`,
      attempt === 0 ? prompt : `${prompt}\n\nYour previous answer was rejected: ${lastError}. Answer again, as valid JSON matching the shape exactly.`,
    );
    await recordUsage(env, 'neurons', estimateNeurons(model, res.inputTokens, res.outputTokens), deps.now(), model, ref ? `${task}:${ref}` : task);
    try {
      const parsed = shape.safeParse(extractJson(res.text));
      if (parsed.success) return parsed.data;
      lastError = parsed.error.issues.map((i) => `${i.path.join('.') || 'value'}: ${i.message}`).join('; ').slice(0, 300);
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }
  throw new Error(`The ${task} model did not return usable data: ${lastError}`);
}

export async function embedTexts(env: Env, deps: Deps, cfg: OutreachConfig, texts: string[]): Promise<number[][]> {
  await assertBudget(env, cfg, 'neurons', deps.now(), 5);
  const vectors = await deps.embed(cfg.model_embed, texts);
  const tokens = texts.reduce((n, t) => n + Math.ceil(t.length / 4), 0);
  await recordUsage(env, 'neurons', estimateNeurons(cfg.model_embed, tokens, 0), deps.now(), cfg.model_embed, 'embed');
  return vectors;
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0; let na = 0; let nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i];
  }
  return na && nb ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}
