import { NextResponse } from "next/server";
import { requireSessionUser } from "@/lib/auth/server";
import { orchestrateComplianceIntelligence } from "@/lib/ml-orchestrator";

/**
 * Extracts invoice fields (GSTIN, PAN, Dates, Amounts, Item/Narration) from uploaded PDF/Text
 * and returns a STRICT SUGGEST-ONLY draft for human review (never auto-posts).
 */
export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "Upload a PDF or text invoice file" }, { status: 400 });
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const lowerName = file.name.toLowerCase();
  const isImage =
    file.type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(lowerName);
  const isExcelOrCsv =
    /\.(xlsx|xls|csv)$/i.test(lowerName) ||
    file.type.includes("spreadsheet") ||
    file.type === "text/csv";

  let extractedText = "";
  let parserMode: "TEXT_PDF_SPREADSHEET" | "VISION_AI_GATEWAY" = "TEXT_PDF_SPREADSHEET";
  let visionNote: string | null = null;

  if (isImage) {
    parserMode = "VISION_AI_GATEWAY";
    // Use Neon AI Gateway when credits are available; otherwise report clear note
    const baseUrl = process.env.NEON_AI_GATEWAY_BASE_URL;
    const token = process.env.NEON_AI_GATEWAY_TOKEN;
    if (baseUrl && token) {
      const b64 = Buffer.from(bytes).toString("base64");
      const mime = file.type || "image/jpeg";
      const aiRes = await fetch(`${baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "gpt-5-mini",
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: "Extract invoice GSTIN, PAN, date, total amount, and item summary as plain text.",
                },
                { type: "image_url", image_url: { url: `data:${mime};base64,${b64}` } },
              ],
            },
          ],
        }),
      }).catch(() => null);

      if (aiRes?.ok) {
        const aiJson = (await aiRes.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        extractedText = aiJson.choices?.[0]?.message?.content ?? "";
      } else {
        visionNote =
          "Image OCR via Neon AI Gateway needs AI Gateway credits enabled on billing; CSV/text PDFs parse locally with zero credits.";
      }
    }
  } else {
    const raw = new TextDecoder("latin1").decode(bytes);
    const textMatches = raw.match(/[A-Za-z0-9.,:/\-₹\s()]{4,}/g) ?? [];
    extractedText = textMatches.join(" ").replace(/\s+/g, " ").slice(0, 6000);
  }

  const gstinMatch = extractedText.match(
    /\b[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}\b/
  );
  const panMatch = extractedText.match(/\b[A-Z]{5}[0-9]{4}[A-Z]{1}\b/);
  const amountMatches = Array.from(
    extractedText.matchAll(/(?:total|amount|taxable|rs\.?|inr|₹)\s*[:\-]?\s*([0-9,]+(?:\.[0-9]{1,2})?)/gi)
  ).map((m) => Number(m[1].replace(/,/g, "")));
  const bestAmount = amountMatches.filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => b - a)[0] ?? 0;

  const dateMatch = extractedText.match(/\b(20\d{2}[-/]\d{2}[-/]\d{2}|\d{2}[-/]\d{2}[-/]20\d{2})\b/);
  const suggestion = await orchestrateComplianceIntelligence({
    itemOrNarration: `${file.name} ${extractedText.slice(0, 400)}`,
    voucherType: "PURCHASE",
    amount: bestAmount,
    hasPan: Boolean(panMatch || gstinMatch),
    isGstEntity: true,
  });

  return NextResponse.json({
    ok: true,
    suggestOnly: true,
    parserMode,
    detectedFormat: isImage ? "IMAGE" : isExcelOrCsv ? "EXCEL_CSV" : "PDF_TEXT",
    visionNote,
    fileName: file.name,
    extracted: {
      partyGstin: gstinMatch?.[0] ?? "",
      partyPan: panMatch?.[0] ?? (gstinMatch?.[0] ? gstinMatch[0].slice(2, 12) : ""),
      suggestedAmount: bestAmount,
      detectedDate: dateMatch?.[0] ?? new Date().toISOString().slice(0, 10),
      narrationPreview: `Parsed from ${file.name}`,
    },
    mlOrchestration: suggestion,
  });
}
