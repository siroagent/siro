// Claude, Gemini and Grok text models, through Cloudflare AI Gateway on the AI binding and paid from the account's credits.
// Same contract as run.ts: throw Fail for anything that should not be charged.
import type { Resource } from "../shared/catalog";
import { RATES } from "../shared/costs";
import { Fail } from "./fail";
import { meterOf } from "./meter";
import type { Input } from "./run";

/** Longest a call may run. Both leave room to settle inside the 120 s payment window; Opus 5.5 thinks first. */
const DEADLINE_MS = { quick: 90_000, think: 110_000 };

/** Gemini counts its thinking inside the output cap, so without extra room a long answer is cut short. It gets up
 *  to this much on top of the caller's cap, as far as the call's price still covers the tokens. */
const GEMINI_HEADROOM = 3072;

function geminiCap(r: Resource, cap: number, text: string): number {
  // About 4 bytes a token in English; 3 leaves room for code and other languages.
  const inTokens = new TextEncoder().encode(text).length / 3;
  const { inPerM, outPerM } = RATES[r.model!] as { inPerM: number; outPerM: number };
  const covered = Math.floor((Number(r.price) * 1e6 - inTokens * inPerM) / outPerM);
  return Math.max(cap, Math.min(cap + GEMINI_HEADROOM, covered));
}

export function gatewayInput(r: Resource, input: Input): Record<string, unknown> {
  const system = input.system as string | undefined;
  const cap = (input.max_tokens as number) ?? 1024;
  if (r.provider === "xAI") {
    // Chat Completions. Grok's reasoning is billed as output but counted outside max_completion_tokens, so the cap is
    // the answer alone and r.think is only what the price allows the reasoning on top of it.
    return {
      ...r.params,
      max_completion_tokens: cap,
      messages: [...(system ? [{ role: "system", content: system }] : []), { role: "user", content: input.prompt }],
    };
  }
  if (r.provider === "Anthropic") {
    // Opus 5.5 always thinks and its cap counts the thinking, so it gets headroom on top of the caller's answer budget.
    return { ...r.params, max_tokens: cap + (r.think ?? 0), ...(system ? { system } : {}), messages: [{ role: "user", content: input.prompt }] };
  }
  return {
    contents: [{ role: "user", parts: [{ text: input.prompt }] }],
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    generationConfig: { maxOutputTokens: geminiCap(r, cap, `${system ?? ""}${input.prompt}`), thinkingConfig: r.params },
  };
}

type Answer = { text: string; refused: boolean; inTokens?: number; outTokens?: number };

/** The answer text and billed tokens from each maker's response. Thinking is billed as output by all three. */
export function readAnswer(r: Resource, out: any): Answer {
  const join = (parts: any[] | undefined, keep: (p: any) => boolean) => (parts ?? []).filter(keep).map((p) => p.text ?? "").join("").trim();
  if (r.provider === "xAI") {
    const m = out?.choices?.[0]?.message;
    const u = out?.usage;
    return {
      // content only: reasoning_content is Grok's private thinking and is never returned.
      text: String(m?.content ?? "").trim(),
      refused: !!m?.refusal,
      inTokens: u?.prompt_tokens,
      outTokens: u?.completion_tokens == null ? undefined : u.completion_tokens + (u.completion_tokens_details?.reasoning_tokens ?? 0),
    };
  }
  if (r.provider === "Anthropic") {
    return {
      text: join(out?.content, (b) => b?.type === "text"),
      refused: out?.stop_reason === "refusal",
      inTokens: out?.usage?.input_tokens,
      outTokens: out?.usage?.output_tokens,
    };
  }
  const c = out?.candidates?.[0];
  const u = out?.usageMetadata;
  return {
    text: join(c?.content?.parts, (p) => !p?.thought),
    refused: !!out?.promptFeedback?.blockReason || /SAFETY|PROHIBITED|BLOCKLIST|RECITATION/.test(c?.finishReason ?? ""),
    inTokens: u?.promptTokenCount,
    outTokens: u?.candidatesTokenCount == null ? undefined : u.candidatesTokenCount + (u.thoughtsTokenCount ?? 0),
  };
}

function gatewayFail(r: Resource, err: unknown): Fail {
  const message = String((err as any)?.message ?? err);
  console.error(JSON.stringify({ event: "upstream_failed", provider: "ai-gateway", resource: r.id, message: message.slice(0, 300) }));
  if (/\b429\b|rate.?limit|capacity|overloaded/i.test(message)) return new Fail(429, "model_busy", "The model is at capacity. Retry in a few seconds. You were not charged.");
  return new Fail(502, "model_failed", "The model did not answer. You were not charged.");
}

export async function runGateway(env: Env, r: Resource, input: Input): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const late = new Promise<never>((_ok, fail) => {
    timer = setTimeout(() => fail(new Fail(504, "render_timeout", "The model took too long. You were not charged.")), r.think ? DEADLINE_MS.think : DEADLINE_MS.quick);
  });
  let out: any;
  try {
    // collectLog off: the gateway would otherwise store every prompt and answer.
    out = await Promise.race([env.AI.run(r.model as any, gatewayInput(r, input) as any, { gateway: { id: "default", collectLog: false, skipCache: true } }), late]);
  } catch (err) {
    throw err instanceof Fail ? err : gatewayFail(r, err);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
  const a = readAnswer(r, out);
  meterOf(env)?.add(r.model!, { inTokens: a.inTokens, outTokens: a.outTokens });
  if (a.refused) throw new Fail(422, "model_refused", "The model refused this request. You were not charged.");
  if (!a.text) throw new Fail(502, "empty_answer", "The model returned an empty answer. You were not charged.");
  return { text: a.text, model: r.name };
}
