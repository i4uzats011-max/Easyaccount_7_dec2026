# Project Engineering & Business Rules Log (`myaccount` ERP)

> **Purpose:** Permanent version-controlled log of all user directives, architectural principles, domain rules, and constraints so every future enhancement or agent session preserves 100% alignment before modifying code.
> **Security Policy:** Never store real client XML exports, proprietary ledgers, GSTINs, or credentials inside git-tracked files or push them to GitHub. Keep real data exports exclusively in git-ignored folders (`/xml/`) and local PostgreSQL.

---

## 1. Core Architectural & Compatibility Directives
1. **Improve, Never Break (Backward Compatibility & Conflict Check First):**
   - Always enhance the existing Next.js + Drizzle + Neon PostgreSQL ERP architecture additively.
   - Maintain full backward compatibility with existing tenants, branch entities, ledgers, API request contracts, GST/TDS/Payroll/Manufacturing workflows, and database rows.
   - **Rule-Conflict Gate:** Before applying any future change that conflicts with a rule documented in this file, explicitly stop and ask the user whether to relax/override the rule or take an alternative path.
2. **Company Onboarding — Ask GST Registration Status First:**
   - Never assume every business has a GSTIN or force GST fields during company/branch creation.
   - Always ask first: **"Do you have a GST Registration? (Yes / No)"**.
   - Show the **GSTIN input + GSTN Auto-Prefill** (Legal Name, Trade Name, State, Pincode, Address, PAN) **only** when the user selects **Yes (GST Registered)**; keep Non-GST company creation clean and minimal without GST fields.
2. **Real Accounting Data Security (`/xml/` Never Pushed):**
   - Real Tally XML exports stay strictly local under `/xml/` (explicitly listed in `.gitignore`).
   - Do **not** commit or push real account data, party names, invoices, or secret tokens to GitHub.
   - Keep this instruction log and reusable framework code clean and generic so they can be safely tracked in GitHub.
3. **Model & Framework First, Live DB Import After Review:**
   - First design, build, and demonstrate the upgraded database schema, APIs, business rules, and UI cockpit cleanly.
   - Wait for explicit user confirmation (and target owner email/account confirmation) before running live bulk XML import into PostgreSQL.
4. **Original Superior UX — Inspire, Do Not Copy:**
   - Reference ERP/Tally workflows and GST screenshots (GSTR-1, GSTR-1A, GSTR-2A, GSTR-2B Part A & B, GST Exchange menu, Download Returns range config) are for **structural & domain inspiration only**.
   - Build a cleaner, faster, web-native ERP UX (return matrices, instant drilldowns, 1-click uncertain-entry triage, batch range sync) rather than cloning legacy UI literally.
5. **End-to-End ERP Completeness:**
   - Support complete accounting & inventory hierarchy: multi-level Account Groups, Unit Masters (with UQC & decimal precision), Godowns / BOE Stock Locations, Stock Groups & Categories, all 15 Voucher Types & Sub-Types (`Sales`, `Purchase`, `Receipt`, `Payment`, `Contra`, `Journal`, `Credit Note`, `Debit Note`, `Stock Journal`, `Physical Stock`, `Bank`, `Expense`, `Inter-Branch`, `Payroll`, `Manufacturing`), Bill-by-Bill allocations (`New Ref`, `Agst Ref`, `Advance`, `On Account`), Banking/BRS allocations, Multi-Currency Forex (`$ @ Rate = INR`), Customs Import Bill of Entry (`BOE No`, `Port Code`, `Assessable Value`), and clean exclusion of `CANCELLED` / `OPTIONAL` vouchers from financial totals and GST returns.
6. **Scalability (20,000+ Vouchers & Thousands of SKUs):**
   - Never rely on hardcoded 100-row client truncation for registers or stock lookups.
   - Use server-side SQL aggregation (`computeFinancialStatements`) and server-side paginated search endpoints (`GET /api/accounting/vouchers`, `GET /api/accounting/inventory`).

---

