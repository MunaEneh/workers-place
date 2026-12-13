import type { Config } from "@netlify/functions";
import { getDatabase } from "@netlify/database";

// Stores each place's project brief PDF in Netlify Database, and serves it back to teammates.
const db = getDatabase();
const ID = /^[a-z0-9]{6,24}$/;
const MAX = 4_000_000;

export default async (req: Request) => {
  const url = new URL(req.url);
  const id = url.searchParams.get("id") || "";
  if (!ID.test(id)) return Response.json({ error: "That place link isn't valid." }, { status: 400 });
  try {
    if (req.method === "GET") {
      const [row] = await db.sql<{ name: string; pdf_b64: string }>`SELECT name, pdf_b64 FROM briefs WHERE place_id = ${id}`;
      if (!row) return Response.json({ error: "No brief yet." }, { status: 404 });
      const bytes = Uint8Array.from(atob(row.pdf_b64), (c) => c.charCodeAt(0));
      return new Response(bytes, { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="${row.name.replace(/[^\w.\- ]/g, "_")}"`, "cache-control": "no-store" } });
    }
    if (req.method === "PUT") {
      const buf = new Uint8Array(await req.arrayBuffer());
      if (!buf.length || buf.length > MAX) return Response.json({ error: "Pick a PDF under 4 MB." }, { status: 413 });
      if (String.fromCharCode(...buf.slice(0, 5)) !== "%PDF-") return Response.json({ error: "That isn't a PDF." }, { status: 415 });
      const name = (url.searchParams.get("name") || "brief.pdf").slice(0, 80);
      let bin = "";
      for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      const [row] = await db.sql<{ place_id: string }>`
        INSERT INTO briefs (place_id, name, pdf_b64, size) SELECT ${id}, ${name}, ${btoa(bin)}, ${buf.length}
        WHERE EXISTS (SELECT 1 FROM places WHERE id = ${id})
        ON CONFLICT (place_id) DO UPDATE SET name = EXCLUDED.name, pdf_b64 = EXCLUDED.pdf_b64, size = EXCLUDED.size, updated_at = NOW()
        RETURNING place_id`;
      if (!row) return Response.json({ error: "Place not found." }, { status: 404 });
      return Response.json({ ok: true, size: buf.length });
    }
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  } catch (e) {
    console.error("brief error", e);
    return Response.json({ error: "Couldn't reach the database." }, { status: 500 });
  }
};

export const config: Config = { path: "/api/brief" };
