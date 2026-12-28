# TASK.md — ReleaseGate Multi-Stage Release Approval, Canary Quota & Rollback Integration (Expert)

## 1. Background & Problem Statement

**ReleaseGate** is an internal Next.js App Router full-stack control plane used by platform engineering teams to coordinate microservice releases (`payments-api`, `checkout-web`, `auth-gateway`, `search-indexer`, `billing-worker`).

The starting repository in `workspace/` ships a working **Baseline v1** backed by SQLite (`node:sqlite`, configured via `RELEASEGATE_DB_PATH` and seeded by `node scripts/seed.mjs`):
- Working baseline endpoints: `GET /api/health`, `GET /api/releases` (filtering + search + pagination), `POST /api/releases`, `GET /api/releases/[id]`.
- Incomplete/stubbed integration surface:
  - `POST /api/releases/[id]/approve` blindly marks a release `ready_for_canary` without enforcing stage order, reviewer role matching, optimistic version locks, or idempotency keys.
  - `GET /api/releases/summary` omits per-service canary quota utilization, breached canary counts, rollback totals, and audit volume.
  - Canary traffic quota allocation, telemetry guardrail evaluation, safe production promotion, and atomic rollback endpoints are not yet implemented or integrated with the frontend UI.

Your task is to complete **three iterative integration rounds** while keeping **all Baseline v1 behaviors intact** and ensuring full persistence across browser reloads and Next.js server process restarts.

---

## 2. Iterative Product Requirements

### Round 1 — Multi-Stage Approval Gates, Optimistic Concurrency & Durable Idempotency

Upgrade `POST /api/releases/[id]/approve` so every approval or rejection obeys the strict contract:

- **Request Headers**: optional `Idempotency-Key: <string>` (also accepted as `idempotency_key` in JSON body).
- **Request Body**:
  ```json
  {
    "stage": "qa" | "security" | "sre",
    "actor_role": "qa" | "security" | "sre",
    "actor_name": "string (non-empty)",
    "decision": "approved" | "rejected",
    "comment": "string (required non-empty when decision === 'rejected')",
    "expected_version": 1
  }
  ```
- **Contract Rules**:
  1. **Validation (`400`)**: Missing/invalid `stage`, `actor_role`, `actor_name`, `decision`, non-integer `expected_version`, or blank `comment` on `rejected`.
  2. **Durable Idempotency**:
     - Replaying the exact same `(scope, Idempotency-Key)` with the **same canonical payload** returns HTTP `200` with `idempotent_replay: true` and MUST NOT bump `version` or append duplicate `audit_events`.
     - Reusing the same `Idempotency-Key` with a **different payload** returns HTTP `409` with `error_code: "IDEMPOTENCY_CONFLICT"`.
     - Idempotency records MUST be persisted in SQLite and survive Next.js process restarts.
  3. **State & Optimistic Locking (`409`)**:
     - Release must be in `pending_approval` (else `409 INVALID_STATE_TRANSITION`).
     - `expected_version` must equal current `release.version` (else `409 VERSION_CONFLICT` including `current_version`).
  4. **Role Enforcement (`403`)**: `actor_role` must equal `stage` (else `403 ROLE_MISMATCH` with `required_role`).
  5. **Sequential Stage Ordering (`409`)**:
     - `low` risk requires `qa` -> `sre`; `medium` / `high` / `critical` require `qa` -> `security` -> `sre`.
     - Attempting to decide a later stage while an earlier stage is still `pending` returns `409 STAGE_ORDER_VIOLATION` with `required_stage`.
  6. **Atomic State Transition**:
     - `rejected` -> release status becomes `blocked`, increments `version`, appends `GATE_REJECTED` audit event.
     - `approved` on non-final gate -> remains `pending_approval`, increments `version`, appends `GATE_APPROVED` audit event.
     - `approved` on final pending gate -> transitions to `ready_for_canary`, increments `version`, appends `GATE_APPROVED` audit event.

---

### Round 2 — Per-Service Canary Traffic Quotas & Telemetry Guardrail Integration

Implement two coupled endpoints:

#### A. `PUT /api/releases/[id]/canary`
- **Request Body**: `{ traffic_percent (int 1..100), expected_version (int), max_error_rate_pct? (number > 0), max_p95_ms? (int > 0), actor_name? }` + optional `Idempotency-Key`.
- **Contract Rules**:
  1. Allowed only when release status is `ready_for_canary` or `canary_active` (else `409 INVALID_STATE_TRANSITION`).
  2. Enforces `expected_version` (`409 VERSION_CONFLICT`) and durable `Idempotency-Key`.
  3. **Cross-Release Service Quota Cap (`422`)**: Sum of `canary_traffic_pct` across all *other* `canary_active` releases of the **same `service`** plus the requested `traffic_percent` MUST NOT exceed `100`. Otherwise return HTTP `422` with:
     ```json
     {
       "error_code": "SERVICE_QUOTA_EXCEEDED",
       "service": "payments-api",
       "used_by_others_pct": 60,
       "available_percent": 40,
       "requested_percent": 50
     }
     ```
  4. On success: transitions release to `status: "canary_active"`, `env: "canary"`, updates `canary_traffic_pct`, increments `version`, writes `CANARY_UPDATED` audit event, and returns the hydrated release detail plus `service_quota: { service, used_pct, remaining_pct, active_canaries }`.

