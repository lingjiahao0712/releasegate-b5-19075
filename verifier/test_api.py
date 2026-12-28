# -*- coding: utf-8 -*-
import os
import time
from typing import List

import httpx
import pytest

BASE_URL = os.environ.get("VERIFY_BASE_URL", "http://127.0.0.1:3195").rstrip("/")


@pytest.fixture(scope="module")
def client():
    with httpx.Client(base_url=BASE_URL, timeout=15.0, trust_env=False) as c:
        yield c


def percentile(values: List[float], p: float) -> float:
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, int(round((p / 100.0) * (len(ordered) - 1)))))
    return ordered[idx]


def test_01_baseline_health_and_seeded_list(client: httpx.Client):
    h = client.get("/api/health")
    assert h.status_code == 200
    hdata = h.json()
    assert hdata["status"] == "ok"
    assert hdata["db"] == "sqlite"
    assert hdata["release_count"] >= 12

    r = client.get("/api/releases?page=1&page_size=25")
    assert r.status_code == 200
    body = r.json()
    assert body["total"] >= 12
    codes = {item["release_code"] for item in body["items"]}
    for expected in ("RG-1001", "RG-1002", "RG-1003", "RG-1004", "RG-1010", "RG-1011"):
        assert expected in codes


def test_02_baseline_filters_and_search(client: httpx.Client):
    r1 = client.get("/api/releases?service=payments-api")
    assert r1.status_code == 200
    items1 = r1.json()["items"]
    assert len(items1) >= 3
    assert all(x["service"] == "payments-api" for x in items1)

    r2 = client.get("/api/releases?status=canary_active")
    assert r2.status_code == 200
    items2 = r2.json()["items"]
    assert len(items2) >= 2
    assert all(x["status"] == "canary_active" for x in items2)

    r3 = client.get("/api/releases?q=JWKS")
    assert r3.status_code == 200
    items3 = r3.json()["items"]
    assert any(x["release_code"] == "RG-1006" for x in items3)


def test_03_baseline_create_release_and_validation(client: httpx.Client):
    bad = client.post(
        "/api/releases",
        json={
            "service": "payments-api",
            "semver": "invalid-ver",
            "owner": "QA Bot",
            "artifact_digest": "sha256:bad",
            "changelog": "Invalid semver test",
        },
    )
    assert bad.status_code == 400

    created = client.post(
        "/api/releases",
        json={
            "service": "checkout-web",
            "semver": "4.9.0",
            "env": "staging",
            "risk_tier": "low",
            "owner": "Integration Tester",
            "artifact_digest": "sha256:998877665544332211",
            "changelog": "Add express wallet button metrics",
        },
    )
    assert created.status_code == 201
    data = created.json()
    assert data["status"] == "pending_approval"
    assert data["version"] == 1
    assert [g["stage"] for g in data["gates"]] == ["qa", "sre"]
    assert any(ev["event_type"] == "CREATED" for ev in data["audit_events"])


def test_04_sequential_gate_approval_role_and_order_enforcement(client: httpx.Client):
    # RG-1002 (id=2) is high risk -> requires qa -> security -> sre
    d0 = client.get("/api/releases/2").json()
    assert d0["release_code"] == "RG-1002"
    v = d0["version"]

    # Wrong role -> 403 ROLE_MISMATCH
    r_role = client.post(
        "/api/releases/2/approve",
        json={
            "stage": "qa",
            "actor_role": "sre",
            "actor_name": "Wrong Role",
            "decision": "approved",
            "comment": "Should fail role check",
            "expected_version": v,
        },
    )
    assert r_role.status_code == 403
    assert r_role.json().get("error_code") == "ROLE_MISMATCH"

    # Out of order (sre before qa) -> 409 STAGE_ORDER_VIOLATION
    r_order = client.post(
        "/api/releases/2/approve",
        json={
            "stage": "sre",
            "actor_role": "sre",
            "actor_name": "SRE Lead",
            "decision": "approved",
            "comment": "Skipping qa and security",
            "expected_version": v,
        },
    )
    assert r_order.status_code == 409
    assert r_order.json().get("error_code") == "STAGE_ORDER_VIOLATION"
    assert r_order.json().get("required_stage") == "qa"

    # Ordered approvals: qa -> security -> sre
    for idx, stage in enumerate(["qa", "security", "sre"]):
        res = client.post(
            "/api/releases/2/approve",
            headers={"Idempotency-Key": f"pytest-rg1002-{stage}"},
            json={
                "stage": stage,
                "actor_role": stage,
                "actor_name": f"{stage.upper()} Lead",
                "decision": "approved",
                "comment": f"Approved {stage} stage",
                "expected_version": v,
            },
        )
        assert res.status_code == 200, res.text
        payload = res.json()
        assert payload["version"] == v + 1
        v = payload["version"]
        if idx < 2:
            assert payload["status"] == "pending_approval"
        else:
            assert payload["status"] == "ready_for_canary"

    # Low risk RG-1004 (id=4) only needs qa -> sre
    d4 = client.get("/api/releases/4").json()
    v4 = d4["version"]
    for stage in ("qa", "sre"):
        res = client.post(
            "/api/releases/4/approve",
            json={
                "stage": stage,
                "actor_role": stage,
                "actor_name": f"{stage.upper()} Reviewer",
                "decision": "approved",
                "comment": "Low risk sign-off",
                "expected_version": v4,
            },
        )
        assert res.status_code == 200, res.text
        v4 = res.json()["version"]
    assert client.get("/api/releases/4").json()["status"] == "ready_for_canary"


