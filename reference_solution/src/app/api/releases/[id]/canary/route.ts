import { NextRequest, NextResponse } from "next/server";
import { getDb, hydrateReleaseDetail } from "@/lib/db";
import {
  canonicalHash,
  checkIdempotency,
  extractIdempotencyKey,
  getServiceQuotaUsage,
  saveIdempotency,
} from "@/lib/workflow";

export const dynamic = "force-dynamic";

export async function PUT(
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

  const trafficPercent = Number(body.traffic_percent);
  const expectedVersionRaw = body.expected_version;
  const actor = String(body.actor_name || "Release Operator").trim();

  if (!Number.isInteger(trafficPercent) || trafficPercent < 1 || trafficPercent > 100) {
    return NextResponse.json(
      { error_code: "INVALID_TRAFFIC_PERCENT", message: "traffic_percent must be an integer between 1 and 100" },
      { status: 400 }
    );
  }
  if (typeof expectedVersionRaw !== "number" || !Number.isInteger(expectedVersionRaw) || expectedVersionRaw < 1) {
    return NextResponse.json(
      { error_code: "MISSING_EXPECTED_VERSION", message: "Integer expected_version is required" },
      { status: 400 }
    );
  }

  const db = getDb();
  const detail = hydrateReleaseDetail(db, numId);
  if (!detail) {
    return NextResponse.json({ error_code: "NOT_FOUND", message: "Release not found" }, { status: 404 });
  }

  const maxErrorRate =
    body.max_error_rate_pct !== undefined ? Number(body.max_error_rate_pct) : detail.max_error_rate_pct;
  const maxP95Ms = body.max_p95_ms !== undefined ? Number(body.max_p95_ms) : detail.max_p95_ms;

  if (!Number.isFinite(maxErrorRate) || maxErrorRate <= 0 || !Number.isInteger(maxP95Ms) || maxP95Ms <= 0) {
    return NextResponse.json(
      { error_code: "VALIDATION_ERROR", message: "max_error_rate_pct and max_p95_ms must be positive" },
      { status: 400 }
    );
  }

  const idemKey = extractIdempotencyKey(req.headers.get("idempotency-key"), body);
  const scope = `canary:${numId}`;
  const reqHash = canonicalHash({
    traffic_percent: trafficPercent,
    max_error_rate_pct: maxErrorRate,
    max_p95_ms: maxP95Ms,
    expected_version: expectedVersionRaw,
    actor_name: actor,
  });

  const idem = checkIdempotency(db, scope, idemKey, reqHash);
  if (idem.hit) {
    if (idem.conflict) {
      return NextResponse.json(
        { error_code: "IDEMPOTENCY_CONFLICT", message: "Idempotency-Key reused with different payload" },
        { status: 409 }
      );
    }
    return NextResponse.json(idem.body, { status: idem.statusCode || 200 });
  }

  if (detail.status !== "ready_for_canary" && detail.status !== "canary_active") {
    return NextResponse.json(
      {
        error_code: "INVALID_STATE_TRANSITION",
        message: `Canary allocation requires status ready_for_canary or canary_active, got '${detail.status}'`,
      },
      { status: 409 }
    );
  }

  if (detail.version !== expectedVersionRaw) {
    return NextResponse.json(
      {
        error_code: "VERSION_CONFLICT",
        message: `Version mismatch: expected v${expectedVersionRaw}, current is v${detail.version}`,
        current_version: detail.version,
      },
      { status: 409 }
    );
  }

  const otherUsage = getServiceQuotaUsage(db, detail.service, numId);
  if (otherUsage.used_pct + trafficPercent > 100) {
    return NextResponse.json(
      {
        error_code: "SERVICE_QUOTA_EXCEEDED",
        message: `Service '${detail.service}' has only ${otherUsage.remaining_pct}% canary quota remaining (requested ${trafficPercent}%)`,
        service: detail.service,
        used_by_others_pct: otherUsage.used_pct,
        available_percent: otherUsage.remaining_pct,
        requested_percent: trafficPercent,
      },
      { status: 422 }
    );
  }

  const now = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    const upd = db
      .prepare(
        `UPDATE releases
         SET status = 'canary_active', env = 'canary', canary_traffic_pct = ?,
             max_error_rate_pct = ?, max_p95_ms = ?, version = version + 1, updated_at = ?
         WHERE id = ? AND version = ?`
      )
      .run(trafficPercent, maxErrorRate, maxP95Ms, now, numId, expectedVersionRaw);

    if (Number(upd.changes) !== 1) {
      db.exec("ROLLBACK");
      return NextResponse.json(
        { error_code: "VERSION_CONFLICT", message: "Concurrent modification detected" },
        { status: 409 }
      );
    }

    db.prepare(
      `INSERT INTO audit_events (release_id, event_type, actor, summary, payload_json, created_at)
       VALUES (?, 'CANARY_UPDATED', ?, ?, ?, ?)`
    ).run(
      numId,
      actor,
      `Allocated ${trafficPercent}% canary traffic for ${detail.service} (${detail.release_code})`,
      JSON.stringify({
        traffic_percent: trafficPercent,
        max_error_rate_pct: maxErrorRate,
        max_p95_ms: maxP95Ms,
      }),
      now
    );

    const updated = hydrateReleaseDetail(db, numId);
    const serviceQuota = getServiceQuotaUsage(db, detail.service);
    const responseBody = { ...updated, service_quota: serviceQuota, idempotent_replay: false };
    saveIdempotency(db, scope, idemKey, reqHash, 200, responseBody);
    db.exec("COMMIT");
    return NextResponse.json(responseBody, { status: 200 });
  } catch (err: unknown) {
    db.exec("ROLLBACK");
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error_code: "DB_ERROR", message: msg }, { status: 500 });
  }
}
