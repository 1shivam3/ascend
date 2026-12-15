import { GoogleGenAI } from '@google/genai';
import {
  getServerGeminiApiKey,
  getServerGroqApiKey,
  getServerOpenRouterApiKey,
  redactSecrets,
} from './server-security';
import { checkGlobalRateLimit, RateLimitUnavailableError } from './rate-limit';
import { reportServerError } from './server-error-report';

/**
 * Global daily AI circuit breaker (QA4-002 / RB-2).
 *
 * Per-IP route limits alone cannot stop distributed quota burn (many IPs,
 * each under its own limit). This breaker counts each REQUEST once
 * (P3-H3, Batch 15 — reversing SEC-3's per-attempt counting: a
 * failure-engineered request burned 5–7 global slots per actor slot,
 * so ~2 free accounts could kill AI fleet-wide for 24h instead of
 * the documented ~10). assertAiDailyBudget runs once at the top of
 * executeMultiProviderText/Vision. Provider spend per request is
 * still bounded by the chain length, the shared deadline, and
 * stop-on-client-error below. Counted against one fleet-wide key in
 * the shared rate-limit store, over a 24h window. When the cap
 * trips, AI calls fail fast with a clear error until the window
 * resets — no provider is contacted, so no quota is spent.
 *
 * Default cap: 500 requests/day (lowered from 2,000 in the 2026-10-26
 * security review — P2-3). Real usage is a small user base making at
 * most a few dozen AI calls per person per day, so 500 still sits well
 * above legitimate traffic while cutting worst-case daily burn to a
 * quarter of the old bound. Tune with the AI_DAILY_GLOBAL_CAP env var.
 * A cap <= 0 does NOT disable the breaker (SEC-10): it falls back to
 * the default. The only disable is AI_DAILY_CAP_DISABLED=1.
 */
export const DEFAULT_AI_DAILY_GLOBAL_CAP = 500;

export class AiGlobalCapExceededError extends Error {
  constructor(cap: number) {
    super(
      `AI service daily limit reached (${cap} requests per 24h). AI features are paused until the daily window resets.`
    );
    this.name = 'AiGlobalCapExceededError';
  }
}

/**
 * P2-S9: the cap CHECK itself could not run (limiter backend down or
 * unconfigured). Distinct from AiGlobalCapExceededError so routes can
 * answer an honest 503 AI_UNAVAILABLE instead of claiming the daily
 * cap was reached (429) or a generic provider failure (500/502).
 */
export class AiGlobalCapUnavailableError extends Error {
  constructor() {
    super(
      'AI daily budget check is temporarily unavailable. AI features are paused until the limiter recovers.'
    );
    this.name = 'AiGlobalCapUnavailableError';
  }
}

export function getAiDailyGlobalCap(): number {
  const raw = Number(process.env.AI_DAILY_GLOBAL_CAP);
  if (Number.isFinite(raw) && raw > 0) return Math.floor(raw);
  // SEC-10: a cap of 0/negative used to silently disable the spend
  // breaker — one bad env edit meant unbounded provider spend. The
  // breaker now only disables via the explicit opt-out flag.
  if (process.env.AI_DAILY_CAP_DISABLED === '1') return 0;
  return DEFAULT_AI_DAILY_GLOBAL_CAP;
}

// SEC-3: cap-exhaustion alerting. reportServerError with no request
// is structured-log only (Sentry needs the client's diagnostics
// consent header, which the provider layer never sees) — the log
// line is the alert surface. Throttled to once per hour per instance
// so a distributed caller sitting on the cap cannot flood the logs.
let lastAiCapAlertAt = 0;
export function resetAiCapAlertForTests(): void {
  lastAiCapAlertAt = 0;
}

