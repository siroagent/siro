// Siro prepays Replicate, which hosts most image, video and audio models. When that credit runs out every call
// fails at the model, so those tools are paused from the first refusal: a paused tool answers 503 before anything
// is signed. While paused, a probe every five minutes switches them back on once Replicate takes jobs again.
import type { Resource } from "../shared/catalog";
import { Fail } from "./fail";

const PAUSED = "replicate_paused";
const LOW = "replicate_low";
const PROBE_EVERY_MIN = 5;
const LOW_EVERY_S = 86_400;
const PROBE_MODEL = "prunaai/z-image-turbo";
const FROM = "alerts@siroagent.com";

const nowS = () => Math.floor(Date.now() / 1000);

/** True while Replicate refuses Siro for lack of credit. An unreadable database counts as not paused. */
export async function creditPaused(env: Env): Promise<boolean> {
  if (!env.REPLICATE_API_TOKEN) return false;
  try {
    return !!(await env.DB.prepare("SELECT value FROM settings WHERE key = ?1").bind(PAUSED).first());
  } catch {
    return false;
  }
}

/** The same env without the Replicate key while paused, so the router, Ask and the catalog leave those tools out. */
export async function offeredEnv(env: Env): Promise<Env> {
  return (await creditPaused(env)) ? (Object.create(env, { REPLICATE_API_TOKEN: { value: undefined } }) as Env) : env;
}

export const pausedFail = (r: Pick<Resource, "name">) =>
  new Fail(503, "tool_paused", `${r.name} is paused: the company that hosts this model is not taking Siro's jobs right now. It comes back on its own once it does. You were not charged.`);

/** Called on Replicate's 402. Only the first refusal sends an alert. */
export async function pauseForCredit(env: Env): Promise<void> {
  try {
    const { meta } = await env.DB.prepare("INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO NOTHING").bind(PAUSED, String(nowS())).run();
    if (!meta.changes) return;
    console.error(JSON.stringify({ event: "credit_paused", provider: "replicate" }));
    await alertOwner(env, "Siro: Replicate credit ran out", "Replicate refused a job for lack of credit, so Siro paused its Replicate tools (images, video, audio). Nobody is charged while they are paused.\n\nTop up at https://replicate.com/account/billing. The tools come back on their own within about five minutes after Replicate accepts jobs again.");
  } catch (e) {
    console.error(JSON.stringify({ event: "credit_pause_failed", err: String(e).slice(0, 200) }));
  }
}

/** Replicate throttles an account whose credit is nearly gone and says so in its 429. At most one alert a day. */
export async function noteThrottle(env: Env, message: string): Promise<void> {
  if (!/credit/i.test(message)) return;
  try {
    const now = nowS();
    const { meta } = await env.DB.prepare(
      "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?2 WHERE CAST(value AS INTEGER) < ?3",
    ).bind(LOW, String(now), now - LOW_EVERY_S).run();
    if (meta.changes) await alertOwner(env, "Siro: Replicate credit is low", `Replicate is slowing Siro down because its credit is low. It said: ${message.slice(0, 300)}\n\nTop up at https://replicate.com/account/billing before the tools pause.`);
  } catch (e) {
    console.error(JSON.stringify({ event: "credit_note_failed", err: String(e).slice(0, 200) }));
  }
}

/** Every minute from the cron; does nothing unless paused. The probe asks for one of the cheapest images: refused
 *  for free while there is no credit, and cancelled as soon as it is accepted. */
export async function probeCredit(env: Env, at = Date.now()): Promise<void> {
  if (Math.floor(at / 60_000) % PROBE_EVERY_MIN || !(await creditPaused(env))) return;
  const headers = { authorization: `Bearer ${env.REPLICATE_API_TOKEN}`, "content-type": "application/json" };
  const res = await fetch(`https://api.replicate.com/v1/models/${PROBE_MODEL}/predictions`, {
    method: "POST",
    headers,
    body: JSON.stringify({ input: { prompt: "a plain grey square", width: 512, height: 512 } }),
    signal: AbortSignal.timeout(20_000),
  });
  const job: any = await res.json().catch(() => null);
  console.log(JSON.stringify({ event: "credit_probe", status: res.status }));
  if (!res.ok) return;
  if (job?.urls?.cancel) await fetch(job.urls.cancel, { method: "POST", headers, signal: AbortSignal.timeout(10_000) }).catch(() => {});
  const { meta } = await env.DB.prepare("DELETE FROM settings WHERE key = ?1").bind(PAUSED).run();
  if (meta.changes) await alertOwner(env, "Siro: Replicate tools are back on", "Replicate accepts jobs again, so Siro switched its image, video and audio tools back on.");
}

/** A plain-text email to the owner through Cloudflare Email Routing. Without the binding or address it is only logged. */
async function alertOwner(env: Env, subject: string, text: string): Promise<void> {
  if (!env.ALERTS || !env.ALERT_EMAIL) return console.error(JSON.stringify({ event: "alert_not_sent", subject }));
  try {
    const { EmailMessage } = await import("cloudflare:email");
    const raw = [
      `From: Siro <${FROM}>`,
      `To: <${env.ALERT_EMAIL}>`,
      `Subject: ${subject}`,
      `Message-ID: <${crypto.randomUUID()}@siroagent.com>`,
      `Date: ${new Date().toUTCString()}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "",
      text.replace(/\r?\n/g, "\r\n"),
    ].join("\r\n");
    await env.ALERTS.send(new EmailMessage(FROM, env.ALERT_EMAIL, raw));
    console.log(JSON.stringify({ event: "alert_sent", subject }));
  } catch (e) {
    console.error(JSON.stringify({ event: "alert_failed", subject, err: String(e).slice(0, 200) }));
  }
}
