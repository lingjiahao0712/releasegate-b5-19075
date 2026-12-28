import { NextRequest, NextResponse } from "next/server";
import { getDb, hydrateReleaseDetail } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) {
    return NextResponse.json({ error_code: "INVALID_ID", message: "Invalid release id" }, { status: 400 });
  }
  const db = getDb();
  const detail = hydrateReleaseDetail(db, numId);
  if (!detail) {
    return NextResponse.json({ error_code: "NOT_FOUND", message: "Release not found" }, { status: 404 });
  }
  return NextResponse.json(detail);
}