## 2. Strict Business Logic Rules (Mandatory Enforcement)
1. **Inventory Item Unit Lock After First Transaction:**
   - Before any accounting voucher line or inventory movement references a stock item (`is_unit_locked === false` and 0 linked entries), the item's unit can be freely edited/corrected.
   - Once **any** entry exists (`Opening Stock`, `inventory_movements`, or `voucher_inventory_lines`), the item's unit is **strictly locked** (e.g., an item created in `KG` accepts entries ONLY in `KG` / configured alternate units, and rejects mismatched units such as `PCS`, nor can the item's unit be swapped directly).
2. **Global Unit Master Alteration Cascade:**
   - Editing or renaming a Unit Master in `unit_masters` (e.g., renaming `KG` -> `KGS`, or updating UQC / formal name / decimals) **automatically cascades atomically** across all linked `inventory_items` (`unit` & `extra_units`), `inventory_movements` (`unit_code`, `alt_unit_code`, `unit_quantities`), and `voucher_inventory_lines` (`unit_code`, `alt_unit_code`).
3. **Strict Double-Entry & FY Duplicate Bill Guard:**
   - Every accounting voucher must balance (`Debit === Credit`) in base currency (INR), while preserving forex amount & exchange rate metadata.
   - Prevent duplicate supplier invoice numbers per party within the same Financial Year (ignoring `CANCELLED` vouchers).
4. **Clean GST Reconciliation & Uncertain Triage:**
   - Separate `POSTED` B2B, B2CL, Exports, CDNR (Credit/Debit Notes 9B), Amendments, IMPG (Customs BOE), RCM, ISD, and Part-B Ineligible ITC Reversals.
   - Surface uncertain / missing-field vouchers (`gst_recon_status = 'UNCERTAIN'` or missing GSTIN / POS / BOE) in a 1-click triage queue rather than silently corrupting returns.

---

## 3. Communication & Documentation Directives
1. **Communication & Language Preference:** Communicate explanations and walkthroughs clearly in **Hindi** (with standard technical/accounting terms where clearest) when requested by the user.
2. **Party Creation — Never Require GSTIN:**
   - Do **not** assume every client/vendor has a GST number (`Unregistered`, `Consumer`, `Composition`, `Overseas` parties are equally valid!).
   - Always ask Party Tax / Registration Type FIRST; show the **GSTIN + Auto-Prefill** box only if **GST Registered** is selected.
3. **Modular Opt-In Features at Company Creation:**
   - During new Company / Branch creation, present an explicit **Feature Selection Checklist** (`GST`, `Inventory & Godowns`, `TDS / TCS`, `Payroll & HR`, `Import/Export & Forex`, `Manufacturing`, `Ind AS / IAS / ICAI AS`) so the user confirms what they want right away (expandable per-feature setup details) while retaining the ability to enable/disable modules anytime later in F11 Features.
4. **Bank & Loan Ledgers with Automated Interest:**
   - Support dedicated **Bank Ledgers** (Bank Name, A/c No, IFSC, Opening Balance, BRS) and **Loan Ledgers** (`LOAN_LENDER` / `LOAN_BORROWER` with Principal, Annual Interest Rate %, Simple/Compound/Reducing method, Auto-Interest Journal posting, and optional TDS 194A deduction).
5. **Ind AS, IAS/IFRS, Cost, Financial Accounting & ICAI SA Audit Standards Knowledge:**
   - Embed Indian Accounting Standards (`Ind AS` / `IAS` / `IFRS` + `ICAI AS`), Cost Accounting knowledge (Standard/Variance Costing, Cost Centers, BOM, Marginal CVP, AS-2 Landed Cost), Financial Accounting knowledge (Schedule III, Ratios), and **ICAI Standards on Auditing (`SA 200–705` & `CARO 2020`)** directly into the ERP model.
   - Activate advanced modules on explicit opt-in toggle while enforcing basic statutory double-entry & audit trail rules at all times.
6. **Mandatory MCA Rule 11(g) Edit Log for Companies & LLPs + GSTR-9 / 9C:**
   - Enforce `editLog = true` (immutable locked audit trail) automatically for `PRIVATE_LIMITED`, `PUBLIC_LIMITED`, `OPC`, and `LLP` entities.
   - Provide **GSTR-9 Annual Return** and **GSTR-9C Audited Reconciliation Statement** architecture mapped to turnover thresholds (`>₹2 Cr` / `>₹5 Cr`).
