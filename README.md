# ReleaseGate — B5 Full-Stack API Integration Benchmark Package (Next.js App Router · Expert)

A 100% original, self-contained, offline-runnable **Next.js Full-Stack API Integration (`接口联调`)** benchmark package built for AI model training and evaluation (Order `#19075` / `#10062`).

## Package Structure

```text
releasegate-b5-19075/
├── README.md                        # Quick start & 3-way verification guide
├── TASK.md                          # Multi-round expert API integration specification
├── PROVENANCE_AND_LICENSE.md        # Originality, synthetic data & MIT license declaration
├── workspace/                       # Runnable baseline v1 Next.js + node:sqlite project
├── reference_solution/              # Complete passing Next.js implementation + solution.patch
└── verifier/                        # Independent black-box 3-phase verifier + anti-cheat fixture
    ├── run_verify.py                # End-to-end orchestrator (API + Restart + Playwright E2E)
    ├── test_api.py                  # 12 black-box API, concurrency, quota, rollback & P95 tests
    ├── test_e2e.spec.mjs            # Real Chromium/Chrome/Edge Playwright E2E integration tests
    └── fixtures/cheat_stub/         # In-memory anti-cheat stub that must fail verification
```

## Runtime Prerequisites

- **Node.js `>= 22.5`** (uses built-in `node:sqlite` `DatabaseSync` — zero native C++ build tools or Docker required)
- **Python `>= 3.8`** with `pytest` and `httpx` (`pip install -r verifier/requirements.txt`)
- **Playwright** (`npm install` in `verifier/`; uses Playwright Chromium or automatically falls back to system Chrome/Edge)

## Quick Start (Run Reference Solution Locally)

```bash
cd reference_solution
npm install
npm run seed
npm run build
npm run start
# Open http://127.0.0.1:3000
```

## Independent 3-Way Black-Box Verification

Install verifier dependencies once:

```bash
pip install -r verifier/requirements.txt
cd verifier && npm install && cd ..
```

Run all 3 verification targets:

```bash
# 1. Reference solution — MUST PASS all 3 phases (EXIT_CODE=0)
python verifier/run_verify.py --target reference_solution --port 3195

# 2. Initial workspace — baseline regression passes, new integration checks MUST FAIL (EXIT_CODE=1)
python verifier/run_verify.py --target workspace --port 3196

# 3. Anti-cheat in-memory stub — MUST FAIL persistence & contract checks (EXIT_CODE=1)
python verifier/run_verify.py --target cheat_stub --port 3197
```
