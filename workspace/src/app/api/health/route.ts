import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  const db = getDb();
  const row = db.prepare("SELECT COUNT(*) AS cnt FROM releases").get() as { cnt: number };
  return NextResponse.json({
    status: "ok",
    db: "sqlite",
    release_count: Number(row.cnt),
  });
}
