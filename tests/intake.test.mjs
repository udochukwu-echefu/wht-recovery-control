import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { parseLedgerCsv } from "../lib/csv.ts";
import { chooseReceiptCandidate } from "../lib/matching.ts";
import { extractReceiptText } from "../lib/deepseek-extraction.ts";
import { uploadFormat } from "../lib/upload.ts";

test("rejects missing payments, malformed money and unfinished quotes without silently recalculating WHT", () => {
  const header = "customer,invoice_no,invoice_gross,payment_net,expected_wht,period\n";
  const { rows, errors } = parseLedgerCsv(header + [
    "Alpha,A,100,,,April",
    "Alpha,B,100,90,,April",
    "Alpha,C,100,90,oops,April",
    "Alpha,D,100,90,1.005,April",
    'Alpha,E,"NGN 1,000.02",900.01,,April',
  ].join("\n"));
  assert.deepEqual(rows.map(row => [row.invoiceReference, row.expectedWhtKobo]), [["B", 1000], ["E", 10001]]);
  assert.equal(errors.length, 3);
  assert.deepEqual(parseLedgerCsv(header + 'Alpha,F,100,90,10,"April').rows, []);
});

test("ties need one unambiguous beneficiary, independent of row order", () => {
  const receipt = { invoiceReference: "A1", customerName: "Alpha", beneficiaryTin: "123", whtAmountKobo: 100, reportingPeriod: "April" };
  const a = { id: "a", invoiceReference: "A1", customer: "Alpha", customerTin: "123", expectedWhtKobo: 100, reportingPeriod: "April" };
  const b = { ...a, id: "b", customerTin: "234" };
  for (const cases of [[a,b], [b,a]]) {
    assert.equal(chooseReceiptCandidate(receipt, cases).candidate.id, "a");
    assert.equal(chooseReceiptCandidate({ ...receipt, beneficiaryTin: "" }, cases), null);
  }
  assert.equal(chooseReceiptCandidate(receipt, [a, { ...a, id: "duplicate" }]), null);
});

test("accepts PDF MIME without suffix and restricts supported image types", () => {
  assert.equal(uploadFormat({ name: "scan", type: "application/pdf" }), "pdf");
  assert.equal(uploadFormat({ name: "scan.png", type: "image/gif" }), undefined);
  assert.equal(uploadFormat({ name: "scan.jpeg", type: "image/jpeg" }), "jpg");
  assert.equal(uploadFormat({ name: "ledger.csv", type: "text/plain" }), "csv");
});

test("DeepSeek requires source quotes, positive page numbers and unsigned decimal receipt amounts", async t => {
  const defaults = await readFile(new URL("../.env.example", import.meta.url), "utf8");
  assert.match(defaults, /^DEEPSEEK_MODEL=deepseek-v4-flash$/m);
  const fields = Object.fromEntries(["customer_name", "beneficiary_tin", "invoice_reference", "receipt_number", "wht_amount", "reporting_period"]
    .map(name => [name, { value: "", evidence_quote: "", confidence: 0, page_number: null }]));
  const amount = fields.wht_amount;
  Object.assign(amount, { value: "10.01", evidence_quote: "WHT 10.01", page_number: 1 });
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "https://api.deepseek.com/beta/chat/completions");
    assert.equal(JSON.parse(init.body).tool_choice.function.name, "extract_wht_receipt");
    const call = { function: { name: "extract_wht_receipt", arguments: JSON.stringify(fields) } };
    return Response.json({ choices: [{ message: { tool_calls: [call] } }] });
  });
  const extract = () => extractReceiptText({ documentText: "Receipt Alpha — WHT 10.01", apiKey: "synthetic", model: "deepseek-v4-flash" });
  assert.equal((await extract()).extraction.whtAmountKobo, 1001);
  amount.value = "-10.01";
  await assert.rejects(extract(), /amount/);
  amount.value = "99";
  await assert.rejects(extract(), /missing from its evidence/);
  amount.value = "10.01";
  amount.page_number = -1;
  await assert.rejects(extract(), /page/);
  amount.page_number = 1;
  amount.evidence_quote = "invented";
  await assert.rejects(extract(), /evidence/);
});