7. **Complete Suite of Statutory & Operational Registers:**
   - Provide dedicated **Day Book**, **Purchase Register**, **Sales Register**, **Journal Register**, **Payment Register**, **Receipt Register**, **Contra Register**, **Credit Note Register**, **Debit Note Register**, **Stock Journal Register**, **Manufacturing Journal Register**, **Physical Stock Register**, **Purchase Order Register**, **Sales Order Register**, and **Stock Register** — backed by server-side Monthly Pivot Matrices, Sub-Type Filters (`Import BOE`, `GST/TDS Journal`, `B2B/B2C`, `Cancelled/Optional`), SA 240 Audit Scrutiny Flags, CSV Exports, and Ledger/Inventory Drilldowns.
   - **Purchase Order** and **Sales Order** workflows are **optional** (`orderProcessing` toggle) and post as non-accounting `OPTIONAL` commitments so ledgers and stock balances remain untouched until converted into actual Purchase/Sales vouchers.
   - **Physical Stock Verification (`PHYSICAL_STOCK`):** Dedicated entry workflow comparing Book Qty vs Physical Counted Qty per godown/batch (enforcing locked item unit, computing `phys_diff_qty` shortage/excess, and logging audit variance under SA 501).
8. **Persistent Right-Side Entry Panel, Predictive Ledger Mapping & Real-Time Automation:**
   - Keep the right-side options, compliance, and master lookup panel **persistently visible (`sticky`)** during all voucher entry modes (`Sales`, `Purchase`, `Journal`, `Stock Transfer`) so mode switches, BOE/Forex/E-Way/Round-Off toggles, and live totals stay right in front of the user.
   - Provide **Predictive Ledger Mapping** (`src/lib/predictive-ledger.ts`) trained on historical vouchers/narrations + Indian accounting domain rules, plus **Real-Time Automation** (auto Intra/Inter-state GST split, E-Way Bill ₹50k detection, TDS 194C/194J/194I/194Q/194A triggers, Sec 40A(3)/269ST/SA 240 alerts, and item UOM lock indicators).
   - Ensure future enterprise options observed even as **101 always-empty tags in XML** (Order processing, Cost centers, Payroll attendance, BOM components, MSME Sec 43B(h), Dual Units, Batch/Godown/Forex/BOE) remain cleanly supported via nullable DB columns/tables and opt-in toggles.
9. **Multi-Destination Document Attachments (`VPS_SERVER` | `GOOGLE_DRIVE` | `ONEDRIVE` | `DROPBOX`):**
   - Allow users on Sales, Purchase, Journal, and existing bills to pick where attachments are saved (`VPS Server` encrypted disk vault served via `/api/byos/file/[id]`, or linked `Google Drive` / `OneDrive` / `Dropbox` / Share URL), storing metadata (`file_name`, `mime_type`, `file_size`, `provider`, `web_view_link`) in PostgreSQL `voucher_attachments`.
10. **VPS-Primary PostgreSQL + 12:00 AM IST Neon Remote Backup + Isolated Subdomain & Single-Godown Merge:**
    - Host this upgraded ERP on VPS port `3001` behind an isolated subdomain Nginx server block (`erp.easyaccountindia.tech`), keeping existing `easyaccountindia.tech` (port `3000`) 100% untouched, with `vercel.json` proxy template ready.
    - Run low-latency local VPS PostgreSQL (`myaccount_erp`) as Primary DB on the VPS, with automated **12:00 AM IST (`30 18 * * *` UTC)** encrypted/compressed dumps and sync to Neon PostgreSQL (`BACKUP_DATABASE_URL`).
    - Provide 1-click **Merge All Godowns -> `Main Location`** (`POST /api/accounting/godowns`), **Bulk XML Upload (`POST /api/accounting/xml-import`)**, and **Direct TallyPrime XML Export (`GET /api/accounting/xml-export`)**.
