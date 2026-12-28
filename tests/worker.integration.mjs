import { globSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Miniflare } from "miniflare";

test("receipt replay preserves ledger facts and audit failures roll back case changes", async t => {
  const values = {
    customer_name: "Alpha", beneficiary_tin: "123", invoice_reference: "INV001",
    receipt_number: "R555", wht_amount: "10", reporting_period: "May",
  };
  const entry = "dist/server/index.js";
  const worker = new Miniflare({
    modules: [entry, ...globSync("dist/server/**/*.js").filter(path => path !== entry)]
      .map(path => ({ path, type: "ESModule" })),
    modulesRoot: "dist/server",
    compatibilityDate: "2026-05-15",
    compatibilityFlags: ["nodejs_compat"],
    bindings: { DEEPSEEK_API_KEY: "synthetic" },
    d1Databases: ["DB"],
    r2Buckets: ["EVIDENCE"],
    outboundService: async request => {
      assert.equal(new URL(request.url).hostname, "api.deepseek.com");
      const fields = Object.fromEntries(Object.entries(values).map(([key, value]) =>
        [key, { value, evidence_quote: value, page_number: 1, confidence: 100 }]));
      const call = { function: { name: "extract_wht_receipt", arguments: JSON.stringify(fields) } };
      return Response.json({ choices: [{ message: { tool_calls: [call] } }] });
    },
  });
  t.after(() => worker.dispose());

  async function request(path, body, expected = 200) {
    const serialized = new Response(body);
    const response = await worker.dispatchFetch("http://localhost/api/" + path, body ? {
      method: "POST", body: await serialized.arrayBuffer(),
      headers: { "content-type": serialized.headers.get("content-type") },
    } : {});
    const payload = await response.json();
    assert.equal(response.status, expected, JSON.stringify(payload));
    return payload;
  }

  function upload(text, name, type, expected = 201) {
    const form = new FormData();
    form.append("file", new Blob([text], { type }), name);
    return request("intake", form, expected);
  }

  await request("review", "{", 400);
  const csv = "customer,customer_tin,invoice_no,invoice_gross,payment_net,period\nAlpha,123,INV001,100,90,April";
  await upload(csv, "ledger.csv", "text/csv");
  const item = (await request("cases")).cases[0];
  for (let i = 0; i < 2; i++) {
    const result = await upload(Object.values(values).join(" "), "receipt.txt", "text/plain");
    assert.equal(result.match.exceptionCode, "PERIOD_MISMATCH");
    const saved = (await request("cases")).cases[0];
    assert.equal(saved.receiptPeriod, "May");
    assert.equal(saved.reportingPeriod, "April");
    assert.equal(saved.receiptInvoice, "INV001");
    assert.equal(saved.sourceDocumentId, item.sourceDocumentId);
  }
  await request("review", JSON.stringify({ caseId: item.id, stage: "recognised" }));
  const history = await request("audit?caseId=" + item.id);
  assert.deepEqual(history.events.map(event => event.eventType), [
    "REVIEW_DECISION", "DETERMINISTIC_MATCH_COMPLETED", "DETERMINISTIC_MATCH_COMPLETED", "CASE_CREATED",
  ]);

  const db = await worker.getD1Database("DB");
  await db.prepare(`CREATE TRIGGER fail_audit BEFORE INSERT ON audit_events
    WHEN NEW.case_id IS NOT NULL BEGIN SELECT RAISE(ABORT,'audit unavailable'); END`).run();
  await request("review", JSON.stringify({ caseId: item.id, stage: "closed" }), 500);
  await upload(csv, "failed.csv", "text/csv", 500);
  const after = await request("cases");
  assert.equal(after.cases.length, 1);
  assert.equal(after.cases[0].stage, "recognised");
});
