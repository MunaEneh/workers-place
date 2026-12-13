import type { Config } from "@netlify/functions";
import Anthropic from "@anthropic-ai/sdk";
import { db, candidates, clip, ready, ask, bump, unbump, BASE, briefPart as bp, SPOTLIGHT, LIMITS, QUESTIONS } from "../lib/ai.mts";

// The village guides answer through Netlify AI Gateway, using the place's project brief
// (stored in Netlify Database) and a short summary of the team's progress sent by the page.
const ID = /^[a-z0-9]{6,24}$/;
const BRIEF_MAX = 40_000;

async function overLimit(place: string, visitor: string): Promise<boolean> {
  const now = new Date(), hour = now.toISOString().slice(0, 13), day = now.toISOString().slice(0, 10);
  if (Math.random() < 0.02) await db.sql`DELETE FROM ai_uses WHERE at < NOW() - INTERVAL '2 days'`;
  const [p, v, d] = await Promise.all([bump(`p:${place}:${hour}`), bump(`v:${visitor}:${hour}`), bump(`d:${day}`)]);
  return p > LIMITS.place || v > LIMITS.visitor || d > LIMITS.day;
}

function prompts(kind: string, body: any, brief: string) {
  const ctx = clip(JSON.stringify(body?.ctx ?? {}), 8000);
  const briefPart = bp(brief);
  if (kind === "hero") return {
    max: 120,
    system: SPOTLIGHT,
    user: `${briefPart}Spotlight data (JSON): ${ctx}`,
  };
  if (kind === "plan") return {
    max: 1500,
    system: BASE + ` You help a manager share out work. Read the brief, find the tasks that still need doing and have no owner, and suggest one owner for each from the team list, ` +
      `using the teams, roles, backups and "good fit for" notes in the brief, matching skills and keeping open work even. Leave out anyone the brief says is away when the task is due. Reply with JSON only, in this shape: {"tasks":[{"task":"...","who":"<exact team name>","why":"<under 12 words>"}]}. At most 25 tasks.`,
    user: `${briefPart}Team (JSON): ${ctx}`,
  };
  const facts = clip(body?.hint, 400);
  return {
    max: 260,
    system: `You are ${clip(body?.guide, 30) || "the guide"}, a cheerful guide. ` + BASE + ` Answer in two to four short, warm sentences. You can say who owns what, what to do next, ` +
      `what is due when, which team or role is responsible, who to ask and who could use help, based on the brief.`,
    user: `${briefPart}Team data (JSON): ${ctx}\n\n${facts ? `Facts the village worked out for this question: ${facts}\n\n` : ""}Question from ${clip(body?.ctx?.me, 30) || "a teammate"}: ${clip(body?.q, 300)}`,
  };
}

export default async (req: Request) => {
  if (req.method === "GET") {
    // health check, no model call: is AI Gateway set up, and can we see a model?
    if (!ready()) return Response.json({ ready: false, reason: "AI Gateway isn't active on this site yet." });
    // /api/guide?try=1 asks a model for five words, to show whether a real answer comes back and, if not, why
    if (new URL(req.url).searchParams.get("try")) {
      const visitor = req.headers.get("x-nf-client-connection-ip") || "anon";
      const hour = new Date().toISOString().slice(0, 13), day = new Date().toISOString().slice(0, 10);
      const [v, d] = await Promise.all([bump(`t:${visitor}:${hour}`), bump(`d:${day}`)]).catch(() => [0, 0]);
      if (v > 10 || d > LIMITS.day) return Response.json({ ok: false, reason: "limit" }, { status: 429 });
      const r = await ask(BASE, "Say hello to the team in five words.", 30);
      return Response.json({ ok: r.text !== null, model: r.model ?? null, answer: r.text, reason: r.reason ?? "ok", detail: r.detail ?? null });
    }
    const list = await candidates(new Anthropic()).catch(() => []);
    return Response.json({ ready: list.length > 0, models: list.length, reason: list.length ? "ok" : "No Claude model found through AI Gateway." });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!ready()) return Response.json({ answer: null, reason: "off" });
  let body: any;
  try { body = await req.json(); } catch { return Response.json({ answer: null }, { status: 400 }); }
  const kind = ["hero", "plan"].includes(body?.kind) ? body.kind : "ask";
  if (kind === "ask" && !clip(body?.q, 300).trim()) return Response.json({ answer: null });
  const place = String(body?.place || "");
  if (!ID.test(place)) return Response.json({ answer: null, reason: "place" }, { status: 400 });
  let brief = "", quota = "";
  try {
    const [row] = await db.sql<{ brief: string | null }>`SELECT state->'brief'->>'text' AS brief FROM places WHERE id = ${place}`;
    if (!row) return Response.json({ answer: null, reason: "place" }, { status: 404 });
    brief = clip(row.brief, BRIEF_MAX);
    const visitor = req.headers.get("x-nf-client-connection-ip") || "anon";
    if (await overLimit(place, visitor)) return Response.json({ answer: null, reason: "limit" }, { status: 429 });
    if (kind === "ask") {
      // each teammate gets QUESTIONS guide questions a day, counted on their own calendar day
      const who = /^[\w-]{1,40}$/.test(String(body?.who)) ? String(body.who) : "anon";
      const d = String(body?.day || ""), near = /^\d{4}-\d{2}-\d{2}$/.test(d) && Math.abs(Date.parse(d + "T12:00:00Z") - Date.now()) < 1.6 * 864e5;
      quota = `q:${place}:${who}:${near ? d : new Date().toISOString().slice(0, 10)}`;
      if ((await bump(quota)) > QUESTIONS) return Response.json({ answer: null, reason: "quota" }, { status: 429 });
    }
  } catch (e) {
    console.error("guide db", e);
    return Response.json({ answer: null, reason: "db" }, { status: 500 });
  }
  const p = prompts(kind, body, brief);
  const r = await ask(p.system, p.user, p.max);
  if (r.text !== null) {
    const text = r.text;
    if (kind !== "plan") return Response.json({ answer: text.slice(0, 700) || null });
    try {
      const m = text.match(/\{[\s\S]*\}/);
      const names = new Set(((body?.ctx?.people as any[]) || []).map((x) => String(x?.name)));
      const tasks = (m ? (JSON.parse(m[0]).tasks || []) : [])
        .filter((t: any) => t && typeof t.task === "string" && names.has(String(t.who)))
        .slice(0, 25).map((t: any) => ({ task: clip(t.task, 120), who: String(t.who), why: clip(t.why, 100) }));
      return Response.json({ plan: tasks });
    } catch (e) { console.error("plan json", e); return Response.json({ answer: null, reason: "error" }); }
  }
  // a failed answer doesn't use up the question
  if (quota) await unbump(quota).catch(() => {});
  return Response.json({ answer: null, reason: r.reason, detail: r.detail ?? null });
};
export const config: Config = { path: "/api/guide", method: ["GET", "POST"] };
