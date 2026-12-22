import {
  bigint,
  boolean,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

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
  base_currency: text("base_currency").notNull().default("INR"),
  fiscal_year: text("fiscal_year").notNull().default("FY 2026-27"),
  books_beginning_from: text("books_beginning_from").notNull().default("2026-04-01"),
  financial_year_start: text("financial_year_start").notNull().default("2026-04-01"),
  financial_year_end: text("financial_year_end").notNull().default("2027-03-31"),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Level 2: Company / Entity / Branch Level (GST vs Non-GST)
 * Unlimited entities/companies per tenant with independent GSTIN & compliance toggles.
 */
export const entities = pgTable("entities", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  company_code: text("company_code").notNull(),
  name: text("name").notNull(),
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
  can_create_voucher: boolean("can_create_voucher").notNull().default(true),
  can_post_voucher: boolean("can_post_voucher").notNull().default(true),
  can_delete_voucher: boolean("can_delete_voucher").notNull().default(false),
  can_view_consolidated: boolean("can_view_consolidated").notNull().default(true),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * SAP Chart of Accounts / GL Masters
 */
export const chartOfAccounts = pgTable("chart_of_accounts", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id").references(() => entities.id, { onDelete: "cascade" }),
  gl_code: text("gl_code").notNull(),
  name: text("name").notNull(),
  account_group: text("account_group").notNull(), // ASSET | LIABILITY | EQUITY | REVENUE | EXPENSE
  sub_group: text("sub_group").notNull().default("General"),
  tds_section: text("tds_section").default(""),
  tds_rate: numeric("tds_rate", { precision: 5, scale: 2 }).notNull().default("0"),
  opening_balance: numeric("opening_balance", { precision: 14, scale: 2 }).notNull().default("0"),
  effective_from: text("effective_from").notNull().default(""),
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
 * Double-Entry Accounting Vouchers (Sales, Purchase, Expense, Journal, Inter-Branch, Payroll)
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
  voucher_type: text("voucher_type").notNull(), // SALES | PURCHASE | EXPENSE | JOURNAL | INTER_BRANCH | PAYROLL
  posting_date: text("posting_date").notNull(),
  effective_date: text("effective_date").notNull().default(""),
  supplier_invoice_no: text("supplier_invoice_no").notNull().default(""),
  supplier_invoice_date: text("supplier_invoice_date").notNull().default(""),
  narration: text("narration").notNull().default(""),
  party_name: text("party_name").notNull().default(""),
  party_gstin: text("party_gstin").default(""),
  taxable_amount: numeric("taxable_amount", { precision: 14, scale: 2 }).notNull().default("0"),
  gst_amount: numeric("gst_amount", { precision: 14, scale: 2 }).notNull().default("0"),
  tds_amount: numeric("tds_amount", { precision: 14, scale: 2 }).notNull().default("0"),
  total_amount: numeric("total_amount", { precision: 14, scale: 2 }).notNull().default("0"),
  eway_bill_no: text("eway_bill_no").default(""),
  from_pincode: text("from_pincode").default(""),
  to_pincode: text("to_pincode").default(""),
  distance_km: integer("distance_km"),
  irn_no: text("irn_no").default(""),
  due_date: text("due_date").default(""),
  payment_terms_days: integer("payment_terms_days").notNull().default(30),
  paid_amount: numeric("paid_amount", { precision: 14, scale: 2 }).notNull().default("0"),
  payment_status: text("payment_status").notNull().default("OPEN"), // OPEN | PARTIAL | PAID
  status: text("status").notNull().default("POSTED"), // POSTED | DRAFT | REVERSED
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
  debit: numeric("debit", { precision: 14, scale: 2 }).notNull().default("0"),
  credit: numeric("credit", { precision: 14, scale: 2 }).notNull().default("0"),
  hsn_code: text("hsn_code").default(""),
  gst_rate: numeric("gst_rate", { precision: 5, scale: 2 }).default("0"),
  is_rcm: boolean("is_rcm").notNull().default(false),
  item_description: text("item_description").default(""),
  description: text("description").notNull().default(""),
});

/**
 * Multi-Cloud BYOS (Bring Your Own Storage) OAuth Connections
 * Customers link their own Google Drive, OneDrive, or Dropbox at account/tenant setup.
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
 * Customer files live in Customer Google Drive / OneDrive / Dropbox (or Share URL);
 * System exports / reports can reference Neon Object Storage (NEON_S3).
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
  section_code: text("section_code").notNull(), // 194C | 194J | 194H | 192 | 206C
  pan: text("pan").notNull().default(""),
  deductee_name: text("deductee_name").notNull(),
  gross_amount: numeric("gross_amount", { precision: 14, scale: 2 }).notNull().default("0"),
  tds_amount: numeric("tds_amount", { precision: 14, scale: 2 }).notNull().default("0"),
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
 * SAP MM Inventory Master & Valuation (Branch-scoped stock)
 */
export const inventoryItems = pgTable("inventory_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenant_id: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id, { onDelete: "cascade" }),
  sku: text("sku").notNull(),
  name: text("name").notNull(),
  hsn_code: text("hsn_code").notNull().default("8471"),
  hsn_history: text("hsn_history").notNull().default("[]"), // [{effectiveFrom:"YYYY-MM-DD", hsnCode:"8471"}]
  gst_rate: numeric("gst_rate", { precision: 5, scale: 2 }).notNull().default("18"),
  gst_rate_history: text("gst_rate_history").notNull().default("[]"), // [{effectiveFrom:"YYYY-MM-DD", gstRate:18}]
  description: text("description").default(""),
  image_url: text("image_url").default(""),
  unit: text("unit").notNull().default("NOS"),
  extra_units: text("extra_units").notNull().default("[]"), // JSON array of independent units e.g. ["KG","CBM"]
  valuation_method: text("valuation_method").notNull().default("WEIGHTED_AVG"),
  qty_on_hand: numeric("qty_on_hand", { precision: 14, scale: 2 }).notNull().default("0"),
  avg_cost: numeric("avg_cost", { precision: 14, scale: 2 }).notNull().default("0"),
  rate_history: text("rate_history").notNull().default("[]"), // [{effectiveFrom:"YYYY-MM-DD", rate:1250, source:"alter|purchase|sales"}]
  reorder_level: numeric("reorder_level", { precision: 14, scale: 2 }).notNull().default("5"),
  effective_from: text("effective_from").notNull().default(""),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * SAP Material Movements (Purchase Inward, Sales Outward, Inter-Branch Stock Transfer)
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
  movement_type: text("movement_type").notNull(), // INWARD | OUTWARD | TRANSFER_IN | TRANSFER_OUT
  qty: numeric("qty", { precision: 14, scale: 2 }).notNull(),
  unit_quantities: text("unit_quantities").notNull().default("{}"), // JSON map of independent unit values e.g. {"PCS":1,"KG":5,"CBM":0.4}
  unit_cost: numeric("unit_cost", { precision: 14, scale: 2 }).notNull().default("0"),
  total_value: numeric("total_value", { precision: 14, scale: 2 }).notNull().default("0"),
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
  email: text("email").default(""),
  phone: text("phone").default(""),
  address: text("address").default(""),
  state: text("state").default(""),
  pincode: text("pincode").default(""),
  bank_name: text("bank_name").default(""),
  bank_account_no: text("bank_account_no").default(""),
  bank_ifsc: text("bank_ifsc").default(""),
  credit_limit: numeric("credit_limit", { precision: 14, scale: 2 }).notNull().default("500000"),
  payment_terms_days: integer("payment_terms_days").notNull().default(30),
  credit_status: text("credit_status").notNull().default("ACTIVE"), // ACTIVE | HOLD | BLOCKED
  tds_applicable: boolean("tds_applicable").notNull().default(false),
  tcs_applicable: boolean("tcs_applicable").notNull().default(false),
  interest_rate_pct: numeric("interest_rate_pct", { precision: 6, scale: 2 }).notNull().default("0"),
  charge_interest: boolean("charge_interest").notNull().default(false),
  loan_principal: numeric("loan_principal", { precision: 14, scale: 2 }).notNull().default("0"),
  next_due_date: text("next_due_date").default(""),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Centralized ML Orchestrator & Domain Model Parameter Registry
 * Stores calibrated weights, confidence thresholds, and nightly retraining logs (00:00-08:00 IST).
 */
export const mlModelRegistry = pgTable("ml_model_registry", {
  id: uuid("id").defaultRandom().primaryKey(),
  model_key: text("model_key").notNull(), // income_tax_ml | gst_ml | tds_ml | tcs_ml | hsn_ml | central_orchestrator
  version: integer("version").notNull().default(1),
  parameters_json: text("parameters_json").notNull().default("{}"),
  accuracy_score: numeric("accuracy_score", { precision: 5, scale: 4 }).notNull().default("0.9200"),
  samples_trained: integer("samples_trained").notNull().default(0),
  last_tuned_at: timestamp("last_tuned_at", { withTimezone: true }).notNull().defaultNow(),
  tuning_window: text("tuning_window").notNull().default("00:00-08:00 IST"),
});

/**
 * Bank Statement Import Suspense Staging (PDF / Excel / CSV / JPG -> Suspense -> User-Selected GL)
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
  debit: numeric("debit", { precision: 14, scale: 2 }).notNull().default("0"),
  credit: numeric("credit", { precision: 14, scale: 2 }).notNull().default("0"),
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

export type Tenant = typeof tenants.$inferSelect;
export type Entity = typeof entities.$inferSelect;
export type TenantMember = typeof tenantMembers.$inferSelect;
export type GlAccount = typeof chartOfAccounts.$inferSelect;
export type CostCenter = typeof costCenters.$inferSelect;
export type Voucher = typeof vouchers.$inferSelect;
export type JournalLine = typeof journalLines.$inferSelect;
export type CloudStorageConnection = typeof cloudStorageConnections.$inferSelect;
export type VoucherAttachment = typeof voucherAttachments.$inferSelect;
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
