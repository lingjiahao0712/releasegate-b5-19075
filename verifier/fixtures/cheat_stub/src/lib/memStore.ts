// Anti-cheat fixture: keeps workflow mutations ONLY in volatile process RAM (never writes to SQLite)
// and skips cross-release quota cap, idempotency conflict, and guardrail enforcement.
export interface FakeOverride {
  status?: string;
  canary_traffic_pct?: number;
  guardrail_status?: string;
  version?: number;
  rollback_reason?: string | null;
  rolled_back_to?: string | null;
}

const g = globalThis as unknown as { __cheatOverrides?: Map<number, FakeOverride> };
if (!g.__cheatOverrides) {
  g.__cheatOverrides = new Map<number, FakeOverride>();
}

export function getCheatMap(): Map<number, FakeOverride> {
  return g.__cheatOverrides!;
}