async function assertAiDailyBudget(): Promise<void> {
  const cap = getAiDailyGlobalCap();
  if (cap <= 0) return; // breaker explicitly disabled via env
  let result;
  try {
    result = await checkGlobalRateLimit({
      windowMs: 24 * 60 * 60 * 1000,
      maxRequests: cap,
      keyPrefix: 'ai-global-daily',
      // P2-S9: fail CLOSED. The old failClosed:false degraded to
      // per-instance in-memory counting when the limiter RPC errored
      // mid-chain — cap x instance count during an outage, which a
      // caller who can induce RPC errors (e.g. table bloat, P2-S10)
      // could exploit. Routes already 503 on limiter outage before
      // the provider layer; a failure here now stops the chain the
      // same way instead of silently proceeding.
      failClosed: true,
    });
  } catch (err) {
    if (err instanceof RateLimitUnavailableError) {
      throw new AiGlobalCapUnavailableError();
    }
    throw err;
  }
  if (!result.success) {
    const err = new AiGlobalCapExceededError(cap);
    const now = Date.now();
    if (now - lastAiCapAlertAt >= 60 * 60 * 1000) {
      lastAiCapAlertAt = now;
      reportServerError(null, 'ai-global-cap', err);
    }
    throw err;
  }
}

export interface VisionOptions {
  imageBase64: string;
  mimeType?: string;
  prompt: string;
  systemPrompt?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface TextOptions {
  prompt: string;
  systemPrompt?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ProviderExecutionResult<T> {
  data: T;
  provider: 'gemini' | 'groq' | 'openrouter';
  model: string;
}

/**
 * Creates an AbortController combining a timeout with an optional caller AbortSignal.
 */
function createTimeoutController(timeoutMs: number, parentSignal?: AbortSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let onAbort: (() => void) | null = null;
  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort();
    } else {
      onAbort = () => controller.abort();
      parentSignal.addEventListener('abort', onAbort, { once: true });
    }
  }

  const cleanup = () => {
    clearTimeout(timer);
    if (onAbort && parentSignal) {
      parentSignal.removeEventListener('abort', onAbort);
    }
  };

  return { signal: controller.signal, cleanup };
}

/**
 * Strips markdown code blocks and isolates valid JSON objects or arrays.
 */
