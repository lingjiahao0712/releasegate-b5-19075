import { NextRequest, NextResponse } from "next/server";
import { getDb, hydrateReleaseDetail } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) {
    return NextResponse.json({ error_code: "INVALID_ID", message: "Invalid release id" }, { status: 400 });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error_code: "INVALID_JSON", message: "Request body must be valid JSON" },
      { status: 400 }
    );
  }

  const errorRatePct = Number(body.error_rate_pct);
  const p95LatencyMs = Number(body.p95_latency_ms);
  const sampleCount = Number(body.sample_count ?? 1000);
  const windowSec = Number(body.window_sec ?? 300);
  const source = String(body.source || "telemetry-collector").trim();

  if (
    !Number.isFinite(errorRatePct) ||
    errorRatePct < 0 ||
    !Number.isInteger(p95LatencyMs) ||
    p95LatencyMs <= 0 ||
    !Number.isInteger(sampleCount) ||
    sampleCount <= 0 ||
    !Number.isInteger(windowSec) ||
    windowSec <= 0
  ) {
    return NextResponse.json(
      {
        error_code: "VALIDATION_ERROR",
        message: "Valid error_rate_pct (>=0), p95_latency_ms (>0), sample_count (>0), and window_sec (>0) are required",
      },
      { status: 400 }
    );
  }

  const db = getDb();
  const detail = hydrateReleaseDetail(db, numId);
  if (!detail) {
    return NextResponse.json({ error_code: "NOT_FOUND", message: "Release not found" }, { status: 404 });
  }
  if (detail.status !== "canary_active") {
    return NextResponse.json(
      {
        error_code: "INVALID_STATE_TRANSITION",
        message: `Telemetry ingestion is only accepted for canary_active releases, got '${detail.status}'`,
      },
      { status: 409 }
    );
  }

  const breachReasons: string[] = [];
  if (errorRatePct > detail.max_error_rate_pct) {
    breachReasons.push(
      `error_rate_pct ${errorRatePct}% exceeded guardrail ${detail.max_error_rate_pct}%`
    );
  }
  if (p95LatencyMs > detail.max_p95_ms) {
    breachReasons.push(
      `p95_latency_ms ${p95LatencyMs}ms exceeded guardrail ${detail.max_p95_ms}ms`
    );
  }
  const breached = breachReasons.length > 0;
  const guardrailStatus = breached ? "breached" : "healthy";
  const now = new Date().toISOString();

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `INSERT INTO telemetry_snapshots (
        release_id, error_rate_pct, p95_latency_ms, sample_count, window_sec,
        breached, breach_reasons_json, recorded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      numId,
      errorRatePct,
      p95LatencyMs,
      sampleCount,
      windowSec,
      breached ? 1 : 0,
      JSON.stringify(breachReasons),
      now
    );

    db.prepare("UPDATE releases SET guardrail_status = ?, updated_at = ? WHERE id = ?").run(
      guardrailStatus,
      now,
      numId
    );

    db.prepare(
      `INSERT INTO audit_events (release_id, event_type, actor, summary, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(
      numId,
      breached ? "TELEMETRY_BREACH" : "TELEMETRY_HEALTHY",
      source,
      breached
        ? `Guardrail breached on ${detail.release_code}: ${breachReasons.join("; ")}`
        : `Telemetry healthy on ${detail.release_code}: err=${errorRatePct}%, p95=${p95LatencyMs}ms`,
      JSON.stringify({
        error_rate_pct: errorRatePct,
        p95_latency_ms: p95LatencyMs,
        sample_count: sampleCount,
        window_sec: windowSec,
        breach_reasons: breachReasons,
      }),
      now
    );

    const updated = hydrateReleaseDetail(db, numId);
    db.exec("COMMIT");
    return NextResponse.json(
      {
        release: updated,
        guardrail_status: guardrailStatus,
        breached,
        breach_reasons: breachReasons,
        auto_rollback_recommended: breached,
      },
      { status: 201 }
    );
  } catch (err: unknown) {
    db.exec("ROLLBACK");
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error_code: "DB_ERROR", message: msg }, { status: 500 });
  }
}
