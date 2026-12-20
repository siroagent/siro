/** Where Siro keeps its own copy of a partner's logo. */
export const PARTNER_ICONS = "https://siroagent.com/logos/";

/** The path of a service icon the pages may show: only Siro's own copies, since the CSP refuses images from other sites. */
export function ownIcon(icon: unknown): string | null {
  if (typeof icon !== "string" || !icon.startsWith(PARTNER_ICONS)) return null;
  const file = icon.slice(PARTNER_ICONS.length);
  return /^[a-z0-9-]+\.(png|svg)$/.test(file) ? `/logos/${file}` : null;
}
