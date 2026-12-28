import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const dbPath = process.env.RELEASEGATE_DB_PATH
  ? path.resolve(process.env.RELEASEGATE_DB_PATH)
  : path.resolve(process.cwd(), "data", "releasegate.db");

fs.mkdirSync(path.dirname(dbPath), { recursive: true });
for (const ext of ["", "-wal", "-shm"]) {
  const target = dbPath + ext;
  if (fs.existsSync(target)) {
    fs.unlinkSync(target);
  }
}

const db = new DatabaseSync(dbPath);
db.exec("PRAGMA foreign_keys = ON;");

db.exec(`
  CREATE TABLE releases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    release_code TEXT NOT NULL UNIQUE,
    service TEXT NOT NULL,
    semver TEXT NOT NULL,
    env TEXT NOT NULL,
    risk_tier TEXT NOT NULL,
    status TEXT NOT NULL,
    owner TEXT NOT NULL,
    artifact_digest TEXT NOT NULL,
    changelog TEXT NOT NULL,
    canary_traffic_pct INTEGER NOT NULL DEFAULT 0,
    max_error_rate_pct REAL NOT NULL DEFAULT 1.0,
    max_p95_ms INTEGER NOT NULL DEFAULT 250,
    guardrail_status TEXT NOT NULL DEFAULT 'unknown',
    rollback_reason TEXT,
    rolled_back_to TEXT,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE approval_gates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    release_id INTEGER NOT NULL,
    stage TEXT NOT NULL,
    stage_order INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    actor_name TEXT,
    actor_role TEXT,
    comment TEXT,
    decided_at TEXT,
    UNIQUE(release_id, stage),
    FOREIGN KEY(release_id) REFERENCES releases(id) ON DELETE CASCADE
  );

  CREATE TABLE telemetry_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    release_id INTEGER NOT NULL,
    error_rate_pct REAL NOT NULL,
    p95_latency_ms INTEGER NOT NULL,
    sample_count INTEGER NOT NULL,
    window_sec INTEGER NOT NULL,
    breached INTEGER NOT NULL DEFAULT 0,
    breach_reasons_json TEXT NOT NULL DEFAULT '[]',
    recorded_at TEXT NOT NULL,
    FOREIGN KEY(release_id) REFERENCES releases(id) ON DELETE CASCADE
  );

  CREATE TABLE audit_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    release_id INTEGER NOT NULL,
    event_type TEXT NOT NULL,
    actor TEXT NOT NULL,
    summary TEXT NOT NULL,
    payload_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    FOREIGN KEY(release_id) REFERENCES releases(id) ON DELETE CASCADE
  );

  CREATE TABLE idempotency_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope TEXT NOT NULL,
    idem_key TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    status_code INTEGER NOT NULL,
    response_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(scope, idem_key)
  );
`);

