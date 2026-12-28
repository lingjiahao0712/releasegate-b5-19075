# -*- coding: utf-8 -*-
import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Dict, Optional, Tuple

ROOT = Path(__file__).resolve().parent.parent
VERIFIER_DIR = Path(__file__).resolve().parent
LOCAL_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def resolve_target_dir(target: str) -> Path:
    if target == "workspace":
        return ROOT / "workspace"
    if target == "reference_solution":
        return ROOT / "reference_solution"
    if target == "cheat_stub":
        return VERIFIER_DIR / "fixtures" / "cheat_stub"
    custom = Path(target).resolve()
    if custom.is_dir():
        return custom
    raise SystemExit(f"Unknown target: {target}")


def npm_cmd() -> str:
    return "npm.cmd" if os.name == "nt" else "npm"


def npx_cmd() -> str:
    return "npx.cmd" if os.name == "nt" else "npx"


def wait_for_health(base_url: str, timeout_s: float = 35.0) -> None:
    deadline = time.time() + timeout_s
    last_err = ""
    while time.time() < deadline:
        try:
            with LOCAL_OPENER.open(f"{base_url}/api/health", timeout=2.5) as r:
                if r.status == 200:
                    return
        except Exception as e:
            last_err = str(e)
        time.sleep(0.4)
    raise RuntimeError(f"Next.js server did not become healthy at {base_url} within {timeout_s}s: {last_err}")


def start_next_server(target_dir: Path, db_path: Path, port: int) -> subprocess.Popen:
    env = os.environ.copy()
    env["RELEASEGATE_DB_PATH"] = str(db_path)
    env["NODE_ENV"] = "production"
    next_bin = target_dir / "node_modules" / "next" / "dist" / "bin" / "next"
    if next_bin.is_file():
        cmd = ["node", str(next_bin), "start", "-H", "127.0.0.1", "-p", str(port)]
    else:
        cmd = [npx_cmd(), "next", "start", "-H", "127.0.0.1", "-p", str(port)]
    return subprocess.Popen(
        cmd,
        cwd=str(target_dir),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )


