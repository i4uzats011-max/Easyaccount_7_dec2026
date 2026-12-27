const STATE_BY_CODE: Record<string, string> = {
  "01": "Jammu and Kashmir",
  "02": "Himachal Pradesh",
  "03": "Punjab",
  "04": "Chandigarh",
  "05": "Uttarakhand",
  "06": "Haryana",
  "07": "Delhi",
  "08": "Rajasthan",
  "09": "Uttar Pradesh",
  "10": "Bihar",
  "11": "Sikkim",
  "12": "Arunachal Pradesh",
  "13": "Nagaland",
  "14": "Manipur",
  "15": "Mizoram",
  "16": "Tripura",
  "17": "Meghalaya",
  "18": "Assam",
  "19": "West Bengal",
  "20": "Jharkhand",
  "21": "Odisha",
  "22": "Chhattisgarh",
  "23": "Madhya Pradesh",
  "24": "Gujarat",
  "26": "Dadra and Nagar Haveli and Daman and Diu",
  "27": "Maharashtra",
  "29": "Karnataka",
  "30": "Goa",
  "31": "Lakshadweep",
  "32": "Kerala",
  "33": "Tamil Nadu",
  "34": "Puducherry",
  "35": "Andaman and Nicobar Islands",
  "36": "Telangana",
  "37": "Andhra Pradesh",
  "38": "Ladakh",
  "97": "Other Territory",
  "99": "Centre Jurisdiction",
};

export interface ParsedGstPortalDetails {
  gstin: string;
  tradeName: string;
  legalName: string;
  status: string;
  taxpayerType: string;
  constitution: string;
  address: string;
  pincode: string;
  stateCode: string;
  stateName: string;
  pan: string;
  foundFields: number;
}

const KNOWN_HEADERS = [
  "GSTIN / UIN Status",
  "GSTIN/UIN Status",
  "GSTIN / UIN",
  "Legal Name of Business",
  "Trade Name",
  "Effective Date of registration",
  "Constitution of Business",
  "Taxpayer Type",
  "Administrative Office",
  "Other Office",
  "Principal Place of Business",
  "Additional Place of Business",
  "Whether Aadhaar Authenticated",
  "Whether e-KYC Verified",
  "Nature Of Core Business Activity",
  "Nature of Business",
  "Dealing in Goods and Services",
  "State Jurisdiction",
  "Center Jurisdiction",
  "Centre Jurisdiction",
  "Date of Cancellation",
];

function cleanPortalVal(raw: string): string {
  return raw
    .replace(/^[:\-\s\t]+/, "")
    .replace(/\s+/g, " ")
    .replace(/^NA$/i, "")
    .trim();
}

function extractAfterLabel(text: string, labels: string[]): string {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const label of labels) {
      const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      // Same-line label + tab/colon/spaces + value
      const sameLine = line.match(new RegExp(`^${escaped}(?:\\s*[:\\-\\t]+|\\s{2,})(.+)$`, "i"));
      if (sameLine?.[1]) {
        return cleanPortalVal(sameLine[1]);
      }
      // Label on one line, value on next line
      if (new RegExp(`^${escaped}\\s*:?$`, "i").test(line) && lines[i + 1]) {
        const nextLine = lines[i + 1];
        const isNextHeader = KNOWN_HEADERS.some((h) =>
          new RegExp(`^${h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(nextLine)
        );
        if (!isNextHeader) {
          return cleanPortalVal(nextLine);
        }
      }
    }
  }
  return "";
}

function extractPrincipalAddress(text: string): string {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const inlineMatch = line.match(/^Principal Place of Business(?:\s*[:\-\t]+|\s{2,})(.+)$/i);
    if (inlineMatch?.[1]) {
      const collected = [cleanPortalVal(inlineMatch[1])];
      for (let j = i + 1; j < Math.min(i + 5, lines.length); j++) {
        const nxt = lines[j];
        if (KNOWN_HEADERS.some((h) => nxt.toLowerCase().startsWith(h.toLowerCase()))) break;
        collected.push(cleanPortalVal(nxt));
      }
      return collected.filter(Boolean).join(", ");
    }
    if (/^Principal Place of Business\s*:?$/i.test(line)) {
      const collected: string[] = [];
      for (let j = i + 1; j < Math.min(i + 6, lines.length); j++) {
        const nxt = lines[j];
        if (KNOWN_HEADERS.some((h) => nxt.toLowerCase().startsWith(h.toLowerCase()))) break;
        collected.push(cleanPortalVal(nxt));
      }
      return collected.filter(Boolean).join(", ");
    }
  }
  return "";
}

/**
 * Pure client-side parser for text copied directly by the user from the
 * official GST portal (services.gst.gov.in/services/searchtp) after solving CAPTCHA.
 */
export function parseGstPortalCopiedText(
  rawText: string,
  fallbackGstin = ""
): ParsedGstPortalDetails {
  const normalizedFallback = fallbackGstin.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const gstinMatch = rawText.match(/\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/i);
  const gstin = (gstinMatch?.[1] || normalizedFallback).toUpperCase().slice(0, 15);
  const stateCode = /^\d{2}/.test(gstin) ? gstin.slice(0, 2) : "";
  const stateName = STATE_BY_CODE[stateCode] || "";
  const pan = gstin.length >= 12 ? gstin.slice(2, 12) : "";

  const legalName = extractAfterLabel(rawText, [
    "Legal Name of Business",
    "Legal Name",
  ]);
  const rawTradeName = extractAfterLabel(rawText, [
    "Trade Name of Business",
    "Trade Name",
  ]);
  const tradeName = rawTradeName || legalName;
  const status = extractAfterLabel(rawText, [
    "GSTIN / UIN Status",
    "GSTIN/UIN Status",
    "Registration Status",
    "Status",
  ]);
  const taxpayerType = extractAfterLabel(rawText, [
    "Taxpayer Type",
    "Type of Taxpayer",
  ]);
  const constitution = extractAfterLabel(rawText, [
    "Constitution of Business",
    "Constitution",
  ]);
  const address = extractPrincipalAddress(rawText);
  const pinMatch =
    address.match(/\b([1-9]\d{5})\b/) ||
    rawText.match(/\b([1-9]\d{5})\b/);
  const pincode = pinMatch?.[1] || "";

  let foundFields = 0;
  if (gstin.length === 15) foundFields++;
  if (tradeName) foundFields++;
  if (legalName) foundFields++;
  if (address) foundFields++;
  if (pincode) foundFields++;
  if (status) foundFields++;

  return {
    gstin,
    tradeName,
    legalName,
    status: status || "Active",
    taxpayerType: taxpayerType || "Regular",
    constitution,
    address,
    pincode,
    stateCode,
    stateName,
    pan,
    foundFields,
  };
}
