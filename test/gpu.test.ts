import { describe, expect, it } from "vitest";
import { pickGpuOffers } from "../shared/gpu";

const offer = (gpu: string, hourly: number, extra: Record<string, unknown> = {}) => ({
  gpu, gpu_name: gpu, num_gpus: 1, vram_gb: 24, cloud: "c", instance_type: gpu, regions: ["r"], hourly_usd: hourly, boot_min: 5, boot_max: 8,
  our_usdc_per_hour: String(hourly * 1.1), rentable: true, ...extra,
});
const raw = {
  fetched_at: "2026-12-06T12:00:00Z",
  summary: { offers: 4, offers_rentable: 3, clouds: 2, gpu_types: 3 },
  offers: [
    offer("H100", 16, { num_gpus: 8, vram_gb: 80, rentable: false }),
    offer("H100", 2.4, { vram_gb: 80, rentable: false }),
    offer("RTX4090", 0.6),
    offer("A4000", 0.15, { vram_gb: 16 }),
  ],
};

describe("cheapest GPU", () => {
  it("sorts by price per GPU-hour and credits TensorGrid", () => {
    const r = pickGpuOffers(raw, {});
    expect(r.offers.map((o) => o.usdPerGpuHour)).toEqual([0.15, 0.6, 2, 2.4]);
    expect(r.cheapest?.gpu).toBe("A4000");
    expect(r.source.url).toBe("https://tensorgrid.run");
    expect(r.live.offersRentable).toBe(3);
  });

  it("filters by name, VRAM, price, GPU count and rentable", () => {
    expect(pickGpuOffers(raw, { gpu: "4090" }).offers.map((o) => o.gpu)).toEqual(["RTX4090"]);
    expect(pickGpuOffers(raw, { gpu: "h-100", gpus: 1 }).offers.map((o) => o.usdPerHour)).toEqual([2.4]);
    expect(pickGpuOffers(raw, { minVram: 24, maxPrice: 3 }).offers.map((o) => o.gpu)).toEqual(["RTX4090", "H100"]);
    expect(pickGpuOffers(raw, { gpu: "H100", rentable: true }).matched).toBe(0);
  });

  it("shows the x402 rent price only for offers TensorGrid can rent now", () => {
    const r = pickGpuOffers(raw, {});
    expect(r.offers.find((o) => o.gpu === "A4000")?.rentUsdPerHour).toBeCloseTo(0.165);
    expect(r.offers.find((o) => o.gpus === 8)?.rentUsdPerHour).toBeNull();
    expect(pickGpuOffers(raw, { limit: 1 }).offers).toHaveLength(1);
  });
});
