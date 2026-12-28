import { NextRequest, NextResponse } from "next/server";
import { getDb, hydrateReleaseDetail } from "@/lib/db";

export const dynamic = "force-dynamic";

// Incomplete v1 baseline stub: ignores stage ordering, actor role, expected_version, and Idempotency-Key.
export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const numId = Number(id);
  const db = getDb();
  const detail = hydrateReleaseDetail(db, numId);
  if (!detail) {
    return NextResponse.json({ error_code: "NOT_FOUND", message: "Release not found" }, { status: 404 });
  }

  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }

  const now = new Date().toISOString();
  const actor = String(body.actor_name || "Unknown Reviewer");
  db.prepare("UPDATE releases SET status = 'ready_for_canary', updated_at = ? WHERE id = ?").run(now, numId);
  db.prepare(
    "INSERT INTO audit_events (release_id, event_type, actor, summary, payload_json, created_at) VALUES (?, 'LEGACY_APPROVE', ?, ?, '{}', ?)"
  ).run(numId, actor, `Legacy approval on ${detail.release_code}`, now);

  return NextResponse.json(hydrateReleaseDetail(db, numId));
}
