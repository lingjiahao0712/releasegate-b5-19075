# Reference Solution Notes — ReleaseGate B5 (#19075)

## Key Architectural Decisions

1. **Shared Transactional Workflow Engine (`src/lib/workflow.ts`)**
   - Canonical recursive key-sorted SHA-256 request hashing (`canonicalHash`) powers durable SQLite idempotency (`idempotency_keys` table) across `/approve`, `/canary`, `/promote`, and `/rollback`.
   - Replaying the same `Idempotency-Key` with the identical payload returns HTTP `200` with `idempotent_replay: true` without bumping `version` or duplicating audit entries; reusing the key with a modified payload deterministically returns HTTP `409` (`IDEMPOTENCY_CONFLICT`).
2. **Optimistic Concurrency & Sequential Gate Chain (`/api/releases/[id]/approve`)**
   - Uses `BEGIN IMMEDIATE` SQLite transactions and `WHERE id = ? AND version = ?` conditional updates so concurrent mutations never overwrite each other silently.
   - Enforces both role matching (`actor_role === stage` -> `403 ROLE_MISMATCH`) and sequential ordering (`qa` -> `security` -> `sre` -> `409 STAGE_ORDER_VIOLATION`, with `low` risk using `qa` -> `sre`).
3. **Cross-Release Per-Service Traffic Quota (`/api/releases/[id]/canary` & `/rollback`)**
   - Dynamically aggregates active `canary_traffic_pct` across all other `canary_active` releases of the same `service` and blocks allocations exceeding 100% with HTTP `422` (`SERVICE_QUOTA_EXCEEDED`) plus `available_percent`.
   - Rollback atomically resets `canary_traffic_pct = 0` so freed quota is immediately available to sibling releases and reflected in `/api/releases/summary`.
4. **Telemetry Guardrails & Safe Production Promotion (`/telemetry` & `/promote`)**
   - Persists each telemetry probe into `telemetry_snapshots` and computes `guardrail_status` (`healthy` vs `breached`) against the release's `max_error_rate_pct` and `max_p95_ms`.
   - Blocks production promotion (`409 GUARDRAIL_BREACHED`) whenever `guardrail_status === "breached"` unless `force_override: true` and a non-empty `override_reason` are provided.
5. **Frontend-Backend Full Integration (`src/app/page.tsx`)**
   - Every mutating UI action sends the live `detail.version` as `expected_version` and a unique `Idempotency-Key`, surfaces structured error codes in an accessible `[role="alert"]` banner, and re-synchronizes list, per-service quota bar, detail view, and audit timeline immediately after each operation.
