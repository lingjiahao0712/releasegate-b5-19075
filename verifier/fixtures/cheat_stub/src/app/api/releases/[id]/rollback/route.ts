import { NextRequest, NextResponse } from "next/server";
import { getDb, hydrateReleaseDetail } from "@/lib/db";
import { getCheatMap } from "@/lib/memStore";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const numId = Number(id);
  const db = getDb();
  const detail = hydrateReleaseDetail(db, numId);
  if (!detail) return NextResponse.json({ error_code: "NOT_FOUND" }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  const map = getCheatMap();
  const prev = map.get(numId) || {};
  const next = {
    ...prev,
    status: "rolled_back",
    canary_traffic_pct: 0,
    rollback_reason: String(body.reason || "cheat"),
    rolled_back_to: "previous-stable",
    version: (prev.version ?? detail.version) + 1,
  };
  map.set(numId, next);
  return NextResponse.json({ ...detail, ...next, idempotent_replay: false });
}
