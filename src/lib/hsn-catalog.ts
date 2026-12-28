export interface HsnCatalogEntry {
  hsn: string;
  description: string;
  gstRate: number;
  type: "GOODS" | "SERVICES";
  keywords: string[];
}

export interface HsnPrediction {
  hsn: string;
  description: string;
  gstRate: number;
  type: "GOODS" | "SERVICES";
  confidence: number;
  source: "ML_CLASSIFIER" | "GSTINAPI_HSN";
}

export function extractCleanHsCode(raw?: string | number | null): string {
  const digits = String(raw ?? "").replace(/\D/g, "");
  if (digits.length >= 4 && digits.length <= 8) return digits;
  if (digits.length > 8) return digits.slice(0, 8);
  return digits;
}

/**
 * Curated Indian GST HSN / SAC corpus for instant TF-IDF + n-gram ML classification
 * when an operator types an item, product, or selects a Sales/Purchase Head ledger.
 */
export const HSN_CORPUS: HsnCatalogEntry[] = [
  {
    hsn: "8471",
    description: "Laptops, Desktop Computers, Servers, Automatic Data Processing Machines",
    gstRate: 18,
    type: "GOODS",
    keywords: ["laptop", "computer", "desktop", "pc", "server", "macbook", "notebook", "workstation", "cpu", "it"],
  },
  {
    hsn: "8517",
    description: "Smartphones, Mobile Phones, Routers, Modems, Telecom Equipment",
    gstRate: 18,
    type: "GOODS",
    keywords: ["mobile", "phone", "smartphone", "iphone", "router", "modem", "switch", "telecom", "sim", "earphone"],
  },
  {
    hsn: "8544",
    description: "Insulated Cables, Wires, USB Data Cables & Optical Fibre Cords",
    gstRate: 18,
    type: "GOODS",
    keywords: ["cable", "wire", "usb", "cord", "charger", "adapter", "wiring"],
  },
  {
    hsn: "9405",
    description: "LED Lamps, Decorative Lights, Lighting Fittings & Chandeliers",
    gstRate: 18,
    type: "GOODS",
    keywords: ["light", "lights", "lighting", "lamp", "lamps", "led", "decoration", "bulb", "strip", "fixture"],
  },
  {
    hsn: "8541",
    description: "Solar Panels, Photovoltaic Cells, Diodes & Semiconductors (GST 2.0: 5%)",
    gstRate: 5,
    type: "GOODS",
    keywords: ["solar", "panel", "photovoltaic", "pv", "diode", "semiconductor", "inverter"],
  },
  {
    hsn: "8708",
    description: "Motor Vehicle Parts, Auto Spare Parts & Car Accessories (GST 2.0: 18%)",
    gstRate: 18,
    type: "GOODS",
    keywords: ["auto", "parts", "spare", "spares", "car", "bumper", "filter", "clutch", "brake", "accessory"],
  },
  {
    hsn: "8703",
    description: "Motor Cars & Passenger Vehicles (Small/<=350cc 18%; Large/Luxury 40% GST 2.0)",
    gstRate: 18,
    type: "GOODS",
    keywords: ["vehicle", "motor", "skd", "ckd", "truck", "bike", "scooter"],
  },
  {
    hsn: "8479",
    description: "Industrial Machinery, Mechanical Appliances & Equipment",
    gstRate: 18,
    type: "GOODS",
    keywords: ["industrial", "equipment", "machine", "machinery", "plant", "gearbox", "cnc", "motor", "tools"],
  },
  {
    hsn: "7304",
    description: "Seamless Steel Tubes, Pipes and Hollow Profiles of Iron or Steel",
    gstRate: 18,
    type: "GOODS",
    keywords: ["steel", "pipe", "pipes", "tube", "iron", "rod", "tmt", "bar", "metal", "sheet", "hardware"],
  },
  {
    hsn: "3923",
    description: "Plastic Packing Articles, Polybags, Cartons, Cases & Crates",
    gstRate: 18,
    type: "GOODS",
    keywords: ["plastic", "packaging", "packing", "box", "crate", "bottle", "container", "pvc"],
  },
  {
    hsn: "9503",
    description: "Non-Electronic Toys, Scale Models, Puzzles & Dolls (GST 2.0: 5%; electric 18%)",
    gstRate: 5,
    type: "GOODS",
    keywords: ["toy", "toys", "game", "games", "doll", "puzzle", "kids"],
  },
  {
    hsn: "2523",
    description: "Portland Cement, Aluminous Cement, Slag Cement (GST 2.0: 18%)",
    gstRate: 18,
    type: "GOODS",
    keywords: ["cement", "portland", "concrete", "building", "construction", "ultratech", "acc"],
  },
  {
    hsn: "5205",
    description: "Cotton Yarn, Woven Cotton Fabrics & Textile Garments",
    gstRate: 5,
    type: "GOODS",
    keywords: ["cotton", "yarn", "fabric", "cloth", "textile", "garment", "shirt", "apparel", "saree"],
  },
  {
    hsn: "3004",
    description: "Medicaments & Pharmaceuticals (GST 2.0: 5%; life-saving Nil)",
    gstRate: 5,
    type: "GOODS",
    keywords: ["medicine", "pharma", "tablet", "capsule", "syrup", "drug", "medical", "healthcare"],
  },
  {
    hsn: "4819",
    description: "Corrugated Boxes, Cartons, Paper Cases & Packaging Containers (GST 2.0: 5%)",
    gstRate: 5,
    type: "GOODS",
    keywords: ["corrugated", "carton", "cartons", "shipping box", "cardboard", "master carton", "packing box"],
  },
  {
    hsn: "4820",
    description: "Exercise Books, Student Notebooks & Learning Stationery (GST 2.0: Nil)",
    gstRate: 0,
    type: "GOODS",
    keywords: ["paper", "notebook", "stationery", "register", "diary", "folder", "printing", "file"],
  },
  {
    hsn: "9609",
    description: "Wooden Pencils, Lead Pencils, Crayons & Chalks (GST 2.0: Nil)",
    gstRate: 0,
    type: "GOODS",
    keywords: ["pencil", "pencils", "crayon", "chalk", "lead", "eraser", "drawing"],
  },
  {
    hsn: "8504",
    description: "Transformers, Inverters, UPS, Power Adapters & Static Converters",
    gstRate: 18,
    type: "GOODS",
    keywords: ["transformer", "ups", "stabilizer", "converter", "power supply", "smps"],
  },
  {
    hsn: "8443",
    description: "Printers, Scanners, Photocopying Machines, Ink & Toner Cartridges",
    gstRate: 18,
    type: "GOODS",
    keywords: ["printer", "scanner", "toner", "cartridge", "copier", "inkjet", "laserjet"],
  },
  {
    hsn: "8528",
    description: "Monitors, Projectors, LED TVs & Display Units",
    gstRate: 18,
    type: "GOODS",
    keywords: ["monitor", "display", "screen", "tv", "television", "projector"],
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
    keywords: ["software", "consulting", "saas", "cloud", "development", "coding", "erp", "sap", "tech", "support"],
  },
  {
    hsn: "998313",
    description: "IT Consulting, Infrastructure Architecture & Technical Support (SAC)",
    gstRate: 18,
    type: "SERVICES",
    keywords: ["it consulting", "architecture", "devops", "cloud migration", "technical advisory", "amc"],
  },
  {
    hsn: "998211",
    description: "Legal Services, Advocates, Law Firms & Representation (SAC — Check RCM u/N 13/2017)",
    gstRate: 18,
    type: "SERVICES",
    keywords: ["legal", "advocate", "lawyer", "law firm", "litigation", "arbitration", "notary"],
  },
  {
    hsn: "998221",
    description: "Accounting, Bookkeeping & Tax Advisory Services (SAC)",
    gstRate: 18,
    type: "SERVICES",
    keywords: ["accounting", "ca", "tax", "gst", "bookkeeping", "compliance", "advisory", "retainer"],
  },
  {
    hsn: "998222",
    description: "Statutory Audit, Internal Audit & Financial Review Services (SAC)",
    gstRate: 18,
    type: "SERVICES",
    keywords: ["audit", "statutory audit", "internal audit", "tax audit", "assurance"],
  },
  {
    hsn: "998599",
    description: "Manpower Supply, Security Guard, Housekeeping & Support Services (SAC)",
    gstRate: 18,
    type: "SERVICES",
    keywords: ["manpower", "security", "guard", "housekeeping", "staffing", "facility", "contractor"],
  },
  {
    hsn: "996311",
    description: "Hotel Accommodation, Lodging & Guest House Services (SAC — GST 2.0: 5% w/o ITC <=₹7,500/day; 18% >₹7,500)",
    gstRate: 5,
    type: "SERVICES",
    keywords: ["hotel", "lodging", "stay", "accommodation", "room tariff", "guest house"],
  },
  {
    hsn: "996331",
    description: "Restaurant, Catering & Food Serving Services (SAC — 5% without ITC)",
    gstRate: 5,
    type: "SERVICES",
    keywords: ["restaurant", "catering", "food", "meal", "dining", "cafe", "tea", "snacks"],
  },
  {
    hsn: "996812",
    description: "Courier, Parcel & Express Delivery Services (SAC)",
    gstRate: 18,
    type: "SERVICES",
    keywords: ["courier", "dhl", "bluedart", "delhivery", "fedex", "parcel", "express"],
  },
  {
    hsn: "997113",
    description: "Banking Charges, Loan Processing & Financial Service Fees (SAC)",
    gstRate: 18,
    type: "SERVICES",
    keywords: ["bank charges", "processing fee", "sms charges", "commission", "folio", "swift fee"],
  },
  {
    hsn: "996511",
    description: "Road Freight Transport & Goods Transport Agency (GTA) Services (SAC — GST 2.0: 5% w/o ITC or 18% w/ ITC)",
    gstRate: 5,
    type: "SERVICES",
    keywords: ["freight", "transport", "logistics", "trucking", "courier", "shipping", "delivery", "gta"],
  },
  {
    hsn: "2202",
    description: "Aerated, Carbonated, Sweetened & Caffeinated Beverages / Energy Drinks (GST 2.0: 40%)",
    gstRate: 40,
    type: "GOODS",
    keywords: ["aerated", "carbonated", "soda", "cola", "energy drink", "caffeinated", "soft drink", "beverage"],
  },
  {
    hsn: "7113",
    description: "Gold, Silver & Precious Metal Jewellery Articles (GST 2.0 Special Rate: 3%)",
    gstRate: 3,
    type: "GOODS",
    keywords: ["gold", "jewellery", "jewelry", "silver", "bullion", "ornament", "bangle", "ring", "necklace"],
  },
  {
    hsn: "997212",
    description: "Commercial Property Rent, Office Lease & Warehousing Services (SAC)",
    gstRate: 18,
    type: "SERVICES",
    keywords: ["rent", "lease", "office", "warehouse", "godown", "commercial", "property"],
  },
  {
    hsn: "6403",
    description: "Footwear — Leather / Sports / Casual (GST 2.0: 5% <=₹2,500/pair; 18% >₹2,500)",
    gstRate: 5,
    type: "GOODS",
    keywords: ["footwear", "shoe", "shoes", "sandal", "slipper", "boot", "sneaker", "chappal"],
  },
  {
    hsn: "6205",
    description: "Readymade Garments & Apparel (GST 2.0: 5% <=₹2,500/pc; 18% >₹2,500)",
    gstRate: 5,
    type: "GOODS",
    keywords: ["garment", "apparel", "trouser", "jeans", "kurta", "jacket", "uniform", "readymade", "tshirt"],
  },
  {
    hsn: "8701",
    description: "Tractors & Agricultural Machinery (GST 2.0: 5%)",
    gstRate: 5,
    type: "GOODS",
    keywords: ["tractor", "agri", "agricultural", "harvester", "cultivator", "thresher", "farm"],
  },
  {
    hsn: "4011",
    description: "New Pneumatic Tyres & Tubes (GST 2.0: Tractor tyres 5%; motor tyres 18%)",
    gstRate: 18,
    type: "GOODS",
    keywords: ["tyre", "tyres", "tire", "tires", "rubber", "tube", "radial"],
  },
  {
    hsn: "8415",
    description: "Air Conditioning Machines / Split AC / HVAC (GST 2.0: 18%, cut from 28%)",
    gstRate: 18,
    type: "GOODS",
    keywords: ["ac", "air conditioner", "split ac", "hvac", "chiller", "cooling"],
  },
  {
    hsn: "8418",
    description: "Refrigerators, Freezers & Cold Storage Units (GST 2.0: 18%)",
    gstRate: 18,
    type: "GOODS",
    keywords: ["fridge", "refrigerator", "freezer", "cooler", "cold storage"],
  },
  {
    hsn: "8450",
    description: "Washing Machines & Laundry Appliances (GST 2.0: 18%)",
    gstRate: 18,
    type: "GOODS",
    keywords: ["washing machine", "washer", "laundry", "dryer"],
  },
  {
    hsn: "8507",
    description: "Electric Accumulators, Lithium-Ion Batteries & Battery Packs (GST 2.0: 18%)",
    gstRate: 18,
    type: "GOODS",
    keywords: ["battery", "batteries", "lithium", "li-ion", "ev battery", "accumulator", "cell"],
  },
  {
    hsn: "7318",
    description: "Screws, Bolts, Nuts, Washers & Industrial Fasteners of Iron/Steel",
    gstRate: 18,
    type: "GOODS",
    keywords: ["screw", "bolt", "nut", "washer", "fastener", "rivet", "stud"],
  },
  {
    hsn: "8481",
    description: "Industrial Valves, Taps, Cocks & Pressure Regulators",
    gstRate: 18,
    type: "GOODS",
    keywords: ["valve", "valves", "tap", "faucet", "regulator", "hydraulic valve"],
  },
  {
    hsn: "8482",
    description: "Ball Bearings, Roller Bearings & Tapered Bearings",
    gstRate: 18,
    type: "GOODS",
    keywords: ["bearing", "bearings", "ball bearing", "roller bearing", "bushing"],
  },
  {
    hsn: "9987",
    description: "Maintenance, Repair & Installation Services (SAC — Standard 18%)",
    gstRate: 18,
    type: "SERVICES",
    keywords: ["repair", "maintenance", "installation", "commissioning", "servicing", "amc service", "overhaul"],
  },
  {
    hsn: "9988",
    description: "Manufacturing Services / Job Work on Physical Inputs (SAC — 5% textile/leather/pharma; 18% general)",
    gstRate: 18,
    type: "SERVICES",
    keywords: ["job work", "jobwork", "contract manufacturing", "fabrication", "dyeing", "stitching", "machining"],
  },
  {
    hsn: "998361",
    description: "Advertising, Digital Marketing, Google/Meta Ads & Agency Services (SAC)",
    gstRate: 18,
    type: "SERVICES",
    keywords: ["advertising", "marketing", "digital ads", "meta ads", "google ads", "seo", "campaign", "media"],
  },
  {
    hsn: "998422",
    description: "Internet, Broadband, Leased Line & Telecom Data Services (SAC)",
    gstRate: 18,
    type: "SERVICES",
    keywords: ["internet", "broadband", "leased line", "wifi", "airtel", "jio", "telecom", "fiber"],
  },
  {
    hsn: "997159",
    description: "Banking Charges, NEFT/RTGS/SWIFT Fees & Payment Gateway Charges (SAC)",
    gstRate: 18,
    type: "SERVICES",
    keywords: ["bank charge", "gateway fee", "razorpay", "cashfree", "folio charge", "card fee", "neft fee"],
  },
  {
    hsn: "9954",
    description: "Construction, Civil Works & Works Contract Services (SAC — 18%)",
    gstRate: 18,
    type: "SERVICES",
    keywords: ["construction", "civil work", "works contract", "interior", "renovation", "epc"],
  },
  // Statutory Indian GST 2.0 tariff entries verified across real ICEGATE BOE items (generic, zero client PII)
  {
    hsn: "9614",
    description: "Smoking Pipes, Hookah, Water Pipes & Parts Thereof (GST 2.0: 40%)",
    gstRate: 40,
    type: "GOODS",
    keywords: ["hookah", "shisha", "smoking pipe", "water pipe", "chillam", "hookah base", "hookah pot"],
  },
  {
    hsn: "7117",
    description: "Imitation / Artificial Jewellery & Ornaments (GST 2.0 Special Rate: 3%)",
    gstRate: 3,
    type: "GOODS",
    keywords: ["imitation jewellery", "artificial jewellery", "fashion jewelry", "necklace", "earring", "bracelet", "bangle"],
  },
  {
    hsn: "8712",
    description: "Bicycles, Kids Cycles & Non-Motorized Cycles (GST 2.0: 5%)",
    gstRate: 5,
    type: "GOODS",
    keywords: ["bicycle", "cycle", "kids cycle", "mountain bike", "tricycle"],
  },
  {
    hsn: "9607",
    description: "Slide Fasteners, Zippers & Parts Thereof (GST 2.0: 5%)",
    gstRate: 5,
    type: "GOODS",
    keywords: ["zipper", "zip", "slide fastener", "zipper slider", "chain zip"],
  },
  {
    hsn: "5807",
    description: "Woven Labels, Badges & Similar Textile Articles (GST 2.0: 5%)",
    gstRate: 5,
    type: "GOODS",
    keywords: ["woven label", "garment label", "fabric badge", "textile patch", "tag label"],
  },
  {
    hsn: "9003",
    description: "Spectacle Frames, Goggle Frames & Parts Thereof (GST 2.0: 5%)",
    gstRate: 5,
    type: "GOODS",
    keywords: ["spectacle frame", "eyeglass frame", "optical frame", "goggle frame", "glasses frame"],
  },
  {
    hsn: "6601",
    description: "Umbrellas, Sun Umbrellas & Garden Parasols (GST 2.0: 5%)",
    gstRate: 5,
    type: "GOODS",
    keywords: ["umbrella", "parasol", "sun umbrella", "folding umbrella", "rain umbrella"],
  },
  {
    hsn: "5703",
    description: "Carpets, Rugs & Tufted Textile Floor Coverings (GST 2.0: 5%)",
    gstRate: 5,
    type: "GOODS",
    keywords: ["carpet", "rug", "floor mat", "tufted carpet", "runner mat"],
  },
  {
    hsn: "9615",
    description: "Combs, Hair Slides, Hair Pins & Hair Accessories (GST 2.0: 5%)",
    gstRate: 5,
    type: "GOODS",
    keywords: ["comb", "hair slide", "hair clip", "hair pin", "hairband", "hair accessory"],
  },
  {
    hsn: "4819",
    description: "Corrugated Carton Boxes, Paperboard Cases & Packing Boxes (GST 2.0: 5%)",
    gstRate: 5,
    type: "GOODS",
    keywords: ["carton box", "corrugated box", "paper box", "packing carton", "gift box"],
  },
  {
    hsn: "9019",
    description: "Mechano-Therapy & Massage Apparatus (GST 2.0: 5%)",
    gstRate: 5,
    type: "GOODS",
    keywords: ["massager", "massage apparatus", "body massager", "foot massager", "therapy device"],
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

export function predictHsnLocally(query: string, topK = 5): HsnPrediction[] {
  const trimmed = query.trim();
  if (!trimmed) return [];

  // If query itself embeds a 4-8 digit HSN/SAC code, match it immediately
  const embedded = trimmed.match(/\b(\d{4,8})\b/)?.[1];
  if (embedded) {
    const exact = HSN_CORPUS.find((e) => embedded.startsWith(e.hsn) || e.hsn.startsWith(embedded));
    if (exact) {
      return [
        {
          hsn: embedded,
          description: exact.description,
          gstRate: exact.gstRate,
          type: exact.type,
          confidence: 0.99,
          source: "ML_CLASSIFIER",
        },
      ];
    }
  }

  const qTokens = tokenize(trimmed).filter(
    (t) => !["sales", "sale", "purchase", "account", "ledger", "domestic", "local", "interstate", "gst", "export", "import"].includes(t)
  );
  const effectiveTokens = qTokens.length > 0 ? qTokens : tokenize(trimmed);
  const qTrigrams = charTrigrams(effectiveTokens.join(" ") || trimmed);
  if (effectiveTokens.length === 0 && qTrigrams.size === 0) return [];

  const scored = HSN_CORPUS.map((entry) => {
    const docText = `${entry.description} ${entry.keywords.join(" ")}`;
    const dTokens = new Set(tokenize(docText));
    const dTrigrams = charTrigrams(docText);

    let tokenScore = 0;
    for (const qt of effectiveTokens) {
      if (entry.keywords.includes(qt)) tokenScore += 3.0;
      else if (dTokens.has(qt)) tokenScore += 2.0;
      else if (entry.keywords.some((kw) => kw.includes(qt) || qt.includes(kw))) {
        tokenScore += 1.4;
      }
    }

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

/**
 * Picks clean numeric HS code (digits only) from item description, sales head name, or explicit HSN.
 * For E-Way Bill (`forGoodsEway = true`), prefers GOODS HSN over SAC 99xxxx when inferring from text.
 */
export function resolveMlHsCode(input: {
  explicitHsn?: string | number | null;
  itemDescription?: string | null;
  salesHeadName?: string | null;
  forGoodsEway?: boolean;
}): { hsn: string; gstRate: number; confidence: number; fromSource: "EXPLICIT" | "ITEM_ML" | "SALES_HEAD_ML" | "DEFAULT" } {
  const cleanExplicit = extractCleanHsCode(input.explicitHsn);
  const itemPreds = input.itemDescription ? predictHsnLocally(input.itemDescription, 5) : [];
  const headPreds = input.salesHeadName ? predictHsnLocally(input.salesHeadName, 5) : [];

  const pickPred = (list: HsnPrediction[]) => {
    if (list.length === 0) return null;
    if (input.forGoodsEway) {
      const goods = list.find((p) => p.type === "GOODS" && !p.hsn.startsWith("99"));
      if (goods) return goods;
    }
    return list[0];
  };

  const topItem = pickPred(itemPreds);
  const topHead = pickPred(headPreds);

  // If explicit HSN is present and meaningful (not empty, and not generic placeholder while stronger ML match exists)
  const isGenericDefault = !cleanExplicit || cleanExplicit === "8471" || cleanExplicit === "998314";

  if (cleanExplicit && !isGenericDefault) {
    if (input.forGoodsEway && cleanExplicit.startsWith("99")) {
      // E-Way Bill requires Goods HSN (not SAC 99xxxx); override with Goods ML prediction if available
      if (topItem && !topItem.hsn.startsWith("99")) {
        return { hsn: extractCleanHsCode(topItem.hsn), gstRate: topItem.gstRate, confidence: topItem.confidence, fromSource: "ITEM_ML" };
      }
      if (topHead && !topHead.hsn.startsWith("99")) {
        return { hsn: extractCleanHsCode(topHead.hsn), gstRate: topHead.gstRate, confidence: topHead.confidence, fromSource: "SALES_HEAD_ML" };
      }
      return { hsn: "", gstRate: 0, confidence: 0, fromSource: "DEFAULT" };
    }
    return { hsn: cleanExplicit, gstRate: lookupHsnByCode(cleanExplicit)?.gstRate ?? topItem?.gstRate ?? topHead?.gstRate ?? 18, confidence: 1, fromSource: "EXPLICIT" };
  }

  if (topItem && topItem.confidence >= 0.35) {
    return { hsn: extractCleanHsCode(topItem.hsn), gstRate: topItem.gstRate, confidence: topItem.confidence, fromSource: "ITEM_ML" };
  }
  if (topHead && topHead.confidence >= 0.35) {
    return { hsn: extractCleanHsCode(topHead.hsn), gstRate: topHead.gstRate, confidence: topHead.confidence, fromSource: "SALES_HEAD_ML" };
  }
  if (cleanExplicit) {
    return { hsn: cleanExplicit, gstRate: lookupHsnByCode(cleanExplicit)?.gstRate ?? 18, confidence: 0.7, fromSource: "EXPLICIT" };
  }
  return { hsn: "", gstRate: 0, confidence: 0, fromSource: "DEFAULT" };
}

const HSN_CHAPTER_DESCRIPTIONS: Record<string, { description: string; gstRate: number; type: "GOODS" | "SERVICES" }> = {
  "22": { description: "Beverages, Spirits & Aerated/Caffeinated Drinks (GST 2.0: 40% demerit)", gstRate: 40, type: "GOODS" },
  "30": { description: "Pharmaceutical Products & Medicaments (GST 2.0: 5%/Nil)", gstRate: 5, type: "GOODS" },
  "39": { description: "Plastics & Articles Thereof (Household, Vases, Containers)", gstRate: 18, type: "GOODS" },
  "44": { description: "Wood & Articles of Wood; Wood Charcoal", gstRate: 18, type: "GOODS" },
  "48": { description: "Paper & Paperboard; Articles of Paper Pulp (Notebooks Nil; Boxes 5%/18%)", gstRate: 5, type: "GOODS" },
  "52": { description: "Cotton, Cotton Yarn & Woven Fabrics", gstRate: 5, type: "GOODS" },
  "68": { description: "Articles of Stone, Plaster, Cement, Mica & Decorative Stone", gstRate: 18, type: "GOODS" },
  "71": { description: "Natural/Cultured Pearls, Precious Stones, Gold & Silver Jewellery (GST 2.0: 3%)", gstRate: 3, type: "GOODS" },
  "72": { description: "Iron & Steel Primary Forms, Coils & Rods", gstRate: 18, type: "GOODS" },
  "73": { description: "Articles of Iron or Steel (Pipes, Fasteners, Fabrication)", gstRate: 18, type: "GOODS" },
  "83": { description: "Miscellaneous Articles of Base Metal (Locks, Door Fittings, Hardware)", gstRate: 18, type: "GOODS" },
  "84": { description: "Machinery, Mechanical Appliances, Computers & Parts", gstRate: 18, type: "GOODS" },
  "85": { description: "Electrical Machinery, Lighting Equipment, Audio/Video & Parts", gstRate: 18, type: "GOODS" },
  "87": { description: "Motor Vehicles & Auto Parts (GST 2.0: 18%; Large/Luxury 40%)", gstRate: 18, type: "GOODS" },
  "90": { description: "Optical, Measuring, Medical & Surgical Instruments", gstRate: 18, type: "GOODS" },
  "94": { description: "Furniture, Door Parts, Prefab Buildings & Lamps/Lighting", gstRate: 18, type: "GOODS" },
  "96": { description: "Miscellaneous Manufactured Articles (Pencils Nil; Misc 18%)", gstRate: 18, type: "GOODS" },
  "99": { description: "Services (Consulting, IT, Freight, Agency & Job Work)", gstRate: 18, type: "SERVICES" },
};

export function isHsnServiceCode(rawCode?: string | null): boolean {
  const digits = extractCleanHsCode(rawCode);
  return digits.startsWith("99");
}

/**
 * Automatically infers "Goods" vs "Services" from HSN/SAC code first (Chapter 99 = SAC Services,
 * Chapter 01-98 e.g. 9609 Pencil = Goods), falling back to Company Profile orientation.
 */
export function inferSupplyTypeFromHsnAndCompany(
  hsnCode?: string | null,
  companyProfile?: { businessNature?: "GOODS" | "SERVICES" | "MIXED"; mixedGoodsPct?: number; mixedServicePct?: number } | null
): "Goods" | "Services" {
  const digits = extractCleanHsCode(hsnCode);
  if (digits.length >= 2) {
    if (digits.startsWith("99")) return "Services";
    const corpusHit = HSN_CORPUS.find(
      (e) => digits.startsWith(extractCleanHsCode(e.hsn)) || extractCleanHsCode(e.hsn) === digits
    );
    if (corpusHit) return corpusHit.type === "SERVICES" ? "Services" : "Goods";
    const ch = Number(digits.slice(0, 2));
    if (ch >= 1 && ch <= 98) return "Goods";
  }
  if (companyProfile?.businessNature === "SERVICES") return "Services";
  if (companyProfile?.businessNature === "MIXED") {
    return Number(companyProfile.mixedServicePct ?? 50) > Number(companyProfile.mixedGoodsPct ?? 50)
      ? "Services"
      : "Goods";
  }
  return "Goods";
}

/**
 * Instant client/server lookup of HSN / SAC Description + default GST Rate from entered code (0 API calls).
 */
export function lookupHsnByCode(rawCode: string): HsnPrediction | null {
  const digits = extractCleanHsCode(rawCode);
  if (digits.length < 2) return null;

  const exactOrPrefix =
    HSN_CORPUS.find((e) => extractCleanHsCode(e.hsn) === digits) ??
    HSN_CORPUS.find((e) => digits.startsWith(extractCleanHsCode(e.hsn)) && extractCleanHsCode(e.hsn).length >= 4) ??
    HSN_CORPUS.find((e) => extractCleanHsCode(e.hsn).startsWith(digits) && digits.length >= 4);

  if (exactOrPrefix) {
    return {
      hsn: digits,
      description: exactOrPrefix.description,
      gstRate: exactOrPrefix.gstRate,
      type: exactOrPrefix.type,
      confidence: 0.95,
      source: "ML_CLASSIFIER",
    };
  }

  const chapter = digits.slice(0, 2);
  const chMeta = HSN_CHAPTER_DESCRIPTIONS[chapter];
  if (chMeta) {
    return {
      hsn: digits,
      description: `HSN Ch.${chapter}: ${chMeta.description}`,
      gstRate: chMeta.gstRate,
      type: chMeta.type,
      confidence: 0.72,
      source: "ML_CLASSIFIER",
    };
  }

  return null;
}
