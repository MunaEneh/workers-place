import type { Config } from "@netlify/functions";
import { run } from "../lib/spotlight.mts";

// Hourly: write tomorrow's Morning spotlight note for each team that has reached close of business.
export default async () => {
  try { const r = await run(); console.log("spotlight notes written", r.done.length, r.reason || ""); }
  catch (e) { console.error("spotlight cob", e); }
};

export const config: Config = { schedule: "@hourly" };
