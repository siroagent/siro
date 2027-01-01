// What a call costs Siro upstream, at the providers' published rates (read 4 Dec 2026 from each Replicate model
// page and https://developers.cloudflare.com/workers-ai/platform/pricing/). Keyed by the model each tool runs.
// These are list prices, not invoices: Workers AI's free daily neurons are ignored, so a cost is never understated.
// Where a rate cannot be computed for Siro's fixed settings, the tool's own price is used as its cost, so it
// counts as no margin rather than a guessed one.

export type Usage = { inTokens?: number; outTokens?: number; seconds?: number; chars?: number };

type Rate =
  | { perCall: number }
  /** Per million tokens. fallback: the cost when a model does not report its tokens. */
  | { inPerM: number; outPerM: number; fallback?: number }
  /** Per second of output audio or video. fallback: the cost when the length is not known. */
  | { perSecond: number; fallback?: number }
  | { perKChars: number };

export const RATES: Record<string, Rate> = {
  // ---- Replicate: language models (per million tokens) ----
  "openai/gpt-5.6-sol": { inPerM: 2, outPerM: 10 },
  "openai/gpt-5.6-terra": { inPerM: 2.5, outPerM: 15 },
  "openai/gpt-5.6-luna": { inPerM: 1, outPerM: 6 },

  // ---- Cloudflare AI Gateway: the makers' token prices plus Cloudflare's 5% fee on credits (read 14 Dec 2026) ----
  "anthropic/claude-opus-5.5": { inPerM: 4.2, outPerM: 21 },
  "anthropic/claude-sonnet-5": { inPerM: 2.1, outPerM: 10.5 },
  "anthropic/claude-haiku-4.5": { inPerM: 1.05, outPerM: 5.25 },
  "google/gemini-3.1-pro": { inPerM: 2.1, outPerM: 12.6 }, // prompts are capped far below the 200k tier
  "google/gemini-3.5-flash": { inPerM: 1.575, outPerM: 9.45 },
  // Reasoning tokens are billed as output and are reported outside completion_tokens; worker/gateway.ts adds them in.
  // Cached input is cheaper ($0.50 per 1M), which this ignores, so a cost is never understated.
  "xai/grok-4.7": { inPerM: 2.1, outPerM: 6.3 },

  // ---- Replicate: images, at the settings in shared/catalog.ts ----
  "google/nano-banana-pro": { perCall: 0.15 }, // 1K
  "google/nano-banana-2.1": { perCall: 0.0336 }, // 1K
  "google/nano-banana-2": { perCall: 0.067 }, // 1K
  "openai/gpt-image-2.6-sunburst": { perCall: 0.09 }, // medium, flat per image
  "openai/gpt-image-2.6-flare": { perCall: 0.09 }, // medium, flat per image
  "openai/gpt-image-2": { perCall: 0.047 }, // medium
  "bytedance/seedream-5-pro": { perCall: 0.045 }, // 1K
  "bytedance/seedream-5-lite": { perCall: 0.035 }, // flat rate
  "xai/grok-imagine-image-2": { perCall: 0.04 }, // 1k, low
  "black-forest-labs/flux-3-image": { perCall: 0.048 }, // 1k
  "black-forest-labs/flux-2-pro": { perCall: 0.031 }, // $0.015 a run + $0.015 per output MP, about 1.05 MP
  "krea/krea-3": { perCall: 0.03 }, // 1k, fast
  "ideogram-ai/ideogram-4-5": { perCall: 0.06 }, // medium
  "alibaba/qwen-image-3": { perCall: 0.03 },
  "prunaai/z-image-turbo": { perCall: 0.005 }, // about 1 MP at $5 per 1,000 MP
  "tensorgrid/z-image-turbo": { perCall: 0.0055 }, // the backup host, per image up to 1 MP (read 30 Dec 2026)
  "tensorgrid/flux-2-pro": { perCall: 0.033 }, // the same host and terms (read 31 Dec 2026)
  "recraft-ai/recraft-v4.1-svg": { perCall: 0.04 },

  // ---- Replicate: video (per second, fixed length and resolution) ----
  "bytedance/seedance-2.5": { perCall: 0.514 }, // 480p, $0.1028/s × 5 s
  "bytedance/seedance-2.0-mini": { perSecond: 0.04, fallback: 0.4 }, // 480p, sold at 5 and 10 s; fallback = 10 s
  "xai/grok-imagine-video": { perCall: 0.35 }, // 720p, $0.07/s × 5 s
  "kwaivgi/kling-v4.0": { perCall: 0.785 }, // 720p, $0.157/s × 5 s
  "google/gemini-omni-1.2-flash": { perCall: 0.42 }, // 720p, $0.105/s × 4 s, sound always on
  "google/veo-3.1-fast": { perCall: 0.6 }, // with audio, $0.15/s × 4 s
  "lightricks/ltx-2.5-fast": { perCall: 0.18 }, // 720p, $0.03/s × 6 s

  // ---- Replicate: audio ----
  "elevenlabs/v3": { perKChars: 0.1 },
  "elevenlabs/music": { perSecond: 0.0083, fallback: 0.498 }, // $8.30 per 1,000 s; fallback = 60 s, the cap
  "minimax/music-2.6": { perCall: 0.15 },
  "google/lyria-3": { perCall: 0.04 },

  // ---- Workers AI: language models (per million tokens) ----
  "@cf/zai-org/glm-5.3": { inPerM: 1.4, outPerM: 4.4 },
  "@cf/qwen/qwen3.8-27b": { inPerM: 0.45, outPerM: 3.2 },
  "@cf/openai/gpt-oss-120b": { inPerM: 0.35, outPerM: 0.75 },
  "@cf/deepseek-ai/deepseek-v4.1-flash-1214": { inPerM: 0.3, outPerM: 1.2 },
  "@cf/meta/llama-4-scout-17b-16e-instruct": { inPerM: 0.27, outPerM: 0.85 },
  "@cf/google/gemma-4-26b-a4b-it": { inPerM: 0.1, outPerM: 0.3 },
  // Translation reports no tokens: the fallback prices the input cap both ways.
  "@cf/meta/m2m100-1.2b": { inPerM: 0.342, outPerM: 0.342, fallback: 0.002 },

  // ---- Workers AI: images at 1024x1024 ----
  "@cf/black-forest-labs/flux-2-dev": { perCall: 0.04 }, // per tile per step, default steps not published: the price
  "@cf/black-forest-labs/flux-2-klein-4b": { perCall: 0.001148 }, // 4 output tiles
  "@cf/leonardo/lucid-origin": { perCall: 0.04 }, // per tile + per step, default steps not published: the price
  "@cf/leonardo/phoenix-1.0": { perCall: 0.02607 }, // 4 tiles + 25 steps
  "@cf/black-forest-labs/flux-1-schnell": { perCall: 0.0006336 }, // 4 tiles + 4 steps

  // ---- Workers AI: speech ----
  "@cf/deepgram/aura-2-en": { perKChars: 0.03 },
  "@cf/openai/whisper-large-v3-turbo": { perSecond: 0.0005 / 60, fallback: 0.01 }, // per audio minute

  // ---- Octio: CREDIT per successful call (www.octio.xyz/openapi.json, read 5 Dec 2026). Counted 1:1 as USD; CREDIT
  // bought at about $0.51 on 5 Dec, so this overstates the cost rather than understating it. ----
  "octio/markets-snapshot": { perCall: 0.003 }, // read 10 Dec 2026 (meta.charged on a live call)
  "octio/markets-indicator": { perCall: 0.001 },
  "octio/options-summary": { perCall: 0.002 },
  "octio/options-expected-move": { perCall: 0.002 },
  "octio/stocks-insiders": { perCall: 0.003 },
};

/** USD for one model call, or null when the model has no rate or the usage it is priced by is missing. */
export function costOf(model: string, u: Usage = {}): number | null {
  const r = RATES[model];
  if (!r) return null;
  if ("perCall" in r) return r.perCall;
  if ("perKChars" in r) return u.chars == null ? null : (u.chars / 1000) * r.perKChars;
  if ("perSecond" in r) return u.seconds == null ? (r.fallback ?? null) : u.seconds * r.perSecond;
  if (u.inTokens == null || u.outTokens == null) return r.fallback ?? null;
  return (u.inTokens * r.inPerM + u.outTokens * r.outPerM) / 1e6;
}
