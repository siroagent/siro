// What one paid call cost Siro upstream. The runners add the cost of every model call they make (router
// retries included) to the meter carried on the env, and the settlement row stores the total, so anyone can
// check a call's margin on the public ledger. Costs are the providers' published rates, not their invoices.
import { costOf, type Usage } from "../shared/costs";

export class Meter {
  usd = 0;
  /** False once any model call had no published rate or no usage to price it by. */
  known = true;

  add(model: string, usage: Usage = {}) {
    const usd = costOf(model, usage);
    if (usd === null) this.known = false;
    else this.usd += usd;
  }

  /** The total in 6-decimal units for the settlements table, or null when part of it is unknown. */
  units(): number | null {
    return this.known ? Math.round(this.usd * 1e6) : null;
  }
}

const KEY = Symbol.for("siro.meter");

/** The same bindings with a meter attached. Bindings are read through the prototype, so env.AI and env.DB still work. */
export const metered = (env: Env, meter: Meter): Env => Object.assign(Object.create(env), { [KEY]: meter });

export const meterOf = (env: Env): Meter | undefined => (env as any)[KEY];