11. **Maintain Instruction Log:** Keep `USER_INSTRUCTIONS_LOG.md` updated in the repository and tracked in GitHub whenever new foundational directives are added.
12. **Shared Local VPS Ollama (Gemma 4 + Failover) & Income Tax / GST / 180-Day Sec 16(2) Exception Report:**
    - Reuse the already-running VPS Ollama instance (`http://127.0.0.1:11434`, `gemma4:e4b`, `gemma4:31b`, `llama3.1:8b`, `qwen2.5:3b`) plus derived dedicated CA profile `myaccount-ca-gemma` without installing a second Ollama service or touching the separate `eta-usi` project or logger.
    - Enforce zero-failure multi-tier AI failover (Ollama primary -> alternative local models -> optional cloud gateway -> deterministic offline CA rule engine).
    - Provide a statutory Exception Report covering **Income Tax Act** (Sec 40A(3), 269ST, 43B(h), 194C/194J/194I/194H/194Q TDS), **GST Law** (Rule 36(4) GSTIN, BOE, E-Way Bill, 2B/IMS mismatches, Sec 32), and **CGST Sec 16(2) 2nd Proviso + Rule 37 180-Day Supplier Payment Tracking** (`>180 days` ITC reversal + 151–180 days approaching warnings).
13. **AI Regulation Compliance Auditor Model & Enterprise Statutory Cockpit:**
    - Provide an independent **Regulation Auditor AI Model** (`myaccount-reg-auditor` + `src/lib/regulation-auditor.ts` + `/api/developer/regulation-audit`) that checks 10 live PostgreSQL, statutory & directive rules (`REG-01`..`REG-10`) and generates an AI compliance verdict.
    - Provide integrated **Form 3CD Tax Audit Pack** (including Clause 44 GST breakup), **Maker-Checker Approval Queue** with append-only `erp_audit_trail`, **Auto-BRS Rules Matching**, and **180-Day & GSTR-2B Vendor Alert Dispatcher** (`/api/accounting/compliance-pack`).
14. **Optional Parent-Holding -> Subsidiary -> Branch Corporate Architecture & 13-Domain Preventive Knowledge Model:**
    - Companies start completely independent (`STANDALONE`); parent/holding linking is strictly optional and configurable anytime post-creation via `POST /api/accounting/entities` (`action: "link_hierarchy"` or `"link_tenants"`).
    - Subsidiaries support their own separate PAN (`pan_number`), independent GST registrations, independent Chart of Accounts, dedicated management (`tenant_members.entity_id`), and their own Branches, with automatic paired Inter-Company Current Account ledgers (`1901xx`).
    - Embed a 13-Domain Preventive Knowledge Model (`src/lib/domain-knowledge-model.ts` & `domain_knowledge_model` in `ml_model_registry`) spanning Customs, GST, Income Tax, Forex, Banking/BRS, Ind AS/AS, Companies Act, Partnership Tax (`Sec 40(b)`/`194T`), ESI/EPF, Gratuity Act, Bonus Act, Factories Act (`2x` Overtime/`Sec 79`), and Commercial Vehicle Load (`MT`), Dimensions (`ft`/`m`), `CBM` Volume & Insurance checks.

