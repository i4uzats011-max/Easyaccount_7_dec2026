import {
  bigint,
  boolean,
  customType,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uuid,
  vector,
} from "drizzle-orm/pg-core";

/** Untyped pgvector column for variable-dimension embeddings (e.g. 256-dim hash or 768-dim Ollama). */
const pgVectorAny = customType<{ data: number[] | null; driverData: string | null }>({
  dataType() {
    return "vector";
  },
  toDriver(value) {
    if (!value || !Array.isArray(value) || value.length === 0) return null;
    return `[${value.map((n) => (Number.isFinite(n) ? Number(Number(n).toFixed(6)) : 0)).join(",")}]`;
  },
  fromDriver(raw) {
    if (!raw || typeof raw !== "string") return null;
    const trimmed = raw.trim().replace(/^\[|\]$/g, "");
    if (!trimmed) return [];
    return trimmed.split(",").map((s) => Number(s) || 0);
  },
});

/**
 * Level 1: Client / Tenant Account (Master Organization)
 * Each signed-in user can own or belong to N independent tenant organizations.
 */
export const tenants = pgTable("tenants", {
  id: uuid("id").defaultRandom().primaryKey(),
  owner_user_id: text("owner_user_id").notNull(),
  name: text("name").notNull(),
  code: text("code").notNull(),
  pan: text("pan").default(""),
  parent_tenant_id: uuid("parent_tenant_id"),
  relationship_role: text("relationship_role").notNull().default("STANDALONE"), // STANDALONE | PARENT_HOLDING | SUBSIDIARY | MAIN_BRANCH
  base_currency: text("base_currency").notNull().default("INR"),
  fiscal_year: text("fiscal_year").notNull().default("FY 2026-27"),
  books_beginning_from: text("books_beginning_from").notNull().default("2026-04-01"),
  financial_year_start: text("financial_year_start").notNull().default("2026-04-01"),
  financial_year_end: text("financial_year_end").notNull().default("2027-03-31"),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Level 2: Company / Entity / Branch Level (GST vs Non-GST, Holding / Subsidiary / Branch)
 * Unlimited independent or linked companies/subsidiaries/branches with own PAN, GSTIN, Books & Management.
 */
export const entities = pgTable("entities", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  parent_entity_id: uuid("parent_entity_id"),
  entity_role: text("entity_role").notNull().default("STANDALONE"), // STANDALONE | PARENT_HOLDING | SUBSIDIARY | MAIN_BRANCH | BRANCH
  relationship_note: text("relationship_note").notNull().default(""),
  company_code: text("company_code").notNull(),
  name: text("name").notNull(),
  pan_number: text("pan_number").notNull().default(""),
  branch_name: text("branch_name").notNull().default("Head Office"),
  address: text("address").default(""),
  pincode: text("pincode").default(""),
  is_gst_registered: boolean("is_gst_registered").notNull().default(false),
  gstin: text("gstin").default(""),
  state_code: text("state_code").default("27"),
  eway_username: text("eway_username").default(""),
  eway_api_key_enc: text("eway_api_key_enc").default(""),
  eway_password_enc: text("eway_password_enc").default(""),
  tan_number: text("tan_number").default(""),
  cin_number: text("cin_number").notNull().default(""),
  feature_flags: text("feature_flags")
    .notNull()
    .default(
      '{"gst":false,"ewayBill":false,"tds":false,"tcs":false,"incomeTax":false,"manufacturing":false,"bom":false,"jobWork":false,"batchTracking":false,"payroll":false}'
    ),
  is_active: boolean("is_active").notNull().default(true),
  books_beginning_from: text("books_beginning_from").notNull().default("2026-04-01"),
  financial_year_start: text("financial_year_start").notNull().default("2026-04-01"),
  financial_year_end: text("financial_year_end").notNull().default("2027-03-31"),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Level 3: User & Role-Based Access Control (RBAC)
 */
export const tenantMembers = pgTable("tenant_members", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id").references(() => entities.id, { onDelete: "set null" }),
  user_id: text("user_id"),
  user_email: text("user_email").notNull(),
  role: text("role").notNull().default("MASTER_ADMIN"), // MASTER_ADMIN | BRANCH_MANAGER | DATA_ENTRY | AUDITOR
  display_name: text("display_name").notNull().default(""),
  access_preset: text("access_preset").notNull().default("FULL"), // FULL | ENTRY_POST | ENTRY_ONLY | VIEW_ONLY | CUSTOM
  can_create_voucher: boolean("can_create_voucher").notNull().default(true),
  can_post_voucher: boolean("can_post_voucher").notNull().default(true),
  can_delete_voucher: boolean("can_delete_voucher").notNull().default(false),
  can_view_consolidated: boolean("can_view_consolidated").notNull().default(true),
  permissions_jsonb: jsonb("permissions_jsonb").$type<Record<string, unknown>>().notNull().default({}),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Permanent Append-Only Audit Trail, Edit Log & Deleted Entry History (MCA Rule 11(g), NO row cap!)
 */
export const erpAuditEditLog = pgTable("erp_audit_edit_log", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id").references(() => entities.id, { onDelete: "set null" }),
  seq: integer("seq").notNull().default(0),
  action: text("action").notNull(), // VOUCHER_CREATED | VOUCHER_ALTERED | VOUCHER_DELETED | VOUCHER_CANCELLED | USER_CREATED | USER_PERMISSIONS_UPDATED | USER_REVOKED
  resource_type: text("resource_type").notNull(), // VOUCHER | USER | LEDGER | PARTY | ENTITY
  resource_id: text("resource_id").notNull(),
  voucher_number: text("voucher_number").notNull().default(""),
  party_name: text("party_name").notNull().default(""),
  total_amount: numeric("total_amount", { precision: 16, scale: 2 }).notNull().default("0"),
  actor_user_id: text("actor_user_id").notNull().default(""),
  actor_email: text("actor_email").notNull().default(""),
  summary: text("summary").notNull().default(""),
  before_jsonb: jsonb("before_jsonb").$type<Record<string, unknown> | null>(),
  after_jsonb: jsonb("after_jsonb").$type<Record<string, unknown> | null>(),
  prev_hash: text("prev_hash").notNull().default("GENESIS"),
  entry_hash: text("entry_hash").notNull().default(""),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Key Managerial Personnel (KMP) & Directors Master for MCA / Companies Act 2013 Compliance
 * (DIN/DPIN, DIR-3 KYC, DSC Expiry, Related Party u/s 2(76) / Ind AS 24, Authorized Signatory).
 */
export const keyManagerialPersons = pgTable("key_managerial_persons", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id").references(() => entities.id, { onDelete: "cascade" }),
  full_name: text("full_name").notNull(),
  designation: text("designation").notNull().default("Director"),
  din_dpin: text("din_dpin").notNull().default(""),
  pan: text("pan").notNull().default(""),
  email: text("email").notNull().default(""),
  mobile: text("mobile").notNull().default(""),
  date_of_appointment: text("date_of_appointment").notNull().default(""),
  date_of_cessation: text("date_of_cessation").notNull().default(""),
  dsc_expiry_date: text("dsc_expiry_date").notNull().default(""),
  dir3_kyc_status: text("dir3_kyc_status").notNull().default("PENDING"), // PENDING | FILED | DEACTIVATED | NOT_APPLICABLE
  dir3_kyc_fy: text("dir3_kyc_fy").notNull().default(""),
  mca_profile_status: text("mca_profile_status").notNull().default("ACTIVE"), // ACTIVE | DISQUALIFIED | RESIGNED | RETIRED
  shareholding_pct: numeric("shareholding_pct", { precision: 6, scale: 2 }).notNull().default("0"),
  is_authorized_signatory: boolean("is_authorized_signatory").notNull().default(false),
  is_related_party: boolean("is_related_party").notNull().default(true),
  address: text("address").notNull().default(""),
  notes: text("notes").notNull().default(""),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Shareholders List per Entity (MCA MGT-7 / PAS-3 / Schedule III Shareholding Disclosure)
 */
export const entityShareholders = pgTable("entity_shareholders", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  holder_name: text("holder_name").notNull(),
  holder_type: text("holder_type").notNull().default("INDIVIDUAL"), // INDIVIDUAL | PROMOTER | BODY_CORPORATE | LLP | HUF | NRI | INSTITUTION
  folio_no: text("folio_no").notNull().default(""),
  pan: text("pan").notNull().default(""),
  cin_llpin: text("cin_llpin").notNull().default(""),
  email: text("email").notNull().default(""),
  mobile: text("mobile").notNull().default(""),
  share_class: text("share_class").notNull().default("EQUITY"), // EQUITY | PREFERENCE
  shares_held: numeric("shares_held", { precision: 18, scale: 4 }).notNull().default("0"),
  face_value: numeric("face_value", { precision: 12, scale: 2 }).notNull().default("10"),
  paid_up_value: numeric("paid_up_value", { precision: 18, scale: 2 }).notNull().default("0"),
  shareholding_pct: numeric("shareholding_pct", { precision: 6, scale: 2 }).notNull().default("0"),
  is_promoter: boolean("is_promoter").notNull().default(false),
  effective_from: text("effective_from").notNull().default(""),
  notes: text("notes").notNull().default(""),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Shareholding Pattern Change History (Append-Only Audit of Allotments, Transfers, Buybacks & Bonus)
 */
export const shareholdingPatternHistory = pgTable("shareholding_pattern_history", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  shareholder_id: uuid("shareholder_id"),
  holder_name: text("holder_name").notNull(),
  event_type: text("event_type").notNull().default("INITIAL"), // INITIAL | ALLOTMENT | TRANSFER_IN | TRANSFER_OUT | BUYBACK | BONUS | SPLIT | ADJUSTMENT | REMOVED
  effective_date: text("effective_date").notNull().default(""),
  prev_shares: numeric("prev_shares", { precision: 18, scale: 4 }).notNull().default("0"),
  new_shares: numeric("new_shares", { precision: 18, scale: 4 }).notNull().default("0"),
  prev_pct: numeric("prev_pct", { precision: 6, scale: 2 }).notNull().default("0"),
  new_pct: numeric("new_pct", { precision: 6, scale: 2 }).notNull().default("0"),
  transfer_ref_no: text("transfer_ref_no").notNull().default(""),
  remarks: text("remarks").notNull().default(""),
  actor_email: text("actor_email").notNull().default(""),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Hierarchical Account Groups (Supports multi-level Tally/SAP hierarchies e.g. Sundry Creditors -> China / CHA / Setoff,
 * Fixed Assets -> Plant & Machinery @ 15%, Duties & Taxes -> Portal Balance -> Credit Ledger)
 */
export const accountGroups = pgTable("account_groups", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id").references(() => entities.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  parent_group_id: uuid("parent_group_id"),
  parent_group_name: text("parent_group_name").notNull().default(""),
  nature: text("nature").notNull().default("ASSET"), // ASSET | LIABILITY | EQUITY | REVENUE | EXPENSE
  affects_gross_profit: boolean("affects_gross_profit").notNull().default(false),
  is_revenue: boolean("is_revenue").notNull().default(false),
  is_deemed_positive: boolean("is_deemed_positive").notNull().default(true),
  is_billwise_on: boolean("is_billwise_on").notNull().default(false),
  is_cost_centres_on: boolean("is_cost_centres_on").notNull().default(false),
  sort_position: integer("sort_position").notNull().default(500),
  tally_guid: text("tally_guid").notNull().default(""),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * SAP / Tally Chart of Accounts / GL Masters
 */
export const chartOfAccounts = pgTable("chart_of_accounts", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id").references(() => entities.id, { onDelete: "cascade" }),
  group_id: uuid("group_id").references(() => accountGroups.id, { onDelete: "set null" }),
  gl_code: text("gl_code").notNull(),
  name: text("name").notNull(),
  mailing_name: text("mailing_name").notNull().default(""),
  account_group: text("account_group").notNull(), // ASSET | LIABILITY | EQUITY | REVENUE | EXPENSE
  sub_group: text("sub_group").notNull().default("General"),
  parent_group_name: text("parent_group_name").notNull().default(""),
  tds_section: text("tds_section").default(""),
  tds_rate: numeric("tds_rate", { precision: 5, scale: 2 }).notNull().default("0"),
  opening_balance: numeric("opening_balance", { precision: 16, scale: 2 }).notNull().default("0"),
  opening_balance_type: text("opening_balance_type").notNull().default("DR"), // DR | CR
  effective_from: text("effective_from").notNull().default(""),
  gst_applicable: boolean("gst_applicable").notNull().default(false),
  gst_type_of_supply: text("gst_type_of_supply").notNull().default("Not Applicable"), // Goods | Services | Capital Goods | Not Applicable
  gst_duty_head: text("gst_duty_head").notNull().default("NONE"), // CGST | SGST | IGST | CESS | NONE
  gst_rate: numeric("gst_rate", { precision: 5, scale: 2 }).notNull().default("0"),
  hsn_sac_code: text("hsn_sac_code").notNull().default(""),
  is_billwise_on: boolean("is_billwise_on").notNull().default(false),
  is_cost_centres_on: boolean("is_cost_centres_on").notNull().default(false),
  affects_stock: boolean("affects_stock").notNull().default(false),
  is_bank_account: boolean("is_bank_account").notNull().default(false),
  bank_name: text("bank_name").notNull().default(""),
  bank_account_no: text("bank_account_no").notNull().default(""),
  bank_ifsc: text("bank_ifsc").notNull().default(""),
  bank_branch: text("bank_branch").notNull().default(""),
  tally_original_name: text("tally_original_name").notNull().default(""),
  tally_guid: text("tally_guid").notNull().default(""),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Unit Masters (e.g. KGS, PCS, BOX, CTN, MTR, DOZ) with UQC & decimal precision.
 * Updating a Unit Master cascades cleanly across all linked items & transactions;
 * Individual item unit assignment locks permanently once transactions exist for that item.
 */
export const unitMasters = pgTable("unit_masters", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id").references(() => entities.id, { onDelete: "cascade" }),
  symbol: text("symbol").notNull(),
  formal_name: text("formal_name").notNull().default(""),
  uqc_code: text("uqc_code").notNull().default("NOS-NUMBERS"),
  decimal_places: integer("decimal_places").notNull().default(2),
  is_simple_unit: boolean("is_simple_unit").notNull().default(true),
  base_unit_id: uuid("base_unit_id"),
  conversion_factor: numeric("conversion_factor", { precision: 14, scale: 4 }).notNull().default("1"),
  tally_guid: text("tally_guid").notNull().default(""),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Warehouse / Godown / Bill-of-Entry Stock Location Masters
 */
export const godowns = pgTable("godowns", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  parent_godown_id: uuid("parent_godown_id"),
  parent_godown_name: text("parent_godown_name").notNull().default(""),
  is_external: boolean("is_external").notNull().default(false),
  boe_reference: text("boe_reference").notNull().default(""),
  tally_guid: text("tally_guid").notNull().default(""),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Hierarchical Stock Groups & Stock Categories
 */
export const stockGroups = pgTable("stock_groups", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  parent_group_name: text("parent_group_name").notNull().default(""),
  default_hsn_code: text("default_hsn_code").notNull().default(""),
  default_gst_rate: numeric("default_gst_rate", { precision: 5, scale: 2 }).notNull().default("18"),
  costing_method: text("costing_method").notNull().default("Avg. Cost"),
  valuation_method: text("valuation_method").notNull().default("Avg. Price"),
  tally_guid: text("tally_guid").notNull().default(""),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const stockCategories = pgTable("stock_categories", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  parent_category_name: text("parent_category_name").notNull().default(""),
  tally_guid: text("tally_guid").notNull().default(""),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Voucher Type Masters (Standard + Custom Sub-Types e.g. PURCHASE -SH, Other Purchase, GST Journal, TDS Journal)
 */
export const voucherTypes = pgTable("voucher_types", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  parent_type: text("parent_type").notNull(), // SALES | PURCHASE | RECEIPT | PAYMENT | CONTRA | JOURNAL | CREDIT_NOTE | DEBIT_NOTE | STOCK_JOURNAL | PHYSICAL_STOCK | PAYROLL | MANUFACTURING
  mailing_name: text("mailing_name").notNull().default(""),
  prefix: text("prefix").notNull().default(""),
  numbering_method: text("numbering_method").notNull().default("Automatic"),
  affects_stock: boolean("affects_stock").notNull().default(false),
  is_tax_invoice: boolean("is_tax_invoice").notNull().default(false),
  is_optional_default: boolean("is_optional_default").notNull().default(false),
  tally_guid: text("tally_guid").notNull().default(""),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * SAP Cost Centers
 */
export const costCenters = pgTable("cost_centers", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  code: text("code").notNull(),
  name: text("name").notNull(),
  department: text("department").notNull().default("Operations"),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Double-Entry Accounting Vouchers (Sales, Purchase, Receipt, Payment, Contra, Journal, CN/DN, Stock, Customs Import, Payroll)
 */
export const vouchers = pgTable("vouchers", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  counterparty_entity_id: uuid("counterparty_entity_id").references(() => entities.id, {
    onDelete: "set null",
  }),
  voucher_number: text("voucher_number").notNull(),
  voucher_type: text("voucher_type").notNull(), // SALES | PURCHASE | RECEIPT | PAYMENT | CONTRA | JOURNAL | CREDIT_NOTE | DEBIT_NOTE | STOCK_JOURNAL | PHYSICAL_STOCK | BANK | EXPENSE | INTER_BRANCH | PAYROLL | MANUFACTURING
  voucher_sub_type: text("voucher_sub_type").notNull().default(""), // e.g. "PURCHASE -SH", "Other Purchase", "GST Journal", "TDS Journal"
  entry_mode: text("entry_mode").notNull().default(""), // Item Invoice | Accounting Invoice | As Voucher
  posting_date: text("posting_date").notNull(),
  effective_date: text("effective_date").notNull().default(""),
  supplier_invoice_no: text("supplier_invoice_no").notNull().default(""),
  supplier_invoice_date: text("supplier_invoice_date").notNull().default(""),
  narration: text("narration").notNull().default(""),
  party_name: text("party_name").notNull().default(""),
  party_gstin: text("party_gstin").default(""),
  place_of_supply: text("place_of_supply").notNull().default(""),
  gst_registration_type: text("gst_registration_type").notNull().default("Regular"),
  gst_tax_unit: text("gst_tax_unit").notNull().default(""),
  taxable_amount: numeric("taxable_amount", { precision: 16, scale: 2 }).notNull().default("0"),
  gst_amount: numeric("gst_amount", { precision: 16, scale: 2 }).notNull().default("0"),
  igst_amount: numeric("igst_amount", { precision: 16, scale: 2 }).notNull().default("0"),
  cgst_amount: numeric("cgst_amount", { precision: 16, scale: 2 }).notNull().default("0"),
  sgst_amount: numeric("sgst_amount", { precision: 16, scale: 2 }).notNull().default("0"),
  cess_amount: numeric("cess_amount", { precision: 16, scale: 2 }).notNull().default("0"),
  round_off_amount: numeric("round_off_amount", { precision: 14, scale: 2 }).notNull().default("0"),
  tds_amount: numeric("tds_amount", { precision: 16, scale: 2 }).notNull().default("0"),
  total_amount: numeric("total_amount", { precision: 16, scale: 2 }).notNull().default("0"),
  // Customs / Import & Multi-Currency Forex
  is_import: boolean("is_import").notNull().default(false),
  bill_of_entry_no: text("bill_of_entry_no").notNull().default(""),
  bill_of_entry_date: text("bill_of_entry_date").notNull().default(""),
  port_code: text("port_code").notNull().default(""),
  bill_of_lading_no: text("bill_of_lading_no").notNull().default(""),
  bill_of_lading_date: text("bill_of_lading_date").notNull().default(""),
  country_of_residence: text("country_of_residence").notNull().default("India"),
  assessable_value: numeric("assessable_value", { precision: 16, scale: 2 }).notNull().default("0"),
  currency_code: text("currency_code").notNull().default("INR"),
  exchange_rate: numeric("exchange_rate", { precision: 14, scale: 6 }).notNull().default("1"),
  forex_amount: numeric("forex_amount", { precision: 16, scale: 4 }).notNull().default("0"),
  // GST Return & Reconciliation State
  is_rcm: boolean("is_rcm").notNull().default(false),
  is_eligible_for_itc: boolean("is_eligible_for_itc").notNull().default(true),
  is_itc_reversed: boolean("is_itc_reversed").notNull().default(false),
  itc_reversal_rule: text("itc_reversal_rule").notNull().default(""), // Rule 37 | Rule 38 | Rule 42 | Rule 43 | Sec 17(5)
  original_invoice_no: text("original_invoice_no").notNull().default(""), // GSTR-1 Table 9A/9B CDNR/CDNUR/B2BA & 2B recon
  original_invoice_date: text("original_invoice_date").notNull().default(""),
  cn_dn_reason: text("cn_dn_reason").notNull().default(""),
  shipping_bill_no: text("shipping_bill_no").notNull().default(""), // GSTR-1 Table 6A Exports
  shipping_bill_date: text("shipping_bill_date").notNull().default(""),
  export_type: text("export_type").notNull().default(""), // WPAY | WOPAY | SEZWP | SEZWOP | DEEMED_EXP
  ecom_gstin: text("ecom_gstin").notNull().default(""), // GSTR-1 Table 14/15 e-commerce u/s 9(5)/TCS
  gst_return_section: text("gst_return_section").notNull().default(""), // B2B | B2CL | B2CS | CDNR | IMPG | IMPS | RCM | ISD | EXCLUDED
  gst_recon_status: text("gst_recon_status").notNull().default("PENDING"), // RECONCILED | MISMATCHED | BOOKS_ONLY | PORTAL_ONLY | PERIOD_MISMATCH | UNCERTAIN | MASTER_CONFLICT | NOT_APPLICABLE | PENDING
  gst_uncertain_reason: text("gst_uncertain_reason").notNull().default(""),
  gst_portal_period: text("gst_portal_period").notNull().default(""),
  gst_arn_no: text("gst_arn_no").notNull().default(""),
  gst_filing_status: text("gst_filing_status").notNull().default("NOT_FILED"),
  // Logistics / E-Way Bill / E-Invoice
  eway_bill_no: text("eway_bill_no").default(""),
  eway_date: text("eway_date").notNull().default(""),
  eway_part_b_updated: boolean("eway_part_b_updated").notNull().default(false),
  eway_valid_until: text("eway_valid_until").notNull().default(""),
  eway_qr_payload: text("eway_qr_payload").notNull().default(""),
  audit_status: text("audit_status").notNull().default("NOT_VERIFIED"), // NOT_VERIFIED | VERIFIED | INTERNAL_OBS_PENDING | INTERNAL_OBS_CLARIFIED | EXTERNAL_CLAR_PENDING | EXTERNAL_CLAR_CLARIFIED
  audit_note: text("audit_note").notNull().default(""),
  is_manually_sampled: boolean("is_manually_sampled").notNull().default(false),
  from_pincode: text("from_pincode").default(""),
  to_pincode: text("to_pincode").default(""),
  distance_km: integer("distance_km"),
  vehicle_no: text("vehicle_no").notNull().default(""),
  transporter_name: text("transporter_name").notNull().default(""),
  transporter_id: text("transporter_id").notNull().default(""),
  irn_no: text("irn_no").default(""),
  irn_ack_no: text("irn_ack_no").notNull().default(""),
  irn_ack_date: text("irn_ack_date").notNull().default(""),
  irn_status: text("irn_status").notNull().default(""),
  irn_signed_qr: text("irn_signed_qr").notNull().default(""),
  public_share_id: text("public_share_id").notNull().default(""),
  due_date: text("due_date").default(""),
  payment_terms_days: integer("payment_terms_days").notNull().default(30),
  paid_amount: numeric("paid_amount", { precision: 16, scale: 2 }).notNull().default("0"),
  payment_status: text("payment_status").notNull().default("OPEN"), // OPEN | PARTIAL | PAID
  status: text("status").notNull().default("POSTED"), // POSTED | DRAFT | REVERSED | CANCELLED | OPTIONAL
  tally_guid: text("tally_guid").notNull().default(""),
  tally_remote_id: text("tally_remote_id").notNull().default(""),
  altered_by: text("altered_by").notNull().default(""),
  altered_on: text("altered_on").notNull().default(""),
  created_by: text("created_by").notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Double-Entry Journal Lines (Debit = Credit enforced per voucher transaction)
 */
export const journalLines = pgTable("journal_lines", {
  id: uuid("id").defaultRandom().primaryKey(),
  voucher_id: uuid("voucher_id")
    .notNull()
    .references(() => vouchers.id, { onDelete: "cascade" }),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  account_id: uuid("account_id")
    .notNull()
    .references(() => chartOfAccounts.id, { onDelete: "restrict" }),
  cost_center_id: uuid("cost_center_id").references(() => costCenters.id, {
    onDelete: "set null",
  }),
  line_no: integer("line_no").notNull().default(1),
  debit: numeric("debit", { precision: 16, scale: 2 }).notNull().default("0"),
  credit: numeric("credit", { precision: 16, scale: 2 }).notNull().default("0"),
  hsn_code: text("hsn_code").default(""),
  gst_rate: numeric("gst_rate", { precision: 5, scale: 2 }).default("0"),
  is_rcm: boolean("is_rcm").notNull().default(false),
  is_party_ledger: boolean("is_party_ledger").notNull().default(false),
  currency_code: text("currency_code").notNull().default("INR"),
  exchange_rate: numeric("exchange_rate", { precision: 14, scale: 6 }).notNull().default("1"),
  forex_amount: numeric("forex_amount", { precision: 16, scale: 4 }).notNull().default("0"),
  item_description: text("item_description").default(""),
  description: text("description").notNull().default(""),
});

/**
 * Voucher Item / Inventory Lines (Supports Invoices, Stock Journals, Physical Stock, Godowns & Dual Units)
 */
export const voucherInventoryLines = pgTable("voucher_inventory_lines", {
  id: uuid("id").defaultRandom().primaryKey(),
  voucher_id: uuid("voucher_id")
    .notNull()
    .references(() => vouchers.id, { onDelete: "cascade" }),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  item_id: uuid("item_id").references(() => inventoryItems.id, { onDelete: "set null" }),
  accounting_ledger_id: uuid("accounting_ledger_id").references(() => chartOfAccounts.id, {
    onDelete: "set null",
  }),
  line_no: integer("line_no").notNull().default(1),
  item_name: text("item_name").notNull(),
  godown_name: text("godown_name").notNull().default("Main Location"),
  destination_godown_name: text("destination_godown_name").notNull().default(""),
  batch_name: text("batch_name").notNull().default("Primary Batch"),
  entry_direction: text("entry_direction").notNull().default("OUT"), // IN | OUT | PHYS
  hsn_code: text("hsn_code").notNull().default(""),
  gst_rate: numeric("gst_rate", { precision: 5, scale: 2 }).notNull().default("0"),
  qty: numeric("qty", { precision: 22, scale: 4 }).notNull().default("0"),
  billed_qty: numeric("billed_qty", { precision: 22, scale: 4 }).notNull().default("0"),
  unit_code: text("unit_code").notNull().default("PCS"),
  alt_qty: numeric("alt_qty", { precision: 22, scale: 4 }).notNull().default("0"),
  alt_unit_code: text("alt_unit_code").notNull().default(""),
  phys_diff_qty: numeric("phys_diff_qty", { precision: 22, scale: 4 }).notNull().default("0"),
  rate: numeric("rate", { precision: 22, scale: 4 }).notNull().default("0"),
  rate_unit_code: text("rate_unit_code").notNull().default(""), // Explicit pricing unit e.g. PCS or KGS (Tally /KGS, SAP Order Price Unit)
  discount_pct: numeric("discount_pct", { precision: 6, scale: 2 }).notNull().default("0"),
  taxable_amount: numeric("taxable_amount", { precision: 16, scale: 2 }).notNull().default("0"),
  assessable_value: numeric("assessable_value", { precision: 16, scale: 2 }).notNull().default("0"),
  currency_code: text("currency_code").notNull().default("INR"),
  exchange_rate: numeric("exchange_rate", { precision: 14, scale: 6 }).notNull().default("1"),
  forex_amount: numeric("forex_amount", { precision: 22, scale: 4 }).notNull().default("0"),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Bill-by-Bill Reference Allocations (New Ref | Agst Ref | Advance | On Account)
 */
export const billAllocations = pgTable("bill_allocations", {
  id: uuid("id").defaultRandom().primaryKey(),
  voucher_id: uuid("voucher_id")
    .notNull()
    .references(() => vouchers.id, { onDelete: "cascade" }),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  account_id: uuid("account_id").references(() => chartOfAccounts.id, { onDelete: "set null" }),
  party_name: text("party_name").notNull().default(""),
  bill_name: text("bill_name").notNull(),
  bill_type: text("bill_type").notNull().default("New Ref"), // New Ref | Agst Ref | Advance | On Account
  bill_date: text("bill_date").notNull().default(""),
  due_date: text("due_date").notNull().default(""),
  amount: numeric("amount", { precision: 16, scale: 2 }).notNull().default("0"),
  dr_cr: text("dr_cr").notNull().default("DR"), // DR | CR
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Banking & Bank Reconciliation (BRS) Allocations per Payment/Receipt/Contra Voucher
 */
export const bankAllocations = pgTable("bank_allocations", {
  id: uuid("id").defaultRandom().primaryKey(),
  voucher_id: uuid("voucher_id")
    .notNull()
    .references(() => vouchers.id, { onDelete: "cascade" }),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  bank_account_id: uuid("bank_account_id").references(() => chartOfAccounts.id, {
    onDelete: "set null",
  }),
  transaction_type: text("transaction_type").notNull().default("Bank Transfer"), // Same Bank Transfer | Inter Bank Transfer | Cheque/DD | Cash | NEFT | RTGS | IMPS | UPI
  payment_favouring: text("payment_favouring").notNull().default(""),
  instrument_no: text("instrument_no").notNull().default(""),
  instrument_date: text("instrument_date").notNull().default(""),
  bankers_date: text("bankers_date").notNull().default(""),
  utr_ref: text("utr_ref").notNull().default(""),
  cpin: text("cpin").notNull().default(""),
  cin: text("cin").notNull().default(""),
  brs_status: text("brs_status").notNull().default("Pending"), // Reconciled | Pending
  amount: numeric("amount", { precision: 16, scale: 2 }).notNull().default("0"),
  dr_cr: text("dr_cr").notNull().default("DR"),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Persisted GST Portal Return & IMS Cache (GSTR-1 / 1A / 2A / 2B / 3B)
 */
export const gstPortalRecords = pgTable("gst_portal_records", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  return_type: text("return_type").notNull(), // GSTR1 | GSTR1A | GSTR2A | GSTR2B | GSTR3B | IMS
  ret_period: text("ret_period").notNull(), // MMYYYY
  section: text("section").notNull().default("B2B"), // B2B | B2BA | CDNR | CDNRA | IMPG | IMPGSEZ | ISD | RCM | PARTB
  ctin: text("ctin").notNull().default(""),
  party_name: text("party_name").notNull().default(""),
  inum: text("inum").notNull(),
  idt: text("idt").notNull().default(""),
  pos: text("pos").notNull().default(""),
  txval: numeric("txval", { precision: 16, scale: 2 }).notNull().default("0"),
  iamt: numeric("iamt", { precision: 16, scale: 2 }).notNull().default("0"),
  camt: numeric("camt", { precision: 16, scale: 2 }).notNull().default("0"),
  samt: numeric("samt", { precision: 16, scale: 2 }).notNull().default("0"),
  csamt: numeric("csamt", { precision: 16, scale: 2 }).notNull().default("0"),
  val: numeric("val", { precision: 16, scale: 2 }).notNull().default("0"),
  boe_no: text("boe_no").notNull().default(""),
  port_code: text("port_code").notNull().default(""),
  matched_voucher_id: uuid("matched_voucher_id").references(() => vouchers.id, {
    onDelete: "set null",
  }),
  recon_status: text("recon_status").notNull().default("PORTAL_ONLY"), // RECONCILED | MISMATCHED | PORTAL_ONLY | PERIOD_MISMATCH
  ims_action: text("ims_action").notNull().default("PENDING"), // ACCEPT | REJECT | PENDING
  raw_json: text("raw_json").notNull().default("{}"),
  raw_jsonb: jsonb("raw_jsonb").$type<Record<string, unknown>>().notNull().default({}),
  updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Multi-Cloud BYOS (Bring Your Own Storage) OAuth Connections
 */
export const cloudStorageConnections = pgTable("cloud_storage_connections", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  user_id: text("user_id").notNull(),
  provider: text("provider").notNull(), // GOOGLE_DRIVE | ONEDRIVE | DROPBOX
  account_email: text("account_email").default(""),
  root_folder_path: text("root_folder_path").notNull().default("/Accounting_Docs/FY_2026-27"),
  access_token: text("access_token").default(""),
  refresh_token: text("refresh_token").default(""),
  token_expires_at: timestamp("token_expires_at", { withTimezone: true }),
  status: text("status").notNull().default("CONNECTED"),
  updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Metadata-Only Voucher Attachments (N files, any format)
 */
export const voucherAttachments = pgTable("voucher_attachments", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  voucher_id: uuid("voucher_id")
    .notNull()
    .references(() => vouchers.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(), // GOOGLE_DRIVE | ONEDRIVE | DROPBOX | SHARE_URL | NEON_S3
  file_id: text("file_id").notNull(),
  file_name: text("file_name").notNull(),
  mime_type: text("mime_type").notNull().default("application/octet-stream"),
  file_size: bigint("file_size", { mode: "number" }).notNull().default(0),
  folder_path: text("folder_path").notNull().default("/Accounting_Docs/FY_2026-27"),
  web_view_link: text("web_view_link").notNull(),
  verified: boolean("verified").notNull().default(true),
  link_source: text("link_source").notNull().default("USER"), // SYSTEM | USER
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Unlimited Master Document Vault for Ledger & Party Masters (KYC, GST Cert, PAN, Aadhaar, Agreements, etc.)
 * Metadata lives in PostgreSQL; binary files live safely on VPS disk (`VPS_STORAGE_DIR` / `storage/uploads`).
 */
export const masterDocuments = pgTable("master_documents", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id").references(() => entities.id, { onDelete: "set null" }),
  master_kind: text("master_kind").notNull(), // LEDGER | PARTY
  master_id: uuid("master_id").notNull(),
  doc_label: text("doc_label").notNull().default("Document"),
  file_name: text("file_name").notNull(),
  mime_type: text("mime_type").notNull().default("application/octet-stream"),
  file_size: bigint("file_size", { mode: "number" }).notNull().default(0),
  provider: text("provider").notNull().default("VPS_SERVER"),
  storage_path: text("storage_path").notNull(),
  uploaded_by: text("uploaded_by").notNull().default(""),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Reference-Only Formatted JSON Archive for ALL Imported Docs (BOE, Commercial Invoice, Packing List, Other Invoices).
 * Confirmed accounting entries live in ACID PostgreSQL tables (vouchers, journal_lines, voucher_inventory_lines).
 */
export const importDocumentArchives = pgTable("import_document_archives", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id").references(() => entities.id, { onDelete: "set null" }),
  voucher_id: uuid("voucher_id").references(() => vouchers.id, { onDelete: "set null" }),
  doc_kind: text("doc_kind").notNull().default("CONTAINER_BUNDLE"), // CONTAINER_BUNDLE | BOE | INVOICE | PACKING_LIST | OTHER_INVOICE | BATCH_BILL
  doc_number: text("doc_number").notNull().default(""),
  doc_date: text("doc_date").notNull().default(""),
  boe_no: text("boe_no").notNull().default(""),
  boe_date: text("boe_date").notNull().default(""),
  invoice_no: text("invoice_no").notNull().default(""),
  invoice_date: text("invoice_date").notNull().default(""),
  party_name: text("party_name").notNull().default(""),
  currency_code: text("currency_code").notNull().default("INR"),
  total_forex: numeric("total_forex", { precision: 16, scale: 4 }).notNull().default("0"),
  total_basic_inr: numeric("total_basic_inr", { precision: 16, scale: 2 }).notNull().default("0"),
  total_assessable_inr: numeric("total_assessable_inr", { precision: 16, scale: 2 }).notNull().default("0"),
  total_gst_taxable_inr: numeric("total_gst_taxable_inr", { precision: 16, scale: 2 }).notNull().default("0"),
  total_igst_inr: numeric("total_igst_inr", { precision: 16, scale: 2 }).notNull().default("0"),
  file_names_json: text("file_names_json").notNull().default("[]"),
  file_names_jsonb: jsonb("file_names_jsonb").$type<string[]>().notNull().default([]),
  searchable_text: text("searchable_text").notNull().default(""),
  embedding_model: text("embedding_model").notNull().default(""),
  embedding_dims: integer("embedding_dims").notNull().default(0),
  embedding_json: text("embedding_json").notNull().default("[]"),
  embedding_vector: pgVectorAny("embedding_vector"),
  embedding_vec_256: vector("embedding_vec_256", { dimensions: 256 }),
  embedding_vec_768: vector("embedding_vec_768", { dimensions: 768 }),
  payload_json: text("payload_json").notNull().default("{}"),
  payload_jsonb: jsonb("payload_jsonb").$type<Record<string, unknown>>().notNull().default({}),
  extra_unstructured_jsonb: jsonb("extra_unstructured_jsonb").$type<Record<string, unknown>>().notNull().default({}),
  created_by: text("created_by").notNull().default("system"),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const importArchiveBoeDetails = pgTable("import_archive_boe_details", {
  id: uuid("id").defaultRandom().primaryKey(),
  archive_id: uuid("archive_id")
    .notNull()
    .references(() => importDocumentArchives.id, { onDelete: "cascade" }),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  boe_no: text("boe_no").notNull().default(""),
  boe_date: text("boe_date").notNull().default(""),
  port_code: text("port_code").notNull().default(""),
  challan_no: text("challan_no").notNull().default(""),
  cbic_rate: numeric("cbic_rate", { precision: 14, scale: 6 }).notNull().default("0"),
  supplier_name: text("supplier_name").notNull().default(""),
  importer_name: text("importer_name").notNull().default(""),
  importer_gstin: text("importer_gstin").notNull().default(""),
  total_assessable_inr: numeric("total_assessable_inr", { precision: 16, scale: 2 }).notNull().default("0"),
  bcd_inr: numeric("bcd_inr", { precision: 16, scale: 2 }).notNull().default("0"),
  sws_inr: numeric("sws_inr", { precision: 16, scale: 2 }).notNull().default("0"),
  caidc_inr: numeric("caidc_inr", { precision: 16, scale: 2 }).notNull().default("0"),
  fine_inr: numeric("fine_inr", { precision: 16, scale: 2 }).notNull().default("0"),
  total_igst_inr: numeric("total_igst_inr", { precision: 16, scale: 2 }).notNull().default("0"),
  total_gst_taxable_inr: numeric("total_gst_taxable_inr", { precision: 16, scale: 2 }).notNull().default("0"),
  total_duty_challan_inr: numeric("total_duty_challan_inr", { precision: 16, scale: 2 }).notNull().default("0"),
  igst_slabs_json: text("igst_slabs_json").notNull().default("[]"),
  igst_slabs_jsonb: jsonb("igst_slabs_jsonb").$type<Array<{ gstRate: number; igstAmount: number }>>().notNull().default([]),
});

export const importArchiveLogistics = pgTable("import_archive_logistics", {
  id: uuid("id").defaultRandom().primaryKey(),
  archive_id: uuid("archive_id")
    .notNull()
    .references(() => importDocumentArchives.id, { onDelete: "cascade" }),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  invoice_no: text("invoice_no").notNull().default(""),
  invoice_date: text("invoice_date").notNull().default(""),
  supplier_name: text("supplier_name").notNull().default(""),
  country_of_origin: text("country_of_origin").notNull().default(""),
  container_no: text("container_no").notNull().default(""),
  bl_no: text("bl_no").notNull().default(""),
  bl_date: text("bl_date").notNull().default(""),
  port_of_discharge: text("port_of_discharge").notNull().default(""),
  final_destination: text("final_destination").notNull().default(""),
  cartons: integer("cartons").notNull().default(0),
  gross_weight_kg: numeric("gross_weight_kg", { precision: 14, scale: 3 }).notNull().default("0"),
  from_pincode: text("from_pincode").notNull().default(""),
  to_pincode: text("to_pincode").notNull().default(""),
  distance_km: integer("distance_km").notNull().default(0),
});

export const importArchiveItems = pgTable("import_archive_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  archive_id: uuid("archive_id")
    .notNull()
    .references(() => importDocumentArchives.id, { onDelete: "cascade" }),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  sno: integer("sno").notNull().default(1),
  item_name: text("item_name").notNull().default(""),
  raw_boe_description: text("raw_boe_description").notNull().default(""),
  hsn_code: text("hsn_code").notNull().default(""),
  qty: numeric("qty", { precision: 16, scale: 4 }).notNull().default("0"),
  unit: text("unit").notNull().default("PCS"),
  alt_qty: numeric("alt_qty", { precision: 16, scale: 4 }).notNull().default("0"),
  alt_unit: text("alt_unit").notNull().default(""),
  rate_forex: numeric("rate_forex", { precision: 16, scale: 6 }).notNull().default("0"),
  amount_forex: numeric("amount_forex", { precision: 16, scale: 4 }).notNull().default("0"),
  txn_amount_inr: numeric("txn_amount_inr", { precision: 16, scale: 2 }).notNull().default("0"),
  boe_assessable_inr: numeric("boe_assessable_inr", { precision: 16, scale: 2 }).notNull().default("0"),
  bcd_inr: numeric("bcd_inr", { precision: 16, scale: 2 }).notNull().default("0"),
  sws_inr: numeric("sws_inr", { precision: 16, scale: 2 }).notNull().default("0"),
  caidc_inr: numeric("caidc_inr", { precision: 16, scale: 2 }).notNull().default("0"),
  gst_taxable_inr: numeric("gst_taxable_inr", { precision: 16, scale: 2 }).notNull().default("0"),
  gst_rate: numeric("gst_rate", { precision: 6, scale: 2 }).notNull().default("0"),
  igst_inr: numeric("igst_inr", { precision: 16, scale: 2 }).notNull().default("0"),
  godown_name: text("godown_name").notNull().default("Main Location"),
});

export const importArchiveTensors = pgTable("import_archive_tensors", {
  id: uuid("id").defaultRandom().primaryKey(),
  archive_id: uuid("archive_id")
    .notNull()
    .references(() => importDocumentArchives.id, { onDelete: "cascade" }),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  aspect: text("aspect").notNull(), // HEADER_META | BOE_CUSTOMS_DUTIES | LOGISTICS_PACKING | ITEMS_MATRIX
  framework: text("framework").notNull().default("js-tensor-fallback"),
  dtype: text("dtype").notNull().default("float32"),
  shape_json: text("shape_json").notNull().default("[]"),
  shape_jsonb: jsonb("shape_jsonb").$type<number[]>().notNull().default([]),
  tensor_values_json: text("tensor_values_json").notNull().default("[]"),
  tensor_values_jsonb: jsonb("tensor_values_jsonb").$type<number[][]>().notNull().default([]),
  embedding_vec_128: vector("embedding_vec_128", { dimensions: 128 }),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * TDS / TCS Statutory Register & Challan 281 Tracking
 */
export const tdsChallans = pgTable("tds_challans", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  section_code: text("section_code").notNull(), // 194C | 194J | 194H | 194Q | 192 | 206C
  pan: text("pan").notNull().default(""),
  deductee_name: text("deductee_name").notNull(),
  gross_amount: numeric("gross_amount", { precision: 16, scale: 2 }).notNull().default("0"),
  tds_amount: numeric("tds_amount", { precision: 16, scale: 2 }).notNull().default("0"),
  challan_no: text("challan_no").default(""),
  bsr_code: text("bsr_code").default(""),
  status: text("status").notNull().default("DEDUCTED"), // DEDUCTED | PAID
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Employee Master (EPFO Form 11 KYC, UAN, ESIC IP, Bank & Salary Structure)
 */
export const employees = pgTable("employees", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  emp_code: text("emp_code").notNull(),
  full_name: text("full_name").notNull(),
  father_or_spouse_name: text("father_or_spouse_name").notNull().default(""),
  relationship_type: text("relationship_type").notNull().default("FATHER"), // FATHER | HUSBAND
  date_of_birth: text("date_of_birth").notNull().default(""),
  gender: text("gender").notNull().default("M"), // M | F | T
  marital_status: text("marital_status").notNull().default("SINGLE"), // SINGLE | MARRIED
  date_of_joining: text("date_of_joining").notNull().default("2026-04-01"),
  date_of_exit: text("date_of_exit").notNull().default(""),
  exit_reason: text("exit_reason").notNull().default(""),
  designation: text("designation").notNull().default(""),
  department: text("department").notNull().default("Operations"),
  phone: text("phone").notNull().default(""),
  email: text("email").notNull().default(""),
  pan: text("pan").notNull().default(""),
  aadhaar_number: text("aadhaar_number").notNull().default(""),
  uan_number: text("uan_number").notNull().default(""),
  previous_pf_member_id: text("previous_pf_member_id").notNull().default(""),
  esic_ip_number: text("esic_ip_number").notNull().default(""),
  esic_dispensary: text("esic_dispensary").notNull().default(""),
  nominee_name: text("nominee_name").notNull().default(""),
  nominee_relation: text("nominee_relation").notNull().default(""),
  international_worker: boolean("international_worker").notNull().default(false),
  bank_name: text("bank_name").notNull().default(""),
  bank_account_no: text("bank_account_no").notNull().default(""),
  bank_ifsc: text("bank_ifsc").notNull().default(""),
  basic_salary: numeric("basic_salary", { precision: 14, scale: 2 }).notNull().default("15000"),
  da_salary: numeric("da_salary", { precision: 14, scale: 2 }).notNull().default("0"),
  hra: numeric("hra", { precision: 14, scale: 2 }).notNull().default("0"),
  conveyance_allowance: numeric("conveyance_allowance", { precision: 14, scale: 2 }).notNull().default("0"),
  special_allowance: numeric("special_allowance", { precision: 14, scale: 2 }).notNull().default("0"),
  epf_applicable: boolean("epf_applicable").notNull().default(true),
  epf_cap_15k: boolean("epf_cap_15k").notNull().default(true),
  esi_applicable: boolean("esi_applicable").notNull().default(true),
  pt_applicable: boolean("pt_applicable").notNull().default(false),
  pt_amount: numeric("pt_amount", { precision: 10, scale: 2 }).notNull().default("0"),
  tds_monthly: numeric("tds_monthly", { precision: 12, scale: 2 }).notNull().default("0"),
  status: text("status").notNull().default("ACTIVE"), // ACTIVE | INACTIVE | RESIGNED
  profile_history: text("profile_history").notNull().default("[]"),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Attendance Register Logs (Daily & Monthly Present / Half-Day / Paid Leave / LOP / OT)
 */
export const attendanceLogs = pgTable("attendance_logs", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  employee_id: uuid("employee_id")
    .notNull()
    .references(() => employees.id, { onDelete: "cascade" }),
  attendance_date: text("attendance_date").notNull(), // YYYY-MM-DD
  month_key: text("month_key").notNull(), // YYYY-MM
  status: text("status").notNull().default("PRESENT"), // PRESENT | HALF_DAY | ABSENT | PAID_LEAVE | WEEK_OFF | HOLIDAY | LOP
  overtime_hours: numeric("overtime_hours", { precision: 6, scale: 2 }).notNull().default("0"),
  remarks: text("remarks").notNull().default(""),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Payroll & Statutory ESI / EPF Register
 */
export const payrollRuns = pgTable("payroll_runs", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  employee_id: uuid("employee_id").references(() => employees.id, { onDelete: "set null" }),
  month_label: text("month_label").notNull(),
  month_key: text("month_key").notNull().default(""),
  employee_name: text("employee_name").notNull(),
  uan_number: text("uan_number").default(""),
  esic_ip_number: text("esic_ip_number").default(""),
  working_days: numeric("working_days", { precision: 6, scale: 2 }).notNull().default("30"),
  paid_days: numeric("paid_days", { precision: 6, scale: 2 }).notNull().default("30"),
  ncp_days: numeric("ncp_days", { precision: 6, scale: 2 }).notNull().default("0"),
  basic_earned: numeric("basic_earned", { precision: 14, scale: 2 }).notNull().default("0"),
  hra_earned: numeric("hra_earned", { precision: 14, scale: 2 }).notNull().default("0"),
  other_earned: numeric("other_earned", { precision: 14, scale: 2 }).notNull().default("0"),
  overtime_pay: numeric("overtime_pay", { precision: 14, scale: 2 }).notNull().default("0"),
  gross_salary: numeric("gross_salary", { precision: 14, scale: 2 }).notNull().default("0"),
  epf_employee: numeric("epf_employee", { precision: 14, scale: 2 }).notNull().default("0"),
  epf_employer: numeric("epf_employer", { precision: 14, scale: 2 }).notNull().default("0"),
  eps_employer: numeric("eps_employer", { precision: 14, scale: 2 }).notNull().default("0"),
  epf_admin_charges: numeric("epf_admin_charges", { precision: 14, scale: 2 }).notNull().default("0"),
  esi_employee: numeric("esi_employee", { precision: 14, scale: 2 }).notNull().default("0"),
  esi_employer: numeric("esi_employer", { precision: 14, scale: 2 }).notNull().default("0"),
  professional_tax: numeric("professional_tax", { precision: 12, scale: 2 }).notNull().default("0"),
  tds_deducted: numeric("tds_deducted", { precision: 12, scale: 2 }).notNull().default("0"),
  net_pay: numeric("net_pay", { precision: 14, scale: 2 }).notNull().default("0"),
  challan_status: text("challan_status").notNull().default("POSTED"), // POSTED | ECR_READY | FILED | PAID
  voucher_id: uuid("voucher_id").references(() => vouchers.id, { onDelete: "set null" }),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * SAP MM / Tally Inventory Master & Valuation (Branch-scoped stock with Unit Lock)
 */
export const inventoryItems = pgTable("inventory_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  unit_id: uuid("unit_id").references(() => unitMasters.id, { onDelete: "set null" }),
  additional_unit_id: uuid("additional_unit_id").references(() => unitMasters.id, {
    onDelete: "set null",
  }),
  stock_group_id: uuid("stock_group_id").references(() => stockGroups.id, { onDelete: "set null" }),
  stock_category_id: uuid("stock_category_id").references(() => stockCategories.id, {
    onDelete: "set null",
  }),
  default_godown_id: uuid("default_godown_id").references(() => godowns.id, {
    onDelete: "set null",
  }),
  sku: text("sku").notNull(),
  name: text("name").notNull(),
  stock_group_name: text("stock_group_name").notNull().default(""),
  stock_category_name: text("stock_category_name").notNull().default(""),
  hsn_code: text("hsn_code").notNull().default("8471"),
  hsn_history: text("hsn_history").notNull().default("[]"), // [{effectiveFrom:"YYYY-MM-DD", hsnCode:"8471"}]
  gst_rate: numeric("gst_rate", { precision: 5, scale: 2 }).notNull().default("18"),
  gst_rate_history: text("gst_rate_history").notNull().default("[]"), // [{effectiveFrom:"YYYY-MM-DD", gstRate:18}]
  description: text("description").default(""),
  image_url: text("image_url").default(""),
  unit: text("unit").notNull().default("NOS"),
  extra_units: text("extra_units").notNull().default("[]"), // JSON array of independent units e.g. ["KG","CBM"]
  conversion_numerator: numeric("conversion_numerator", { precision: 14, scale: 4 }).notNull().default("1"),
  conversion_denominator: numeric("conversion_denominator", { precision: 14, scale: 4 }).notNull().default("1"),
  is_unit_locked: boolean("is_unit_locked").notNull().default(false), // Flipped true once any voucher/movement references item
  is_batchwise_on: boolean("is_batchwise_on").notNull().default(false),
  costing_method: text("costing_method").notNull().default("Avg. Cost"),
  valuation_method: text("valuation_method").notNull().default("WEIGHTED_AVG"),
  qty_on_hand: numeric("qty_on_hand", { precision: 22, scale: 4 }).notNull().default("0"),
  avg_cost: numeric("avg_cost", { precision: 22, scale: 4 }).notNull().default("0"),
  rate_history: text("rate_history").notNull().default("[]"), // [{effectiveFrom:"YYYY-MM-DD", rate:1250, source:"alter|purchase|sales"}]
  reorder_level: numeric("reorder_level", { precision: 14, scale: 2 }).notNull().default("5"),
  effective_from: text("effective_from").notNull().default(""),
  tally_original_name: text("tally_original_name").notNull().default(""),
  tally_guid: text("tally_guid").notNull().default(""),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * SAP Material Movements (Purchase Inward, Sales Outward, Stock Journal, Physical Stock, Godown Transfer)
 */
export const inventoryMovements = pgTable("inventory_movements", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  item_id: uuid("item_id")
    .notNull()
    .references(() => inventoryItems.id, { onDelete: "cascade" }),
  voucher_id: uuid("voucher_id").references(() => vouchers.id, { onDelete: "set null" }),
  godown_id: uuid("godown_id").references(() => godowns.id, { onDelete: "set null" }),
  godown_name: text("godown_name").notNull().default("Main Location"),
  destination_godown_name: text("destination_godown_name").notNull().default(""),
  batch_name: text("batch_name").notNull().default("Primary Batch"),
  movement_type: text("movement_type").notNull(), // INWARD | OUTWARD | TRANSFER_IN | TRANSFER_OUT | PHYSICAL_ADJUST
  unit_code: text("unit_code").notNull().default("NOS"),
  qty: numeric("qty", { precision: 22, scale: 4 }).notNull(),
  alt_qty: numeric("alt_qty", { precision: 22, scale: 4 }).notNull().default("0"),
  alt_unit_code: text("alt_unit_code").notNull().default(""),
  batch_phys_diff: numeric("batch_phys_diff", { precision: 22, scale: 4 }).notNull().default("0"),
  unit_quantities: text("unit_quantities").notNull().default("{}"), // JSON map of independent unit values e.g. {"PCS":1,"KG":5}
  unit_cost: numeric("unit_cost", { precision: 22, scale: 4 }).notNull().default("0"),
  rate_unit_code: text("rate_unit_code").notNull().default(""),
  total_value: numeric("total_value", { precision: 16, scale: 2 }).notNull().default("0"),
  currency_code: text("currency_code").notNull().default("INR"),
  exchange_rate: numeric("exchange_rate", { precision: 14, scale: 6 }).notNull().default("1"),
  forex_amount: numeric("forex_amount", { precision: 22, scale: 4 }).notNull().default("0"),
  assessable_value: numeric("assessable_value", { precision: 16, scale: 2 }).notNull().default("0"),
  movement_date: text("movement_date").notNull(),
  reference_note: text("reference_note").default(""),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * SAP Customer / Vendor Master Profiles (Bank, PAN, GSTIN, Credit Limit, Payment Terms)
 */
export const partyProfiles = pgTable("party_profiles", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id").references(() => entities.id, { onDelete: "set null" }),
  party_type: text("party_type").notNull().default("CUSTOMER"), // CUSTOMER | VENDOR | BOTH | LOAN_LENDER | LOAN_BORROWER | FIXED_ASSET | BANK_ACCOUNT | EXPENSE_HEAD
  party_code: text("party_code").notNull().default(""),
  group_ledger_name: text("group_ledger_name").notNull().default(""),
  name: text("name").notNull(),
  pan: text("pan").default(""),
  gstin: text("gstin").default(""),
  gst_registration_type: text("gst_registration_type").notNull().default("Regular"),
  country_of_residence: text("country_of_residence").notNull().default("India"),
  email: text("email").default(""),
  phone: text("phone").default(""),
  address: text("address").default(""),
  state: text("state").default(""),
  pincode: text("pincode").default(""),
  bank_name: text("bank_name").default(""),
  bank_account_no: text("bank_account_no").default(""),
  bank_ifsc: text("bank_ifsc").default(""),
  credit_limit: numeric("credit_limit", { precision: 16, scale: 2 }).notNull().default("500000"),
  payment_terms_days: integer("payment_terms_days").notNull().default(30),
  maintain_bill_by_bill: boolean("maintain_bill_by_bill").notNull().default(true),
  msme_enterprise_type: text("msme_enterprise_type").notNull().default("Unknown"), // Unknown | Micro | Small | Medium | Non-MSME
  udyam_reg_no: text("udyam_reg_no").notNull().default(""),
  msme_activity_type: text("msme_activity_type").notNull().default(""),
  tally_original_name: text("tally_original_name").notNull().default(""), // Manufacturing | Services | Traders
  credit_status: text("credit_status").notNull().default("ACTIVE"), // ACTIVE | HOLD | BLOCKED
  tds_applicable: boolean("tds_applicable").notNull().default(false),
  tcs_applicable: boolean("tcs_applicable").notNull().default(false),
  interest_rate_pct: numeric("interest_rate_pct", { precision: 6, scale: 2 }).notNull().default("0"),
  charge_interest: boolean("charge_interest").notNull().default(false),
  loan_principal: numeric("loan_principal", { precision: 16, scale: 2 }).notNull().default("0"),
  next_due_date: text("next_due_date").default(""),
  tally_guid: text("tally_guid").notNull().default(""),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Centralized ML Orchestrator & Domain Model Parameter Registry
 */
export const mlModelRegistry = pgTable("ml_model_registry", {
  id: uuid("id").defaultRandom().primaryKey(),
  model_key: text("model_key").notNull(), // income_tax_ml | gst_ml | tds_ml | tcs_ml | hsn_ml | central_orchestrator
  version: integer("version").notNull().default(1),
  parameters_json: text("parameters_json").notNull().default("{}"),
  parameters_jsonb: jsonb("parameters_jsonb").$type<Record<string, unknown>>().notNull().default({}),
  accuracy_score: numeric("accuracy_score", { precision: 5, scale: 4 }).notNull().default("0.9200"),
  samples_trained: integer("samples_trained").notNull().default(0),
  last_tuned_at: timestamp("last_tuned_at", { withTimezone: true }).notNull().defaultNow(),
  tuning_window: text("tuning_window").notNull().default("00:00-08:00 IST"),
});

/**
 * Bank Statement Import Suspense Staging
 */
export const bankSuspenseEntries = pgTable("bank_suspense_entries", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  txn_date: text("txn_date").notNull(),
  description: text("description").notNull(),
  debit: numeric("debit", { precision: 16, scale: 2 }).notNull().default("0"),
  credit: numeric("credit", { precision: 16, scale: 2 }).notNull().default("0"),
  source_format: text("source_format").notNull().default("CSV_EXCEL"),
  target_account_id: uuid("target_account_id").references(() => chartOfAccounts.id, {
    onDelete: "set null",
  }),
  reconciled_voucher_id: uuid("reconciled_voucher_id").references(() => vouchers.id, {
    onDelete: "set null",
  }),
  status: text("status").notNull().default("SUSPENSE"), // SUSPENSE | RECONCILED
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Opt-in Manufacturing: Bill of Materials (BOM) & Process Stage Recipes
 */
export const manufacturingBoms = pgTable("manufacturing_boms", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  bom_code: text("bom_code").notNull(),
  finished_product_name: text("finished_product_name").notNull(),
  finished_unit: text("finished_unit").notNull().default("NOS"),
  components_json: text("components_json").notNull().default("[]"), // [{itemName, qty, unit, rate}]
  process_stages_json: text("process_stages_json").notNull().default("[]"), // ["Cutting","Assembly","QC"]
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Opt-in Manufacturing Orders: Process-by-Process, Job Work & Batch-wise Ledger Entries
 */
export const manufacturingOrders = pgTable("manufacturing_orders", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  bom_id: uuid("bom_id").references(() => manufacturingBoms.id, { onDelete: "set null" }),
  order_no: text("order_no").notNull(),
  order_mode: text("order_mode").notNull().default("PROCESS"), // PROCESS | JOB_WORK | BATCH
  batch_no: text("batch_no").default(""),
  job_worker_name: text("job_worker_name").default(""),
  process_stage: text("process_stage").notNull().default("Finished"),
  output_qty: numeric("output_qty", { precision: 14, scale: 3 }).notNull().default("1"),
  raw_material_cost: numeric("raw_material_cost", { precision: 14, scale: 2 }).notNull().default("0"),
  conversion_cost: numeric("conversion_cost", { precision: 14, scale: 2 }).notNull().default("0"),
  status: text("status").notNull().default("POSTED"),
  voucher_id: uuid("voucher_id").references(() => vouchers.id, { onDelete: "set null" }),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const developerCredentials = pgTable("developer_credentials", {
  id: uuid("id").defaultRandom().primaryKey(),
  dev_id: text("dev_id").notNull().unique(),
  display_name: text("display_name").notNull().default("Lead Developer"),
  password_hash: text("password_hash").notNull(),
  role: text("role").notNull().default("LEAD_DEVELOPER"),
  is_active: boolean("is_active").notNull().default(true),
  last_login_at: timestamp("last_login_at", { withTimezone: true }),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const gstinDirectoryCache = pgTable("gstin_directory_cache", {
  gstin: text("gstin").primaryKey(),
  trade_name: text("trade_name").notNull().default(""),
  legal_name: text("legal_name").notNull().default(""),
  address: text("address").notNull().default(""),
  state_code: text("state_code").notNull().default(""),
  state_name: text("state_name").notNull().default(""),
  pincode: text("pincode").notNull().default(""),
  pan: text("pan").notNull().default(""),
  status: text("status").notNull().default("Active"),
  taxpayer_type: text("taxpayer_type").notNull().default(""),
  updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const entityGstRegistrations = pgTable("entity_gst_registrations", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  label: text("label").notNull().default("Primary Registration"),
  state_name: text("state_name").notNull().default("Maharashtra"),
  state_code: text("state_code").notNull().default("27"),
  address_type: text("address_type").notNull().default("Primary"),
  registration_type: text("registration_type").notNull().default("Regular"), // Regular | Composition | Regular - SEZ
  assessee_other_territory: boolean("assessee_other_territory").notNull().default(false),
  gstin: text("gstin").notNull(),
  periodicity_gstr1: text("periodicity_gstr1").notNull().default("Monthly"), // Monthly | Quarterly
  gst_username: text("gst_username").notNull().default(""),
  filing_mode: text("filing_mode").notNull().default("EVC"), // EVC | DSC
  einvoice_applicable: boolean("einvoice_applicable").notNull().default(false),
  eway_applicable: boolean("eway_applicable").notNull().default(true),
  eway_applicable_from: text("eway_applicable_from").notNull().default("2026-04-01"),
  eway_intrastate: boolean("eway_intrastate").notNull().default(true),
  eway_threshold_limit: numeric("eway_threshold_limit", { precision: 14, scale: 2 }).notNull().default("50000"),
  eway_dispatch_from: text("eway_dispatch_from").notNull().default("Primary"),
  hsn_min_length: integer("hsn_min_length").notNull().default(4),
  is_primary: boolean("is_primary").notNull().default(false),
  status: text("status").notNull().default("Active"), // Active | Inactive | Cancelled
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const companyBudgets = pgTable("company_budgets", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id").references(() => entities.id, { onDelete: "cascade" }), // null = consolidated group budget
  name: text("name").notNull(),
  from_date: text("from_date").notNull().default("2026-04-01"),
  to_date: text("to_date").notNull().default("2027-03-31"),
  target_type: text("target_type").notNull().default("GROUP"), // GROUP | LEDGER
  target_name: text("target_name").notNull(),
  budget_amount: numeric("budget_amount", { precision: 16, scale: 2 }).notNull().default("0"),
  alert_threshold_pct: numeric("alert_threshold_pct", { precision: 5, scale: 2 }).notNull().default("90"),
  notes: text("notes").notNull().default(""),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const costCategories = pgTable("cost_categories", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id").references(() => entities.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  allocate_revenue: boolean("allocate_revenue").notNull().default(true),
  allocate_non_revenue: boolean("allocate_non_revenue").notNull().default(false),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const costCenterClasses = pgTable("cost_center_classes", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id").references(() => entities.id, { onDelete: "cascade" }),
  class_name: text("class_name").notNull(),
  category_name: text("category_name").notNull().default("Primary Cost Category"),
  allocations_json: text("allocations_json").notNull().default("[]"), // [{costCenterId, costCenterName, pct}]
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const xmlImportJobs = pgTable("xml_import_jobs", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id").references(() => entities.id, { onDelete: "set null" }),
  target_mode: text("target_mode").notNull().default("AUTO_CREATE"), // AUTO_CREATE | EXISTING
  entity_role: text("entity_role").notNull().default("SUBSIDIARY"),
  parent_entity_id: uuid("parent_entity_id").references(() => entities.id, { onDelete: "set null" }),
  company_name_override: text("company_name_override").notNull().default(""),
  company_code_override: text("company_code_override").notNull().default(""),
  source_file_name: text("source_file_name").notNull(),
  file_path: text("file_path").notNull(),
  file_size_bytes: bigint("file_size_bytes", { mode: "number" }).notNull().default(0),
  delete_file_after: boolean("delete_file_after").notNull().default(false),
  merge_godowns_to_one: boolean("merge_godowns_to_one").notNull().default(true),
  sync_profile_from_xml: boolean("sync_profile_from_xml").notNull().default(true),
  status: text("status").notNull().default("QUEUED"), // QUEUED | RUNNING | COMPLETED | FAILED
  phase: text("phase").notNull().default("QUEUED"), // QUEUED | COPYING_TO_SERVER | PHASE_1_MASTERS | PHASE_2_TRANSACTIONS | FINALIZING | COMPLETED | FAILED
  progress_pct: integer("progress_pct").notNull().default(0),
  masters_count: integer("masters_count").notNull().default(0),
  vouchers_total: integer("vouchers_total").notNull().default(0),
  vouchers_processed: integer("vouchers_processed").notNull().default(0),
  imbalanced_count: integer("imbalanced_count").notNull().default(0),
  error_message: text("error_message").notNull().default(""),
  summary_json: text("summary_json").notNull().default("{}"),
  summary_jsonb: jsonb("summary_jsonb").$type<Record<string, unknown>>().notNull().default({}),
  created_by: text("created_by").notNull().default(""),
  started_at: timestamp("started_at", { withTimezone: true }),
  completed_at: timestamp("completed_at", { withTimezone: true }),
  updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const gstPortalApiSnapshots = pgTable("gst_portal_api_snapshots", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id").references(() => tenants.id, { onDelete: "set null" }),
  entity_id: uuid("entity_id").references(() => entities.id, { onDelete: "set null" }),
  gstin: text("gstin").notNull().default(""),
  return_type: text("return_type").notNull().default(""),
  ret_period: text("ret_period").notNull().default(""),
  action_name: text("action_name").notNull().default(""),
  api_path: text("api_path").notNull(),
  http_method: text("http_method").notNull().default("POST"),
  http_status: integer("http_status").notNull().default(0),
  ok: boolean("ok").notNull().default(false),
  is_test_mode: boolean("is_test_mode").notNull().default(false),
  target_ref: text("target_ref").notNull().default(""),
  payload_sha256: text("payload_sha256").notNull().default(""),
  request_meta_json: jsonb("request_meta_json").$type<Record<string, unknown>>().notNull().default({}),
  response_json: jsonb("response_json").$type<Record<string, unknown>>().notNull().default({}),
  parsed_rows_count: integer("parsed_rows_count").notNull().default(0),
  actor_user_id: text("actor_user_id").notNull().default(""),
  actor_email: text("actor_email").notNull().default(""),
  source_route: text("source_route").notNull().default(""),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const gstApiUsageLogs = pgTable("gst_api_usage_logs", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id").references(() => tenants.id, { onDelete: "set null" }),
  entity_id: uuid("entity_id").references(() => entities.id, { onDelete: "set null" }),
  actor_user_id: text("actor_user_id").notNull().default(""),
  actor_email: text("actor_email").notNull().default(""),
  provider: text("provider").notNull().default("gstinapi.in"),
  action_name: text("action_name").notNull().default(""),
  api_path: text("api_path").notNull(),
  http_method: text("http_method").notNull().default("GET"),
  http_status: integer("http_status").notNull().default(0),
  ok: boolean("ok").notNull().default(false),
  is_test_mode: boolean("is_test_mode").notNull().default(false),
  is_cache_hit: boolean("is_cache_hit").notNull().default(false),
  is_billable: boolean("is_billable").notNull().default(false),
  credits_used: numeric("credits_used", { precision: 10, scale: 2 }).notNull().default("0"),
  credit_rate_inr: numeric("credit_rate_inr", { precision: 10, scale: 4 }).notNull().default("0.5000"),
  cost_inr: numeric("cost_inr", { precision: 12, scale: 4 }).notNull().default("0"),
  credit_source: text("credit_source").notNull().default("ESTIMATED_DOCS"),
  attempts: integer("attempts").notNull().default(1),
  latency_ms: integer("latency_ms").notNull().default(0),
  target_ref: text("target_ref").notNull().default(""),
  api_key_source: text("api_key_source").notNull().default("PLATFORM_ENV"),
  error_message: text("error_message").notNull().default(""),
  source_route: text("source_route").notNull().default(""),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type Tenant = typeof tenants.$inferSelect;
export type Entity = typeof entities.$inferSelect;
export type EntityGstRegistration = typeof entityGstRegistrations.$inferSelect;
export type CompanyBudget = typeof companyBudgets.$inferSelect;
export type CostCategory = typeof costCategories.$inferSelect;
export type CostCenterClass = typeof costCenterClasses.$inferSelect;
export type XmlImportJob = typeof xmlImportJobs.$inferSelect;
export type TenantMember = typeof tenantMembers.$inferSelect;
export type AccountGroup = typeof accountGroups.$inferSelect;
export type GlAccount = typeof chartOfAccounts.$inferSelect;
export type UnitMaster = typeof unitMasters.$inferSelect;
export type Godown = typeof godowns.$inferSelect;
export type StockGroup = typeof stockGroups.$inferSelect;
export type StockCategory = typeof stockCategories.$inferSelect;
export type VoucherTypeMaster = typeof voucherTypes.$inferSelect;
export type CostCenter = typeof costCenters.$inferSelect;
export type Voucher = typeof vouchers.$inferSelect;
export type JournalLine = typeof journalLines.$inferSelect;
export type VoucherInventoryLine = typeof voucherInventoryLines.$inferSelect;
export type BillAllocation = typeof billAllocations.$inferSelect;
export type BankAllocation = typeof bankAllocations.$inferSelect;
export type GstPortalRecord = typeof gstPortalRecords.$inferSelect;
export type CloudStorageConnection = typeof cloudStorageConnections.$inferSelect;
export type VoucherAttachment = typeof voucherAttachments.$inferSelect;
export type MasterDocument = typeof masterDocuments.$inferSelect;
export type ImportDocumentArchive = typeof importDocumentArchives.$inferSelect;
export type TdsChallan = typeof tdsChallans.$inferSelect;
export type Employee = typeof employees.$inferSelect;
export type AttendanceLog = typeof attendanceLogs.$inferSelect;
export type PayrollRun = typeof payrollRuns.$inferSelect;
export type InventoryItem = typeof inventoryItems.$inferSelect;
export type InventoryMovement = typeof inventoryMovements.$inferSelect;
export type PartyProfile = typeof partyProfiles.$inferSelect;
export type MlModelRecord = typeof mlModelRegistry.$inferSelect;
export type BankSuspenseEntry = typeof bankSuspenseEntries.$inferSelect;
export type ManufacturingBom = typeof manufacturingBoms.$inferSelect;
export type ManufacturingOrder = typeof manufacturingOrders.$inferSelect;
export type DeveloperCredential = typeof developerCredentials.$inferSelect;
export type KeyManagerialPerson = typeof keyManagerialPersons.$inferSelect;
export type EntityShareholder = typeof entityShareholders.$inferSelect;
export type ShareholdingPatternHistory = typeof shareholdingPatternHistory.$inferSelect;
export type GstApiUsageLog = typeof gstApiUsageLogs.$inferSelect;
