import { db, clip, ready, ask, bump, briefPart, SPOTLIGHT, LIMITS } from "./ai.mts";

// Close of business: every hour, find teams where it is now 5 pm or later, pick tomorrow's
// Morning spotlight, write the note through Netlify AI Gateway and store it in Netlify Database
// (state.heroNext). The page shows it when the team's next day starts.
const COB = 17;            // 5 pm, the team's own time zone
const PER_RUN = 12;        // AI notes written per run at most
const BUDGET_MS = 22_000;  // scheduled functions get 30 seconds
const DAY = 864e5;

function local(tz: string, at: Date) {
  let zone = "UTC";
  try { new Intl.DateTimeFormat("en-CA", { timeZone: tz }); zone = tz; } catch {}
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
  }).formatToParts(at).map((p) => [p.type, p.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

// The same rule as the page: most work finished in the last 7 days for the fewest cheers,
// skipping today's spotlight and the two before it.
export function pickNext(state: any, now = Date.now()) {
  const people = state?.people && typeof state.people === "object" ? state.people : {};
  const roster: any[] = Array.isArray(state?.roster) ? state.roster : [];
  const ids = roster.length ? roster.map((r) => String(r?.id)) : Object.keys(people);
  const skip = [state?.hero, ...(Array.isArray(state?.hist) ? state.hist : [])];
  let best: string | null = null, bestScore = -1;
  for (const id of ids) {
    const pp = people[id];
    if (!pp || skip.includes(id)) continue;
    const week = (Array.isArray(pp.tasks) ? pp.tasks : []).filter((t: any) => t?.done && (t.at || 0) >= now - 7 * DAY);
    const s = week.length / ((Number(pp.cheers) || 0) + 1);
    if (s > bestScore) { bestScore = s; best = id; }
  }
  return best;
}

export function facts(state: any, id: string, now = Date.now()) {
  const pp = state.people[id] || {}, who = (state.roster || []).find((r: any) => r?.id === id) || {};
  const tasks: any[] = Array.isArray(pp.tasks) ? pp.tasks : [];
  const week = tasks.filter((t) => t?.done && (t.at || 0) >= now - 7 * DAY).sort((a, b) => (b.at || 0) - (a.at || 0));
  return {
    name: clip(who.name || id, 40), corner: clip(who.corner, 60), role: clip(who.role, 40), team: clip(who.team, 40),
    finishedThisWeek: week.length, tasksThisWeek: week.slice(0, 6).map((t) => clip(t.t, 120)),
    cheers: Number(pp.cheers) || 0, stillOpen: tasks.filter((t) => !t?.done).slice(0, 3).map((t) => clip(t?.t, 120)),
  };
}

export function activeToday(state: any, now = Date.now()) {
  const people = state?.people && typeof state.people === "object" ? Object.values(state.people) : [];
  return people.some((pp: any) => Array.isArray(pp?.tasks) && pp.tasks.some((t: any) => t?.done && (t.at || 0) >= now - DAY && (t.at || 0) <= now + 36e5));
}

export async function run(at = new Date()) {
  const started = Date.now(), done: string[] = [];
  if (!ready()) return { done, reason: "AI Gateway isn't active" };
  const rows = await db.sql<{ id: string; tz: string | null; next: string | null }>`
    SELECT id, state->>'tz' AS tz, state->'heroNext'->>'day' AS next FROM places
    WHERE updated_at > NOW() - INTERVAL '14 days' AND state->'people' IS NOT NULL
    ORDER BY updated_at DESC LIMIT 300`;
  for (const r of rows) {
    if (done.length >= PER_RUN || Date.now() - started > BUDGET_MS) break;
    const l = local(r.tz || "UTC", at);
    if (l.hour < COB) continue;
    const tomorrow = local(r.tz || "UTC", new Date(at.getTime() + DAY)).day;
    if (r.next && r.next >= tomorrow) continue;
    const [cur] = await db.sql<{ state: any; version: number }>`SELECT state, version FROM places WHERE id = ${r.id}`;
    if (!cur?.state) continue;
    // only teams where someone finished a task in the last day get an AI note; the rest show a plain fact line
    if (!activeToday(cur.state, at.getTime())) continue;
    if ((await bump(`d:${at.toISOString().slice(0, 10)}`)) > LIMITS.day) break;
    const id = pickNext(cur.state);
    if (!id) continue;
    const ctx = { place: clip(cur.state.parkName || "Workers Place", 60), forDay: tomorrow, hero: facts(cur.state, id) };
    const brief = clip(cur.state?.brief?.text, 40_000);
    const a = await ask(SPOTLIGHT, `${briefPart(brief)}Spotlight data (JSON): ${clip(JSON.stringify(ctx), 8000)}`, 120);
    if (!a.text) { if (a.reason === "no model") break; continue; }
    const next = { id, day: tomorrow, text: clip(a.text, 400), ai: true, at: at.toISOString() };
    // jsonb_set writes only tomorrow's note, so nothing a teammate saved meanwhile is lost;
    // updated_at stays as it is, so a quiet place still stops getting notes after 14 days
    const [row] = await db.sql<{ version: number }>`
      UPDATE places SET state = jsonb_set(state, '{heroNext}', ${JSON.stringify(next)}::jsonb), version = version + 1
      WHERE id = ${r.id} RETURNING version`;
    if (row) done.push(r.id);
  }
  return { done };
}