const SEED_RELEASES = [
  {
    release_code: "RG-1001",
    service: "payments-api",
    semver: "2.14.0",
    env: "prod",
    risk_tier: "high",
    status: "released",
    owner: "Lin Wei",
    artifact_digest: "sha256:9f82a10c4b11e72001",
    changelog: "Add idempotent ledger settlement retries and webhook signature rotation.",
    canary_traffic_pct: 100,
    max_error_rate_pct: 1.0,
    max_p95_ms: 220,
    guardrail_status: "healthy",
    rollback_reason: null,
    rolled_back_to: null,
    version: 4,
    gates: ["approved", "approved", "approved"],
  },
  {
    release_code: "RG-1002",
    service: "payments-api",
    semver: "2.15.0",
    env: "staging",
    risk_tier: "high",
    status: "pending_approval",
    owner: "Chen Yu",
    artifact_digest: "sha256:9f82a10c4b11e72002",
    changelog: "Introduce multi-currency payout batching and settlement reconciliation hooks.",
    canary_traffic_pct: 0,
    max_error_rate_pct: 1.0,
    max_p95_ms: 220,
    guardrail_status: "unknown",
    rollback_reason: null,
    rolled_back_to: null,
    version: 1,
    gates: ["pending", "pending", "pending"],
  },
  {
    release_code: "RG-1003",
    service: "payments-api",
    semver: "2.14.2",
    env: "canary",
    risk_tier: "medium",
    status: "canary_active",
    owner: "Zhao Ming",
    artifact_digest: "sha256:9f82a10c4b11e72003",
    changelog: "Optimize refund webhook backoff jitter and timeout headers.",
    canary_traffic_pct: 60,
    max_error_rate_pct: 1.5,
    max_p95_ms: 250,
    guardrail_status: "healthy",
    rollback_reason: null,
    rolled_back_to: null,
    version: 3,
    gates: ["approved", "approved", "approved"],
  },
  {
    release_code: "RG-1004",
    service: "checkout-web",
    semver: "4.8.0",
    env: "staging",
    risk_tier: "low",
    status: "pending_approval",
    owner: "Sun Qi",
    artifact_digest: "sha256:7d34b20f1a98c61004",
    changelog: "Refresh coupon input validation and localized tax breakdown tooltip.",
    canary_traffic_pct: 0,
    max_error_rate_pct: 1.2,
    max_p95_ms: 180,
    guardrail_status: "unknown",
    rollback_reason: null,
    rolled_back_to: null,
    version: 1,
    gates: ["pending", "pending"],
  },
  {
    release_code: "RG-1005",
    service: "checkout-web",
    semver: "4.7.1",
    env: "prod",
    risk_tier: "medium",
    status: "released",
    owner: "Sun Qi",
    artifact_digest: "sha256:7d34b20f1a98c61005",
    changelog: "Patch cart currency rounding edge case for zero-decimal currencies.",
    canary_traffic_pct: 100,
    max_error_rate_pct: 1.2,
    max_p95_ms: 180,
    guardrail_status: "healthy",
    rollback_reason: null,
    rolled_back_to: null,
    version: 4,
    gates: ["approved", "approved", "approved"],
  },
  {
    release_code: "RG-1006",
    service: "auth-gateway",
    semver: "3.3.0",
    env: "canary",
    risk_tier: "critical",
    status: "canary_active",
    owner: "He Ran",
    artifact_digest: "sha256:5c19e44d8e22a91006",
    changelog: "Enable rotating JWKS cache with stale-while-revalidate fallback.",
    canary_traffic_pct: 25,
    max_error_rate_pct: 0.5,
    max_p95_ms: 120,
    guardrail_status: "healthy",
    rollback_reason: null,
    rolled_back_to: null,
    version: 3,
    gates: ["approved", "approved", "approved"],
  },
  {
    release_code: "RG-1007",
    service: "auth-gateway",
    semver: "3.2.5",
    env: "prod",
    risk_tier: "high",
    status: "released",
    owner: "He Ran",
    artifact_digest: "sha256:5c19e44d8e22a91007",
    changelog: "Harden OAuth state cookie SameSite handling across edge proxies.",
    canary_traffic_pct: 100,
    max_error_rate_pct: 0.5,
    max_p95_ms: 120,
    guardrail_status: "healthy",
    rollback_reason: null,
    rolled_back_to: null,
    version: 4,
    gates: ["approved", "approved", "approved"],
  },
  {
    release_code: "RG-1008",
    service: "search-indexer",
    semver: "1.19.0",
    env: "staging",
    risk_tier: "medium",
    status: "ready_for_canary",
    owner: "Wu Fan",
    artifact_digest: "sha256:3a91c80b4f77d11008",
    changelog: "Switch incremental doc flush pipeline to batched bulk upserts.",
    canary_traffic_pct: 0,
    max_error_rate_pct: 1.0,
    max_p95_ms: 200,
    guardrail_status: "unknown",
    rollback_reason: null,
    rolled_back_to: null,
    version: 2,
    gates: ["approved", "approved", "approved"],
  },
  {
    release_code: "RG-1009",
    service: "search-indexer",
    semver: "1.18.4",
    env: "prod",
    risk_tier: "low",
    status: "released",
    owner: "Wu Fan",
    artifact_digest: "sha256:3a91c80b4f77d11009",
    changelog: "Reduce synonym dictionary reload memory overhead.",
    canary_traffic_pct: 100,
    max_error_rate_pct: 1.0,
    max_p95_ms: 200,
    guardrail_status: "healthy",
    rollback_reason: null,
    rolled_back_to: null,
    version: 3,
    gates: ["approved", "approved"],
  },
  {
    release_code: "RG-1010",
    service: "billing-worker",
    semver: "5.1.0",
    env: "staging",
    risk_tier: "high",
    status: "pending_approval",
    owner: "Zhou Lin",
    artifact_digest: "sha256:1b40f92e6c55b81010",
    changelog: "Migrate monthly invoice PDF generation queue to bounded concurrency.",
    canary_traffic_pct: 0,
    max_error_rate_pct: 1.0,
    max_p95_ms: 300,
    guardrail_status: "unknown",
    rollback_reason: null,
    rolled_back_to: null,
    version: 1,
    gates: ["pending", "pending", "pending"],
  },
  {
    release_code: "RG-1011",
    service: "billing-worker",
    semver: "5.0.2",
    env: "prod",
    risk_tier: "medium",
    status: "rolled_back",
    owner: "Zhou Lin",
    artifact_digest: "sha256:1b40f92e6c55b81011",
    changelog: "Adjust retry backoff multiplier for tax ledger sync.",
    canary_traffic_pct: 0,
    max_error_rate_pct: 1.0,
    max_p95_ms: 300,
    guardrail_status: "breached",
    rollback_reason: "Dead-letter queue retries spiked above 4.2% during invoice batch.",
    rolled_back_to: "5.0.1",
    version: 5,
    gates: ["approved", "approved", "approved"],
  },
  {
    release_code: "RG-1012",
    service: "billing-worker",
    semver: "5.0.1",
    env: "prod",
    risk_tier: "medium",
    status: "released",
    owner: "Zhou Lin",
    artifact_digest: "sha256:1b40f92e6c55b81012",
    changelog: "Stabilize invoice aggregation cursor pagination.",
    canary_traffic_pct: 100,
    max_error_rate_pct: 1.0,
    max_p95_ms: 300,
    guardrail_status: "healthy",
    rollback_reason: null,
    rolled_back_to: null,
    version: 4,
    gates: ["approved", "approved", "approved"],
  },
];

