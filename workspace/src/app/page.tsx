"use client";

import { useCallback, useEffect, useState } from "react";
import type { ReleaseDetail, ReleaseRecord } from "@/lib/types";

interface BasicSummary {
  total: number;
  by_status: Record<string, number>;
}

export default function WorkspacePage() {
  const [releases, setReleases] = useState<ReleaseRecord[]>([]);
  const [summary, setSummary] = useState<BasicSummary>({ total: 0, by_status: {} });
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<ReleaseDetail | null>(null);
  const [serviceFilter, setServiceFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [query, setQuery] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [createForm, setCreateForm] = useState({
    service: "payments-api",
    semver: "2.16.0",
    env: "staging",
    risk_tier: "medium",
    owner: "Alex Chen",
    artifact_digest: "sha256:abcdef0123456789",
    changelog: "Baseline release candidate",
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
      setDetail(await res.json());
    }
  }, []);

  useEffect(() => {
    loadList();
  }, [loadList]);

  useEffect(() => {
    loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    const res = await fetch("/api/releases", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(createForm),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorMsg(data.message || "Failed to create release");
      return;
    }
    setShowCreate(false);
    setSelectedId(data.id);
    await loadList();
    await loadDetail(data.id);
  }

  async function handleLegacyApprove() {
    if (!detail) return;
    await fetch(`/api/releases/${detail.id}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ actor_name: "Legacy Reviewer" }),
    });
    await loadList();
    await loadDetail(detail.id);
  }

  return (
    <div className="container">
      <div className="header">
        <div>
          <h1>ReleaseGate Control Plane (Baseline v1)</h1>
          <p className="subtitle">
            Multi-stage release approval, canary traffic quota, and rollback workbench
          </p>
        </div>
        <button onClick={() => setShowCreate(true)}>New Release</button>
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
          <div className="kpi-label">Released</div>
          <div className="kpi-value">{summary.by_status.released || 0}</div>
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

      {errorMsg && (
        <div className="alert" role="alert">
          {errorMsg}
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
              </tr>
            </thead>
            <tbody>
              {releases.map((rel) => (
                <tr
                  key={rel.id}
                  className={selectedId === rel.id ? "selected" : ""}
                  onClick={() => setSelectedId(rel.id)}
                >
                  <td>{rel.release_code}</td>
                  <td>{rel.service}</td>
                  <td>v{rel.semver}</td>
                  <td>{rel.risk_tier}</td>
                  <td>
                    <span className={`badge ${rel.status}`}>{rel.status}</span>
                  </td>
                  <td>{rel.canary_traffic_pct}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="panel">
          {detail ? (
            <div>
              <h2>
                {detail.release_code} — {detail.service} v{detail.semver}
              </h2>
              <p className="subtitle">
                Owner: {detail.owner} | Env: {detail.env} | Lock v{detail.version}
              </p>
              <p>{detail.changelog}</p>
              <div className="section">
                <h3>Approval Gates (Baseline Stub)</h3>
                <button onClick={handleLegacyApprove}>Legacy Approve</button>
              </div>
              <div className="section">
                <h3>Audit Trail ({detail.audit_events.length})</h3>
                <ul>
                  {detail.audit_events.map((ev) => (
                    <li key={ev.id}>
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