def stop_proc(proc: Optional[subprocess.Popen]) -> None:
    if proc is None:
        return
    if proc.poll() is None:
        if os.name == "nt":
            subprocess.run(
                ["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        else:
            proc.terminate()
        try:
            proc.wait(timeout=8)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)


def http_json(
    method: str,
    url: str,
    payload: Optional[dict] = None,
    extra_headers: Optional[Dict[str, str]] = None,
) -> Tuple[int, dict]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if extra_headers:
        headers.update(extra_headers)
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with LOCAL_OPENER.open(req, timeout=10) as r:
            return r.status, json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, {"raw": raw}


def run_restart_persistence_check(target_dir: Path, db_path: Path, port: int) -> Tuple[bool, str]:
    base_url = f"http://127.0.0.1:{port}"
    proc1 = start_next_server(target_dir, db_path, port)
    canary_payload = None
    try:
        wait_for_health(base_url)
        s0, d0 = http_json("GET", f"{base_url}/api/releases/2")
        if s0 != 200:
            return False, f"GET /api/releases/2 failed ({s0})"
        v = int(d0.get("version", 1))
        for stage in ("qa", "security", "sre"):
            sc, resp = http_json(
                "POST",
                f"{base_url}/api/releases/2/approve",
                {
                    "stage": stage,
                    "actor_role": stage,
                    "actor_name": f"{stage.upper()} Persist",
                    "decision": "approved",
                    "comment": f"Persist {stage}",
                    "expected_version": v,
                },
                {"Idempotency-Key": f"persist-gate-{stage}"},
            )
            if sc != 200:
                return False, f"Gate {stage} failed before restart ({sc}): {resp}"
            v = int(resp.get("version", v + 1))

        canary_payload = {"traffic_percent": 35, "expected_version": v, "actor_name": "Persist Op"}
        sc_c, resp_c = http_json(
            "PUT",
            f"{base_url}/api/releases/2/canary",
            canary_payload,
            {"Idempotency-Key": "persist-canary-35"},
        )
        if sc_c != 200:
            return False, f"Canary allocation failed before restart ({sc_c}): {resp_c}"
        v = int(resp_c.get("version", v + 1))

        sc_t, resp_t = http_json(
            "POST",
            f"{base_url}/api/releases/2/telemetry",
            {"error_rate_pct": 3.1, "p95_latency_ms": 390, "sample_count": 2000, "window_sec": 300},
        )
        if sc_t != 201 or not resp_t.get("breached"):
            return False, f"Telemetry breach failed before restart ({sc_t}): {resp_t}"

        sc_rb, resp_rb = http_json(
            "POST",
            f"{base_url}/api/releases/2/rollback",
            {"reason": "Persisted rollback across restart", "expected_version": v, "actor_name": "SRE Persist"},
            {"Idempotency-Key": "persist-rb-rg1002"},
        )
        if sc_rb != 200:
            return False, f"Rollback failed before restart ({sc_rb}): {resp_rb}"
        expected_final_version = int(resp_rb.get("version", v + 1))
    finally:
        stop_proc(proc1)

    time.sleep(0.8)
    proc2 = start_next_server(target_dir, db_path, port)
    try:
        wait_for_health(base_url)
        s2, after = http_json("GET", f"{base_url}/api/releases/2")
        if s2 != 200:
            return False, f"Post-restart GET failed ({s2})"
        if after.get("status") != "rolled_back" or int(after.get("canary_traffic_pct", -1)) != 0:
            return (
                False,
                f"Rollback state did NOT survive Next.js restart: status={after.get('status')}, traffic={after.get('canary_traffic_pct')}",
            )
        if after.get("guardrail_status") != "breached":
            return False, f"Guardrail status lost across restart: {after.get('guardrail_status')}"
        if int(after.get("version", 0)) != expected_final_version:
            return False, f"Version lost across restart: expected={expected_final_version}, got={after.get('version')}"

        event_types = {e.get("event_type") for e in after.get("audit_events", [])}
        required_events = {"GATE_APPROVED", "CANARY_UPDATED", "TELEMETRY_BREACH", "ROLLED_BACK"}
        if not required_events.issubset(event_types):
            return False, f"Audit events missing after restart: got {sorted(event_types)}"

        # Idempotency key must also survive full server restart
        sc_idem, resp_idem = http_json(
            "PUT",
            f"{base_url}/api/releases/2/canary",
            canary_payload,
            {"Idempotency-Key": "persist-canary-35"},
        )
        if sc_idem != 200 or resp_idem.get("idempotent_replay") is not True:
            return False, f"Idempotency key did NOT survive restart ({sc_idem}): {resp_idem}"

        return (
            True,
            f"PASS (RG-1002 persisted status=rolled_back, traffic=0%, guardrail=breached, version={after.get('version')}, audit_entries={len(after.get('audit_events', []))}, idempotency_replay=true across full Next.js restart)",
        )
    finally:
        stop_proc(proc2)


def main() -> int:
    parser = argparse.ArgumentParser(description="Independent 3-phase verifier for ReleaseGate B5 #19075")
    parser.add_argument("--target", required=True, help="workspace | reference_solution | cheat_stub | <path>")
    parser.add_argument("--port", type=int, default=3195)
    parser.add_argument("--skip-build", action="store_true")
    args = parser.parse_args()

    target_dir = resolve_target_dir(args.target)
    print("=== ReleaseGate Independent Verifier ===", flush=True)
    print(f"Target: {args.target} ({target_dir})", flush=True)
    print(f"Python: {sys.version.split()[0]}", flush=True)

    if not args.skip_build:
        if not (target_dir / "node_modules").is_dir():
            print("[BUILD] Installing Next.js dependencies...", flush=True)
            subprocess.run([npm_cmd(), "install", "--no-audit", "--no-fund"], cwd=str(target_dir), check=True)
        print("[BUILD] Building Next.js production bundle...", flush=True)
        subprocess.run([npm_cmd(), "run", "build"], cwd=str(target_dir), check=True)

    tmp_dir = Path(tempfile.mkdtemp(prefix="releasegate_verify_"))
    db_path = tmp_dir / "test_releasegate.db"
    base_url = f"http://127.0.0.1:{args.port}"
    summary: Dict[str, object] = {"target": args.target}

    def reseed() -> None:
        env = os.environ.copy()
        env["RELEASEGATE_DB_PATH"] = str(db_path)
        subprocess.run(["node", str(target_dir / "scripts" / "seed.mjs")], cwd=str(target_dir), env=env, check=True)

    try:
        print("\n--- Phase 1: API Contract, Concurrency, Quota, Guardrails, Rollback & P95 SLA (pytest) ---", flush=True)
        reseed()
        proc = start_next_server(target_dir, db_path, args.port)
        try:
            wait_for_health(base_url)
            api_env = os.environ.copy()
            api_env["VERIFY_BASE_URL"] = base_url
            api_res = subprocess.run(
                [sys.executable, "-m", "pytest", str(VERIFIER_DIR / "test_api.py"), "-v", "-s"],
                cwd=str(ROOT),
                env=api_env,
            )
            summary["phase1_api_pytest"] = "PASS" if api_res.returncode == 0 else "FAIL"
        finally:
            stop_proc(proc)

        print("\n--- Phase 2: Full Next.js Process-Restart SQLite, Audit & Idempotency Persistence ---", flush=True)
        reseed()
        persist_ok, persist_msg = run_restart_persistence_check(target_dir, db_path, args.port)
        print(f"[PERSISTENCE] {persist_msg}", flush=True)
        summary["phase2_restart_persistence"] = "PASS" if persist_ok else "FAIL"

        print("\n--- Phase 3: Playwright Browser E2E (Filters, Multi-Stage Gates, Quota Cap, Telemetry Breach & Rollback) ---", flush=True)
        reseed()
        proc = start_next_server(target_dir, db_path, args.port)
        try:
            wait_for_health(base_url)
            e2e_env = os.environ.copy()
            e2e_env["VERIFY_BASE_URL"] = base_url
            e2e_res = subprocess.run(
                ["node", str(VERIFIER_DIR / "test_e2e.spec.mjs")],
                cwd=str(VERIFIER_DIR),
                env=e2e_env,
            )
            summary["phase3_playwright_e2e"] = "PASS" if e2e_res.returncode == 0 else "FAIL"
        finally:
            stop_proc(proc)

        all_pass = all(v == "PASS" for k, v in summary.items() if k.startswith("phase"))
        summary["overall"] = "PASS" if all_pass else "FAIL"
        print("\n=== VERIFICATION SUMMARY ===", flush=True)
        print(json.dumps(summary, indent=2), flush=True)
        return 0 if all_pass else 1
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
