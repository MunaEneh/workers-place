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

// A change is one op on a path in the shared state: set a value, add to a number (inc),
// or append items to a list (add). Numbers and lists then merge when two people save at once.
type Op = { op: "set" | "inc" | "add"; path: string[]; value?: unknown; by?: number; items?: unknown[] };
const okPath = (p: unknown): p is string[] =>
  Array.isArray(p) && p.length >= 1 && p.length <= 3 && p.every((k) => typeof k === "string" && k.length > 0 && k.length <= 40 && !BAD.has(k)) &&
  !PERSONAL.has(p[0]) && (p[0] !== "people" || p.length >= 2);
function toOps(body: any): Op[] {
  const ops: Op[] = [];
  if (Array.isArray(body?.ops)) {
    for (const o of body.ops.slice(0, 2000)) {
      if (!o || !okPath(o.path)) continue;
      if (o.op === "inc" && Number.isFinite(o.by)) ops.push({ op: "inc", path: o.path, by: Number(o.by) });
      else if (o.op === "add" && Array.isArray(o.items)) ops.push({ op: "add", path: o.path, items: o.items.slice(0, 500) });
      else if (o.op === "set") ops.push({ op: "set", path: o.path, value: o.value === undefined ? null : o.value });
    }
    return ops;
  }
  // older pages send {patch:{keys, people}}: whole values
  const patch = body && typeof body.patch === "object" ? body.patch : {};
  for (const [k, v] of Object.entries(patch.keys || {})) if (k !== "people" && okPath([k])) ops.push({ op: "set", path: [k], value: v });
  for (const [k, v] of Object.entries(patch.people || {})) if (okPath(["people", k]) && v && typeof v === "object") ops.push({ op: "set", path: ["people", k], value: v });
  return ops;
}
function apply(state: any, o: Op) {
  let obj = state;
  for (const k of o.path.slice(0, -1)) {
    if (!obj[k] || typeof obj[k] !== "object" || Array.isArray(obj[k])) obj[k] = {};
    obj = obj[k];
  }
  const last = o.path[o.path.length - 1];
  if (o.op === "inc") obj[last] = (typeof obj[last] === "number" ? obj[last] : 0) + (o.by as number);
  else if (o.op === "add") obj[last] = (Array.isArray(obj[last]) ? obj[last] : []).concat(o.items);
  else obj[last] = o.value;
}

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
      const ops = toOps(body);
      if (!ops.length) return json({ error: "Nothing to save." }, 400);
      // read, apply the changes in order, and write back only if nobody else wrote in between
      for (let tryN = 0; tryN < 6; tryN++) {
        const [cur] = await db.sql<{ state: any; version: number }>`SELECT state, version FROM places WHERE id = ${id}`;
        if (!cur) return json({ error: "Place not found." }, 404);
        const state = cur.state && typeof cur.state === "object" ? cur.state : {};
        ops.forEach((o) => apply(state, o));
        const out = JSON.stringify(state);
        if (out.length > MAX_STATE) return json({ error: "This place is full." }, 413);
        const [row] = await db.sql<{ version: number }>`
          UPDATE places SET state = ${out}::jsonb, version = version + 1, updated_at = NOW()
          WHERE id = ${id} AND version = ${cur.version}
          RETURNING version`;
        if (row) return json({ id, version: row.version });
        await new Promise((r) => setTimeout(r, 30 + Math.random() * 120));
      }
      return json({ error: "Busy, try again." }, 409);
    }
    return json({ error: "Method not allowed" }, 405);
  } catch (e) {
    console.error("place error", e);
    return json({ error: "Couldn't reach the database." }, 500);
  }
};

export const config: Config = { path: "/api/place" };
