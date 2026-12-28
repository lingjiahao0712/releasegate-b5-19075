import assert from "node:assert/strict";
import { chromium } from "playwright";

const BASE_URL = (process.env.VERIFY_BASE_URL || "http://127.0.0.1:3195").replace(/\/$/, "");

async function launchBrowser() {
  const launchArgs = ["--no-proxy-server"];
  try {
    return await chromium.launch({ headless: true, args: launchArgs });
  } catch {
    for (const channel of ["chrome", "msedge"]) {
      try {
        return await chromium.launch({ headless: true, channel, args: launchArgs });
      } catch {
        // try next browser channel
      }
    }
    throw new Error("No Chromium/Chrome/Edge binary found. Run `npx playwright install chromium`.");
  }
}

async function main() {
  const browser = await launchBrowser();
  const results = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const consoleErrors = [];
    page.on("pageerror", (err) => consoleErrors.push(String(err)));

    await page.goto(BASE_URL, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("text=RG-1001", { timeout: 15000 });

    // 1. Baseline regression: service filter + quota bar visibility
    const quotaBadge = page.locator('[data-testid="quota-payments-api"]');
    await quotaBadge.waitFor({ state: "visible", timeout: 8000 });
    const initialQuotaText = await quotaBadge.innerText();
    assert.ok(
      initialQuotaText.includes("60% used") && initialQuotaText.includes("40% free"),
      `Unexpected initial payments-api quota: ${initialQuotaText}`
    );

    await page.getByLabel(/filter by service/i).selectOption("payments-api");
    await page.waitForTimeout(300);
    const filteredText = await page.locator("table tbody").innerText();
    assert.ok(filteredText.includes("RG-1002"), "Filter should include RG-1002");
    assert.ok(!filteredText.includes("checkout-web"), "Filter leaked checkout-web");
    await page.getByRole("button", { name: /reset filters/i }).click();
    await page.waitForSelector("text=RG-1004", { timeout: 8000 });
    results.push({ check: "baseline_filters_and_quota_bar", status: "PASS" });

    // 2. Multi-stage sequential gate approval on RG-1002 (qa -> security -> sre)
    await page.locator("tbody tr", { hasText: "RG-1002" }).click();
    await page.waitForSelector('[data-testid="release-detail-panel"]:has-text("RG-1002")', { timeout: 8000 });

    for (const stage of ["QA", "SECURITY", "SRE"]) {
      const btn = page.getByRole("button", { name: new RegExp(`^approve ${stage}$`, "i") });
      await btn.waitFor({ state: "visible", timeout: 8000 });
      await btn.click();
      await page.waitForTimeout(350);
    }

    const row1002Ready = await page.locator("tbody tr", { hasText: "RG-1002" }).innerText();
    assert.ok(
      row1002Ready.includes("ready_for_canary"),
      `RG-1002 should transition to ready_for_canary, got: ${row1002Ready}`
    );
    results.push({ check: "multistage_approval_ui", status: "PASS" });

    // 3. Canary quota cap error banner (55% exceeds 40% free), then valid 35% allocation
    const trafficInput = page.getByLabel(/canary traffic percent/i);
    await trafficInput.fill("55");
    await page.getByRole("button", { name: /apply canary quota/i }).click();
    const quotaAlert = page.locator('[role="alert"]', { hasText: /SERVICE_QUOTA_EXCEEDED/i });
    await quotaAlert.waitFor({ state: "visible", timeout: 8000 });

    await trafficInput.fill("35");
    await page.getByRole("button", { name: /apply canary quota/i }).click();
    await page.waitForTimeout(450);
    const updatedQuotaText = await quotaBadge.innerText();
    assert.ok(
      updatedQuotaText.includes("95% used") && updatedQuotaText.includes("5% free"),
      `Quota bar should reflect 95% used / 5% free, got: ${updatedQuotaText}`
    );
    results.push({ check: "canary_quota_cap_and_sync_ui", status: "PASS" });

    // 4. Ingest breached telemetry -> Promote blocked -> Emergency Rollback frees quota
    await page.getByLabel(/telemetry error rate/i).fill("2.9");
    await page.getByLabel(/telemetry p95 latency/i).fill("350");
    await page.getByRole("button", { name: /ingest telemetry/i }).click();
    await page.waitForTimeout(450);

    const detailTextAfterTelemetry = await page.locator('[data-testid="release-detail-panel"]').innerText();
    assert.ok(
      detailTextAfterTelemetry.includes("breached"),
      `Detail panel should show breached guardrail, got: ${detailTextAfterTelemetry}`
    );

    await page.getByRole("button", { name: /promote to production/i }).click();
    const promoteAlert = page.locator('[role="alert"]', { hasText: /GUARDRAIL_BREACHED/i });
    await promoteAlert.waitFor({ state: "visible", timeout: 8000 });

    await page.getByLabel(/rollback reason/i).fill("E2E guardrail breach rollback");
    await page.getByRole("button", { name: /emergency rollback/i }).click();
    await page.waitForTimeout(450);

    const quotaAfterRb = await quotaBadge.innerText();
    assert.ok(
      quotaAfterRb.includes("60% used") && quotaAfterRb.includes("40% free"),
      `Rollback should reclaim 35% quota back to 60% used, got: ${quotaAfterRb}`
    );
    results.push({ check: "telemetry_breach_block_and_rollback_ui", status: "PASS" });

    // 5. Full browser reload verifies persistence & complete audit timeline
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("text=RG-1002", { timeout: 10000 });
    await page.locator("tbody tr", { hasText: "RG-1002" }).click();
    await page.waitForSelector('[data-testid="release-detail-panel"]:has-text("RG-1002")', { timeout: 8000 });

    const reloadedPanel = await page.locator('[data-testid="release-detail-panel"]').innerText();
    assert.ok(reloadedPanel.includes("rolled_back"), "RG-1002 should remain rolled_back after reload");
    assert.ok(reloadedPanel.includes("Traffic: 0%"), "RG-1002 traffic should remain 0% after reload");
    for (const evType of ["GATE_APPROVED", "CANARY_UPDATED", "TELEMETRY_BREACH", "ROLLED_BACK"]) {
      assert.ok(reloadedPanel.includes(evType), `Audit timeline missing ${evType} after reload`);
    }
    assert.equal(consoleErrors.length, 0, `Uncaught page errors: ${consoleErrors.join("; ")}`);
    results.push({ check: "reload_persistence_and_audit_timeline", status: "PASS" });

    console.log(JSON.stringify({ e2e_passed: true, results }, null, 2));
    await context.close();
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error("[E2E FAIL]", err && err.message ? err.message : err);
  process.exit(1);
});
