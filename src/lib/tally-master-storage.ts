/**
 * Persistent Browser Memory Store for Tally Excel Stock Master (`IndexedDB` + `localStorage` fallback).
 * Ensures uploaded Excel Stock Master items (6,200+ or 50,000+ rows) remain saved across reloads
 * and across unlimited BOE + Packing List + Invoice uploads UNTIL the user explicitly clicks Clear.
 */

import type { TallyMasterStockCandidate, TallySampleVoucherTemplate } from "./tally-stock-matcher";

export interface SavedTallyMasterPayload {
  items: TallyMasterStockCandidate[];
  fileNames: string[];
  stockGroups: string[];
  ledgers?: string[];
  voucherTypes?: string[];
  step1Done: boolean;
  savedAtIso: string;
}

const DB_NAME = "easyaccount_tally_master_db";
const DB_VERSION = 1;
const STORE_NAME = "master_catalog";
const RECORD_KEY = "active_tally_excel_master_v1";
const LOCAL_STORAGE_KEY = "erp_tally_stock_master_v2";
const LEGACY_LOCAL_KEY = "erp_tally_stock_master_v1";
const TEMPLATE_LOCAL_KEY = "erp_tally_sample_template_v1";

function sanitizeMasterField(v: string, fallback = ""): string {
  const raw = String(v ?? "");
  if (
    /(?:PK\x03\x04|PK\\x03\\x04|_rels\/\.rels|\[Content_Types\]\.xml|xl\/workbook\.xml)/i.test(raw)
  ) {
    return fallback;
  }
  const ctrl = raw.match(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFD]/g);
  if (ctrl && ctrl.length >= 2) return fallback;
  const cleaned = raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFD\uFFFE\uFFFF]/g, "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (fallback === "Check" && cleaned.length > 80 && /[^A-Za-z0-9\s.,&()\-\/]/.test(cleaned)) {
    return fallback;
  }
  return cleaned || fallback;
}

function sanitizePersistedPayload(payload: SavedTallyMasterPayload): SavedTallyMasterPayload | null {
  const cleanedItems: TallyMasterStockCandidate[] = [];
  for (const it of payload.items || []) {
    const name = sanitizeMasterField(it.name, "");
    if (!name) continue;
    cleanedItems.push({
      ...it,
      name,
      parentGroup: sanitizeMasterField(it.parentGroup, "Check"),
      baseUnit: sanitizeMasterField(it.baseUnit, "PCS").toUpperCase() || "PCS",
      additionalUnit: sanitizeMasterField(it.additionalUnit, "").toUpperCase(),
      hsnCode: String(it.hsnCode || "").replace(/\D/g, "").slice(0, 8),
      gstRate: Number.isFinite(Number(it.gstRate)) ? Number(it.gstRate) : 18,
    });
  }
  if (cleanedItems.length === 0) return null;
  return {
    ...payload,
    items: cleanedItems,
    stockGroups: Array.from(new Set(cleanedItems.map((i) => i.parentGroup).filter(Boolean))).sort(),
    ledgers: Array.isArray(payload.ledgers) ? payload.ledgers.map((l) => sanitizeMasterField(l, "")).filter(Boolean) : [],
    voucherTypes: Array.isArray(payload.voucherTypes)
      ? payload.voucherTypes.map((v) => sanitizeMasterField(v, "")).filter(Boolean)
      : [],
  };
}