export function cleanAndParseJson<T = any>(rawText: string): T {
  if (!rawText || typeof rawText !== 'string') {
    throw new Error('Empty response received from AI model');
  }

  let cleaned = rawText
    .replace(/^```json\s*/im, '')
    .replace(/^```\s*/im, '')
    .replace(/\s*```$/m, '')
    .trim();

  // If there's conversational text before or after, extract the outer-most JSON object or array
  const firstBrace = cleaned.indexOf('{');
  const firstBracket = cleaned.indexOf('[');

  let startIdx = -1;
  let endIdx = -1;

  if (firstBrace !== -1 && (firstBracket === -1 || firstBrace < firstBracket)) {
    startIdx = firstBrace;
    endIdx = cleaned.lastIndexOf('}');
  } else if (firstBracket !== -1) {
    startIdx = firstBracket;
    endIdx = cleaned.lastIndexOf(']');
  }

  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    cleaned = cleaned.substring(startIdx, endIdx + 1);
  }

  return JSON.parse(cleaned) as T;
}

// Shared wall-clock execution limits
export const DEFAULT_AI_TIMEOUT_MS = 19000;
export const GROQ_STAGE_TIMEOUT_MS = 5000;
export const OPENROUTER_STAGE_TIMEOUT_MS = 6000;
export const GEMINI_STAGE_TIMEOUT_MS = 8000;

/**
 * REL-7 (Batch 8): per-stage cumulative budget caps as fractions of
 * the shared deadline. Without them, a hanging first provider
 * (model-by-model retries) could consume the whole deadline and
 * the distinct fallbacks got ~0s exactly when they were needed.
 * Stage 0 (Groq) must finish by 45% of the deadline, stage 1
 * (OpenRouter) by 80%, stage 2 (Gemini) gets the remainder.
 */
export const AI_STAGE_BUDGET_FRACTIONS = [0.45, 0.8, 1] as const;

export function aiStageEndMs(
  stageIndex: 0 | 1 | 2,
  startTime: number,
  overallTimeoutMs: number,
): number {
  return startTime + Math.floor(overallTimeoutMs * AI_STAGE_BUDGET_FRACTIONS[stageIndex]);
}

/**
 * REL-7: a 429 (quota) or 5xx from a provider will not be fixed by
 * immediately trying the same provider's next model — same quota,
 * same outage. Skip the rest of that provider's models.
 */
export function isProviderQuotaOrServerError(message: string): boolean {
  return /\((?:429|5\d\d)\)/.test(message) || /\b429\b/.test(message);
}

/**
 * P3-H3: client-error-class failures — the REQUEST itself is
 * definitively invalid (malformed/oversized input), so every
 * later provider/model will reject it the same way. Continuing
 * the chain only burns provider quota and deadline.
 * Deliberately NOT included: 401/403 (our key for THAT provider —
 * other providers have different keys), 404 (model decommissioned —
 * the next model may exist), 429/5xx (handled per-provider above),
 * and unparseable model output (another model may answer cleanly).
 * Batch 17 (chain-stop LOW): safety/content-policy blocks are
 * NOT chain-stopping either — they are provider-specific
 * false-positive prone (a Groq safety block on a legitimate meal
 * photo used to kill the whole chain); the next provider's
 * classifier may accept the same image. Only definitive
 * request-invalid evidence stops the chain.
 */
export function isClientErrorClassFailure(message: string): boolean {
  // Provider/model-specific rejections ("model X does not support
  // response_format") are 400s too, but the NEXT provider may accept
  // the same request — those keep the chain alive.
  if (/\b(?:unsupported|not supported|does not support)\b/i.test(message)) {
    return false;
  }
  // Safety/policy blocks: provider-specific, keep the chain alive
  // even when they arrive with a 400 status — unless the message
  // ALSO carries definitive invalid-request evidence.
  const definitive =
    /\b(?:invalid[_ ]?(?:image|request|argument)|payload too large)\b/i.test(
      message,
    ) || /\((?:413|422)\)/.test(message);
  if (
    /\b(?:content[_ ]?policy|safety (?:block|filter)|blocked (?:prompt|content))\b/i.test(
      message,
    ) &&
    !definitive
  ) {
    return false;
  }
  if (/\((?:400|413|422)\)/.test(message)) return true;
  return definitive;
}

/** P3-H3: thrown to stop the whole chain on a client-error failure. */
export class AiClientErrorFailure extends Error {
  constructor(detail: string) {
    super(`AI request rejected as invalid (client-error class): ${detail}`);
    this.name = 'AiClientErrorFailure';
  }
}

// Groq models: ultra-fast inference with dedicated LPU
// qwen/qwen3.8-27b verified live with multimodal image inputs in ~550ms.
// Text models (openai/gpt-oss-120b, openai/gpt-oss-20b) are strictly text-only and excluded from vision.
export const GROQ_VISION_MODELS = [
  'qwen/qwen3.8-27b',
];

export const GROQ_TEXT_MODELS = [
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'qwen/qwen3.8-27b',
];

// OpenRouter Vision Models — FREE-TIER FALLBACK (user decision, 2026-11-05):
// Meal photos go to Groq first; only when Groq is unavailable does the
// cascade fall through to these OpenRouter :free vision models, and only
// then to Google Gemini (the order the Privacy Policy §2 discloses).
// Free-tier endpoints may retain submitted data under their hosts' terms;
// every OpenRouter vision request carries the `X-Data-Collection: deny`
// header (see callOpenRouterVision). This reverses the earlier hard ban
// on :free vision models by the user's explicit decision of 2026-11-05,
// and the fallback is disclosed in the Privacy Policy.
// IDs verified against OpenRouter's public models listing
// (openrouter.ai/api/v1/models) on 2026-11-05: zero pricing and image in
// architecture.input_modalities for both.
export const OPENROUTER_VISION_MODELS: string[] = [
  'nvidia/nemotron-3.5-super-vl:free',
  'google/gemma-4-31b-it:free',
];

// OpenRouter verified models for text-only (natural language logging, coach)
// Empirically tested live with sub-3s response latencies under valid JSON completion
export const OPENROUTER_TEXT_MODELS = [
  'liquid/lfm-2.5-2.6b:free',
  'poolside/laguna-xs-2.1:free',
];

// Active production models supported by Google GenAI SDK (@google/genai)
// Both gemini-3.1-flash-lite and gemini-3.5-flash-lite have been empirically verified live
// with multimodal meal image inference (~1.9s - 2.3s latency) and separate active quotas.
// Note: gemini-3.5-flash was verified to route to gemini-3.6-flash which hit daily free quota (429),
// and gemini-2.5-flash is decommissioned for new users (404).
export const GEMINI_VISION_MODELS = [
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash-lite',
];

export const GEMINI_TEXT_MODELS = [
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash-lite',
];

/**
 * 1. Executes Gemini API calls using the Google Gen AI SDK.
 */
async function callGeminiVision<T>(
  apiKey: string,
  model: string,
  opts: VisionOptions,
  timeoutMs: number
): Promise<T> {
  const ai = new GoogleGenAI({ apiKey });
  const { signal, cleanup } = createTimeoutController(timeoutMs, opts.signal);

  try {
    const imagePart = {
      inlineData: {
        mimeType: opts.mimeType || 'image/jpeg',
        data: opts.imageBase64,
      },
    };

    const fullPrompt = opts.systemPrompt
      ? `${opts.systemPrompt}\n\n${opts.prompt}`
      : opts.prompt;

    const response = await ai.models.generateContent({
      model,
      contents: [imagePart, fullPrompt],
      config: {
        responseMimeType: 'application/json',
        temperature: 0.1,
        abortSignal: signal,
      },
    });

    return cleanAndParseJson<T>(response.text || '');
  } finally {
    cleanup();
  }
}

/**
 * 2. Executes Groq Cloud API calls using OpenAI-compatible chat completions.
 */
async function callGroqVision<T>(
  apiKey: string,
  model: string,
  opts: VisionOptions,
  timeoutMs: number
): Promise<T> {
  const { signal, cleanup } = createTimeoutController(timeoutMs, opts.signal);

  try {
    const mime = opts.mimeType || 'image/jpeg';
    const messages: any[] = [];

    if (opts.systemPrompt) {
      messages.push({ role: 'system', content: opts.systemPrompt });
    }

    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: `${opts.prompt}\n\nIMPORTANT: Return ONLY valid JSON.` },
        {
          type: 'image_url',
          image_url: { url: `data:${mime};base64,${opts.imageBase64}` },
        },
      ],
    });

    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.1,
      }),
      signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Groq ${model} error (${res.status}): ${redactSecrets(errText)}`);
    }

    const json = await res.json();
    if (json.error) {
      const errMsg = json.error.message || JSON.stringify(json.error);
      throw new Error(`Groq ${model} error: ${redactSecrets(errMsg)}`);
    }
    const rawContent = json.choices?.[0]?.message?.content || '';
    return cleanAndParseJson<T>(rawContent);
  } finally {
    cleanup();
  }
}

