# Provenance, Data Compliance & License Declaration

## 1. Originality & Authorship

- **Package**: `releasegate-b5-19075` (Order `#19075` / `#10062` — B5 Next.js Full-Stack API Integration · Expert)
- **Author**: Original engineering deliverable authored specifically for this task package by the submitting engineer (`nova-fullstack`).
- **Source Code Provenance**: 100% newly authored original TypeScript, React, Next.js App Router, SQLite, Python (`pytest`), and Playwright source code. No code was copied from proprietary codebases, closed-source repositories, or third-party benchmark datasets.

## 2. Synthetic Data & Privacy Compliance

- All 12 seeded releases (`RG-1001` through `RG-1012`), microservice names (`payments-api`, `checkout-web`, `auth-gateway`, `search-indexer`, `billing-worker`), fictional engineer names (`Lin Wei`, `Chen Yu`, `Zhao Ming`, `Sun Qi`, `He Ran`, `Wu Fan`, `Zhou Lin`), artifact hashes (`sha256:...`), telemetry readings, and audit messages in `scripts/seed.mjs` are **100% synthetic**.
- Contains **zero** real production data, **zero** real personal identifiable information (PII), **zero** live API keys/credentials/secrets, and **zero** restricted third-party assets.

## 3. Third-Party Open-Source Dependencies

All runtime and verification dependencies are standard public open-source packages declared in `package.json` and `verifier/requirements.txt`:

| Package | Ecosystem | License | Purpose |
| :--- | :--- | :--- | :--- |
| `next` (`15.2.4`) | npm | MIT | Full-stack React & App Router API framework |
| `react`, `react-dom` (`^18.3.1`) | npm | MIT | Frontend UI rendering |
| `typescript` (`^5.6.3`) | npm | Apache-2.0 | Static typing |
| `playwright` (`^1.48.2`) | npm | Apache-2.0 | Automated headless browser E2E verification |
| `pytest` (`>=8.3.0`) | PyPI | MIT | Black-box API contract & regression test runner |
| `httpx` (`>=0.27.0`) | PyPI | BSD-3-Clause | Synchronous HTTP client for API & P95 verification |
| `node:sqlite` | Node.js built-in | MIT | Zero-dependency embedded SQLite engine |

## 4. License & AI Training / Evaluation Grant (MIT)

Copyright (c) 2026 ReleaseGate Benchmark Package Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

1. This grant explicitly covers **AI model training, fine-tuning, reinforcement learning, automated evaluation, benchmarking, red-teaming, and derivative transformation/rewriting** without additional royalties or attribution barriers beyond preserving this notice.
2. The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
