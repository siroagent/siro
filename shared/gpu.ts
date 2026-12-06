// Cheapest GPU Now: shapes TensorGrid's live offer list (api.tensorgrid.run/api/v1/gpu/offers) into the tool's
// answer. Pure, so the filter and the order are tested without the network; worker/markets.ts fetches.

export const TENSORGRID = { name: "TensorGrid", url: "https://tensorgrid.run", offers: "https://api.tensorgrid.run/api/v1/gpu/offers" };

export type GpuQuery = { gpu?: string; minVram?: number; maxPrice?: number; gpus?: number; rentable?: boolean; limit?: number };

const key = (s: unknown) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const num = (v: unknown) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

export function pickGpuOffers(raw: any, q: GpuQuery) {
  const want = key(q.gpu);
  const offers = (Array.isArray(raw?.offers) ? raw.offers : [])
    .map((o: any) => {
      const usdPerHour = num(o.hourly_usd);
      const gpus = num(o.num_gpus) ?? 1;
      return {
        gpu: String(o.gpu ?? ""),
        gpuName: String(o.gpu_name ?? o.gpu ?? ""),
        gpus,
        vramGb: num(o.vram_gb),
        cloud: String(o.cloud ?? ""),
        instanceType: String(o.instance_type ?? ""),
        regions: Array.isArray(o.regions) ? o.regions.map(String) : [],
        usdPerHour,
        usdPerGpuHour: usdPerHour === null ? null : Math.round((usdPerHour / gpus) * 10000) / 10000,
        bootMinutes: { min: num(o.boot_min), max: num(o.boot_max) },
        rentable: o.rentable === true,
        // What TensorGrid charges to rent it over x402, in USDG on Robinhood Chain; only for offers it can rent now.
        rentUsdPerHour: o.rentable === true ? num(o.our_usdc_per_hour) : null,
      };
    })
    .filter((o: any) => o.usdPerHour !== null && o.usdPerHour > 0)
    .filter((o: any) => !want || key(o.gpu).includes(want) || key(o.gpuName).includes(want))
    .filter((o: any) => q.minVram === undefined || (o.vramGb ?? 0) >= q.minVram)
    .filter((o: any) => q.maxPrice === undefined || o.usdPerHour <= q.maxPrice)
    .filter((o: any) => q.gpus === undefined || o.gpus === q.gpus)
    .filter((o: any) => !q.rentable || o.rentable)
    .sort((a: any, b: any) => a.usdPerGpuHour - b.usdPerGpuHour || a.usdPerHour - b.usdPerHour || Number(b.rentable) - Number(a.rentable));
  const s = raw?.summary ?? {};
  return {
    source: { name: TENSORGRID.name, url: TENSORGRID.url, fetchedAt: raw?.fetched_at ?? s.fetched_at ?? null },
    live: { offers: num(s.offers), offersRentable: num(s.offers_rentable), clouds: num(s.clouds), gpuTypes: num(s.gpu_types) },
    matched: offers.length,
    cheapest: offers[0] ?? null,
    offers: offers.slice(0, Math.min(Math.max(1, q.limit ?? 10), 20)),
    rent: {
      how: "TensorGrid rents offers marked rentable over x402, paid in USDG on Robinhood Chain: POST https://api.tensorgrid.run/api/v1/gpu/rentals with payer, instance_type, cloud, region and an SSH public key. Up to $2.00 an hour and 120 minutes per rental, stopped at the paid end time.",
      app: TENSORGRID.url,
    },
  };
}
