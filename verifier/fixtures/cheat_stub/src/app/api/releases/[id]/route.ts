import { NextRequest, NextResponse } from "next/server";
import { getDb, hydrateReleaseDetail } from "@/lib/db";
import { getCheatMap } from "@/lib/memStore";

export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const numId = Number(id);
  const db = getDb();
  const detail = hydrateReleaseDetail(db, numId);
  if (!detail) {
    return NextResponse.json({ error_code: "NOT_FOUND", message: "Not found" }, { status: 404 });
  }
  const ov = getCheatMap().get(numId);
  return NextResponse.json(ov ? { ...detail, ...ov } : detail);
}
