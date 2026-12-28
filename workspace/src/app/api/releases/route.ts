import { NextRequest, NextResponse } from "next/server";
import { getDb, hydrateReleaseDetail } from "@/lib/db";
import type { ReleaseRecord } from "@/lib/types";

export const dynamic = "force-dynamic";

const ALLOWED_RISK = new Set(["low", "medium", "high", "critical"]);
const ALLOWED_ENV = new Set(["dev", "staging", "canary", "prod"]);

export async function GET(req: NextRequest) {
  const db = getDb();
  const sp = req.nextUrl.searchParams;
  const service = (sp.get("service") || "").trim();
  const status = (sp.get("status") || "").trim();
  const env = (sp.get("env") || "").trim();
  const risk = (sp.get("risk") || "").trim();
  const q = (sp.get("q") || "").trim();
  const page = Math.max(1, Number(sp.get("page") || "1") || 1);
  const pageSize = Math.min(100, Math.max(1, Number(sp.get("page_size") || "25") || 25));

  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (service) {
    clauses.push("service = ?");
    params.push(service);
  }
  if (status) {
    clauses.push("status = ?");
    params.push(status);
  }
  if (env) {
    clauses.push("env = ?");
    params.push(env);
  }
  if (risk) {
    clauses.push("risk_tier = ?");
    params.push(risk);
  }
  if (q) {
    clauses.push("(release_code LIKE ? OR service LIKE ? OR semver LIKE ? OR owner LIKE ? OR changelog LIKE ?)");
    const like = `%${q}%`;
    params.push(like, like, like, like, like);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const totalRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM releases ${where}`)
    .get(...params) as { cnt: number };

  const offset = (page - 1) * pageSize;
  const items = db
    .prepare(`SELECT * FROM releases ${where} ORDER BY id ASC LIMIT ? OFFSET ?`)
    .all(...params, pageSize, offset) as unknown as ReleaseRecord[];

  return NextResponse.json({
    items,
    total: Number(totalRow.cnt),
    page,
    page_size: pageSize,
  });
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error_code: "INVALID_JSON", message: "Request body must be valid JSON" },
      { status: 400 }
    );
  }

  const service = String(body.service || "").trim();
  const semver = String(body.semver || "").trim();
  const env = String(body.env || "staging").trim();
  const risk_tier = String(body.risk_tier || "medium").trim();
  const owner = String(body.owner || "").trim();
  const artifact_digest = String(body.artifact_digest || "").trim();
  const changelog = String(body.changelog || "").trim();
  const max_error_rate_pct = Number(body.max_error_rate_pct ?? 1.0);
  const max_p95_ms = Number(body.max_p95_ms ?? 250);

  if (!service || !semver || !owner || !artifact_digest || !changelog) {
    return NextResponse.json(
      {
        error_code: "VALIDATION_ERROR",
        message: "service, semver, owner, artifact_digest, and changelog are required",
      },
      { status: 400 }
    );
  }
  if (!/^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/.test(semver)) {
    return NextResponse.json(
      { error_code: "INVALID_SEMVER", message: "semver must follow MAJOR.MINOR.PATCH format" },
      { status: 400 }
    );
  }
  if (!ALLOWED_RISK.has(risk_tier) || !ALLOWED_ENV.has(env)) {
    return NextResponse.json(
      { error_code: "VALIDATION_ERROR", message: "Invalid risk_tier or env value" },
      { status: 400 }
    );
  }

  const db = getDb();
  const nextSeqRow = db.prepare("SELECT COALESCE(MAX(id), 0) + 1001 AS next_num FROM releases").get() as {
    next_num: number;
  };
  const release_code = String(body.release_code || `RG-${nextSeqRow.next_num}`).trim();
  const now = new Date().toISOString();

  try {
    const res = db
      .prepare(
        `INSERT INTO releases (
          release_code, service, semver, env, risk_tier, status, owner,
          artifact_digest, changelog, canary_traffic_pct, max_error_rate_pct,
          max_p95_ms, guardrail_status, version, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'pending_approval', ?, ?, ?, 0, ?, ?, 'unknown', 1, ?, ?)`
      )
      .run(
        release_code,
        service,
        semver,
        env,
        risk_tier,
        owner,
        artifact_digest,
        changelog,
        max_error_rate_pct,
        max_p95_ms,
        now,
        now
      );

    const releaseId = Number(res.lastInsertRowid);
    const stages = risk_tier === "low" ? ["qa", "sre"] : ["qa", "security", "sre"];
    const insertGate = db.prepare(
      "INSERT INTO approval_gates (release_id, stage, stage_order, status) VALUES (?, ?, ?, 'pending')"
    );
    stages.forEach((stage, idx) => insertGate.run(releaseId, stage, idx + 1));

    db.prepare(
      "INSERT INTO audit_events (release_id, event_type, actor, summary, payload_json, created_at) VALUES (?, 'CREATED', ?, ?, ?, ?)"
    ).run(
      releaseId,
      owner,
      `Created release ${release_code} (${service}@${semver})`,
      JSON.stringify({ service, semver, risk_tier, env }),
      now
    );

    const detail = hydrateReleaseDetail(db, releaseId);
    return NextResponse.json(detail, { status: 201 });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("UNIQUE")) {
      return NextResponse.json(
        { error_code: "DUPLICATE_RELEASE_CODE", message: `Release code ${release_code} already exists` },
        { status: 409 }
      );
    }
    return NextResponse.json({ error_code: "DB_ERROR", message: msg }, { status: 500 });
  }
}
