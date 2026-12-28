import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { computeSummary } from "@/lib/workflow";

export const dynamic = "force-dynamic";

export async function GET() {
  const db = getDb();
  return NextResponse.json(computeSummary(db));
}
