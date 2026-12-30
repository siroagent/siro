// Emails to the owner. They can only go to addresses verified in Cloudflare Email Routing.
const FROM = "alerts@siroagent.com";

/** A plain-text email to the owner through Cloudflare Email Routing. Without the binding or address it is only logged. */
export async function alertOwner(env: Env, subject: string, text: string): Promise<void> {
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
