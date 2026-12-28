import type { LedgerRow } from "../lib/csv";
import type { ReceiptExtraction } from "../lib/matching";

// Keep each import in one D1 batch without binding a parameter for every cell.
export async function importLedger(db: D1Database, documentId: string, source: string, rows: LedgerRow[]) {
  const values = JSON.stringify(rows.map(row => ({ ...row, id: "WHT-" + crypto.randomUUID() })));
  await db.batch([
    db.prepare(`INSERT INTO recovery_cases
      (id, customer, customer_tin, invoice_reference, invoice_gross_kobo, payment_net_kobo, expected_wht_kobo, reporting_period, source_document_id)
      SELECT value->>'id', value->>'customer', value->>'customerTin', value->>'invoiceReference',
        value->>'invoiceGrossKobo', value->>'paymentNetKobo', value->>'expectedWhtKobo', value->>'reportingPeriod', ?
      FROM json_each(?)`).bind(documentId, values),
    db.prepare(`INSERT INTO audit_events (id, case_id, document_id, event_type, actor, detail_json)
      SELECT lower(hex(randomblob(16))), id, ?, 'CASE_CREATED', 'system', ?
      FROM recovery_cases WHERE source_document_id = ?`).bind(documentId, JSON.stringify({ ruleVersion: "2026.07", source }), documentId),
    db.prepare("UPDATE evidence_documents SET status='validated', row_count=? WHERE id=?").bind(rows.length, documentId),
  ]);
}

export async function recordReview(db: D1Database, caseId: string, stage: string, note: string) {
  const updatedAt = new Date().toISOString();
  const [write] = await db.batch([
    db.prepare("UPDATE recovery_cases SET stage=?, updated_at=? WHERE id=?").bind(stage, updatedAt, caseId),
    db.prepare(`INSERT INTO audit_events (id, case_id, event_type, actor, detail_json)
      SELECT ?, ?, 'REVIEW_DECISION', 'reviewer', ? WHERE changes() = 1`)
      .bind(crypto.randomUUID(), caseId, JSON.stringify({ stage, note })),
  ]);
  return write.meta.changes ? updatedAt : null;
}

type Match = {
  caseId: string;
  stage: string;
  confidence: number;
  exceptionCode: string;
  score: number;
  previousStage: string;
  previousUpdate: string;
};

export async function recordReceipt(db: D1Database, documentId: string, receipt: ReceiptExtraction,
  model: string, responseId: string, match: Match | null) {
  const eventId = crypto.randomUUID();
  const statements = [];
  if (match) {
    const { caseId, previousStage, previousUpdate, score, ...outcome } = match;
    statements.push(
      db.prepare(`UPDATE recovery_cases SET receipt_number=?, receipt_amount_kobo=?, receipt_beneficiary_tin=?,
        stage=?, exception_code=?, confidence=?, updated_at=? WHERE id=? AND stage=? AND updated_at=?`)
        .bind(receipt.receiptNumber || null, receipt.whtAmountKobo, receipt.beneficiaryTin || null,
          outcome.stage, outcome.exceptionCode, outcome.confidence, new Date().toISOString(), caseId, previousStage, previousUpdate),
      db.prepare(`INSERT INTO audit_events (id, case_id, document_id, event_type, actor, detail_json)
        SELECT ?, ?, ?, 'DETERMINISTIC_MATCH_COMPLETED', 'system', ? WHERE changes() = 1`)
        .bind(eventId, caseId, documentId, JSON.stringify({ candidateScore: score, ...outcome, ruleVersion: "2026.07" })),
    );
  }
  // A concurrent decision invalidates the snapshot. Retain the receipt for manual review.
  statements.push(
    db.prepare(`INSERT INTO audit_events (id, document_id, event_type, actor, detail_json)
      SELECT ?, ?, 'RECEIPT_UNMATCHED', 'system', ? WHERE NOT EXISTS (SELECT 1 FROM audit_events WHERE id=?)`)
      .bind(crypto.randomUUID(), documentId, JSON.stringify({ invoiceReference: receipt.invoiceReference }), eventId),
    db.prepare(`UPDATE evidence_documents SET status=CASE WHEN EXISTS (SELECT 1 FROM audit_events WHERE id=?)
      THEN 'ready_for_review' ELSE 'unmatched' END, row_count=1, ai_model=?, ai_response_id=? WHERE id=?`)
      .bind(eventId, model, responseId, documentId),
  );
  const results = await db.batch(statements);
  return Boolean(match && results[0].meta.changes);
}
