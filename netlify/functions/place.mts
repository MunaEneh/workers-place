import type { Config } from "@netlify/functions";
import { getDatabase } from "@netlify/database";

// Each "place" is one team's village: people, tasks, coins, cheers, notes, islands.
// Teammates share it by opening the same link (?p=<id>). Personal settings stay in each browser.
const db = getDatabase();
const ID = /^[a-z0-9]{6,24}$/;
const PERSONAL = new Set(["me", "role", "sound", "onboarded", "theme", "ui", "ob"]);
const BAD = new Set(["__proto__", "constructor", "prototype"]);
const MAX_BODY = 1_500_000;
const MAX_STATE = 4_000_000;

const newId = () => {
  const a = "abcdefghijkmnpqrstuvwxyz23456789";
  const b = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(b, (x) => a[x % a.length]).join("");
};
const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

export default async (req: Request) => {
  const url = new URL(req.url);
  const id = url.searchParams.get("id") || "";
  try {
    if (req.method === "POST") {
      const nid = newId();
      await db.sql`INSERT INTO places (id) VALUES (${nid})`;
      return json({ id: nid, version: 0, state: {} }, 201);
    }
    if (!ID.test(id)) return json({ error: "That place link isn't valid." }, 400);

    if (req.method === "GET") {
      const sp = url.searchParams.get("since");
      const since = sp === null ? NaN : Number(sp);
      const [row] = await db.sql<{ state: any; version: number }>`SELECT state, version FROM places WHERE id = ${id}`;
      if (!row) return json({ error: "Place not found." }, 404);
      if (Number.isFinite(since) && row.version <= since) return json({ id, version: row.version });
      return json({ id, version: row.version, state: row.state });
    }

    if (req.method === "PUT") {
      const text = await req.text();
      if (text.length > MAX_BODY) return json({ error: "Too much at once." }, 413);
      let body: any;
      try { body = JSON.parse(text); } catch { return json({ error: "Bad data." }, 400); }
      const patch = body && typeof body.patch === "object" ? body.patch : {};
      const keys: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(patch.keys || {})) {
        if (k === "people" || PERSONAL.has(k) || BAD.has(k) || k.length > 40) continue;
        keys[k] = v;
      }
      const people: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(patch.people || {})) {
        if (BAD.has(k) || k.length > 40 || !v || typeof v !== "object") continue;
        people[k] = v;
      }
      const hasPeople = Object.keys(people).length > 0;
      const [row] = await db.sql<{ version: number; size: number }>`
        UPDATE places SET
          state = (state || ${JSON.stringify(keys)}::jsonb)
                  || CASE WHEN ${hasPeople}::boolean
                       THEN jsonb_build_object('people', COALESCE(state->'people', '{}'::jsonb) || ${JSON.stringify(people)}::jsonb)
                       ELSE '{}'::jsonb END,
          version = version + 1,
          updated_at = NOW()
        WHERE id = ${id} AND pg_column_size(state) < ${MAX_STATE}
        RETURNING version`;
      if (!row) return json({ error: "Place not found or full." }, 404);
      return json({ id, version: row.version });
    }
    return json({ error: "Method not allowed" }, 405);
  } catch (e) {
    console.error("place error", e);
    return json({ error: "Couldn't reach the database." }, 500);
  }
};

export const config: Config = { path: "/api/place" };
