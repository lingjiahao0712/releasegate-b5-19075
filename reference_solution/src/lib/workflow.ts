import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ReleaseSummary, ServiceQuotaSummary } from "./types";

export function canonicalHash(value: unknown): string {
  const sortDeep = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(sortDeep);
    if (input && typeof input === "object") {
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(input as Record<string, unknown>).sort()) {
        sorted[k] = sortDeep((input as Record<string, unknown>)[k]);
      }
      return sorted;
    }
    return input;
  };
  return crypto.createHash("sha256").update(JSON.stringify(sortDeep(value))).digest("hex");
}

export interface IdempotencyCheckResult {
  hit: boolean;
  conflict?: boolean;
  statusCode?: number;
  body?: Record<string, unknown>;
}

export function checkIdempotency(
  db: DatabaseSync,
  scope: string,
  idemKey: string | null,
  reqHash: string
): IdempotencyCheckResult {
  if (!idemKey) return { hit: false };
  const row = db
    .prepare("SELECT request_hash, status_code, response_json FROM idempotency_keys WHERE scope = ? AND idem_key = ?")
    .get(scope, idemKey) as { request_hash: string; status_code: number; response_json: string } | undefined;

  if (!row) return { hit: false };
  if (row.request_hash !== reqHash) {
    return { hit: true, conflict: true };
  }
  const parsed = JSON.parse(row.response_json) as Record<string, unknown>;
  return {
    hit: true,
    conflict: false,
    statusCode: Number(row.status_code),
    body: { ...parsed, idempotent_replay: true },
  };
}

export function saveIdempotency(
  db: DatabaseSync,
  scope: string,
  idemKey: string | null,
  reqHash: string,
  statusCode: number,
  body: unknown
): void {
  if (!idemKey) return;
  db.prepare(
    `INSERT OR IGNORE INTO idempotency_keys (scope, idem_key, request_hash, status_code, response_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(scope, idemKey, reqHash, statusCode, JSON.stringify(body), new Date().toISOString());
}

export function extractIdempotencyKey(headerVal: string | null, body: Record<string, unknown>): string | null {
  const raw = (headerVal || (typeof body.idempotency_key === "string" ? body.idempotency_key : "")).trim();
  return raw.length > 0 ? raw : null;
}

export function getServiceQuotaUsage(
  db: DatabaseSync,
  service: string,
  excludeReleaseId?: number
): ServiceQuotaSummary {
  const row = excludeReleaseId
    ? (db
        .prepare(
          `SELECT COALESCE(SUM(canary_traffic_pct), 0) AS used_pct, COUNT(*) AS active_canaries
           FROM releases WHERE service = ? AND status = 'canary_active' AND id != ?`
        )
        .get(service, excludeReleaseId) as { used_pct: number; active_canaries: number })
    : (db
        .prepare(
          `SELECT COALESCE(SUM(canary_traffic_pct), 0) AS used_pct, COUNT(*) AS active_canaries
           FROM releases WHERE service = ? AND status = 'canary_active'`
        )
        .get(service) as { used_pct: number; active_canaries: number });

  const used_pct = Number(row.used_pct || 0);
  return {
    service,
    used_pct,
    remaining_pct: Math.max(0, 100 - used_pct),
    active_canaries: Number(row.active_canaries || 0),
  };
}

export function computeSummary(db: DatabaseSync): ReleaseSummary {
  const statusRows = db
    .prepare("SELECT status, COUNT(*) AS cnt FROM releases GROUP BY status")
    .all() as Array<{ status: string; cnt: number }>;

  const by_status: Record<string, number> = {
    pending_approval: 0,
    ready_for_canary: 0,
    canary_active: 0,
    released: 0,
    blocked: 0,
    rolled_back: 0,
  };
  let total = 0;
  for (const r of statusRows) {
    by_status[r.status] = Number(r.cnt);
    total += Number(r.cnt);
  }

  const serviceRows = db
    .prepare("SELECT DISTINCT service FROM releases ORDER BY service ASC")
    .all() as Array<{ service: string }>;

  const service_quotas: ServiceQuotaSummary[] = serviceRows.map((s) =>
    getServiceQuotaUsage(db, s.service)
  );

  const breachedRow = db
    .prepare(
      "SELECT COUNT(*) AS cnt FROM releases WHERE status = 'canary_active' AND guardrail_status = 'breached'"
    )
    .get() as { cnt: number };

  const auditRow = db.prepare("SELECT COUNT(*) AS cnt FROM audit_events").get() as { cnt: number };

  return {
    total,
    by_status,
    service_quotas,
    breached_canaries: Number(breachedRow.cnt || 0),
    total_rollbacks: Number(by_status.rolled_back || 0),
    recent_audit_count: Number(auditRow.cnt || 0),
  };
}