def test_05_optimistic_version_conflict_and_idempotency_replay(client: httpx.Client):
    # Replay exact same Idempotency-Key for RG-1002 qa stage -> 200 idempotent_replay=True
    d_before = client.get("/api/releases/2").json()
    audit_before = len(d_before["audit_events"])

    replay = client.post(
        "/api/releases/2/approve",
        headers={"Idempotency-Key": "pytest-rg1002-qa"},
        json={
            "stage": "qa",
            "actor_role": "qa",
            "actor_name": "QA Lead",
            "decision": "approved",
            "comment": "Approved qa stage",
            "expected_version": 1,
        },
    )
    assert replay.status_code == 200
    assert replay.json().get("idempotent_replay") is True

    d_after = client.get("/api/releases/2").json()
    assert d_after["version"] == d_before["version"]
    assert len(d_after["audit_events"]) == audit_before

    # Same Idempotency-Key with mutated payload -> 409 IDEMPOTENCY_CONFLICT
    conflict_idem = client.post(
        "/api/releases/2/approve",
        headers={"Idempotency-Key": "pytest-rg1002-qa"},
        json={
            "stage": "qa",
            "actor_role": "qa",
            "actor_name": "QA Lead",
            "decision": "approved",
            "comment": "DIFFERENT PAYLOAD",
            "expected_version": 1,
        },
    )
    assert conflict_idem.status_code == 409
    assert conflict_idem.json().get("error_code") == "IDEMPOTENCY_CONFLICT"

    # Optimistic version conflict on RG-1010 (id=10, current version=1, send stale version=99)
    stale = client.post(
        "/api/releases/10/approve",
        json={
            "stage": "qa",
            "actor_role": "qa",
            "actor_name": "QA Lead",
            "decision": "approved",
            "comment": "Stale version test",
            "expected_version": 99,
        },
    )
    assert stale.status_code == 409
    sdata = stale.json()
    assert sdata.get("error_code") == "VERSION_CONFLICT"
    assert sdata.get("current_version") == 1


def test_06_gate_rejection_blocks_release_and_records_audit(client: httpx.Client):
    # Blank rejection comment -> 400
    bad_rej = client.post(
        "/api/releases/10/approve",
        json={
            "stage": "qa",
            "actor_role": "qa",
            "actor_name": "QA Lead",
            "decision": "rejected",
            "comment": "   ",
            "expected_version": 1,
        },
    )
    assert bad_rej.status_code == 400

    rej = client.post(
        "/api/releases/10/approve",
        json={
            "stage": "qa",
            "actor_role": "qa",
            "actor_name": "QA Lead",
            "decision": "rejected",
            "comment": "Invoice worker memory leak found in soak test",
            "expected_version": 1,
        },
    )
    assert rej.status_code == 200
    data = rej.json()
    assert data["status"] == "blocked"
    assert any(ev["event_type"] == "GATE_REJECTED" for ev in data["audit_events"])


def test_07_canary_quota_allocation_and_service_100pct_cap(client: httpx.Client):
    # payments-api already has RG-1003 at 60%, so only 40% remains for RG-1002 (id=2)
    d2 = client.get("/api/releases/2").json()
    assert d2["status"] == "ready_for_canary"

    exceed = client.put(
        "/api/releases/2/canary",
        json={"traffic_percent": 50, "expected_version": d2["version"]},
    )
    assert exceed.status_code == 422
    edata = exceed.json()
    assert edata.get("error_code") == "SERVICE_QUOTA_EXCEEDED"
    assert edata.get("available_percent") == 40

    ok = client.put(
        "/api/releases/2/canary",
        headers={"Idempotency-Key": "pytest-canary-rg1002-35"},
        json={"traffic_percent": 35, "expected_version": d2["version"]},
    )
    assert ok.status_code == 200, ok.text
    odata = ok.json()
    assert odata["status"] == "canary_active"
    assert odata["canary_traffic_pct"] == 35
    assert odata["service_quota"]["used_pct"] == 95
    assert odata["service_quota"]["remaining_pct"] == 5


def test_08_telemetry_ingestion_and_guardrail_breach_detection(client: httpx.Client):
    # RG-1002 has max_error_rate_pct=1.0, max_p95_ms=220
    res = client.post(
        "/api/releases/2/telemetry",
        json={
            "error_rate_pct": 2.8,
            "p95_latency_ms": 340,
            "sample_count": 3200,
            "window_sec": 300,
            "source": "pytest-telemetry",
        },
    )
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["breached"] is True
    assert body["guardrail_status"] == "breached"
    assert body["auto_rollback_recommended"] is True
    assert len(body["breach_reasons"]) == 2
    assert body["release"]["guardrail_status"] == "breached"


