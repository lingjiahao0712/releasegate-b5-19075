import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  ApprovalGate,
  AuditEvent,
  ReleaseDetail,
  ReleaseRecord,
  TelemetrySnapshot,
} from "./types";

let cachedDb: DatabaseSync | null = null;
let cachedPath = "";

export function getDbPath(): string {
  return process.env.RELEASEGATE_DB_PATH
    ? path.resolve(process.env.RELEASEGATE_DB_PATH)
    : path.resolve(process.cwd(), "data", "releasegate.db");
}

export function getDb(): DatabaseSync {
  const target = getDbPath();
  if (cachedDb && cachedPath === target) {
    return cachedDb;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const db = new DatabaseSync(target);
  db.exec("PRAGMA foreign_keys = ON;");
  cachedDb = db;
  cachedPath = target;
  return db;
}

export function hydrateReleaseDetail(db: DatabaseSync, id: number): ReleaseDetail | null {
  const row = db.prepare("SELECT * FROM releases WHERE id = ?").get(id) as ReleaseRecord | undefined;
  if (!row) return null;

  const gates = db
    .prepare("SELECT * FROM approval_gates WHERE release_id = ? ORDER BY stage_order ASC")
    .all(id) as unknown as ApprovalGate[];

  const rawTelemetry = db
    .prepare("SELECT * FROM telemetry_snapshots WHERE release_id = ? ORDER BY id DESC")
    .all(id) as Array<Record<string, unknown>>;

  const telemetry: TelemetrySnapshot[] = rawTelemetry.map((t) => ({
    id: Number(t.id),
    release_id: Number(t.release_id),
    error_rate_pct: Number(t.error_rate_pct),
    p95_latency_ms: Number(t.p95_latency_ms),
    sample_count: Number(t.sample_count),
    window_sec: Number(t.window_sec),
    breached: Boolean(t.breached),
    breach_reasons: JSON.parse(String(t.breach_reasons_json || "[]")),
    recorded_at: String(t.recorded_at),
  }));

  const rawAudit = db
    .prepare("SELECT * FROM audit_events WHERE release_id = ? ORDER BY id DESC")
    .all(id) as Array<Record<string, unknown>>;

  const audit_events: AuditEvent[] = rawAudit.map((a) => ({
    id: Number(a.id),
    release_id: Number(a.release_id),
    event_type: String(a.event_type),
    actor: String(a.actor),
    summary: String(a.summary),
    payload: JSON.parse(String(a.payload_json || "{}")),
    created_at: String(a.created_at),
  }));

  return {
    ...row,
    gates,
    telemetry,
    audit_events,
  };
}