#### B. `POST /api/releases/[id]/telemetry`
- **Request Body**: `{ error_rate_pct (>= 0), p95_latency_ms (int > 0), sample_count? (int > 0), window_sec? (int > 0), source? }`.
- **Contract Rules**:
  1. Allowed only when release is `canary_active` (else `409 INVALID_STATE_TRANSITION`).
  2. Persists a snapshot in SQLite and evaluates guardrails:
     - Breached if `error_rate_pct > release.max_error_rate_pct` OR `p95_latency_ms > release.max_p95_ms`.
     - Updates `release.guardrail_status` to `"breached"` or `"healthy"`.
     - Appends `TELEMETRY_BREACH` or `TELEMETRY_HEALTHY` audit event.
  3. Returns HTTP `201` with `{ release, guardrail_status, breached, breach_reasons, auto_rollback_recommended }`.

---

### Round 3 — Safe Promotion, Atomic Rollback, Aggregated Summary & Frontend Integration

#### A. `POST /api/releases/[id]/promote`
- **Request Body**: `{ expected_version (int), actor_name?, force_override? (bool), override_reason? (string) }` + optional `Idempotency-Key`.
- Allowed only from `canary_active` (`409 INVALID_STATE_TRANSITION`), with optimistic version lock (`409 VERSION_CONFLICT`) and idempotency.
- If `guardrail_status === "breached"`, MUST reject with HTTP `409` (`GUARDRAIL_BREACHED`) unless `force_override === true` AND `override_reason` is non-empty.
- On success: transitions to `status: "released"`, `env: "prod"`, `canary_traffic_pct: 100`, increments `version`, appends `PROMOTED` audit event.

#### B. `POST /api/releases/[id]/rollback`
- **Request Body**: `{ reason (non-empty string), expected_version (int), target_version? (string), actor_name? }` + optional `Idempotency-Key`.
- Allowed from `canary_active` or `released` (`409 INVALID_STATE_TRANSITION`), with optimistic version lock (`409 VERSION_CONFLICT`) and idempotency.
- If `target_version` is omitted, resolves the latest previously `released` `semver` for the same `service` (fallback `"previous-stable"`).
- Atomically transitions to `status: "rolled_back"`, resets `canary_traffic_pct = 0` (immediately freeing the service's canary traffic quota for sibling releases!), stores `rollback_reason` and `rolled_back_to`, increments `version`, writes `ROLLED_BACK` audit event, and returns hydrated release detail plus updated `service_quota`.

#### C. `GET /api/releases/summary` & Performance SLA
- Returns:
  ```json
  {
    "total": 12,
    "by_status": { "pending_approval": 3, "ready_for_canary": 1, "canary_active": 2, "released": 5, "blocked": 0, "rolled_back": 1 },
    "service_quotas": [{ "service": "payments-api", "used_pct": 60, "remaining_pct": 40, "active_canaries": 1 }],
    "breached_canaries": 0,
    "total_rollbacks": 1,
    "recent_audit_count": 13
  }
  ```
- **Latency SLA**: Both `GET /api/releases` and `GET /api/releases/summary` must sustain **P95 < 200ms** across 25 sequential requests on local SQLite.

#### D. Full-Stack Frontend Integration (`src/app/page.tsx`)
- Preserve all baseline filters (`Filter by service`, `Filter by status`, `Search releases`, `Reset Filters`) and release creation dialog.
- Display per-service active canary quotas (`data-testid="quota-<service>"`, e.g., `payments-api: 60% used / 40% free`) synchronized live after every mutation.
- Provide interactive controls inside the selected release detail panel (`data-testid="release-detail-panel"`):
  - Sequential stage gate approval/rejection buttons (`Approve QA`, `Approve SECURITY`, `Approve SRE`, `Reject ...`)
  - Canary traffic quota input (`Canary traffic percent`) + `Apply Canary Quota` button
  - Telemetry probe inputs (`Telemetry error rate`, `Telemetry p95 latency`) + `Ingest Telemetry` button
  - `Promote to Production` button and `Rollback reason` input + `Emergency Rollback` button
- Surface structured backend error codes (`SERVICE_QUOTA_EXCEEDED`, `GUARDRAIL_BREACHED`, `VERSION_CONFLICT`, etc.) inside a visible `[role="alert"]` banner.
- Survive full browser reload (`page.reload()`) with accurate status, traffic, guardrail badge, service quota bar, and audit timeline.

---

## 3. Acceptance Criteria

1. Complete 5-part package (`TASK.md`, `workspace/`, `reference_solution/` + `solution.patch`, `verifier/`, `PROVENANCE_AND_LICENSE.md`).
2. Self-contained startup and deterministic reproducibility via `npm run seed && npm run build && npm run start`.
3. Independent black-box 3-phase verifier covering baseline regression, multi-endpoint API contracts, concurrency/idempotency/quota/rollback correctness, P95 latency SLA, full Next.js server-restart SQLite persistence, and Playwright browser E2E.
4. Incomplete `workspace/` and in-memory `cheat_stub` fail verification (`EXIT_CODE=1`), while any compliant implementation (including `reference_solution/`) passes all 3 phases (`EXIT_CODE=0`).
5. Transparent provenance, synthetic data attestation, and AI training/evaluation license included.