const insertRelease = db.prepare(`
  INSERT INTO releases (
    release_code, service, semver, env, risk_tier, status, owner,
    artifact_digest, changelog, canary_traffic_pct, max_error_rate_pct,
    max_p95_ms, guardrail_status, rollback_reason, rolled_back_to,
    version, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const insertGate = db.prepare(`
  INSERT INTO approval_gates (
    release_id, stage, stage_order, status, actor_name, actor_role, comment, decided_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`);

const insertTelemetry = db.prepare(`
  INSERT INTO telemetry_snapshots (
    release_id, error_rate_pct, p95_latency_ms, sample_count, window_sec,
    breached, breach_reasons_json, recorded_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`);

const insertAudit = db.prepare(`
  INSERT INTO audit_events (
    release_id, event_type, actor, summary, payload_json, created_at
  ) VALUES (?, ?, ?, ?, ?, ?)
`);

const baseTime = Date.parse("2026-12-20T08:00:00Z");

SEED_RELEASES.forEach((rel, idx) => {
  const ts = new Date(baseTime + idx * 3600_000).toISOString();
  const res = insertRelease.run(
    rel.release_code,
    rel.service,
    rel.semver,
    rel.env,
    rel.risk_tier,
    rel.status,
    rel.owner,
    rel.artifact_digest,
    rel.changelog,
    rel.canary_traffic_pct,
    rel.max_error_rate_pct,
    rel.max_p95_ms,
    rel.guardrail_status,
    rel.rollback_reason,
    rel.rolled_back_to,
    rel.version,
    ts,
    ts
  );
  const releaseId = Number(res.lastInsertRowid);
  const stages = rel.risk_tier === "low" ? ["qa", "sre"] : ["qa", "security", "sre"];
  stages.forEach((stage, sIdx) => {
    const gStatus = rel.gates[sIdx] || "pending";
    insertGate.run(
      releaseId,
      stage,
      sIdx + 1,
      gStatus,
      gStatus === "approved" ? `${stage.toUpperCase()} Lead` : null,
      gStatus === "approved" ? stage : null,
      gStatus === "approved" ? `Pre-seeded ${stage} sign-off verified.` : null,
      gStatus === "approved" ? ts : null
    );
  });

  if (rel.status === "canary_active") {
    insertTelemetry.run(
      releaseId,
      0.22,
      Math.round(rel.max_p95_ms * 0.65),
      4200,
      300,
      0,
      "[]",
      ts
    );
  } else if (rel.status === "rolled_back") {
    insertTelemetry.run(
      releaseId,
      4.25,
      410,
      3800,
      300,
      1,
      JSON.stringify(["error_rate_pct 4.25% exceeded limit 1%", "p95_latency_ms 410ms exceeded limit 300ms"]),
      ts
    );
  }

  insertAudit.run(
    releaseId,
    "CREATED",
    rel.owner,
    `Created release ${rel.release_code} (${rel.service}@${rel.semver})`,
    JSON.stringify({ service: rel.service, semver: rel.semver, risk_tier: rel.risk_tier }),
    ts
  );
  if (rel.status === "rolled_back") {
    insertAudit.run(
      releaseId,
      "ROLLED_BACK",
      "SRE OnCall",
      `Rolled back ${rel.release_code} to ${rel.rolled_back_to}`,
      JSON.stringify({ reason: rel.rollback_reason, rolled_back_to: rel.rolled_back_to }),
      ts
    );
  }
});

db.close();
console.log(`Seeded ${SEED_RELEASES.length} releases into ${dbPath}`);