/**
 * 3. Executes OpenRouter API calls using OpenAI-compatible chat completions.
 */
async function callOpenRouterVision<T>(
  apiKey: string,
  model: string,
  opts: VisionOptions,
  timeoutMs: number
): Promise<T> {
  // :free vision models are allowed here as the post-Groq fallback
  // (user decision, 2026-11-05 — see OPENROUTER_VISION_MODELS). The
  // X-Data-Collection: deny header below is sent on every request.
  const { signal, cleanup } = createTimeoutController(timeoutMs, opts.signal);

  try {
    const mime = opts.mimeType || 'image/jpeg';
    const messages: any[] = [];

    if (opts.systemPrompt) {
      messages.push({ role: 'system', content: opts.systemPrompt });
    }

    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: `${opts.prompt}\n\nIMPORTANT: Return ONLY valid JSON.` },
        {
          type: 'image_url',
          image_url: { url: `data:${mime};base64,${opts.imageBase64}` },
        },
      ],
    });

    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'HTTP-Referer': 'https://ascendtonext.vercel.app',
        'X-Title': 'ASCEND Strength System',
        'X-Data-Collection': 'deny',
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.1,
      }),
      signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`OpenRouter ${model} error (${res.status}): ${redactSecrets(errText)}`);
    }

    const json = await res.json();
    if (json.error) {
      const errMsg = json.error.message || JSON.stringify(json.error);
      throw new Error(`OpenRouter ${model} error: ${redactSecrets(errMsg)}`);
    }
    const rawContent = json.choices?.[0]?.message?.content || '';
    return cleanAndParseJson<T>(rawContent);
  } finally {
    cleanup();
  }
}