15. **4-ERP Architecture (SAP + Busy + Tally + Zoho), Dual-Model Closed Loop, Purchase Stock Items & Multi-Unit / Compound Unit Engine:**
    - Unify enterprise patterns across **SAP S/4HANA** (`Order Price Unit / rate_unit_code`, FI/MM separation), **Busy (`BG`)** (itemized Purchase grids with Alternate Units & Bill Sundries), **TallyPrime XML** (Pass-1 Masters -> Pass-2 Vouchers, dual Qty & Rate expressions, zero blank phantom lines, Simple & Compound Units), and **Zoho Books** (strict **4-Stage Flow: `1. Dashboard -> 2. Master Creation -> 3. Transaction -> 4. Reporting`**).
    - **Purchase Bills Fidelity & Edit-in-Studio:** Purchase vouchers always preserve and hydrate real Stock Items (`voucher_inventory_lines`), HSN/GST %, Alternate Qty (`alt_qty`/`alt_unit_code`), and explicit Pricing Unit (`rate_unit_code`) across Create, Register Drilldown, List Summaries (`inventory_summary`), and `PATCH` updates.
    - **Multi-Unit, Global Equivalence & Dynamic Moving Average Engine (`src/lib/unit-conversion.ts`):**
      - Support **up to 3 Alternate Units per Stock Item** with user-optional ratios and custom Tally-style **Compound Units** (e.g., `1 BOX = 12 PCS`).
      - Automatically treat standard physical/trade family equivalences as interchangeable (`1 DOZ = 12 PCS`, `1 GROSS = 144 PCS`, `1 KGS = 1000 GMS`, `1 MT = 1000 KGS`, `1 LTR = 1000 ML`, `1 MTR = 100 CM`) so Unit Lock permits standard conversions without false errors.
      - Auto-proportion `alt_qty` from historical weighted moving average (`e.g., 500 PCS = 1 KG -> 200 PCS = 0.4000 KGS`) unless overridden manually on an invoice.
    - **Autonomous Dual-Model Closed Loop & KVM-8 VPS Worker:** Pair `multi_erp_knowledge_executor` (Model 1) with `erp_knowledge_verifier` (Model 2) across local VPS Ollama (`qwen2.5:3b` + `gemma4:e4b` + `llama3.1:8b`) via `deploy/vps-erp-dual-loop-worker.mjs` to continuously audit, self-heal, retrain all 17 ML models, and offload verification without consuming external API credits.

16. **Cursor-Focused Inline Item & Party Pickers + Knowledge-Driven Error-Resilient Redesign:**
    - Render cursor-anchored inline Stock Item & Party autocomplete dropdowns directly under active voucher entry inputs (with non-clipping table overflow, keyboard `↑/↓ + Enter + Esc`, live stock balance, HSN/GST %, and Alt-Unit previews) so pickers never jump or misalign vertically during Purchase/Sales entry.
    - Keep ALL 14 Domain Knowledge bases (`Customs`, `GST`, `Income Tax`, `Forex`, `Banking`, `Ind AS/AS/SA`, `Companies Act`, `Partnership Tax`, `ESI/EPF`, `Gratuity`, `Bonus Act`, `Factories Act`, `Vehicle Logistics`, `Statistics`) and all 4 ERP Pillars (`SAP`, `Busy`, `Tally`, `Zoho`) continuously synchronized across XML parsing, validation/error handling, DB schema, APIs, UI, and Verifier checks.

17. **Statistics Knowledge, Real Community/Social-Media ERP Pain-Points, >=50-Cycle Pre-Build Design Gate & Manual Entry Simulation:**
    - **Statistics & Quantitative Audit Analytics (`STATISTICS`):** Compute weighted moving averages, Mean, Median, Standard Deviation, IQR, Coefficient of Variation, Z-score Outlier detection, and Benford's First-Digit screening under SA 520 / SA 240.
    - **Social-Media / Community Pain-Points Mitigated:** Explicitly track and resolve real practitioner grievances reported across TallyPrime (Port 9000 XML bloat, rigid unit/godown workflows, GSTR-2B format drift), Busy (rigid initial-creation alt units, branch sync conflicts, portal timeout drops), Zoho Books (cryptic IRP typos, POS/COA setup bugs, thin MRP), and SAP Business One (click-fatigue popups, rigid valuation locks, localization-vs-GSP IRN halts).
    - **Mandatory >=50-Cycle Multi-Perspective Design & Database Gate (`prebuild`):** Execute at least 50 distinct design, implementation, parameter permutation, edge-case, UX-focus, security, and user-mistake verification cycles via `deploy/verify-design-gate.mjs` BEFORE allowing any production build (`npm run build` fails cleanly if `failCount > 0`), backed by live HTTP Manual Entry Simulation (`deploy/vps-e2e-manual-entry-simulation.mjs`) across Master Creation -> Purchase/Sales/JV/Order/Physical Stock -> Edit -> Verification -> Cleanup.
