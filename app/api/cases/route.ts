import { desc, eq, getTableColumns, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { ensureSchema } from "@/db/ensure";
import { auditEvents, evidenceDocuments, extractedFields, ledgerPeriod, recoveryCases } from "@/db/schema";

export const runtime = "edge";

export async function GET() {
  try {
    await ensureSchema();
    const db = getDb();
    const latestReceipt = db.select({
      caseId: auditEvents.caseId,
      documentId: auditEvents.documentId,
      last: sql<number>`max(rowid)`.as("last"),
    }).from(auditEvents).where(eq(auditEvents.eventType, "DETERMINISTIC_MATCH_COMPLETED"))
      .groupBy(auditEvents.caseId).as("latest_receipt");
    const receiptField = (name: string) => sql<string | null>`(
      SELECT extracted_value FROM ${extractedFields}
      WHERE document_id = ${latestReceipt.documentId} AND field_name = ${name} LIMIT 1
    )`;
    const [cases, documents] = await Promise.all([
      db.select({
        ...getTableColumns(recoveryCases),
        reportingPeriod: ledgerPeriod,
        receiptDocumentId: latestReceipt.documentId,
        receiptPeriod: receiptField("reporting_period"),
        receiptInvoice: receiptField("invoice_reference"),
      }).from(recoveryCases).leftJoin(latestReceipt, eq(latestReceipt.caseId, recoveryCases.id))
        .orderBy(desc(sql`julianday(${recoveryCases.updatedAt})`), desc(recoveryCases.id)).limit(500),
      db.select({ id: evidenceDocuments.id, name: evidenceDocuments.fileName, rows: evidenceDocuments.rowCount, status: evidenceDocuments.status, createdAt: evidenceDocuments.createdAt }).from(evidenceDocuments).orderBy(desc(evidenceDocuments.createdAt)).limit(20),
    ]);
    return Response.json({ cases, documents });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unexpected database error.";
    console.error(JSON.stringify({ message: "case list failed", error: message }));
    return Response.json({ error: "Persistent case data is unavailable." }, { status: 500 });
  }
}