/**
 * Unified Multi-Provider Vision Execution with Automatic Cascading Fallback:
 * Groq -> OpenRouter -> Gemini
 *
 * Enforces one strict shared wall-clock deadline (default 19s) across all stages and models,
 * with real-time AbortSignal propagation and user cancellation.
 */
export async function executeMultiProviderVision<T>(
  opts: VisionOptions
): Promise<ProviderExecutionResult<T>> {
  // P3-H3: the global cap counts this REQUEST once, here — not per
  // provider attempt (see header). A cap trip throws
  // AiGlobalCapExceededError before any provider is contacted.
  const errors: string[] = [];
  const overallTimeoutMs = opts.timeoutMs ?? DEFAULT_AI_TIMEOUT_MS;
  const startTime = Date.now();
  const deadline = startTime + overallTimeoutMs;

  if (opts.signal?.aborted) {
    throw new Error('Vision request was aborted by client');
  }
  await assertAiDailyBudget();

  // Master controller enforcing the shared wall-clock deadline across ALL providers
  const masterController = new AbortController();
  const masterTimer = setTimeout(() => {
    masterController.abort(
      new Error(`AI vision request exceeded shared wall-clock deadline of ${overallTimeoutMs}ms`)
    );
  }, overallTimeoutMs);

  const parentSignal = opts.signal;
  let onParentAbort: (() => void) | null = null;
  if (parentSignal) {
    onParentAbort = () => {
      masterController.abort(parentSignal.reason || new Error('Vision request was aborted by client'));
    };
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }

  const getRemainingTime = () => Math.max(0, deadline - Date.now());
  const scopedOpts: VisionOptions = {
    ...opts,
    signal: masterController.signal,
  };

  try {
    // --- STAGE 1: GROQ CLOUD (Ultra-Fast LPU Inference ~500ms, max 5s timeout) ---
    const groqKey = getServerGroqApiKey();
    if (groqKey) {
      for (const model of GROQ_VISION_MODELS) {
        const remaining = getRemainingTime();
        if (remaining <= 50 || masterController.signal.aborted) break;
        // REL-7: stage budget cap so later fallbacks keep time.
        const stageRemaining = aiStageEndMs(0, startTime, overallTimeoutMs) - Date.now();
        if (stageRemaining <= 50) break;
        const attemptTimeout = Math.min(GROQ_STAGE_TIMEOUT_MS, remaining, stageRemaining);
        try {
          const data = await callGroqVision<T>(groqKey, model, scopedOpts, attemptTimeout);
          return { data, provider: 'groq', model };
        } catch (err: any) {
          if (masterController.signal.aborted && parentSignal?.aborted) throw err;
          const msg = redactSecrets(err?.message || String(err));
          errors.push(`Groq [${model}]: ${msg}`);
          // P3-H3: invalid request — no later provider will accept it.
          if (isClientErrorClassFailure(msg)) throw new AiClientErrorFailure(errors.join('\n'));
          // REL-7: quota/outage — next model of same provider won't help.
          if (isProviderQuotaOrServerError(msg)) break;
        }
      }
    } else {
      errors.push('Groq: GROQ_API_KEY not configured');
    }

    // --- STAGE 2: OPENROUTER (free-tier vision fallback — only reached when Groq fails; user decision 2026-11-05) ---
    const openRouterKey = getServerOpenRouterApiKey();
    if (openRouterKey && OPENROUTER_VISION_MODELS.length > 0) {
      for (const model of OPENROUTER_VISION_MODELS) {
        const remaining = getRemainingTime();
        if (remaining <= 50 || masterController.signal.aborted) break;
        // REL-7: stage budget cap so later fallbacks keep time.
        const stageRemaining = aiStageEndMs(1, startTime, overallTimeoutMs) - Date.now();
        if (stageRemaining <= 50) break;
        const attemptTimeout = Math.min(OPENROUTER_STAGE_TIMEOUT_MS, remaining, stageRemaining);
        try {
          const data = await callOpenRouterVision<T>(openRouterKey, model, scopedOpts, attemptTimeout);
          return { data, provider: 'openrouter', model };
        } catch (err: any) {
          if (masterController.signal.aborted && parentSignal?.aborted) throw err;
          const msg = redactSecrets(err?.message || String(err));
          errors.push(`OpenRouter [${model}]: ${msg}`);
          // P3-H3: invalid request — no later provider will accept it.
          if (isClientErrorClassFailure(msg)) throw new AiClientErrorFailure(errors.join('\n'));
          // REL-7: quota/outage — next model of same provider won't help.
          if (isProviderQuotaOrServerError(msg)) break;
        }
      }
    }

    // --- STAGE 3: GOOGLE GEMINI (Enterprise developer endpoints, max 8s per model) ---
    const geminiKey = getServerGeminiApiKey();
    if (geminiKey) {
      for (const model of GEMINI_VISION_MODELS) {
        const remaining = getRemainingTime();
        if (remaining <= 50 || masterController.signal.aborted) break;
        // REL-7: stage budget cap so later fallbacks keep time.
        const stageRemaining = aiStageEndMs(2, startTime, overallTimeoutMs) - Date.now();
        if (stageRemaining <= 50) break;
        const attemptTimeout = Math.min(GEMINI_STAGE_TIMEOUT_MS, remaining, stageRemaining);
        try {
          const data = await callGeminiVision<T>(geminiKey, model, scopedOpts, attemptTimeout);
          return { data, provider: 'gemini', model };
        } catch (err: any) {
          if (masterController.signal.aborted && parentSignal?.aborted) throw err;
          const msg = redactSecrets(err?.message || String(err));
          errors.push(`Gemini [${model}]: ${msg}`);
          // P3-H3: invalid request — no later provider will accept it.
          if (isClientErrorClassFailure(msg)) throw new AiClientErrorFailure(errors.join('\n'));
          // REL-7: quota/outage — next model of same provider won't help.
          if (isProviderQuotaOrServerError(msg)) break;
        }
      }
    } else {
      errors.push('Gemini: GEMINI_API_KEY not configured');
    }

    const elapsed = Date.now() - startTime;
    if (masterController.signal.aborted && !parentSignal?.aborted) {
      throw new Error(
        `All vision AI providers timed out within the shared ${overallTimeoutMs}ms wall-clock deadline (${elapsed}ms elapsed):\n${errors.join('\n')}`
      );
    }

    throw new Error(`All vision AI providers failed (${elapsed}ms elapsed):\n${errors.join('\n')}`);
  } finally {
    clearTimeout(masterTimer);
    if (onParentAbort && parentSignal) {
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  }
}

/**
 * 1. Executes Gemini API calls for text/JSON.
 */
async function callGeminiText<T>(
  apiKey: string,
  model: string,
  opts: TextOptions,
  timeoutMs: number
): Promise<T> {
  const ai = new GoogleGenAI({ apiKey });
  const { signal, cleanup } = createTimeoutController(timeoutMs, opts.signal);

  try {
    const fullPrompt = opts.systemPrompt
      ? `${opts.systemPrompt}\n\n${opts.prompt}`
      : opts.prompt;

    const response = await ai.models.generateContent({
      model,
      contents: [fullPrompt],
      config: {
        responseMimeType: 'application/json',
        abortSignal: signal,
      },
    });

    return cleanAndParseJson<T>(response.text || '');
  } finally {
    cleanup();
  }
}

/**
 * 2. Executes Groq API calls for text/JSON.
 */
async function callGroqText<T>(
  apiKey: string,
  model: string,
  opts: TextOptions,
  timeoutMs: number
): Promise<T> {
  const { signal, cleanup } = createTimeoutController(timeoutMs, opts.signal);

  try {
    const messages: any[] = [];
    if (opts.systemPrompt) {
      messages.push({ role: 'system', content: opts.systemPrompt });
    }
    messages.push({
      role: 'user',
      content: `${opts.prompt}\n\nIMPORTANT: Return ONLY valid JSON matching schema.`,
    });

    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
        response_format: { type: 'json_object' },
        temperature: 0.2,
      }),
      signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Groq ${model} error (${res.status}): ${redactSecrets(errText)}`);
    }

    const json = await res.json();
    if (json.error) {
      const errMsg = json.error.message || JSON.stringify(json.error);
      throw new Error(`Groq ${model} error: ${redactSecrets(errMsg)}`);
    }
    const rawContent = json.choices?.[0]?.message?.content || '';
    return cleanAndParseJson<T>(rawContent);
  } finally {
    cleanup();
  }
}

/**
 * 3. Executes OpenRouter API calls for text/JSON.
 */
async function callOpenRouterText<T>(
  apiKey: string,
  model: string,
  opts: TextOptions,
  timeoutMs: number
): Promise<T> {
  const { signal, cleanup } = createTimeoutController(timeoutMs, opts.signal);

  try {
    const messages: any[] = [];
    if (opts.systemPrompt) {
      messages.push({ role: 'system', content: opts.systemPrompt });
    }
    messages.push({
      role: 'user',
      content: `${opts.prompt}\n\nIMPORTANT: Return ONLY valid JSON matching schema.`,
    });

    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'HTTP-Referer': 'https://ascendtonext.vercel.app',
        'X-Title': 'ASCEND Strength System',
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.2,
      }),
      signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`OpenRouter ${model} error (${res.status}): ${redactSecrets(errText)}`);
    }

    const json = await res.json();
    if (json.error) {
      const errMsg = json.error.message || JSON.stringify(json.error);
      throw new Error(`OpenRouter ${model} error: ${redactSecrets(errMsg)}`);
    }
    const rawContent = json.choices?.[0]?.message?.content || '';
    return cleanAndParseJson<T>(rawContent);
  } finally {
    cleanup();
  }
}

/**
 * Unified Multi-Provider Text Execution with Automatic Cascading Fallback:
 * Groq -> OpenRouter -> Gemini
 *
 * Enforces one strict shared wall-clock deadline (default 19s) across all stages and models,
 * with real-time AbortSignal propagation and user cancellation.
 */
export async function executeMultiProviderText<T>(
  opts: TextOptions
): Promise<ProviderExecutionResult<T>> {
  // P3-H3: global cap counted once per request (see vision wrapper).
  const errors: string[] = [];
  const overallTimeoutMs = opts.timeoutMs ?? DEFAULT_AI_TIMEOUT_MS;
  const startTime = Date.now();
  const deadline = startTime + overallTimeoutMs;

  if (opts.signal?.aborted) {
    throw new Error('Text request was aborted by client');
  }
  await assertAiDailyBudget();

  // Master controller enforcing the shared wall-clock deadline across ALL providers
  const masterController = new AbortController();
  const masterTimer = setTimeout(() => {
    masterController.abort(
      new Error(`AI text request exceeded shared wall-clock deadline of ${overallTimeoutMs}ms`)
    );
  }, overallTimeoutMs);

  const parentSignal = opts.signal;
  let onParentAbort: (() => void) | null = null;
  if (parentSignal) {
    onParentAbort = () => {
      masterController.abort(parentSignal.reason || new Error('Text request was aborted by client'));
    };
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }

  const getRemainingTime = () => Math.max(0, deadline - Date.now());
  const scopedOpts: TextOptions = {
    ...opts,
    signal: masterController.signal,
  };

  try {
    // --- STAGE 1: GROQ CLOUD (Ultra-Fast LPU Text ~300ms, max 5s timeout) ---
    const groqKey = getServerGroqApiKey();
    if (groqKey) {
      for (const model of GROQ_TEXT_MODELS) {
        const remaining = getRemainingTime();
        if (remaining <= 50 || masterController.signal.aborted) break;
        // REL-7: stage budget cap so later fallbacks keep time.
        const stageRemaining = aiStageEndMs(0, startTime, overallTimeoutMs) - Date.now();
        if (stageRemaining <= 50) break;
        const attemptTimeout = Math.min(GROQ_STAGE_TIMEOUT_MS, remaining, stageRemaining);
        try {
          const data = await callGroqText<T>(groqKey, model, scopedOpts, attemptTimeout);
          return { data, provider: 'groq', model };
        } catch (err: any) {
          if (masterController.signal.aborted && parentSignal?.aborted) throw err;
          const msg = redactSecrets(err?.message || String(err));
          errors.push(`Groq [${model}]: ${msg}`);
          // P3-H3: invalid request — no later provider will accept it.
          if (isClientErrorClassFailure(msg)) throw new AiClientErrorFailure(errors.join('\n'));
          // REL-7: quota/outage — next model of same provider won't help.
          if (isProviderQuotaOrServerError(msg)) break;
        }
      }
    } else {
      errors.push('Groq: GROQ_API_KEY not configured');
    }

    // --- STAGE 2: OPENROUTER (Bounded 6s fallback) ---
    const openRouterKey = getServerOpenRouterApiKey();
    if (openRouterKey) {
      for (const model of OPENROUTER_TEXT_MODELS) {
        const remaining = getRemainingTime();
        if (remaining <= 50 || masterController.signal.aborted) break;
        // REL-7: stage budget cap so later fallbacks keep time.
        const stageRemaining = aiStageEndMs(1, startTime, overallTimeoutMs) - Date.now();
        if (stageRemaining <= 50) break;
        const attemptTimeout = Math.min(OPENROUTER_STAGE_TIMEOUT_MS, remaining, stageRemaining);
        try {
          const data = await callOpenRouterText<T>(openRouterKey, model, scopedOpts, attemptTimeout);
          return { data, provider: 'openrouter', model };
        } catch (err: any) {
          if (masterController.signal.aborted && parentSignal?.aborted) throw err;
          const msg = redactSecrets(err?.message || String(err));
          errors.push(`OpenRouter [${model}]: ${msg}`);
          // P3-H3: invalid request — no later provider will accept it.
          if (isClientErrorClassFailure(msg)) throw new AiClientErrorFailure(errors.join('\n'));
          // REL-7: quota/outage — next model of same provider won't help.
          if (isProviderQuotaOrServerError(msg)) break;
        }
      }
    } else {
      errors.push('OpenRouter: OPENROUTER_API_KEY not configured');
    }

    // --- STAGE 3: GOOGLE GEMINI (Final Distinct Fallback, max 8s per model) ---
    const geminiKey = getServerGeminiApiKey();
    if (geminiKey) {
      for (const model of GEMINI_TEXT_MODELS) {
        const remaining = getRemainingTime();
        if (remaining <= 50 || masterController.signal.aborted) break;
        // REL-7: stage budget cap so later fallbacks keep time.
        const stageRemaining = aiStageEndMs(2, startTime, overallTimeoutMs) - Date.now();
        if (stageRemaining <= 50) break;
        const attemptTimeout = Math.min(GEMINI_STAGE_TIMEOUT_MS, remaining, stageRemaining);
        try {
          const data = await callGeminiText<T>(geminiKey, model, scopedOpts, attemptTimeout);
          return { data, provider: 'gemini', model };
        } catch (err: any) {
          if (masterController.signal.aborted && parentSignal?.aborted) throw err;
          const msg = redactSecrets(err?.message || String(err));
          errors.push(`Gemini [${model}]: ${msg}`);
          // P3-H3: invalid request — no later provider will accept it.
          if (isClientErrorClassFailure(msg)) throw new AiClientErrorFailure(errors.join('\n'));
          // REL-7: quota/outage — next model of same provider won't help.
          if (isProviderQuotaOrServerError(msg)) break;
        }
      }
    } else {
      errors.push('Gemini: GEMINI_API_KEY not configured');
    }

    const elapsed = Date.now() - startTime;
    if (masterController.signal.aborted && !parentSignal?.aborted) {
      throw new Error(
        `All text AI providers timed out within the shared ${overallTimeoutMs}ms wall-clock deadline (${elapsed}ms elapsed):\n${errors.join('\n')}`
      );
    }

    throw new Error(`All text AI providers failed (${elapsed}ms elapsed):\n${errors.join('\n')}`);
  } finally {
    clearTimeout(masterTimer);
    if (onParentAbort && parentSignal) {
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  }
}