18. **2026-12-25 — Import Purchase Multi-Currency (`₹` Impact), Export Sales (`GSTR-1 6A` / `3B 3.1(b)`), & Real `USI-265..268` Sheet/BOE Importer:**
    - **Import Purchase Multi-Currency & Rupee Breakdown:** Dedicated `Import Purchase (Forex / BOE)` voucher series (`pur_import`), always-visible multi-currency bar (`USD / EUR / GBP / CNY / AED`), dual Forex + `₹` equivalent shown inline per row (`$10.00 = ₹912.50/pcs`, `$1,000 = ₹91,250`), full `alteringVoucher` + `PATCH` hydration of `currency_code`, `exchange_rate`, `bill_of_entry_no`, `port_code`, `assessable_value`, and safe scaling without double-multiplying legacy INR-stored XML lines.
    - **Export Sales (`EXPWP` / `EXPWOP`) Compliance in `GSTR-1` & `GSTR-3B`:** Export invoices (`country_of_residence !== "India"` / `gst_return_section = EXPWP | EXPWOP`) route strictly to `GSTR-1 Table 6A` (`exp`) and `GSTR-3B Table 3.1(b)` (`osup_zero`), while `IMPG` BOE Import Purchases route 100% IGST to `4(A)(1)` instead of accidental CGST/SGST splits.
    - **Easy BOE & Invoice Sheet Importer (`xlsx-reader.ts`, `boe-sheet-importer.ts`, `/api/accounting/sheet-import`):** Directly parses `.xlsx`/`.xlsm` workbooks (`Book1.xlsx`, `v1.xlsm`/`v2.xlsm`, `USI-266..268` packing/clearance sheets), NIC `EWAY_BILL.json`, and 1-click downloadable Standard CSV Templates (`IMPORT_PURCHASE_BOE_TEMPLATE.csv`, `EXPORT_SALES_6A_TEMPLATE.csv`).

19. **2026-12-25 — 5-Step Excel Stock Master Persistence (`Master.xlsx` + `Tally.xlsx`) → BOE / PL / Invoice → Tally XML | E-Way JSON | Both (`Alt Unit: KGS`):**
    - **Step 1 Persistent Excel Master (`tally-master-storage.ts`, `/api/public/tally-master-parse`):** Users upload 1 or more Tally Excel sheets (`Master.xlsx` Stock Groups + `Tally.xlsx` `SVNaturalLanguage` HSN/GST/Units, or CSV/XML), merged cleanly and persisted in browser `IndexedDB` (+ `localStorage` fallback) **until explicitly cleared** — never wiped across page reloads or subsequent shipments.
    - **Steps 2–5 Repeatable Shipment Flow (`UtilitiesPanel.tsx`, `/utilities/tally-xml`):** Users repeatedly upload BOE + Packing List + Commercial Invoice per container while Step 1's Excel Master stays locked in memory, toggle `+ Create New <STOCKITEM>` for any item if requested (with **Alternative Unit defaulting to `KGS`** when `Base Unit != KGS` and `<DENOMINATOR>1</DENOMINATOR>` / `<CONVERSION>1</CONVERSION>`), optionally create Supplier `<LEDGER>`, and download **Tally XML**, **E-Way JSON**, or **Both**.

20. **2026-12-25 — Main Holding Group (`ABC`) -> Independent Subsidiary Infrastructure & PAN-Based Cross-Subsidiary Party Consolidation:**
    - **Structure & Infrastructure First Before Live Bulk Import:** Always design, dry-run verify all `/xml/` files, and review the full Holding-Subsidiary-Trading/Machinery-ML infrastructure plan BEFORE executing live multi-company PostgreSQL bulk imports.
    - **10-Character PAN Party Consolidation & Deal Decision Engine (`pan-party-consolidation.ts`, `/api/accounting/pan-ledger`, `PanPartyConsolidationPanel.tsx`):** Every subsidiary retains its own legal profile, GSTIN, PAN, COA, items, and books, while the Holding Group automatically consolidates identical counterparties across subsidiaries using the 10-character PAN embedded in GSTINs (`extractPanFromGstin` / `resolvePanFromInputs`) to compute unified Receivables/Payables, per-subsidiary exposure, Credit Limit / 180-Day Sec 16(2) risk flags, and chronological cross-subsidiary PAN ledger statements.