function openMasterDb(): Promise<IDBDatabase | null> {
  if (typeof window === "undefined" || !("indexedDB" in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function loadPersistedTallyMaster(): Promise<SavedTallyMasterPayload | null> {
  if (typeof window === "undefined") return null;

  // 1. Try IndexedDB first (supports 50,000+ items easily)
  const db = await openMasterDb();
  if (db) {
    const idbData = await new Promise<SavedTallyMasterPayload | null>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readonly");
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(RECORD_KEY);
        req.onsuccess = () => {
          const val = req.result as SavedTallyMasterPayload | undefined;
          resolve(val && Array.isArray(val.items) && val.items.length > 0 ? val : null);
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    db.close();
    if (idbData) {
      const cleaned = sanitizePersistedPayload(idbData);
      if (cleaned) return cleaned;
    }
  }

  // 2. Fallback to localStorage v2 or legacy v1 compact tuple array
  try {
    const rawV2 = window.localStorage.getItem(LOCAL_STORAGE_KEY);
    if (rawV2) {
      const parsed = JSON.parse(rawV2) as SavedTallyMasterPayload;
      if (parsed && Array.isArray(parsed.items) && parsed.items.length > 0) {
        const cleaned = sanitizePersistedPayload(parsed);
        if (cleaned) return cleaned;
      }
    }
    const rawLegacy = window.localStorage.getItem(LEGACY_LOCAL_KEY);
    if (rawLegacy) {
      const arr = JSON.parse(rawLegacy) as Array<[string, string, string, string, string, number]>;
      if (Array.isArray(arr) && arr.length > 0) {
        const items: TallyMasterStockCandidate[] = arr.map((x, idx) => ({
          id: `local-${idx + 1}`,
          name: sanitizeMasterField(x[0], ""),
          parentGroup: sanitizeMasterField(x[1], "Check"),
          baseUnit: sanitizeMasterField(x[2], "PCS").toUpperCase() || "PCS",
          additionalUnit: sanitizeMasterField(x[3], "").toUpperCase(),
          hsnCode: String(x[4] || "").replace(/\D/g, "").slice(0, 8),
          gstRate: Number(x[5] ?? 18),
        })).filter((it) => Boolean(it.name));
        if (items.length > 0) {
          return {
            items,
            fileNames: ["Saved Browser Master"],
            stockGroups: Array.from(new Set(items.map((i) => i.parentGroup).filter(Boolean))).sort(),
            step1Done: true,
            savedAtIso: new Date().toISOString(),
          };
        }
      }
    }
  } catch {
    // Ignore storage parse failure
  }
  return null;
}

export async function savePersistedTallyMaster(payload: SavedTallyMasterPayload): Promise<void> {
  if (typeof window === "undefined") return;

  const db = await openMasterDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).put(payload, RECORD_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
    db.close();
  }

  // Also cache compact version in localStorage when small enough for instant sync reads
  try {
    const serialized = JSON.stringify(payload);
    if (serialized.length < 3_500_000) {
      window.localStorage.setItem(LOCAL_STORAGE_KEY, serialized);
    }
    const compact = JSON.stringify(
      payload.items.map((it) => [
        it.name,
        it.parentGroup,
        it.baseUnit,
        it.additionalUnit,
        it.hsnCode,
        it.gstRate,
      ])
    );
    if (compact.length < 3_500_000) {
      window.localStorage.setItem(LEGACY_LOCAL_KEY, compact);
    }
  } catch {
    // IndexedDB already persisted full payload cleanly
  }
}

export async function clearPersistedTallyMaster(): Promise<void> {
  if (typeof window === "undefined") return;
  const db = await openMasterDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).delete(RECORD_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
    db.close();
  }
  try {
    window.localStorage.removeItem(LOCAL_STORAGE_KEY);
    window.localStorage.removeItem(LEGACY_LOCAL_KEY);
  } catch {}
}

export function loadPersistedTallySampleTemplate(): TallySampleVoucherTemplate | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(TEMPLATE_LOCAL_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as TallySampleVoucherTemplate;
    return parsed && parsed.purchaseLedgerName ? parsed : null;
  } catch {
    return null;
  }
}

export function savePersistedTallySampleTemplate(tpl: TallySampleVoucherTemplate): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(TEMPLATE_LOCAL_KEY, JSON.stringify(tpl));
  } catch {}
}

export function clearPersistedTallySampleTemplate(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(TEMPLATE_LOCAL_KEY);
  } catch {}
}
