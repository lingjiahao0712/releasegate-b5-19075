"use client";

import { useCallback, useEffect, useState } from "react";
import type { GateStage, ReleaseDetail, ReleaseRecord, ReleaseSummary } from "@/lib/types";

function makeIdemKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export default function ReleaseGatePage() {
  const [releases, setReleases] = useState<ReleaseRecord[]>([]);
  const [summary, setSummary] = useState<ReleaseSummary>({
    total: 0,
    by_status: {},
    service_quotas: [],
    breached_canaries: 0,
    total_rollbacks: 0,
    recent_audit_count: 0,
  });
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<ReleaseDetail | null>(null);
  const [serviceFilter, setServiceFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [query, setQuery] = useState("");
  const [showCreate, setShowCreate] = useState(false);

  const [errorBanner, setErrorBanner] = useState<{ code: string; message: string } | null>(null);
  const [infoBanner, setInfoBanner] = useState<string | null>(null);

  const [gateComment, setGateComment] = useState("");
  const [trafficInput, setTrafficInput] = useState("25");
  const [errorRateInput, setErrorRateInput] = useState("0.4");
  const [p95Input, setP95Input] = useState("140");
  const [rollbackReason, setRollbackReason] = useState("");
  const [overrideReason, setOverrideReason] = useState("");

  const [createForm, setCreateForm] = useState({
    service: "payments-api",
    semver: "2.16.0",
    env: "staging",
    risk_tier: "medium",
    owner: "Alex Chen",
    artifact_digest: "sha256:abcdef0123456789",
    changelog: "New release candidate from control plane UI",
  });

  const loadList = useCallback(async () => {
    const params = new URLSearchParams();
    if (serviceFilter) params.set("service", serviceFilter);
    if (statusFilter) params.set("status", statusFilter);
    if (query) params.set("q", query);
    const [listRes, sumRes] = await Promise.all([
      fetch(`/api/releases?${params.toString()}`, { cache: "no-store" }),
      fetch("/api/releases/summary", { cache: "no-store" }),
    ]);
    if (listRes.ok) {
      const data = await listRes.json();
      setReleases(data.items || []);
      if (data.items?.length > 0) {
        setSelectedId((prev) => (prev === null ? data.items[0].id : prev));
      }
    }
    if (sumRes.ok) {
      setSummary(await sumRes.json());
    }
  }, [serviceFilter, statusFilter, query]);

  const loadDetail = useCallback(async (id: number | null) => {
    if (!id) {
      setDetail(null);
      return;
    }
    const res = await fetch(`/api/releases/${id}`, { cache: "no-store" });
    if (res.ok) {
      const data: ReleaseDetail = await res.json();
      setDetail(data);
      if (data.canary_traffic_pct > 0) {
        setTrafficInput(String(data.canary_traffic_pct));
      }
    }
  }, []);

  const refreshAll = useCallback(
    async (targetId?: number | null) => {
      await loadList();
      await loadDetail(targetId !== undefined ? targetId : selectedId);
    },
    [loadList, loadDetail, selectedId]
  );

  useEffect(() => {
    loadList();
  }, [loadList]);

  useEffect(() => {
    loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setErrorBanner(null);
    setInfoBanner(null);
    const res = await fetch("/api/releases", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(createForm),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorBanner({
        code: data.error_code || "CREATE_FAILED",
        message: data.message || "Failed to create release",
      });
      return;
    }
    setShowCreate(false);
    setSelectedId(data.id);
    setInfoBanner(`Created ${data.release_code} (${data.service} v${data.semver})`);
    await refreshAll(data.id);
  }

  async function handleGateDecision(stage: GateStage, decision: "approved" | "rejected") {
    if (!detail) return;
    setErrorBanner(null);
    setInfoBanner(null);
    const res = await fetch(`/api/releases/${detail.id}/approve`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": makeIdemKey(`gate-${detail.id}-${stage}-${decision}`),
      },
      body: JSON.stringify({
        stage,
        actor_role: stage,
        actor_name: `${stage.toUpperCase()} Reviewer`,
        decision,
        comment: gateComment.trim() || (decision === "approved" ? `Verified ${stage} checks` : ""),
        expected_version: detail.version,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorBanner({
        code: data.error_code || `HTTP_${res.status}`,
        message: data.message || "Gate decision failed",
      });
      return;
    }
    setGateComment("");
    setInfoBanner(`Gate '${stage}' ${decision} -> status is now ${data.status}`);
    await refreshAll(detail.id);
  }

  async function handleApplyCanary(e: React.FormEvent) {
    e.preventDefault();
    if (!detail) return;
    setErrorBanner(null);
    setInfoBanner(null);
    const res = await fetch(`/api/releases/${detail.id}/canary`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": makeIdemKey(`canary-${detail.id}`),
      },
      body: JSON.stringify({
        traffic_percent: Number(trafficInput),
        expected_version: detail.version,
        actor_name: "Release Operator",
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorBanner({
        code: data.error_code || `HTTP_${res.status}`,
        message: data.message || "Failed to update canary quota",
      });
      return;
    }
    setInfoBanner(`Allocated ${data.canary_traffic_pct}% canary traffic for ${detail.release_code}`);
    await refreshAll(detail.id);
  }

  async function handleIngestTelemetry(e: React.FormEvent) {
    e.preventDefault();
    if (!detail) return;
    setErrorBanner(null);
    setInfoBanner(null);
    const res = await fetch(`/api/releases/${detail.id}/telemetry`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        error_rate_pct: Number(errorRateInput),
        p95_latency_ms: Math.round(Number(p95Input)),
        sample_count: 2500,
        window_sec: 300,
        source: "ui-telemetry-probe",
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorBanner({
        code: data.error_code || `HTTP_${res.status}`,
        message: data.message || "Telemetry ingestion failed",
      });
      return;
    }
    if (data.breached) {
      setInfoBanner(
        `Guardrail breached (${data.breach_reasons.join("; ")}). Emergency rollback recommended.`
      );
    } else {
      setInfoBanner(`Telemetry healthy: guardrail_status=${data.guardrail_status}`);
    }
    await refreshAll(detail.id);
  }

  async function handlePromote(forceOverride: boolean) {
    if (!detail) return;
    setErrorBanner(null);
    setInfoBanner(null);
    const res = await fetch(`/api/releases/${detail.id}/promote`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": makeIdemKey(`promote-${detail.id}`),
      },
      body: JSON.stringify({
        expected_version: detail.version,
        actor_name: "Release Manager",
        force_override: forceOverride,
        override_reason: forceOverride ? overrideReason.trim() : "",
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorBanner({
        code: data.error_code || `HTTP_${res.status}`,
        message: data.message || "Promotion failed",
      });
      return;
    }
    setOverrideReason("");
    setInfoBanner(`Promoted ${detail.release_code} to 100% production`);
    await refreshAll(detail.id);
  }

  async function handleRollback(e: React.FormEvent) {
    e.preventDefault();
    if (!detail) return;
    setErrorBanner(null);
    setInfoBanner(null);
    const res = await fetch(`/api/releases/${detail.id}/rollback`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": makeIdemKey(`rollback-${detail.id}`),
      },
      body: JSON.stringify({
        reason: rollbackReason.trim(),
        expected_version: detail.version,
        actor_name: "SRE OnCall",
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorBanner({
        code: data.error_code || `HTTP_${res.status}`,
        message: data.message || "Rollback failed",
      });
      return;
    }
    setRollbackReason("");
    setInfoBanner(
      `Rolled back ${detail.release_code} to v${data.rolled_back_to}. Traffic reset to 0%.`
    );
    await refreshAll(detail.id);
  }

  const nextPendingGate = detail?.gates.find((g) => g.status === "pending") || null;

  return (
    <div className="container">
      <div className="header">
        <div>
          <h1>ReleaseGate Control Plane</h1>
          <p className="subtitle">
            Multi-stage release approval, canary traffic quota, guardrail telemetry &amp; atomic rollback
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="secondary" onClick={() => refreshAll()}>
            Refresh Latest State
          </button>
          <button onClick={() => setShowCreate(true)}>New Release</button>
        </div>
      </div>

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">Total Releases</div>
          <div className="kpi-value">{summary.total}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Pending Approval</div>
          <div className="kpi-value">{summary.by_status.pending_approval || 0}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Canary Active</div>
          <div className="kpi-value">{summary.by_status.canary_active || 0}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Breached Canaries</div>
          <div className="kpi-value">{summary.breached_canaries}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Total Rollbacks</div>
          <div className="kpi-value">{summary.total_rollbacks}</div>
        </div>
      </div>

      <div className="panel" style={{ marginBottom: 18 }}>
        <div className="kpi-label" style={{ marginBottom: 8 }}>
          Per-Service Active Canary Traffic Quotas
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          {summary.service_quotas.map((sq) => (
            <div
              key={sq.service}
              data-testid={`quota-${sq.service}`}
              className="badge"
              style={{ padding: "6px 10px", fontSize: 12 }}
            >
              <strong>{sq.service}</strong>: {sq.used_pct}% used / {sq.remaining_pct}% free
            </div>
          ))}
        </div>
      </div>

      <div className="toolbar">
        <label>
          Service{" "}
          <select
            aria-label="Filter by service"
            value={serviceFilter}
            onChange={(e) => setServiceFilter(e.target.value)}
          >
            <option value="">All services</option>
            <option value="payments-api">payments-api</option>
            <option value="checkout-web">checkout-web</option>
            <option value="auth-gateway">auth-gateway</option>
            <option value="search-indexer">search-indexer</option>
            <option value="billing-worker">billing-worker</option>
          </select>
        </label>
        <label>
          Status{" "}
          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="">All statuses</option>
            <option value="pending_approval">pending_approval</option>
            <option value="ready_for_canary">ready_for_canary</option>
            <option value="canary_active">canary_active</option>
            <option value="released">released</option>
            <option value="blocked">blocked</option>
            <option value="rolled_back">rolled_back</option>
          </select>
        </label>
        <input
          aria-label="Search releases"
          placeholder="Search code, service, semver..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button
          className="secondary"
          onClick={() => {
            setServiceFilter("");
            setStatusFilter("");
            setQuery("");
          }}
        >
          Reset Filters
        </button>
      </div>

      {errorBanner && (
        <div className="alert" role="alert">
          <strong>{errorBanner.code}:</strong> {errorBanner.message}
        </div>
      )}
      {infoBanner && (
        <div
          role="status"
          style={{
            background: "rgba(34, 197, 94, 0.14)",
            border: "1px solid #16a34a",
            color: "#bbf7d0",
            padding: "10px 12px",
            borderRadius: 8,
            marginBottom: 12,
            fontSize: 13,
          }}
        >
          {infoBanner}
        </div>
      )}

      <div className="main-grid">
        <div className="panel">
          <table>
            <thead>
              <tr>
                <th>Code</th>
                <th>Service</th>
                <th>Version</th>
                <th>Risk</th>
                <th>Status</th>
                <th>Canary</th>
                <th>Guardrail</th>
              </tr>
            </thead>
            <tbody>
              {releases.map((rel) => (
                <tr
                  key={rel.id}
                  className={selectedId === rel.id ? "selected" : ""}
                  onClick={() => {
                    setSelectedId(rel.id);
                    setErrorBanner(null);
                  }}
                >
                  <td>{rel.release_code}</td>
                  <td>{rel.service}</td>
                  <td>v{rel.semver}</td>
                  <td>{rel.risk_tier}</td>
                  <td>
                    <span className={`badge ${rel.status}`}>{rel.status}</span>
                  </td>
                  <td>{rel.canary_traffic_pct}%</td>
                  <td>
                    <span className={`badge ${rel.guardrail_status}`}>{rel.guardrail_status}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="panel" data-testid="release-detail-panel">
          {detail ? (
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <h2 style={{ margin: 0 }}>
                  {detail.release_code} — {detail.service} v{detail.semver}
                </h2>
                <span className={`badge ${detail.status}`}>{detail.status}</span>
              </div>
              <p className="subtitle">
                Owner: {detail.owner} | Env: {detail.env} | Risk: {detail.risk_tier} | Lock v
                {detail.version} | Traffic: {detail.canary_traffic_pct}%
              </p>
              <p style={{ fontSize: 13 }}>{detail.changelog}</p>

              <div className="section">
                <h3 style={{ margin: "0 0 8px" }}>1. Approval Gates</h3>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {detail.gates.map((g) => (
                    <div
                      key={g.id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        padding: "6px 10px",
                        background: "var(--surface-2)",
                        borderRadius: 6,
                      }}
                    >
                      <span>
                        <strong>{g.stage.toUpperCase()}</strong>{" "}
                        <span className={`badge ${g.status}`}>{g.status}</span>
                      </span>
                      {detail.status === "pending_approval" && nextPendingGate?.stage === g.stage && (
                        <div style={{ display: "flex", gap: 6 }}>
                          <button
                            className="success"
                            onClick={() => handleGateDecision(g.stage, "approved")}
                          >
                            Approve {g.stage.toUpperCase()}
                          </button>
                          <button
                            className="danger"
                            onClick={() => handleGateDecision(g.stage, "rejected")}
                          >
                            Reject {g.stage.toUpperCase()}
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
                {detail.status === "pending_approval" && (
                  <div style={{ marginTop: 8 }}>
                    <input
                      style={{ width: "100%" }}
                      aria-label="Gate review comment"
                      placeholder="Optional approval note or required rejection reason..."
                      value={gateComment}
                      onChange={(e) => setGateComment(e.target.value)}
                    />
                  </div>
                )}
              </div>

              <div className="section">
                <h3 style={{ margin: "0 0 8px" }}>2. Canary Traffic Quota</h3>
                <form onSubmit={handleApplyCanary} style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <input
                    aria-label="Canary traffic percent"
                    type="number"
                    min={1}
                    max={100}
                    value={trafficInput}
                    onChange={(e) => setTrafficInput(e.target.value)}
                    style={{ width: 100 }}
                  />
                  <span>%</span>
                  <button
                    type="submit"
                    disabled={
                      detail.status !== "ready_for_canary" && detail.status !== "canary_active"
                    }
                  >
                    Apply Canary Quota
                  </button>
                </form>
              </div>

              <div className="section">
                <h3 style={{ margin: "0 0 8px" }}>
                  3. Telemetry &amp; Guardrails{" "}
                  <span className={`badge ${detail.guardrail_status}`}>{detail.guardrail_status}</span>
                </h3>
                <p className="subtitle" style={{ marginBottom: 8 }}>
                  Limits: error rate &lt;= {detail.max_error_rate_pct}%, P95 &lt;= {detail.max_p95_ms}ms
                </p>
                <form onSubmit={handleIngestTelemetry} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <input
                    aria-label="Telemetry error rate"
                    type="number"
                    step="0.1"
                    value={errorRateInput}
                    onChange={(e) => setErrorRateInput(e.target.value)}
                    style={{ width: 95 }}
                    placeholder="Error %"
                  />
                  <input
                    aria-label="Telemetry p95 latency"
                    type="number"
                    value={p95Input}
                    onChange={(e) => setP95Input(e.target.value)}
                    style={{ width: 110 }}
                    placeholder="P95 ms"
                  />
                  <button type="submit" disabled={detail.status !== "canary_active"}>
                    Ingest Telemetry
                  </button>
                </form>
              </div>

              <div className="section">
                <h3 style={{ margin: "0 0 8px" }}>4. Promote or Emergency Rollback</h3>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
                  <button
                    className="success"
                    disabled={detail.status !== "canary_active"}
                    onClick={() => handlePromote(false)}
                  >
                    Promote to Production
                  </button>
                </div>
                <form onSubmit={handleRollback} style={{ display: "flex", gap: 8 }}>
                  <input
                    style={{ flex: 1 }}
                    aria-label="Rollback reason"
                    placeholder="Rollback reason..."
                    value={rollbackReason}
                    onChange={(e) => setRollbackReason(e.target.value)}
                  />
                  <button
                    type="submit"
                    className="danger"
                    disabled={detail.status !== "canary_active" && detail.status !== "released"}
                  >
                    Emergency Rollback
                  </button>
                </form>
              </div>

              <div className="section">
                <h3 style={{ margin: "0 0 8px" }}>
                  Audit Timeline ({detail.audit_events.length})
                </h3>
                <ul style={{ paddingLeft: 18, margin: 0, fontSize: 12 }}>
                  {detail.audit_events.map((ev) => (
                    <li key={ev.id} style={{ marginBottom: 4 }}>
                      <strong>{ev.event_type}</strong> — {ev.summary} ({ev.actor})
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ) : (
            <p className="subtitle">Select a release to inspect details.</p>
          )}
        </div>
      </div>

      {showCreate && (
        <div className="modal-backdrop">
          <div className="modal" role="dialog" aria-label="Create Release">
            <h3>Create Release Candidate</h3>
            <form onSubmit={handleCreate}>
              <div className="form-grid">
                <input
                  aria-label="Service"
                  value={createForm.service}
                  onChange={(e) => setCreateForm({ ...createForm, service: e.target.value })}
                  placeholder="service"
                />
                <input
                  aria-label="Semver"
                  value={createForm.semver}
                  onChange={(e) => setCreateForm({ ...createForm, semver: e.target.value })}
                  placeholder="semver"
                />
                <select
                  aria-label="Risk tier"
                  value={createForm.risk_tier}
                  onChange={(e) => setCreateForm({ ...createForm, risk_tier: e.target.value })}
                >
                  <option value="low">low</option>
                  <option value="medium">medium</option>
                  <option value="high">high</option>
                  <option value="critical">critical</option>
                </select>
                <input
                  aria-label="Owner"
                  value={createForm.owner}
                  onChange={(e) => setCreateForm({ ...createForm, owner: e.target.value })}
                  placeholder="owner"
                />
              </div>
              <div style={{ marginTop: 8 }}>
                <input
                  style={{ width: "100%" }}
                  aria-label="Artifact digest"
                  value={createForm.artifact_digest}
                  onChange={(e) =>
                    setCreateForm({ ...createForm, artifact_digest: e.target.value })
                  }
                  placeholder="sha256:..."
                />
              </div>
              <div style={{ marginTop: 8 }}>
                <textarea
                  style={{ width: "100%" }}
                  rows={3}
                  aria-label="Changelog"
                  value={createForm.changelog}
                  onChange={(e) => setCreateForm({ ...createForm, changelog: e.target.value })}
                />
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 12, justifyContent: "flex-end" }}>
                <button type="button" className="secondary" onClick={() => setShowCreate(false)}>
                  Cancel
                </button>
                <button type="submit">Create Release</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
