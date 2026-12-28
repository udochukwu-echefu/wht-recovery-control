export type ReceiptExtraction = {
  customerName: string;
  beneficiaryTin: string;
  invoiceReference: string;
  receiptNumber: string;
  whtAmountKobo: number | null;
  reportingPeriod: string;
  fields: Record<string, { confidence: number; evidenceQuote: string; pageNumber: number | null }>;
};

export type CandidateCase = {
  id: string;
  customer: string;
  customerTin: string;
  invoiceReference: string;
  expectedWhtKobo: number;
  reportingPeriod: string;
};

export const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");

export function chooseReceiptCandidate<T extends CandidateCase>(receipt: ReceiptExtraction, cases: T[]) {
  if (!normalize(receipt.invoiceReference)) return null;
  const ranked = cases.map((candidate) => {
    let score = 0;
    if (receipt.invoiceReference && normalize(receipt.invoiceReference) === normalize(candidate.invoiceReference)) score += 60;
    if (receipt.customerName && normalize(receipt.customerName) === normalize(candidate.customer)) score += 20;
    if (receipt.whtAmountKobo !== null && Math.abs(receipt.whtAmountKobo - candidate.expectedWhtKobo) <= 10000) score += 15;
    if (receipt.reportingPeriod && normalize(receipt.reportingPeriod) === normalize(candidate.reportingPeriod)) score += 5;
    return { candidate, score };
  }).sort((left, right) => right.score - left.score);
  const best = ranked[0];
  if (!best || best.score < 60) return null;
  const tied = ranked.filter(({ score }) => score === best.score);
  if (tied.length === 1) return best;
  const tin = normalize(receipt.beneficiaryTin);
  const identified = tied.filter(({ candidate }) => tin && normalize(candidate.customerTin) === tin);
  return identified.length === 1 ? identified[0] : null;
}

export function evaluateReceiptMatch(receipt: ReceiptExtraction, candidate: CandidateCase) {
  const amountMissing = receipt.whtAmountKobo === null;
  const tinMissing = !normalize(receipt.beneficiaryTin) || !normalize(candidate.customerTin);
  const periodMissing = !normalize(receipt.reportingPeriod) || !normalize(candidate.reportingPeriod);
  const tinMismatch = Boolean(candidate.customerTin && receipt.beneficiaryTin && normalize(candidate.customerTin) !== normalize(receipt.beneficiaryTin));
  const amountMismatch = receipt.whtAmountKobo !== null && Math.abs(receipt.whtAmountKobo - candidate.expectedWhtKobo) > 10000;
  const periodMismatch = Boolean(candidate.reportingPeriod && receipt.reportingPeriod && normalize(candidate.reportingPeriod) !== normalize(receipt.reportingPeriod));

  if (tinMismatch) return { stage: "in-dispute", exceptionCode: "TIN_MISMATCH", confidence: 82 };
  if (amountMismatch) return { stage: "matched", exceptionCode: "AMOUNT_MISMATCH", confidence: 70 };
  if (periodMismatch) return { stage: "matched", exceptionCode: "PERIOD_MISMATCH", confidence: 74 };
  if (amountMissing || tinMissing || periodMissing) return { stage: "evidence-needed", exceptionCode: "RECEIPT_FIELDS_MISSING", confidence: 58 };
  return { stage: "matched", exceptionCode: "NO_OPEN_EXCEPTION", confidence: 95 };
}