21. **2026-12-26 — Mandatory 120-Check Permutation Gate on Every Change:**
    - Whenever any feature, route, master, report, or XML flow changes, re-run full cross-pillar permutation checks (`audit-32-reports.mjs` + `verify-permutations.mjs` + `verify:design`) so XML, UI Screenshots, Statutory Knowledge, and Workflows stay 100% synchronized. Keep optional modules (`costingTracking`, `budgetControl`, `orderProcessing`, etc.) strictly toggle-gated.

22. **2026-12-26 — User Rule Book #1: Dual-Name Architecture (Clean Item `name` vs Verbatim `tally_original_name`):**
    - Strip ALL special characters (`_`, `@`, `-`, `#`, `/`, `.`, `&`, etc.) from FinLedger Stock Item `name` so the UI and AI semantic matcher operate on clean alphanumeric names.
    - ALWAYS preserve the exact untouched original Tally name (with special characters intact) in `tally_original_name` on `inventory_items`, `chart_of_accounts`, and `party_profiles`.
    - During **every** Tally XML export (full or voucher-only), emit `tally_original_name || name` verbatim so TallyPrime re-imports with zero `"Item does not exist"` errors.

23. **2026-12-26 — User Rule Book #2: BOE E-Way JSON vs Tally XML Name Separation:**
    - In the Import Purchase Utility (`Packing List + Bill of Entry + Commercial Invoice`):
      - **E-Way Bill JSON** MUST use the **BOE item name** (`rawBoeDescriptions` / `productDesc`) verbatim.
      - **Tally XML** MUST match incoming items ignoring special characters against that company's live PostgreSQL `inventory_items` to minimize new item creation, emit `tally_original_name` verbatim when matched, and generate Pass-1 `<STOCKITEM ACTION="Create">` / `<LEDGER ACTION="Create">` blocks ONLY for genuinely new items/parties.

24. **2026-12-26 — Batch Multi-Bill Invoice Import (1 to 50+ Bills at Once):**
    - Allow users to upload 1 bill OR up to 50+ invoices/documents in one batch so each bill is parsed independently, semantically mapped to the company's existing item master (minimizing duplicate items), previewed bill-by-bill, and imported cleanly.

25. **2026-12-26 — Copy-to-VPS Detached 2-Phase Background XML Import (`Phase 1: Masters → Phase 2: Transactions`):**
    - Stream uploaded XML files onto VPS storage first (never buffering 500 MB+ in RAM), create an `xml_import_jobs` record, return `202 Accepted` immediately, and execute **Phase 1: Create all Masters → Phase 2: Import all Transactions** in a single-worker serial FIFO background queue so users can switch tabs or close their browser without aborting the import.

26. **2026-12-26 — Mandatory Automatic End-to-End Verification Gate (Never Wait to Be Asked):**
    - Whenever **any** code, schema, XML, tax, report, or UI change is implemented, AUTOMATICALLY verify end-to-end without waiting to be asked:
      - Full cross-pillar permutations (`audit-32-reports.mjs` + `verify-permutations.mjs` + `verify:design`).
      - End-to-end drill-downs on every report (**Report Total → Monthly Total → Entry List → `Read-Only` / `Alter Mode` → Line-Item / HSN / Assessable / IGST / CGST / SGST / Narration**).
      - **GST** (`GSTR-1`, `GSTR-3B`, `IMS`, `2A/2B`, `01-Apr-2017` base date), **Income Tax / TDS / Sec 43B(h)**, and **Customs Import BOE** (`100% IGST` never CGST/SGST; Transactional `<AMOUNT>` vs Overridden `<ISGSTASSESSABLEVALUEOVERRIDDEN>Yes</ISGSTASSESSABLEVALUEOVERRIDDEN>` + `<GSTOVRDNASSESSABLEVALUE>` preserved across import, DB, UI, and ALL XML exporters).
      - Dual-name integrity (`name` clean vs `tally_original_name` verbatim), Party Address + GST profile persistence, and `API` + `Web/Portal` GST revalidation.
    - **Voucher-Only XML Master Synthesis & Multi-Subsidiary Import Safety (`tally-xml-importer.ts`, `abc-group-structure.ts`):** Scope `replaceExisting`, `unitMasters`, and `party_profiles` updates strictly by `(tenant_id, entity_id)`, extract `<CMPGSTIN>` -> PAN/State automatically, and synthesize missing Ledgers/Units/Stock Items from `<VOUCHER>` blocks when an XML export contains vouchers without master tags.

