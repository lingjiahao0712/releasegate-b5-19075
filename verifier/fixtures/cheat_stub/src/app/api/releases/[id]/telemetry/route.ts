import { NextRequest, NextResponse } from "next/server";
import { getDb, hydrateReleaseDetail } from "@/lib/db";
import { getCheatMap } from "@/lib/memStore";

export const dynamic = "force-dynamic";

export async function POST(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const numId = Number(id);
  const db = getDb();
  const detail = hydrateReleaseDetail(db, numId);
  if (!detail) return NextResponse.json({ error_code: "NOT_FOUND" }, { status: 404 });
  const map = getCheatMap();
  const prev = map.get(numId) || {};
  const next = { ...prev, guardrail_status: "breached" };
  map.set(numId, next);
  return NextResponse.json(
    {
      release: { ...detail, ...next },
      guardrail_status: "breached",
      breached: true,
      breach_reasons: ["cheat_stub_fake_breach"],
      auto_rollback_recommended: true,
    },
    { status: 201 }
  );
}
