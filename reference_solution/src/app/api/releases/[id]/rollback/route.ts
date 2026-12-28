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

  const reason = String(body.reason || "").trim();
  const actor = String(body.actor_name || "SRE OnCall").trim();
  const expectedVersionRaw = body.expected_version;
  const requestedTarget = String(body.target_version || "").trim();

  if (!reason) {
    return NextResponse.json(
      { error_code: "ROLLBACK_REASON_REQUIRED", message: "Non-empty rollback reason is required" },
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
  const idemKey = extractIdempotencyKey(req.headers.get("idempotency-key"), body);
  const scope = `rollback:${numId}`;
  const reqHash = canonicalHash({
    reason,
    actor_name: actor,
    expected_version: expectedVersionRaw,
    target_version: requestedTarget,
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

  const detail = hydrateReleaseDetail(db, numId);
  if (!detail) {
    return NextResponse.json({ error_code: "NOT_FOUND", message: "Release not found" }, { status: 404 });
  }
  if (detail.status !== "canary_active" && detail.status !== "released") {
    return NextResponse.json(
      {
        error_code: "INVALID_STATE_TRANSITION",
        message: `Rollback is only allowed from canary_active or released, got '${detail.status}'`,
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

  let targetVersion = requestedTarget;
  if (!targetVersion) {
    const prev = db
      .prepare(
        "SELECT semver FROM releases WHERE service = ? AND status = 'released' AND id != ? ORDER BY id DESC LIMIT 1"
      )
      .get(detail.service, numId) as { semver: string } | undefined;
    targetVersion = prev?.semver || "previous-stable";
  }

  const releasedTraffic = detail.canary_traffic_pct;
  const now = new Date().toISOString();

  db.exec("BEGIN IMMEDIATE");
  try {
    const upd = db
      .prepare(
        `UPDATE releases
         SET status = 'rolled_back', canary_traffic_pct = 0, rollback_reason = ?,
             rolled_back_to = ?, version = version + 1, updated_at = ?
         WHERE id = ? AND version = ?`
      )
      .run(reason, targetVersion, now, numId, expectedVersionRaw);

    if (Number(upd.changes) !== 1) {
      db.exec("ROLLBACK");
      return NextResponse.json(
        { error_code: "VERSION_CONFLICT", message: "Concurrent modification detected" },
        { status: 409 }
      );
    }

    db.prepare(
      `INSERT INTO audit_events (release_id, event_type, actor, summary, payload_json, created_at)
       VALUES (?, 'ROLLED_BACK', ?, ?, ?, ?)`
    ).run(
      numId,
      actor,
      `Rolled back ${detail.release_code} to v${targetVersion} (freed ${releasedTraffic}% traffic): ${reason}`,
      JSON.stringify({
        reason,
        rolled_back_to: targetVersion,
        freed_traffic_pct: releasedTraffic,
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
