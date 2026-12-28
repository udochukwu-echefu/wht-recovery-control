import { getD1 } from "@/db";
import { ensureSchema } from "@/db/ensure";
import { recordReview } from "@/db/writes";

export const runtime = "edge";
const allowedStages = new Set(["detected", "evidence-needed", "matched", "in-dispute", "recognised", "closed"]);

function isReviewPayload(value: unknown): value is { caseId: string; stage: string; note?: string } {
  if (typeof value !== "object" || value === null) return false;
  const payload = value as Record<string, unknown>;
  return typeof payload.caseId === "string" && typeof payload.stage === "string" && (payload.note === undefined || typeof payload.note === "string");
}

export async function POST(request: Request) {
  try {
    const payload: unknown = await request.json().catch(() => null);
    if (!isReviewPayload(payload) || !allowedStages.has(payload.stage)) return Response.json({ error: "A valid caseId and stage are required." }, { status: 400 });
    await ensureSchema();
    const now = await recordReview(getD1(), payload.caseId, payload.stage, payload.note?.trim().slice(0, 500) ?? "");
    if (!now) return Response.json({ error: "Case not found." }, { status: 404 });
    return Response.json({ caseId: payload.caseId, stage: payload.stage, updatedAt: now });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unexpected review error.";
    console.error(JSON.stringify({ message: "review failed", error: message }));
    return Response.json({ error: "The review decision could not be saved." }, { status: 500 });
  }
}