21. **2026-12-26 — Permanent Cross-Sync Permutation Gate, Toggle-Only Optional Modules & Multi-GSTIN / Statutory Hub:**
    - **Mandatory Permutation & Combination Verification:** Every new feature or change MUST be cross-checked across all permutations linking **XML Data ↔ UI/Screenshots ↔ Statutory Knowledge ↔ Workflows ↔ Reports ↔ Database Tables** before calling work complete.
    - **Strict Feature-Flag / Toggle Gating:** Optional modules (`Budget Management & Control`, `Cost Categories / Cost Center Classes`, `Payroll`, `Manufacturing`, etc.) must ONLY run/show when explicitly turned ON for the company (`costingTracking` flag, etc.); when OFF, they must remain hidden/inactive.
    - **Multi-GSTIN per Company & Direct XML Role Import:** Support unlimited state-wise GSTINs (`entity_gst_registrations`) + `cin_number` per company, and allow users to upload XML directly as `PARENT_HOLDING`, `SUBSIDIARY`, `MAIN_BRANCH`, `BRANCH`, or `STANDALONE`.

27. **2026-12-28 — Same-GSTIN Unified Ledger Rule Across All Companies + Fuzzy Search by Ledger Name & GSTIN:**
    - Whenever multiple ledgers across companies/subsidiaries share the **exact same valid 15-character GSTIN**, treat and display them as **one unified ledger** across the group (combined Opening, Period Dr/Cr, Closing Dr/Cr, company list, and variant aliases) in **All Ledgers** (`groupByGstin=true` by default, with a 1-click toggle to inspect individual company ledgers and click-through per-company statement breakdown).
    - **Collision Safety Guard (Non-Destructive):** Always protect shared **Bank GSTINs**, **Own-Company GSTINs**, generic ledgers, and unrelated multi-party collisions via `classifySameGstinCluster()` (`src/lib/same-gstin-matcher.ts`) so unrelated parties mistakenly stamped with a bank/own GSTIN are **never** falsely merged or mutated in the database.
    - **Fuzzy Search by Ledger Name & GSTIN:** Provide pure dependency-free fuzzy matching (`src/lib/fuzzy-ledger-search.ts`) across **Ledger Name**, **Alias Names**, **GSTIN**, **GL Code**, **Group**, and **acronyms/typos** across both `All Ledgers` and `Cash / Bank, Ledger & Group`, accessible via the 1-click top-bar **Ledgers** button.

28. **2026-12-28 — GST Ledger `A + B + C` Normalization & Auto-Select Infrastructure:**
    - Standardize all GST tax ledgers under the canonical formula **`A + B + C`** (`src/lib/gst-ledger-normalizer.ts`, `/api/accounting/gst-ledger-abc`):
      - **`A` (Purpose Bucket):** `GST Liability` (GSTR-1 / Output / Sales), `GST Credit` (GSTR-2A / 2B Matching / Input / Purchase / Import), plus statutory buckets (`GST RCM Liability`, `GST RCM Credit`, `GST Cash`, `GST Blocked`, `GST Reversal`, `GST IMS Pending`).
      - **`B` (Tax Head):** `CGST` | `SGST` | `UTGST` | `IGST` | `CESS`.
      - **`C` (Rate %):** Normalized rate (`0%`, `0.25%`, `1.5%`, `2.5%`, `3%`, `5%`, `6%`, `9%`, `12%`, `14%`, `18%`, `20%`, `28%`, `40%`).
    - Auto-select tax ledgers deterministically via `autoSelectGstLedgerABC()` (matching exact `A + B + C`, never mixing Liability vs Credit or wrong rate slabs).
    - Always preserve original untouched Tally names in `tally_original_name` (Rule #22) and exclude non-tax expense/control ledgers (`Freight`, `Interest`, `Late Fee`, `Penalty`, `Mismatch`). Keep system electronic ledger titles intact.