def test_09_promote_blocked_on_breach_and_override_or_healthy_promote(client: httpx.Client):
    # Breached RG-1002 cannot be promoted without override
    d2 = client.get("/api/releases/2").json()
    blocked = client.post(
        "/api/releases/2/promote",
        json={"expected_version": d2["version"], "actor_name": "Release Manager"},
    )
    assert blocked.status_code == 409
    assert blocked.json().get("error_code") == "GUARDRAIL_BREACHED"

    # Healthy canary RG-1006 (id=6) promotes cleanly
    d6 = client.get("/api/releases/6").json()
    ok = client.post(
        "/api/releases/6/promote",
        json={"expected_version": d6["version"], "actor_name": "Release Manager"},
    )
    assert ok.status_code == 200, ok.text
    odata = ok.json()
    assert odata["status"] == "released"
    assert odata["env"] == "prod"
    assert odata["canary_traffic_pct"] == 100

    # RG-1008 (id=8, ready_for_canary) -> canary 30% -> breach -> force_override promote succeeds
    d8 = client.get("/api/releases/8").json()
    c8 = client.put("/api/releases/8/canary", json={"traffic_percent": 30, "expected_version": d8["version"]})
    assert c8.status_code == 200
    v8 = c8.json()["version"]
    t8 = client.post(
        "/api/releases/8/telemetry",
        json={"error_rate_pct": 1.9, "p95_latency_ms": 210, "sample_count": 1000, "window_sec": 300},
    )
    assert t8.status_code == 201 and t8.json()["breached"] is True
    ov = client.post(
        "/api/releases/8/promote",
        json={
            "expected_version": v8,
            "actor_name": "VP Eng",
            "force_override": True,
            "override_reason": "Emergency security fix approved by incident commander",
        },
    )
    assert ov.status_code == 200
    assert ov.json()["status"] == "released"


def test_10_atomic_rollback_frees_service_quota_for_sibling_release(client: httpx.Client):
    # Roll back RG-1003 (id=3, payments-api, currently holding 60%)
    d3 = client.get("/api/releases/3").json()
    rb = client.post(
        "/api/releases/3/rollback",
        headers={"Idempotency-Key": "pytest-rb-rg1003"},
        json={
            "reason": "Reclaim canary traffic quota after elevated retries",
            "expected_version": d3["version"],
            "actor_name": "SRE OnCall",
        },
    )
    assert rb.status_code == 200, rb.text
    rb_data = rb.json()
    assert rb_data["status"] == "rolled_back"
    assert rb_data["canary_traffic_pct"] == 0
    assert rb_data["rolled_back_to"] == "2.14.0"
    assert rb_data["service_quota"]["used_pct"] == 35
    assert rb_data["service_quota"]["remaining_pct"] == 65

    # Now RG-1002 (id=2) can immediately scale up from 35% to 80%
    d2 = client.get("/api/releases/2").json()
    scale = client.put(
        "/api/releases/2/canary",
        json={"traffic_percent": 80, "expected_version": d2["version"]},
    )
    assert scale.status_code == 200, scale.text
    assert scale.json()["canary_traffic_pct"] == 80
    assert scale.json()["service_quota"]["used_pct"] == 80


def test_11_aggregated_summary_consistency(client: httpx.Client):
    res = client.get("/api/releases/summary")
    assert res.status_code == 200
    s = res.json()
    assert s["total"] >= 13
    assert "service_quotas" in s and isinstance(s["service_quotas"], list)
    assert s["breached_canaries"] >= 1
    assert s["total_rollbacks"] >= 2
    assert s["recent_audit_count"] >= 20
    payments_quota = next((q for q in s["service_quotas"] if q["service"] == "payments-api"), None)
    assert payments_quota is not None
    assert payments_quota["used_pct"] == 80
    assert payments_quota["remaining_pct"] == 20


def test_12_api_p95_latency_sla(client: httpx.Client):
    list_ms: List[float] = []
    summary_ms: List[float] = []
    for _ in range(25):
        t0 = time.perf_counter()
        r1 = client.get("/api/releases?page=1&page_size=25")
        assert r1.status_code == 200
        list_ms.append((time.perf_counter() - t0) * 1000.0)

        t1 = time.perf_counter()
        r2 = client.get("/api/releases/summary")
        assert r2.status_code == 200
        summary_ms.append((time.perf_counter() - t1) * 1000.0)

    list_p95 = percentile(list_ms, 95)
    summary_p95 = percentile(summary_ms, 95)
    print(f"[PERF] releases_list_p95={list_p95:.2f}ms, summary_p95={summary_p95:.2f}ms")
    assert list_p95 < 200.0, f"List P95 {list_p95:.2f}ms exceeded 200ms SLA"
    assert summary_p95 < 200.0, f"Summary P95 {summary_p95:.2f}ms exceeded 200ms SLA"
