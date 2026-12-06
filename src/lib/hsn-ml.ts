import "server-only";

export interface HsnCatalogEntry {
  hsn: string;
  description: string;
  gstRate: number;
  type: "GOODS" | "SERVICES";
  keywords: string[];
}

/**
 * Curated Indian GST HSN / SAC corpus for instant TF-IDF + n-gram ML classification
 * when an operator types an item or service description.
 */
const HSN_CORPUS: HsnCatalogEntry[] = [
  {
    hsn: "8471",
    description: "Laptops, Desktop Computers, Servers, Automatic Data Processing Machines",
    gstRate: 18,
    type: "GOODS",
    keywords: ["laptop", "computer", "desktop", "pc", "server", "macbook", "notebook", "workstation", "cpu"],
  },
  {
    hsn: "8517",
    description: "Smartphones, Mobile Phones, Routers, Modems, Telecom Equipment",
    gstRate: 18,
    type: "GOODS",
    keywords: ["mobile", "phone", "smartphone", "iphone", "router", "modem", "switch", "telecom", "sim"],
  },
  {
    hsn: "8541",
    description: "Solar Panels, Photovoltaic Cells, LED Diodes & Semiconductors",
    gstRate: 12,
    type: "GOODS",
    keywords: ["solar", "panel", "photovoltaic", "pv", "led", "diode", "semiconductor", "inverter"],
  },
  {
    hsn: "7304",
    description: "Seamless Steel Tubes, Pipes and Hollow Profiles of Iron or Steel",
    gstRate: 18,
    type: "GOODS",
    keywords: ["steel", "pipe", "pipes", "tube", "iron", "rod", "tmt", "bar", "metal", "hardware"],
  },
  {
    hsn: "2523",
    description: "Portland Cement, Aluminous Cement, Slag Cement",
    gstRate: 28,
    type: "GOODS",
    keywords: ["cement", "portland", "concrete", "building", "construction", "ultratech", "acc"],
  },
  {
    hsn: "5205",
    description: "Cotton Yarn, Woven Cotton Fabrics & Textile Garments",
    gstRate: 5,
    type: "GOODS",
    keywords: ["cotton", "yarn", "fabric", "cloth", "textile", "garment", "shirt", "apparel"],
  },
  {
    hsn: "3004",
    description: "Medicaments, Pharmaceuticals, Tablets, Capsules & Medical Supplies",
    gstRate: 12,
    type: "GOODS",
    keywords: ["medicine", "pharma", "tablet", "capsule", "syrup", "drug", "medical", "healthcare"],
  },
  {
    hsn: "4820",
    description: "Registers, Account Books, Notebooks, Office Stationery & Paper",
    gstRate: 12,
    type: "GOODS",
    keywords: ["paper", "notebook", "stationery", "register", "diary", "folder", "printing", "file"],
  },
  {
    hsn: "8703",
    description: "Motor Cars & Passenger Vehicles (CKD / SKD / Complete Units)",
    gstRate: 28,
    type: "GOODS",
    keywords: ["car", "vehicle", "motor", "auto", "skd", "ckd", "truck", "bike", "scooter", "spare"],
  },
  {
    hsn: "9403",
    description: "Office Furniture, Desks, Chairs, Cupboards & Wooden Fixtures",
    gstRate: 18,
    type: "GOODS",
    keywords: ["furniture", "chair", "table", "desk", "sofa", "cupboard", "cabinet", "wood"],
  },
  {
    hsn: "1006",
    description: "Rice, Basmati, Food Grains, Wheat & Agricultural Produce",
    gstRate: 5,
    type: "GOODS",
    keywords: ["rice", "wheat", "grain", "flour", "atta", "dal", "pulse", "food", "grocery"],
  },
  {
    hsn: "998314",
    description: "IT Design, Software Development, Cloud SaaS & Technical Consulting (SAC)",
    gstRate: 18,
    type: "SERVICES",
    keywords: ["software", "consulting", "it", "saas", "cloud", "development", "coding", "erp", "sap", "tech"],
  },
  {
    hsn: "998221",
    description: "Accounting, Auditing, Bookkeeping & Tax Advisory Services (SAC)",
    gstRate: 18,
    type: "SERVICES",
    keywords: ["accounting", "audit", "ca", "tax", "gst", "bookkeeping", "compliance", "advisory", "legal"],
  },
  {
    hsn: "996511",
    description: "Road Freight Transport & Goods Transport Agency (GTA) Services (SAC)",
    gstRate: 5,
    type: "SERVICES",
    keywords: ["freight", "transport", "logistics", "trucking", "courier", "shipping", "delivery", "gta"],
  },
  {
    hsn: "997212",
    description: "Commercial Property Rent, Office Lease & Warehousing Services (SAC)",
    gstRate: 18,
    type: "SERVICES",
    keywords: ["rent", "lease", "office", "warehouse", "godown", "commercial", "property"],
  },
];

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

function charTrigrams(text: string): Set<string> {
  const clean = ` ${text.toLowerCase().replace(/[^a-z0-9]/g, " ")} `;
  const set = new Set<string>();
  for (let i = 0; i <= clean.length - 3; i++) {
    set.add(clean.slice(i, i + 3));
  }
  return set;
}

export interface HsnPrediction {
  hsn: string;
  description: string;
  gstRate: number;
  type: "GOODS" | "SERVICES";
  confidence: number;
  source: "ML_CLASSIFIER" | "GSTINAPI_HSN";
}

export function predictHsnLocally(query: string, topK = 5): HsnPrediction[] {
  const qTokens = tokenize(query);
  const qTrigrams = charTrigrams(query);
  if (qTokens.length === 0 && qTrigrams.size === 0) return [];

  const scored = HSN_CORPUS.map((entry) => {
    const docText = `${entry.description} ${entry.keywords.join(" ")}`;
    const dTokens = new Set(tokenize(docText));
    const dTrigrams = charTrigrams(docText);

    // Exact/prefix token match score
    let tokenScore = 0;
    for (const qt of qTokens) {
      if (entry.keywords.includes(qt)) tokenScore += 3.0;
      else if (dTokens.has(qt)) tokenScore += 2.0;
      else if (entry.keywords.some((kw) => kw.includes(qt) || qt.includes(kw))) {
        tokenScore += 1.4;
      }
    }

    // Character trigram Jaccard similarity (handles typos & Hinglish spelling)
    let inter = 0;
    for (const tri of qTrigrams) {
      if (dTrigrams.has(tri)) inter++;
    }
    const union = qTrigrams.size + dTrigrams.size - inter;
    const trigramSim = union > 0 ? inter / union : 0;

    const raw = tokenScore * 0.25 + trigramSim * 1.6;
    const confidence = Math.min(0.99, Number((1 - Math.exp(-raw * 1.4)).toFixed(2)));
    return { entry, confidence };
  })
    .filter((s) => s.confidence > 0.08)
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, topK);

  return scored.map((s) => ({
    hsn: s.entry.hsn,
    description: s.entry.description,
    gstRate: s.entry.gstRate,
    type: s.entry.type,
    confidence: s.confidence,
    source: "ML_CLASSIFIER",
  }));
}
