export type RiskTier = "low" | "medium" | "high" | "critical";
export type ReleaseEnv = "dev" | "staging" | "canary" | "prod";
export type ReleaseStatus =
  | "pending_approval"
  | "ready_for_canary"
  | "canary_active"
  | "released"
  | "blocked"
  | "rolled_back";
export type GateStage = "qa" | "security" | "sre";
export type GateStatus = "pending" | "approved" | "rejected";
export type GuardrailStatus = "unknown" | "healthy" | "breached";

export interface ApprovalGate {
  id: number;
  release_id: number;
  stage: GateStage;
  stage_order: number;
  status: GateStatus;
  actor_name: string | null;
  actor_role: string | null;
  comment: string | null;
  decided_at: string | null;
}

export interface TelemetrySnapshot {
  id: number;
  release_id: number;
  error_rate_pct: number;
  p95_latency_ms: number;
  sample_count: number;
  window_sec: number;
  breached: boolean;
  breach_reasons: string[];
  recorded_at: string;
}

export interface AuditEvent {
  id: number;
  release_id: number;
  event_type: string;
  actor: string;
  summary: string;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface ReleaseRecord {
  id: number;
  release_code: string;
  service: string;
  semver: string;
  env: ReleaseEnv;
  risk_tier: RiskTier;
  status: ReleaseStatus;
  owner: string;
  artifact_digest: string;
  changelog: string;
  canary_traffic_pct: number;
  max_error_rate_pct: number;
  max_p95_ms: number;
  guardrail_status: GuardrailStatus;
  rollback_reason: string | null;
  rolled_back_to: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface ReleaseDetail extends ReleaseRecord {
  gates: ApprovalGate[];
  telemetry: TelemetrySnapshot[];
  audit_events: AuditEvent[];
}

export interface ServiceQuotaSummary {
  service: string;
  used_pct: number;
  remaining_pct: number;
  active_canaries: number;
}

export interface ReleaseSummary {
  total: number;
  by_status: Record<string, number>;
  service_quotas: ServiceQuotaSummary[];
  breached_canaries: number;
  total_rollbacks: number;
  recent_audit_count: number;
}
