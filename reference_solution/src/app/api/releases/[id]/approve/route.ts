import { NextRequest, NextResponse } from "next/server";
import { getDb, hydrateReleaseDetail } from "@/lib/db";
import {
  canonicalHash,
  checkIdempotency,
  extractIdempotencyKey,
  saveIdempotency,
} from "@/lib/workflow";

export const dynamic = "force-dynamic";

const VALID_STAGES = new Set(["qa", "security", "sre"]);
const VALID_DECISIONS = new Set(["approved", "rejected"]);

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

  const stage = String(body.stage || "").trim().toLowerCase();
  const actor_role = String(body.actor_role || "").trim().toLowerCase();
  const actor_name = String(body.actor_name || "").trim();
  const decision = String(body.decision || "approved").trim().toLowerCase();
  const comment = String(body.comment || "").trim();
  const expectedVersionRaw = body.expected_version;

  if (!VALID_STAGES.has(stage) || !VALID_DECISIONS.has(decision) || !actor_name || !actor_role) {
    return NextResponse.json(
      {
        error_code: "VALIDATION_ERROR",
        message: "stage (qa|security|sre), actor_role, actor_name, and decision (approved|rejected) are required",
      },
      { status: 400 }
    );
  }
  if (typeof expectedVersionRaw !== "number" || !Number.isInteger(expectedVersionRaw) || expectedVersionRaw < 1) {
    return NextResponse.json(
      { error_code: "MISSING_EXPECTED_VERSION", message: "Integer expected_version is required for optimistic locking" },
      { status: 400 }
    );
  }
  if (decision === "rejected" && comment.length === 0) {
    return NextResponse.json(
      { error_code: "REJECTION_COMMENT_REQUIRED", message: "Non-empty comment is required when rejecting a gate" },
      { status: 400 }
    );
  }

  const db = getDb();
  const idemKey = extractIdempotencyKey(req.headers.get("idempotency-key"), body);
  const scope = `approve:${numId}`;
  const reqHash = canonicalHash({
    stage,
    actor_role,
    actor_name,
    decision,
    comment,
    expected_version: expectedVersionRaw,
  });

  const idem = checkIdempotency(db, scope, idemKey, reqHash);
  if (idem.hit) {
    if (idem.conflict) {
      return NextResponse.json(
        {
          error_code: "IDEMPOTENCY_CONFLICT",
          message: "Idempotency-Key was already used with a different request payload",
        },
        { status: 409 }
      );
    }
    return NextResponse.json(idem.body, { status: idem.statusCode || 200 });
  }

  const detail = hydrateReleaseDetail(db, numId);
  if (!detail) {
    return NextResponse.json({ error_code: "NOT_FOUND", message: "Release not found" }, { status: 404 });
  }

  if (detail.status !== "pending_approval") {
    return NextResponse.json(
      {
        error_code: "INVALID_STATE_TRANSITION",
        message: `Cannot review gates when release status is '${detail.status}'`,
        current_status: detail.status,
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

  if (actor_role !== stage) {
    return NextResponse.json(
      {
        error_code: "ROLE_MISMATCH",
        message: `Stage '${stage}' requires actor_role '${stage}', got '${actor_role}'`,
        required_role: stage,
      },
      { status: 403 }
    );
  }

  const targetGate = detail.gates.find((g) => g.stage === stage);
  if (!targetGate) {
    return NextResponse.json(
      {
        error_code: "STAGE_NOT_REQUIRED",
        message: `Stage '${stage}' is not part of the approval chain for risk_tier '${detail.risk_tier}'`,
      },
      { status: 400 }
    );
  }
  if (targetGate.status !== "pending") {
    return NextResponse.json(
      {
        error_code: "GATE_ALREADY_DECIDED",
        message: `Stage '${stage}' is already '${targetGate.status}'`,
      },
      { status: 409 }
    );
  }

  const nextPendingGate = detail.gates.find((g) => g.status === "pending");
  if (!nextPendingGate || nextPendingGate.stage !== stage) {
    return NextResponse.json(
      {
        error_code: "STAGE_ORDER_VIOLATION",
        message: `Must complete stage '${nextPendingGate?.stage}' before '${stage}'`,
        required_stage: nextPendingGate?.stage || null,
      },
      { status: 409 }
    );
  }

  const now = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `UPDATE approval_gates
       SET status = ?, actor_name = ?, actor_role = ?, comment = ?, decided_at = ?
       WHERE id = ?`
    ).run(decision, actor_name, actor_role, comment || `${decision} by ${actor_name}`, now, targetGate.id);

    const remainingPending = db
      .prepare("SELECT COUNT(*) AS cnt FROM approval_gates WHERE release_id = ? AND status = 'pending'")
      .get(numId) as { cnt: number };

    const newStatus =
      decision === "rejected"
        ? "blocked"
        : Number(remainingPending.cnt) === 0
          ? "ready_for_canary"
          : "pending_approval";

    const upd = db
      .prepare(
        "UPDATE releases SET status = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ?"
      )
      .run(newStatus, now, numId, expectedVersionRaw);

    if (Number(upd.changes) !== 1) {
      db.exec("ROLLBACK");
      return NextResponse.json(
        { error_code: "VERSION_CONFLICT", message: "Concurrent modification detected" },
        { status: 409 }
      );
    }

    const eventType = decision === "approved" ? "GATE_APPROVED" : "GATE_REJECTED";
    const summary =
      decision === "approved"
        ? `Stage '${stage}' approved by ${actor_name} (${detail.release_code} -> ${newStatus})`
        : `Stage '${stage}' rejected by ${actor_name}: ${comment}`;

    db.prepare(
      `INSERT INTO audit_events (release_id, event_type, actor, summary, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(
      numId,
      eventType,
      actor_name,
      summary,
      JSON.stringify({ stage, actor_role, decision, comment, new_status: newStatus }),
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
