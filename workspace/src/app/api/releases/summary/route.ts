import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

// Baseline v1 summary: only returns total and by_status (missing service_quotas, breached_canaries, total_rollbacks, recent_audit_count)
export async function GET() {
  const db = getDb();
  const rows = db
    .prepare("SELECT status, COUNT(*) AS cnt FROM releases GROUP BY status")
    .all() as Array<{ status: string; cnt: number }>;

  const by_status: Record<string, number> = {};
  let total = 0;
  for (const r of rows) {
    by_status[r.status] = Number(r.cnt);
    total += Number(r.cnt);
  }
  return NextResponse.json({ total, by_status });
}
