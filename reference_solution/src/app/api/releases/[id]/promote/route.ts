import { NextRequest, NextResponse } from "next/server";
import { getDb, hydrateReleaseDetail } from "@/lib/db";
import {
  canonicalHash,
  checkIdempotency,
  extractIdempotencyKey,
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

  const expectedVersionRaw = body.expected_version;
  const actor = String(body.actor_name || "Release Manager").trim();
  const forceOverride = Boolean(body.force_override);
  const overrideReason = String(body.override_reason || "").trim();

  if (typeof expectedVersionRaw !== "number" || !Number.isInteger(expectedVersionRaw) || expectedVersionRaw < 1) {
    return NextResponse.json(
      { error_code: "MISSING_EXPECTED_VERSION", message: "Integer expected_version is required" },
      { status: 400 }
    );
  }

  const db = getDb();
  const idemKey = extractIdempotencyKey(req.headers.get("idempotency-key"), body);
  const scope = `promote:${numId}`;
  const reqHash = canonicalHash({
    expected_version: expectedVersionRaw,
    actor_name: actor,
    force_override: forceOverride,
    override_reason: overrideReason,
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
  if (detail.status !== "canary_active") {
    return NextResponse.json(
      {
        error_code: "INVALID_STATE_TRANSITION",
        message: `Only canary_active releases can be promoted to production, got '${detail.status}'`,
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
  if (detail.guardrail_status === "breached" && (!forceOverride || !overrideReason)) {
    return NextResponse.json(
      {
        error_code: "GUARDRAIL_BREACHED",
        message:
          "Cannot promote release while guardrail_status is 'breached' without force_override=true and non-empty override_reason",
      },
      { status: 409 }
    );
  }

  const now = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    const upd = db
      .prepare(
        `UPDATE releases
         SET status = 'released', env = 'prod', canary_traffic_pct = 100,
             version = version + 1, updated_at = ?
         WHERE id = ? AND version = ?`
      )
      .run(now, numId, expectedVersionRaw);

    if (Number(upd.changes) !== 1) {
      db.exec("ROLLBACK");
      return NextResponse.json(
        { error_code: "VERSION_CONFLICT", message: "Concurrent modification detected" },
        { status: 409 }
      );
    }

    db.prepare(
      `INSERT INTO audit_events (release_id, event_type, actor, summary, payload_json, created_at)
       VALUES (?, 'PROMOTED', ?, ?, ?, ?)`
    ).run(
      numId,
      actor,
      forceOverride
        ? `Promoted ${detail.release_code} to prod with override: ${overrideReason}`
        : `Promoted ${detail.release_code} to 100% production`,
      JSON.stringify({ force_override: forceOverride, override_reason: overrideReason || null }),
      now
    );

    const updated = hydrateReleaseDetail(db, numId);
    const responseBody = { ...updated, idempotent_replay: false };
    saveIdempotency(db, scope, idemKey, reqHash, 200, responseBody);
    db.exec("COMMIT");
    return NextResponse.json(responseBody, { status: 200 });
  } catch (err: unknown) {
    db.exec("ROLLBACK");
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error_code: "DB_ERROR", message: msg }, { status: 500 });
  }
}
