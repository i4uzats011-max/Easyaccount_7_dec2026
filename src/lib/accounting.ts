import "server-only";
import { and, desc, eq, getTableColumns, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import {
  accountGroups,
  billAllocations,
  chartOfAccounts,
  costCenters,
  db,
  entities,
  godowns,
  inventoryItems,
  inventoryMovements,
  journalLines,
  manufacturingBoms,
  manufacturingOrders,
  partyProfiles,
  payrollRuns,
  pool,
  stockCategories,
  stockGroups,
  tdsChallans,
  tenantMembers,
  tenants,
  unitMasters,
  voucherAttachments,
  voucherInventoryLines,
  vouchers,
  voucherTypes,
} from "@/db";
import { decryptSecret, maskSecret } from "@/lib/crypto";
import type { EntityFeatureFlags } from "@/lib/features";
import { verifyGstinChecksum } from "@/lib/gstin-utils";
import { evaluateStatutoryTaxAnd180DayExceptions } from "@/lib/tax-audit-exceptions";
import { buildPresetPermissions, resolveMemberPermissions } from "@/lib/rbac-permissions";

export const CORE_SAP_GL_ACCOUNTS = [
  { gl_code: "100100", name: "Cash in Hand", account_group: "ASSET", sub_group: "Cash-in-Hand" },
  { gl_code: "100200", name: "Bank Current Account", account_group: "ASSET", sub_group: "Bank Accounts" },
  { gl_code: "110100", name: "Sundry Debtors (AR)", account_group: "ASSET", sub_group: "Sundry Debtors" },
  { gl_code: "190100", name: "Inter-Branch Control A/c", account_group: "ASSET", sub_group: "Inter-Company" },
  { gl_code: "190200", name: "Bank Reconciliation Suspense A/c", account_group: "ASSET", sub_group: "Suspense & BRS" },
  { gl_code: "200100", name: "Sundry Creditors (AP)", account_group: "LIABILITY", sub_group: "Sundry Creditors" },
  { gl_code: "300100", name: "Owner Capital Account", account_group: "EQUITY", sub_group: "Capital Account" },
  { gl_code: "300200", name: "Profit & Loss Account", account_group: "EQUITY", sub_group: "Reserves & Surplus" },
  { gl_code: "400100", name: "Sales & Operating Revenue", account_group: "REVENUE", sub_group: "Sales Accounts" },
  { gl_code: "500100", name: "Purchases & Direct Cost", account_group: "EXPENSE", sub_group: "Purchase Accounts" },
  { gl_code: "510100", name: "Operating & Admin Expenses", account_group: "EXPENSE", sub_group: "Indirect Expenses" },
] as const;

export const DEFAULT_UNIT_MASTERS = [
  { symbol: "PCS", formal_name: "Pieces", uqc_code: "PCS-PIECES", decimal_places: 2 },
  { symbol: "KGS", formal_name: "Kilograms", uqc_code: "KGS-KILOGRAMS", decimal_places: 4 },
  { symbol: "NOS", formal_name: "Numbers", uqc_code: "NOS-NUMBERS", decimal_places: 2 },
  { symbol: "BOX", formal_name: "Boxes", uqc_code: "BOX-BOX", decimal_places: 2 },
  { symbol: "SET", formal_name: "Sets", uqc_code: "SET-SETS", decimal_places: 2 },
  { symbol: "MTR", formal_name: "Metres", uqc_code: "MTR-METRES", decimal_places: 2 },
] as const;

export const DEFAULT_VOUCHER_TYPES = [
  { name: "Sales", parent_type: "SALES", affects_stock: true, is_tax_invoice: true },
  { name: "Purchase", parent_type: "PURCHASE", affects_stock: true, is_tax_invoice: false },
  { name: "Receipt", parent_type: "RECEIPT", affects_stock: false, is_tax_invoice: false },
  { name: "Payment", parent_type: "PAYMENT", affects_stock: false, is_tax_invoice: false },
  { name: "Contra", parent_type: "CONTRA", affects_stock: false, is_tax_invoice: false },
  { name: "Journal", parent_type: "JOURNAL", affects_stock: false, is_tax_invoice: false },
  { name: "Credit Note", parent_type: "CREDIT_NOTE", affects_stock: true, is_tax_invoice: true },
  { name: "Debit Note", parent_type: "DEBIT_NOTE", affects_stock: true, is_tax_invoice: false },
  { name: "Stock Journal", parent_type: "STOCK_JOURNAL", affects_stock: true, is_tax_invoice: false },
  { name: "Physical Stock", parent_type: "PHYSICAL_STOCK", affects_stock: true, is_tax_invoice: false },
] as const;

export const GST_ELECTRONIC_LEDGERS = [
  { gl_code: "120100", name: "GST Electronic Credit Ledger (ITC)", account_group: "ASSET", sub_group: "GST Electronic Credit" },
  { gl_code: "120200", name: "GST Electronic Cash Ledger (PMT-06)", account_group: "ASSET", sub_group: "GST Electronic Cash" },
  { gl_code: "120300", name: "GST ITC Claiming / IMS Pending Ledger", account_group: "ASSET", sub_group: "GST Claiming" },
  { gl_code: "120400", name: "GST ITC Reversal & Reclaim Ledger (R42/43)", account_group: "ASSET", sub_group: "GST Reversal" },
  { gl_code: "120500", name: "GST RCM Electronic Credit Ledger", account_group: "ASSET", sub_group: "GST RCM Credit" },
  { gl_code: "210100", name: "GST Electronic Liability Register (Output)", account_group: "LIABILITY", sub_group: "GST Electronic Liability" },
  { gl_code: "210400", name: "GST Blocked Credit (Sec 17(5)) Ledger", account_group: "LIABILITY", sub_group: "GST Liability" },
  { gl_code: "210500", name: "GST RCM Liability Ledger (Sec 9(3)/9(4))", account_group: "LIABILITY", sub_group: "GST RCM Liability" },
] as const;

export const TDS_AUTO_LEDGERS = [
  {
    gl_code: "220100",
    name: "TDS Payable (194C / 194J / 194I / 194H / 194Q)",
    account_group: "LIABILITY",
    sub_group: "Duties & Taxes",
    tds_section: "194J",
    tds_rate: "10.00",
  },
] as const;

export const TCS_AUTO_LEDGERS = [
  {
    gl_code: "220150",
    name: "TCS Payable (206C(1) / ITA 2025 Sec 394)",
    account_group: "LIABILITY",
    sub_group: "Duties & Taxes",
    tds_section: "206C",
    tds_rate: "2.00",
  },
] as const;

export const PAYROLL_AUTO_LEDGERS = [
  { gl_code: "220400", name: "Salary & Wages Payable", account_group: "LIABILITY", sub_group: "Payroll" },
  { gl_code: "220200", name: "EPF & ESI Statutory Payable", account_group: "LIABILITY", sub_group: "Payroll" },
  { gl_code: "520100", name: "Payroll & Employee Benefits", account_group: "EXPENSE", sub_group: "Payroll" },
] as const;

export const MANUFACTURING_AUTO_LEDGERS = [
  { gl_code: "130200", name: "Finished Goods & WIP Stock A/c", account_group: "ASSET", sub_group: "Manufacturing WIP" },
  { gl_code: "530100", name: "Raw Material Consumption (BOM)", account_group: "EXPENSE", sub_group: "Manufacturing" },
  { gl_code: "530200", name: "Job Work & Conversion Charges", account_group: "EXPENSE", sub_group: "Job Work" },
] as const;

export const INCOME_TAX_AUTO_LEDGERS = [
  { gl_code: "120600", name: "Advance Income Tax & MAT Credit", account_group: "ASSET", sub_group: "Income Tax" },
  { gl_code: "220300", name: "Provision for Income Tax", account_group: "LIABILITY", sub_group: "Income Tax" },
] as const;

export async function ensureTenantAccess(
  tenantId: string,
  userId: string,
  userEmail?: string | null
) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId)) {
    return null;
  }
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  if (!tenant) return null;

  if (tenant.owner_user_id === userId) {
    return {
      tenant,
      role: "MASTER_ADMIN" as const,
      permissions: buildPresetPermissions("FULL", null),
    };
  }

  const membershipConditions = [eq(tenantMembers.user_id, userId)];
  if (userEmail) {
    membershipConditions.push(eq(tenantMembers.user_email, userEmail.toLowerCase()));
  }

  const [member] = await db
    .select()
    .from(tenantMembers)
    .where(and(eq(tenantMembers.tenant_id, tenantId), or(...membershipConditions)))
    .limit(1);

  if (!member) return null;

  return {
    tenant,
    role: member.role,
    permissions: resolveMemberPermissions(member),
  };
}

let erpSchemaEnsured = false;
let erpSchemaPromise: Promise<void> | null = null;

/**
 * Ensures all upgraded ERP tables, columns, and performance indexes exist in PostgreSQL
 * idempotently without breaking existing tenant data.
 */
export async function ensureErpSchemaReady() {
  if (erpSchemaEnsured) return;
  if (erpSchemaPromise) return erpSchemaPromise;
  erpSchemaPromise = (async () => {
  try {
    const pre = await pool.query(`
      SELECT
        EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname='idx_party_profiles_tenant_pan') AS has_pan_idx,
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema='public' AND table_name='voucher_inventory_lines' AND column_name='qty' AND numeric_precision >= 22
        ) AS has_wide_qty,
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema='public' AND table_name='vouchers' AND column_name='audit_status'
        ) AS has_audit_status,
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema='public' AND table_name='party_profiles' AND column_name='udyam_reg_no'
        ) AS has_msme_cols,
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema='public' AND table_name='bank_allocations' AND column_name='cpin'
        ) AS has_challan_cols,
        EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema='public' AND table_name='entity_gst_registrations'
        ) AS has_multi_gst,
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema='public' AND table_name='entities' AND column_name='cin_number'
        ) AS has_cin_col,
        EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema='public' AND table_name='company_budgets'
        ) AS has_budgets_tbl,
        EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema='public' AND table_name='cost_center_classes'
        ) AS has_cc_classes_tbl,
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema='public' AND table_name='inventory_items' AND column_name='tally_original_name'
        ) AS has_tally_orig_name,
        EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema='public' AND table_name='xml_import_jobs'
        ) AS has_xml_jobs_tbl,
        EXISTS (
          SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname='idx_vouchers_public_share_id'
        ) AS has_invoice_qr_idx,
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema='public' AND table_name='vouchers' AND column_name='eway_date'
        ) AS has_invoice_qr_cols
    `);
    if (
      pre.rows?.[0]?.has_pan_idx &&
      pre.rows?.[0]?.has_wide_qty &&
      pre.rows?.[0]?.has_audit_status &&
      pre.rows?.[0]?.has_msme_cols &&
      pre.rows?.[0]?.has_challan_cols &&
      pre.rows?.[0]?.has_multi_gst &&
      pre.rows?.[0]?.has_cin_col &&
      pre.rows?.[0]?.has_budgets_tbl &&
      pre.rows?.[0]?.has_cc_classes_tbl &&
      pre.rows?.[0]?.has_tally_orig_name &&
      pre.rows?.[0]?.has_xml_jobs_tbl &&
      pre.rows?.[0]?.has_invoice_qr_idx &&
      pre.rows?.[0]?.has_invoice_qr_cols
    ) {
      // Permanent Append-Only Edit Log & Deletion History + Granular RBAC Columns + pg_trgm Fuzzy Search
    try {
      await pool.query(`
        ALTER TABLE tenant_members ADD COLUMN IF NOT EXISTS display_name text NOT NULL DEFAULT '';
        ALTER TABLE tenant_members ADD COLUMN IF NOT EXISTS access_preset text NOT NULL DEFAULT 'FULL';
        ALTER TABLE tenant_members ADD COLUMN IF NOT EXISTS permissions_jsonb jsonb NOT NULL DEFAULT '{}'::jsonb;

        CREATE TABLE IF NOT EXISTS erp_audit_edit_log (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
          entity_id uuid REFERENCES entities(id) ON DELETE SET NULL,
          seq integer NOT NULL DEFAULT 0,
          action text NOT NULL,
          resource_type text NOT NULL,
          resource_id text NOT NULL,
          voucher_number text NOT NULL DEFAULT '',
          party_name text NOT NULL DEFAULT '',
          total_amount numeric(16,2) NOT NULL DEFAULT 0,
          actor_user_id text NOT NULL DEFAULT '',
          actor_email text NOT NULL DEFAULT '',
          summary text NOT NULL DEFAULT '',
          before_jsonb jsonb,
          after_jsonb jsonb,
          prev_hash text NOT NULL DEFAULT 'GENESIS',
          entry_hash text NOT NULL DEFAULT '',
          created_at timestamptz NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS idx_audit_edit_log_tenant_time
          ON erp_audit_edit_log (tenant_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_audit_edit_log_tenant_action
          ON erp_audit_edit_log (tenant_id, action, created_at DESC);

        CREATE EXTENSION IF NOT EXISTS pg_trgm;
        CREATE EXTENSION IF NOT EXISTS fuzzystrmatch;
        CREATE EXTENSION IF NOT EXISTS unaccent;
        CREATE INDEX IF NOT EXISTS idx_coa_name_trgm ON chart_of_accounts USING gin (name gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS idx_coa_glcode_trgm ON chart_of_accounts USING gin (gl_code gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS idx_parties_name_trgm ON party_profiles USING gin (name gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS idx_parties_gstin_trgm ON party_profiles USING gin (gstin gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS idx_items_name_trgm ON inventory_items USING gin (name gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS idx_items_hsn_trgm ON inventory_items USING gin (hsn_code gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS idx_vouchers_party_trgm ON vouchers USING gin (party_name gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS idx_vouchers_vchno_trgm ON vouchers USING gin (voucher_number gin_trgm_ops);

        CREATE TABLE IF NOT EXISTS master_documents (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
          entity_id uuid REFERENCES entities(id) ON DELETE SET NULL,
          master_kind text NOT NULL,
          master_id uuid NOT NULL,
          doc_label text NOT NULL DEFAULT 'Document',
          file_name text NOT NULL,
          mime_type text NOT NULL DEFAULT 'application/octet-stream',
          file_size bigint NOT NULL DEFAULT 0,
          provider text NOT NULL DEFAULT 'VPS_SERVER',
          storage_path text NOT NULL,
          uploaded_by text NOT NULL DEFAULT '',
          created_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_master_docs_tenant_target
          ON master_documents (tenant_id, master_kind, master_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_voucher_attachments_tenant_voucher
          ON voucher_attachments (tenant_id, voucher_id);
        ALTER TABLE voucher_attachments ADD COLUMN IF NOT EXISTS link_source text NOT NULL DEFAULT 'USER';
        CREATE INDEX IF NOT EXISTS idx_voucher_attachments_tenant_source
          ON voucher_attachments (tenant_id, link_source, voucher_id);

        CREATE TABLE IF NOT EXISTS gst_api_usage_logs (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          tenant_id uuid REFERENCES tenants(id) ON DELETE SET NULL,
          entity_id uuid REFERENCES entities(id) ON DELETE SET NULL,
          actor_user_id text NOT NULL DEFAULT '',
          actor_email text NOT NULL DEFAULT '',
          provider text NOT NULL DEFAULT 'gstinapi.in',
          action_name text NOT NULL DEFAULT '',
          api_path text NOT NULL,
          http_method text NOT NULL DEFAULT 'GET',
          http_status integer NOT NULL DEFAULT 0,
          ok boolean NOT NULL DEFAULT false,
          is_test_mode boolean NOT NULL DEFAULT false,
          is_cache_hit boolean NOT NULL DEFAULT false,
          is_billable boolean NOT NULL DEFAULT false,
          credits_used numeric(10,2) NOT NULL DEFAULT 0,
          credit_rate_inr numeric(10,4) NOT NULL DEFAULT 0.5000,
          cost_inr numeric(12,4) NOT NULL DEFAULT 0,
          credit_source text NOT NULL DEFAULT 'ESTIMATED_DOCS',
          attempts integer NOT NULL DEFAULT 1,
          latency_ms integer NOT NULL DEFAULT 0,
          target_ref text NOT NULL DEFAULT '',
          api_key_source text NOT NULL DEFAULT 'PLATFORM_ENV',
          error_message text NOT NULL DEFAULT '',
          source_route text NOT NULL DEFAULT '',
          created_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_gst_api_usage_created ON gst_api_usage_logs (created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_gst_api_usage_tenant ON gst_api_usage_logs (tenant_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_gst_api_usage_actor ON gst_api_usage_logs (actor_email, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_gst_api_usage_action ON gst_api_usage_logs (action_name, created_at DESC);
      `);
    } catch (rbacTrgmErr) {
      console.warn("[ensureErpSchemaReady audit/trgm optional skip]", rbacTrgmErr instanceof Error ? rbacTrgmErr.message : rbacTrgmErr);
    }

    erpSchemaEnsured = true;
      return;
    }
    await pool.query(`
      CREATE TABLE IF NOT EXISTS account_groups (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid REFERENCES entities(id) ON DELETE CASCADE,
        name text NOT NULL,
        parent_group_id uuid,
        parent_group_name text NOT NULL DEFAULT '',
        nature text NOT NULL DEFAULT 'ASSET',
        affects_gross_profit boolean NOT NULL DEFAULT false,
        is_revenue boolean NOT NULL DEFAULT false,
        is_deemed_positive boolean NOT NULL DEFAULT true,
        is_billwise_on boolean NOT NULL DEFAULT false,
        is_cost_centres_on boolean NOT NULL DEFAULT false,
        sort_position integer NOT NULL DEFAULT 500,
        tally_guid text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS unit_masters (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid REFERENCES entities(id) ON DELETE CASCADE,
        symbol text NOT NULL,
        formal_name text NOT NULL DEFAULT '',
        uqc_code text NOT NULL DEFAULT 'NOS-NUMBERS',
        decimal_places integer NOT NULL DEFAULT 2,
        is_simple_unit boolean NOT NULL DEFAULT true,
        base_unit_id uuid,
        conversion_factor numeric(14,4) NOT NULL DEFAULT 1,
        tally_guid text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS godowns (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
        name text NOT NULL,
        parent_godown_id uuid,
        parent_godown_name text NOT NULL DEFAULT '',
        is_external boolean NOT NULL DEFAULT false,
        boe_reference text NOT NULL DEFAULT '',
        tally_guid text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS stock_groups (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
        name text NOT NULL,
        parent_group_name text NOT NULL DEFAULT '',
        default_hsn_code text NOT NULL DEFAULT '',
        default_gst_rate numeric(5,2) NOT NULL DEFAULT 18,
        costing_method text NOT NULL DEFAULT 'Avg. Cost',
        valuation_method text NOT NULL DEFAULT 'Avg. Price',
        tally_guid text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS stock_categories (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
        name text NOT NULL,
        parent_category_name text NOT NULL DEFAULT '',
        tally_guid text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS voucher_types (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
        name text NOT NULL,
        parent_type text NOT NULL,
        mailing_name text NOT NULL DEFAULT '',
        prefix text NOT NULL DEFAULT '',
        numbering_method text NOT NULL DEFAULT 'Automatic',
        affects_stock boolean NOT NULL DEFAULT false,
        is_tax_invoice boolean NOT NULL DEFAULT false,
        is_optional_default boolean NOT NULL DEFAULT false,
        tally_guid text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now()
      );

      ALTER TABLE tenants ADD COLUMN IF NOT EXISTS parent_tenant_id uuid;
      ALTER TABLE tenants ADD COLUMN IF NOT EXISTS relationship_role text NOT NULL DEFAULT 'STANDALONE';
      ALTER TABLE entities ADD COLUMN IF NOT EXISTS parent_entity_id uuid;
      ALTER TABLE entities ADD COLUMN IF NOT EXISTS entity_role text NOT NULL DEFAULT 'STANDALONE';
      ALTER TABLE entities ADD COLUMN IF NOT EXISTS pan_number text NOT NULL DEFAULT '';
      ALTER TABLE entities ADD COLUMN IF NOT EXISTS relationship_note text NOT NULL DEFAULT '';
      ALTER TABLE entities ADD COLUMN IF NOT EXISTS cin_number text NOT NULL DEFAULT '';
      CREATE TABLE IF NOT EXISTS entity_gst_registrations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
        label text NOT NULL DEFAULT 'Primary Registration',
        state_name text NOT NULL DEFAULT 'Maharashtra',
        state_code text NOT NULL DEFAULT '27',
        address_type text NOT NULL DEFAULT 'Primary',
        registration_type text NOT NULL DEFAULT 'Regular',
        assessee_other_territory boolean NOT NULL DEFAULT false,
        gstin text NOT NULL,
        periodicity_gstr1 text NOT NULL DEFAULT 'Monthly',
        gst_username text NOT NULL DEFAULT '',
        filing_mode text NOT NULL DEFAULT 'EVC',
        einvoice_applicable boolean NOT NULL DEFAULT false,
        eway_applicable boolean NOT NULL DEFAULT true,
        eway_applicable_from text NOT NULL DEFAULT '2026-04-01',
        eway_intrastate boolean NOT NULL DEFAULT true,
        eway_threshold_limit numeric(14,2) NOT NULL DEFAULT 50000,
        eway_dispatch_from text NOT NULL DEFAULT 'Primary',
        hsn_min_length integer NOT NULL DEFAULT 4,
        is_primary boolean NOT NULL DEFAULT false,
        status text NOT NULL DEFAULT 'Active',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_entity_gst_regs_tenant_entity ON entity_gst_registrations(tenant_id, entity_id);
      CREATE TABLE IF NOT EXISTS company_budgets (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid REFERENCES entities(id) ON DELETE CASCADE,
        name text NOT NULL,
        from_date text NOT NULL DEFAULT '2026-04-01',
        to_date text NOT NULL DEFAULT '2027-03-31',
        target_type text NOT NULL DEFAULT 'GROUP',
        target_name text NOT NULL,
        budget_amount numeric(16,2) NOT NULL DEFAULT 0,
        alert_threshold_pct numeric(5,2) NOT NULL DEFAULT 90,
        notes text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS cost_categories (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid REFERENCES entities(id) ON DELETE CASCADE,
        name text NOT NULL,
        allocate_revenue boolean NOT NULL DEFAULT true,
        allocate_non_revenue boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS cost_center_classes (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid REFERENCES entities(id) ON DELETE CASCADE,
        class_name text NOT NULL,
        category_name text NOT NULL DEFAULT 'Primary Cost Category',
        allocations_json text NOT NULL DEFAULT '[]',
        created_at timestamptz NOT NULL DEFAULT now()
      );

      ALTER TABLE chart_of_accounts ADD COLUMN IF NOT EXISTS group_id uuid REFERENCES account_groups(id) ON DELETE SET NULL;
      ALTER TABLE chart_of_accounts ADD COLUMN IF NOT EXISTS mailing_name text NOT NULL DEFAULT '';
      ALTER TABLE chart_of_accounts ADD COLUMN IF NOT EXISTS parent_group_name text NOT NULL DEFAULT '';
      ALTER TABLE chart_of_accounts ADD COLUMN IF NOT EXISTS opening_balance_type text NOT NULL DEFAULT 'DR';
      ALTER TABLE chart_of_accounts ADD COLUMN IF NOT EXISTS gst_applicable boolean NOT NULL DEFAULT false;
      ALTER TABLE chart_of_accounts ADD COLUMN IF NOT EXISTS gst_type_of_supply text NOT NULL DEFAULT 'Not Applicable';
      ALTER TABLE chart_of_accounts ADD COLUMN IF NOT EXISTS gst_duty_head text NOT NULL DEFAULT 'NONE';
      ALTER TABLE chart_of_accounts ADD COLUMN IF NOT EXISTS gst_rate numeric(5,2) NOT NULL DEFAULT 0;
      ALTER TABLE chart_of_accounts ADD COLUMN IF NOT EXISTS hsn_sac_code text NOT NULL DEFAULT '';
      ALTER TABLE chart_of_accounts ADD COLUMN IF NOT EXISTS is_billwise_on boolean NOT NULL DEFAULT false;
      ALTER TABLE chart_of_accounts ADD COLUMN IF NOT EXISTS is_cost_centres_on boolean NOT NULL DEFAULT false;
      ALTER TABLE chart_of_accounts ADD COLUMN IF NOT EXISTS affects_stock boolean NOT NULL DEFAULT false;
      ALTER TABLE chart_of_accounts ADD COLUMN IF NOT EXISTS is_bank_account boolean NOT NULL DEFAULT false;
      ALTER TABLE chart_of_accounts ADD COLUMN IF NOT EXISTS bank_name text NOT NULL DEFAULT '';
      ALTER TABLE chart_of_accounts ADD COLUMN IF NOT EXISTS bank_account_no text NOT NULL DEFAULT '';
      ALTER TABLE chart_of_accounts ADD COLUMN IF NOT EXISTS bank_ifsc text NOT NULL DEFAULT '';
      ALTER TABLE chart_of_accounts ADD COLUMN IF NOT EXISTS bank_branch text NOT NULL DEFAULT '';
      ALTER TABLE chart_of_accounts ADD COLUMN IF NOT EXISTS tally_guid text NOT NULL DEFAULT '';

      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS voucher_sub_type text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS entry_mode text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS place_of_supply text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS gst_registration_type text NOT NULL DEFAULT 'Regular';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS gst_tax_unit text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS igst_amount numeric(16,2) NOT NULL DEFAULT 0;
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS cgst_amount numeric(16,2) NOT NULL DEFAULT 0;
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS sgst_amount numeric(16,2) NOT NULL DEFAULT 0;
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS cess_amount numeric(16,2) NOT NULL DEFAULT 0;
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS round_off_amount numeric(14,2) NOT NULL DEFAULT 0;
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS is_import boolean NOT NULL DEFAULT false;
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS bill_of_entry_no text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS bill_of_entry_date text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS port_code text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS bill_of_lading_no text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS bill_of_lading_date text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS country_of_residence text NOT NULL DEFAULT 'India';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS assessable_value numeric(16,2) NOT NULL DEFAULT 0;
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS currency_code text NOT NULL DEFAULT 'INR';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS exchange_rate numeric(14,6) NOT NULL DEFAULT 1;
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS forex_amount numeric(16,4) NOT NULL DEFAULT 0;
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS is_rcm boolean NOT NULL DEFAULT false;
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS is_eligible_for_itc boolean NOT NULL DEFAULT true;
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS gst_return_section text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS gst_recon_status text NOT NULL DEFAULT 'PENDING';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS gst_uncertain_reason text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS gst_portal_period text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS vehicle_no text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS transporter_name text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS transporter_id text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS irn_ack_no text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS irn_ack_date text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS irn_status text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS tally_guid text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS tally_remote_id text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS altered_by text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS altered_on text NOT NULL DEFAULT '';

      ALTER TABLE journal_lines ADD COLUMN IF NOT EXISTS is_party_ledger boolean NOT NULL DEFAULT false;
      ALTER TABLE journal_lines ADD COLUMN IF NOT EXISTS currency_code text NOT NULL DEFAULT 'INR';
      ALTER TABLE journal_lines ADD COLUMN IF NOT EXISTS exchange_rate numeric(14,6) NOT NULL DEFAULT 1;
      ALTER TABLE journal_lines ADD COLUMN IF NOT EXISTS forex_amount numeric(16,4) NOT NULL DEFAULT 0;

      ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS unit_id uuid REFERENCES unit_masters(id) ON DELETE SET NULL;
      ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS additional_unit_id uuid REFERENCES unit_masters(id) ON DELETE SET NULL;
      ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS stock_group_id uuid REFERENCES stock_groups(id) ON DELETE SET NULL;
      ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS stock_category_id uuid REFERENCES stock_categories(id) ON DELETE SET NULL;
      ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS default_godown_id uuid REFERENCES godowns(id) ON DELETE SET NULL;
      ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS stock_group_name text NOT NULL DEFAULT '';
      ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS stock_category_name text NOT NULL DEFAULT '';
      ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS conversion_numerator numeric(14,4) NOT NULL DEFAULT 1;
      ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS conversion_denominator numeric(14,4) NOT NULL DEFAULT 1;
      ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS is_unit_locked boolean NOT NULL DEFAULT false;
      ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS is_batchwise_on boolean NOT NULL DEFAULT false;
      ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS costing_method text NOT NULL DEFAULT 'Avg. Cost';
      ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS tally_guid text NOT NULL DEFAULT '';

      ALTER TABLE inventory_movements ADD COLUMN IF NOT EXISTS godown_id uuid REFERENCES godowns(id) ON DELETE SET NULL;
      ALTER TABLE inventory_movements ADD COLUMN IF NOT EXISTS godown_name text NOT NULL DEFAULT 'Main Location';
      ALTER TABLE inventory_movements ADD COLUMN IF NOT EXISTS destination_godown_name text NOT NULL DEFAULT '';
      ALTER TABLE inventory_movements ADD COLUMN IF NOT EXISTS batch_name text NOT NULL DEFAULT 'Primary Batch';
      ALTER TABLE inventory_movements ADD COLUMN IF NOT EXISTS unit_code text NOT NULL DEFAULT 'NOS';
      ALTER TABLE inventory_movements ADD COLUMN IF NOT EXISTS alt_qty numeric(16,4) NOT NULL DEFAULT 0;
      ALTER TABLE inventory_movements ADD COLUMN IF NOT EXISTS alt_unit_code text NOT NULL DEFAULT '';
      ALTER TABLE inventory_movements ADD COLUMN IF NOT EXISTS batch_phys_diff numeric(16,4) NOT NULL DEFAULT 0;
      ALTER TABLE inventory_movements ADD COLUMN IF NOT EXISTS rate_unit_code text NOT NULL DEFAULT '';
      ALTER TABLE inventory_movements ADD COLUMN IF NOT EXISTS currency_code text NOT NULL DEFAULT 'INR';
      ALTER TABLE inventory_movements ADD COLUMN IF NOT EXISTS exchange_rate numeric(14,6) NOT NULL DEFAULT 1;
      ALTER TABLE inventory_movements ADD COLUMN IF NOT EXISTS forex_amount numeric(16,4) NOT NULL DEFAULT 0;
      ALTER TABLE inventory_movements ADD COLUMN IF NOT EXISTS assessable_value numeric(16,2) NOT NULL DEFAULT 0;

      ALTER TABLE party_profiles ADD COLUMN IF NOT EXISTS gst_registration_type text NOT NULL DEFAULT 'Regular';
      ALTER TABLE party_profiles ADD COLUMN IF NOT EXISTS country_of_residence text NOT NULL DEFAULT 'India';
      ALTER TABLE party_profiles ADD COLUMN IF NOT EXISTS tally_guid text NOT NULL DEFAULT '';

      CREATE TABLE IF NOT EXISTS voucher_inventory_lines (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        voucher_id uuid NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
        item_id uuid REFERENCES inventory_items(id) ON DELETE SET NULL,
        accounting_ledger_id uuid REFERENCES chart_of_accounts(id) ON DELETE SET NULL,
        line_no integer NOT NULL DEFAULT 1,
        item_name text NOT NULL,
        godown_name text NOT NULL DEFAULT 'Main Location',
        destination_godown_name text NOT NULL DEFAULT '',
        batch_name text NOT NULL DEFAULT 'Primary Batch',
        entry_direction text NOT NULL DEFAULT 'OUT',
        hsn_code text NOT NULL DEFAULT '',
        gst_rate numeric(5,2) NOT NULL DEFAULT 0,
        qty numeric(22,4) NOT NULL DEFAULT 0,
        billed_qty numeric(22,4) NOT NULL DEFAULT 0,
        unit_code text NOT NULL DEFAULT 'PCS',
        alt_qty numeric(22,4) NOT NULL DEFAULT 0,
        alt_unit_code text NOT NULL DEFAULT '',
        phys_diff_qty numeric(22,4) NOT NULL DEFAULT 0,
        rate numeric(22,4) NOT NULL DEFAULT 0,
        rate_unit_code text NOT NULL DEFAULT '',
        discount_pct numeric(6,2) NOT NULL DEFAULT 0,
        taxable_amount numeric(16,2) NOT NULL DEFAULT 0,
        assessable_value numeric(16,2) NOT NULL DEFAULT 0,
        currency_code text NOT NULL DEFAULT 'INR',
        exchange_rate numeric(14,6) NOT NULL DEFAULT 1,
        forex_amount numeric(22,4) NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      ALTER TABLE inventory_items ALTER COLUMN qty_on_hand TYPE numeric(22,4);
      ALTER TABLE inventory_items ALTER COLUMN avg_cost TYPE numeric(22,4);
      ALTER TABLE inventory_movements ALTER COLUMN qty TYPE numeric(22,4);
      ALTER TABLE inventory_movements ALTER COLUMN alt_qty TYPE numeric(22,4);
      ALTER TABLE inventory_movements ALTER COLUMN batch_phys_diff TYPE numeric(22,4);
      ALTER TABLE inventory_movements ALTER COLUMN unit_cost TYPE numeric(22,4);
      ALTER TABLE inventory_movements ALTER COLUMN forex_amount TYPE numeric(22,4);
      ALTER TABLE voucher_inventory_lines ALTER COLUMN qty TYPE numeric(22,4);
      ALTER TABLE voucher_inventory_lines ALTER COLUMN billed_qty TYPE numeric(22,4);
      ALTER TABLE voucher_inventory_lines ALTER COLUMN alt_qty TYPE numeric(22,4);
      ALTER TABLE voucher_inventory_lines ALTER COLUMN phys_diff_qty TYPE numeric(22,4);
      ALTER TABLE voucher_inventory_lines ALTER COLUMN rate TYPE numeric(22,4);
      ALTER TABLE voucher_inventory_lines ALTER COLUMN forex_amount TYPE numeric(22,4);

      CREATE TABLE IF NOT EXISTS bill_allocations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        voucher_id uuid NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
        account_id uuid REFERENCES chart_of_accounts(id) ON DELETE SET NULL,
        party_name text NOT NULL DEFAULT '',
        bill_name text NOT NULL,
        bill_type text NOT NULL DEFAULT 'New Ref',
        bill_date text NOT NULL DEFAULT '',
        due_date text NOT NULL DEFAULT '',
        amount numeric(16,2) NOT NULL DEFAULT 0,
        dr_cr text NOT NULL DEFAULT 'DR',
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS bank_allocations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        voucher_id uuid NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
        bank_account_id uuid REFERENCES chart_of_accounts(id) ON DELETE SET NULL,
        transaction_type text NOT NULL DEFAULT 'Bank Transfer',
        payment_favouring text NOT NULL DEFAULT '',
        instrument_no text NOT NULL DEFAULT '',
        instrument_date text NOT NULL DEFAULT '',
        bankers_date text NOT NULL DEFAULT '',
        utr_ref text NOT NULL DEFAULT '',
        brs_status text NOT NULL DEFAULT 'Pending',
        amount numeric(16,2) NOT NULL DEFAULT 0,
        dr_cr text NOT NULL DEFAULT 'DR',
        created_at timestamptz NOT NULL DEFAULT now()
      );

      ALTER TABLE bank_allocations ADD COLUMN IF NOT EXISTS dr_cr text NOT NULL DEFAULT 'DR';
      ALTER TABLE bank_allocations ADD COLUMN IF NOT EXISTS cpin text NOT NULL DEFAULT '';
      ALTER TABLE bank_allocations ADD COLUMN IF NOT EXISTS cin text NOT NULL DEFAULT '';
      ALTER TABLE voucher_inventory_lines ADD COLUMN IF NOT EXISTS rate_unit_code text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS gst_arn_no text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS gst_filing_status text NOT NULL DEFAULT 'NOT_FILED';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS eway_part_b_updated boolean NOT NULL DEFAULT false;
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS eway_valid_until text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS eway_date text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS eway_qr_payload text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS irn_signed_qr text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS is_itc_reversed boolean NOT NULL DEFAULT false;
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS itc_reversal_rule text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS original_invoice_no text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS original_invoice_date text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS cn_dn_reason text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS shipping_bill_no text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS shipping_bill_date text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS export_type text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS ecom_gstin text NOT NULL DEFAULT '';
      CREATE TABLE IF NOT EXISTS key_managerial_persons (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid REFERENCES entities(id) ON DELETE CASCADE,
        full_name text NOT NULL,
        designation text NOT NULL DEFAULT 'Director',
        din_dpin text NOT NULL DEFAULT '',
        pan text NOT NULL DEFAULT '',
        email text NOT NULL DEFAULT '',
        mobile text NOT NULL DEFAULT '',
        date_of_appointment text NOT NULL DEFAULT '',
        date_of_cessation text NOT NULL DEFAULT '',
        dsc_expiry_date text NOT NULL DEFAULT '',
        dir3_kyc_status text NOT NULL DEFAULT 'PENDING',
        dir3_kyc_fy text NOT NULL DEFAULT '',
        mca_profile_status text NOT NULL DEFAULT 'ACTIVE',
        shareholding_pct numeric(6,2) NOT NULL DEFAULT 0,
        is_authorized_signatory boolean NOT NULL DEFAULT false,
        is_related_party boolean NOT NULL DEFAULT true,
        address text NOT NULL DEFAULT '',
        notes text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_kmp_tenant_entity ON key_managerial_persons (tenant_id, entity_id);
      CREATE INDEX IF NOT EXISTS idx_kmp_tenant_din ON key_managerial_persons (tenant_id, din_dpin) WHERE din_dpin <> '';
      CREATE TABLE IF NOT EXISTS entity_shareholders (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
        holder_name text NOT NULL,
        holder_type text NOT NULL DEFAULT 'INDIVIDUAL',
        folio_no text NOT NULL DEFAULT '',
        pan text NOT NULL DEFAULT '',
        cin_llpin text NOT NULL DEFAULT '',
        email text NOT NULL DEFAULT '',
        mobile text NOT NULL DEFAULT '',
        share_class text NOT NULL DEFAULT 'EQUITY',
        shares_held numeric(18,4) NOT NULL DEFAULT 0,
        face_value numeric(12,2) NOT NULL DEFAULT 10,
        paid_up_value numeric(18,2) NOT NULL DEFAULT 0,
        shareholding_pct numeric(6,2) NOT NULL DEFAULT 0,
        is_promoter boolean NOT NULL DEFAULT false,
        effective_from text NOT NULL DEFAULT '',
        notes text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_shareholders_tenant_entity ON entity_shareholders (tenant_id, entity_id);
      CREATE TABLE IF NOT EXISTS shareholding_pattern_history (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
        shareholder_id uuid,
        holder_name text NOT NULL,
        event_type text NOT NULL DEFAULT 'INITIAL',
        effective_date text NOT NULL DEFAULT '',
        prev_shares numeric(18,4) NOT NULL DEFAULT 0,
        new_shares numeric(18,4) NOT NULL DEFAULT 0,
        prev_pct numeric(6,2) NOT NULL DEFAULT 0,
        new_pct numeric(6,2) NOT NULL DEFAULT 0,
        transfer_ref_no text NOT NULL DEFAULT '',
        remarks text NOT NULL DEFAULT '',
        actor_email text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_sh_hist_tenant_entity ON shareholding_pattern_history (tenant_id, entity_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS gst_api_usage_logs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid REFERENCES tenants(id) ON DELETE SET NULL,
        entity_id uuid REFERENCES entities(id) ON DELETE SET NULL,
        actor_user_id text NOT NULL DEFAULT '',
        actor_email text NOT NULL DEFAULT '',
        provider text NOT NULL DEFAULT 'gstinapi.in',
        action_name text NOT NULL DEFAULT '',
        api_path text NOT NULL,
        http_method text NOT NULL DEFAULT 'GET',
        http_status integer NOT NULL DEFAULT 0,
        ok boolean NOT NULL DEFAULT false,
        is_test_mode boolean NOT NULL DEFAULT false,
        is_cache_hit boolean NOT NULL DEFAULT false,
        is_billable boolean NOT NULL DEFAULT false,
        credits_used numeric(10,2) NOT NULL DEFAULT 0,
        credit_rate_inr numeric(10,4) NOT NULL DEFAULT 0.5000,
        cost_inr numeric(12,4) NOT NULL DEFAULT 0,
        credit_source text NOT NULL DEFAULT 'ESTIMATED_DOCS',
        attempts integer NOT NULL DEFAULT 1,
        latency_ms integer NOT NULL DEFAULT 0,
        target_ref text NOT NULL DEFAULT '',
        api_key_source text NOT NULL DEFAULT 'PLATFORM_ENV',
        error_message text NOT NULL DEFAULT '',
        source_route text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_gst_api_usage_created ON gst_api_usage_logs (created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_gst_api_usage_tenant ON gst_api_usage_logs (tenant_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_gst_api_usage_actor ON gst_api_usage_logs (actor_email, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_gst_api_usage_action ON gst_api_usage_logs (action_name, created_at DESC);
      CREATE TABLE IF NOT EXISTS master_documents (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid REFERENCES entities(id) ON DELETE SET NULL,
        master_kind text NOT NULL,
        master_id uuid NOT NULL,
        doc_label text NOT NULL DEFAULT 'Document',
        file_name text NOT NULL,
        mime_type text NOT NULL DEFAULT 'application/octet-stream',
        file_size bigint NOT NULL DEFAULT 0,
        provider text NOT NULL DEFAULT 'VPS_SERVER',
        storage_path text NOT NULL,
        uploaded_by text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_master_docs_tenant_target
        ON master_documents (tenant_id, master_kind, master_id, created_at DESC);
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS public_share_id text NOT NULL DEFAULT '';
      CREATE UNIQUE INDEX IF NOT EXISTS idx_vouchers_public_share_id ON vouchers (public_share_id) WHERE public_share_id <> '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS audit_status text NOT NULL DEFAULT 'NOT_VERIFIED';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS audit_note text NOT NULL DEFAULT '';
      ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS is_manually_sampled boolean NOT NULL DEFAULT false;
      CREATE TABLE IF NOT EXISTS import_document_archives (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid REFERENCES entities(id) ON DELETE SET NULL,
        voucher_id uuid REFERENCES vouchers(id) ON DELETE SET NULL,
        doc_kind text NOT NULL DEFAULT 'CONTAINER_BUNDLE',
        doc_number text NOT NULL DEFAULT '',
        doc_date text NOT NULL DEFAULT '',
        boe_no text NOT NULL DEFAULT '',
        boe_date text NOT NULL DEFAULT '',
        invoice_no text NOT NULL DEFAULT '',
        invoice_date text NOT NULL DEFAULT '',
        party_name text NOT NULL DEFAULT '',
        currency_code text NOT NULL DEFAULT 'INR',
        total_forex numeric(16,4) NOT NULL DEFAULT 0,
        total_basic_inr numeric(16,2) NOT NULL DEFAULT 0,
        total_assessable_inr numeric(16,2) NOT NULL DEFAULT 0,
        total_gst_taxable_inr numeric(16,2) NOT NULL DEFAULT 0,
        total_igst_inr numeric(16,2) NOT NULL DEFAULT 0,
        file_names_json text NOT NULL DEFAULT '[]',
        searchable_text text NOT NULL DEFAULT '',
        embedding_model text NOT NULL DEFAULT '',
        embedding_dims integer NOT NULL DEFAULT 0,
        embedding_json text NOT NULL DEFAULT '[]',
        payload_json text NOT NULL DEFAULT '{}',
        created_by text NOT NULL DEFAULT 'system',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE import_document_archives ADD COLUMN IF NOT EXISTS searchable_text text NOT NULL DEFAULT '';
      ALTER TABLE import_document_archives ADD COLUMN IF NOT EXISTS embedding_model text NOT NULL DEFAULT '';
      ALTER TABLE import_document_archives ADD COLUMN IF NOT EXISTS embedding_dims integer NOT NULL DEFAULT 0;
      ALTER TABLE import_document_archives ADD COLUMN IF NOT EXISTS embedding_json text NOT NULL DEFAULT '[]';
      CREATE INDEX IF NOT EXISTS idx_import_doc_archives_tenant_created
        ON import_document_archives (tenant_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_import_doc_archives_boe_no
        ON import_document_archives (tenant_id, boe_no);
      CREATE INDEX IF NOT EXISTS idx_import_doc_archives_inv_no
        ON import_document_archives (tenant_id, invoice_no);

      CREATE TABLE IF NOT EXISTS import_archive_boe_details (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        archive_id uuid NOT NULL REFERENCES import_document_archives(id) ON DELETE CASCADE,
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        boe_no text NOT NULL DEFAULT '',
        boe_date text NOT NULL DEFAULT '',
        port_code text NOT NULL DEFAULT '',
        challan_no text NOT NULL DEFAULT '',
        cbic_rate numeric(14,6) NOT NULL DEFAULT 0,
        supplier_name text NOT NULL DEFAULT '',
        importer_name text NOT NULL DEFAULT '',
        importer_gstin text NOT NULL DEFAULT '',
        total_assessable_inr numeric(16,2) NOT NULL DEFAULT 0,
        bcd_inr numeric(16,2) NOT NULL DEFAULT 0,
        sws_inr numeric(16,2) NOT NULL DEFAULT 0,
        caidc_inr numeric(16,2) NOT NULL DEFAULT 0,
        fine_inr numeric(16,2) NOT NULL DEFAULT 0,
        total_igst_inr numeric(16,2) NOT NULL DEFAULT 0,
        total_gst_taxable_inr numeric(16,2) NOT NULL DEFAULT 0,
        total_duty_challan_inr numeric(16,2) NOT NULL DEFAULT 0,
        igst_slabs_json text NOT NULL DEFAULT '[]'
      );
      CREATE INDEX IF NOT EXISTS idx_import_boe_lookup
        ON import_archive_boe_details (tenant_id, boe_no, boe_date);
      CREATE INDEX IF NOT EXISTS idx_import_boe_archive
        ON import_archive_boe_details (archive_id);

      CREATE TABLE IF NOT EXISTS import_archive_logistics (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        archive_id uuid NOT NULL REFERENCES import_document_archives(id) ON DELETE CASCADE,
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        invoice_no text NOT NULL DEFAULT '',
        invoice_date text NOT NULL DEFAULT '',
        supplier_name text NOT NULL DEFAULT '',
        country_of_origin text NOT NULL DEFAULT '',
        container_no text NOT NULL DEFAULT '',
        bl_no text NOT NULL DEFAULT '',
        bl_date text NOT NULL DEFAULT '',
        port_of_discharge text NOT NULL DEFAULT '',
        final_destination text NOT NULL DEFAULT '',
        cartons integer NOT NULL DEFAULT 0,
        gross_weight_kg numeric(14,3) NOT NULL DEFAULT 0,
        from_pincode text NOT NULL DEFAULT '',
        to_pincode text NOT NULL DEFAULT '',
        distance_km integer NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_import_logistics_lookup
        ON import_archive_logistics (tenant_id, container_no, bl_no, invoice_no);
      CREATE INDEX IF NOT EXISTS idx_import_logistics_archive
        ON import_archive_logistics (archive_id);

      CREATE TABLE IF NOT EXISTS import_archive_items (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        archive_id uuid NOT NULL REFERENCES import_document_archives(id) ON DELETE CASCADE,
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        sno integer NOT NULL DEFAULT 1,
        item_name text NOT NULL DEFAULT '',
        raw_boe_description text NOT NULL DEFAULT '',
        hsn_code text NOT NULL DEFAULT '',
        qty numeric(16,4) NOT NULL DEFAULT 0,
        unit text NOT NULL DEFAULT 'PCS',
        alt_qty numeric(16,4) NOT NULL DEFAULT 0,
        alt_unit text NOT NULL DEFAULT '',
        rate_forex numeric(16,6) NOT NULL DEFAULT 0,
        amount_forex numeric(16,4) NOT NULL DEFAULT 0,
        txn_amount_inr numeric(16,2) NOT NULL DEFAULT 0,
        boe_assessable_inr numeric(16,2) NOT NULL DEFAULT 0,
        bcd_inr numeric(16,2) NOT NULL DEFAULT 0,
        sws_inr numeric(16,2) NOT NULL DEFAULT 0,
        caidc_inr numeric(16,2) NOT NULL DEFAULT 0,
        gst_taxable_inr numeric(16,2) NOT NULL DEFAULT 0,
        gst_rate numeric(6,2) NOT NULL DEFAULT 0,
        igst_inr numeric(16,2) NOT NULL DEFAULT 0,
        godown_name text NOT NULL DEFAULT 'Main Location'
      );
      CREATE INDEX IF NOT EXISTS idx_import_items_hsn
        ON import_archive_items (tenant_id, hsn_code);
      CREATE INDEX IF NOT EXISTS idx_import_items_name
        ON import_archive_items (tenant_id, lower(item_name));
      CREATE INDEX IF NOT EXISTS idx_import_items_archive
        ON import_archive_items (archive_id);

      CREATE TABLE IF NOT EXISTS import_archive_tensors (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        archive_id uuid NOT NULL REFERENCES import_document_archives(id) ON DELETE CASCADE,
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        aspect text NOT NULL,
        framework text NOT NULL DEFAULT 'js-tensor-fallback',
        dtype text NOT NULL DEFAULT 'float32',
        shape_json text NOT NULL DEFAULT '[]',
        tensor_values_json text NOT NULL DEFAULT '[]',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_import_tensors_archive_aspect
        ON import_archive_tensors (archive_id, aspect);
      ALTER TABLE party_profiles ADD COLUMN IF NOT EXISTS maintain_bill_by_bill boolean NOT NULL DEFAULT true;
      ALTER TABLE party_profiles ADD COLUMN IF NOT EXISTS msme_enterprise_type text NOT NULL DEFAULT 'Unknown';
      ALTER TABLE party_profiles ADD COLUMN IF NOT EXISTS udyam_reg_no text NOT NULL DEFAULT '';
      ALTER TABLE party_profiles ADD COLUMN IF NOT EXISTS msme_activity_type text NOT NULL DEFAULT '';
      ALTER TABLE party_profiles ADD COLUMN IF NOT EXISTS tally_original_name text NOT NULL DEFAULT '';
      ALTER TABLE chart_of_accounts ADD COLUMN IF NOT EXISTS tally_original_name text NOT NULL DEFAULT '';
      ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS tally_original_name text NOT NULL DEFAULT '';

      CREATE TABLE IF NOT EXISTS xml_import_jobs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid REFERENCES entities(id) ON DELETE SET NULL,
        target_mode text NOT NULL DEFAULT 'AUTO_CREATE',
        entity_role text NOT NULL DEFAULT 'SUBSIDIARY',
        parent_entity_id uuid REFERENCES entities(id) ON DELETE SET NULL,
        company_name_override text NOT NULL DEFAULT '',
        company_code_override text NOT NULL DEFAULT '',
        source_file_name text NOT NULL,
        file_path text NOT NULL,
        file_size_bytes bigint NOT NULL DEFAULT 0,
        delete_file_after boolean NOT NULL DEFAULT false,
        merge_godowns_to_one boolean NOT NULL DEFAULT true,
        sync_profile_from_xml boolean NOT NULL DEFAULT true,
        status text NOT NULL DEFAULT 'QUEUED',
        phase text NOT NULL DEFAULT 'QUEUED',
        progress_pct integer NOT NULL DEFAULT 0,
        masters_count integer NOT NULL DEFAULT 0,
        vouchers_total integer NOT NULL DEFAULT 0,
        vouchers_processed integer NOT NULL DEFAULT 0,
        imbalanced_count integer NOT NULL DEFAULT 0,
        error_message text NOT NULL DEFAULT '',
        summary_json text NOT NULL DEFAULT '{}',
        created_by text NOT NULL DEFAULT '',
        started_at timestamptz,
        completed_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now(),
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_xml_import_jobs_tenant ON xml_import_jobs(tenant_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS gst_portal_records (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
        return_type text NOT NULL,
        ret_period text NOT NULL,
        section text NOT NULL DEFAULT 'B2B',
        ctin text NOT NULL DEFAULT '',
        party_name text NOT NULL DEFAULT '',
        inum text NOT NULL,
        idt text NOT NULL DEFAULT '',
        pos text NOT NULL DEFAULT '',
        txval numeric(16,2) NOT NULL DEFAULT 0,
        iamt numeric(16,2) NOT NULL DEFAULT 0,
        camt numeric(16,2) NOT NULL DEFAULT 0,
        samt numeric(16,2) NOT NULL DEFAULT 0,
        csamt numeric(16,2) NOT NULL DEFAULT 0,
        val numeric(16,2) NOT NULL DEFAULT 0,
        boe_no text NOT NULL DEFAULT '',
        port_code text NOT NULL DEFAULT '',
        matched_voucher_id uuid REFERENCES vouchers(id) ON DELETE SET NULL,
        recon_status text NOT NULL DEFAULT 'PORTAL_ONLY',
        ims_action text NOT NULL DEFAULT 'PENDING',
        raw_json text NOT NULL DEFAULT '{}',
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE INDEX IF NOT EXISTS idx_vouchers_tenant_date ON vouchers(tenant_id, posting_date);
      CREATE INDEX IF NOT EXISTS idx_vouchers_tenant_type_status ON vouchers(tenant_id, voucher_type, status);
      CREATE INDEX IF NOT EXISTS idx_vouchers_tally_guid ON vouchers(tenant_id, tally_guid) WHERE tally_guid <> '';
      CREATE INDEX IF NOT EXISTS idx_journal_lines_voucher ON journal_lines(voucher_id);
      CREATE INDEX IF NOT EXISTS idx_journal_lines_account ON journal_lines(account_id);
      CREATE INDEX IF NOT EXISTS idx_inv_items_tenant_sku ON inventory_items(tenant_id, entity_id, sku);
      CREATE INDEX IF NOT EXISTS idx_inv_mov_item ON inventory_movements(item_id);
      CREATE INDEX IF NOT EXISTS idx_inv_mov_voucher ON inventory_movements(voucher_id);
      CREATE INDEX IF NOT EXISTS idx_inv_mov_tenant_entity_date ON inventory_movements(tenant_id, entity_id, movement_date);
      CREATE INDEX IF NOT EXISTS idx_vch_inv_voucher ON voucher_inventory_lines(voucher_id);
      CREATE INDEX IF NOT EXISTS idx_vch_inv_item ON voucher_inventory_lines(item_id);
      CREATE INDEX IF NOT EXISTS idx_bill_alloc_tenant_party ON bill_allocations(tenant_id, party_name, bill_name);
      CREATE INDEX IF NOT EXISTS idx_bill_alloc_voucher ON bill_allocations(voucher_id);
      CREATE INDEX IF NOT EXISTS idx_bill_alloc_tenant_entity ON bill_allocations(tenant_id, entity_id);
      CREATE INDEX IF NOT EXISTS idx_bank_alloc_voucher ON bank_allocations(voucher_id);
      CREATE INDEX IF NOT EXISTS idx_bank_alloc_tenant_entity_brs ON bank_allocations(tenant_id, entity_id, brs_status);
      CREATE INDEX IF NOT EXISTS idx_bank_alloc_tenant_account ON bank_allocations(tenant_id, bank_account_id);
      CREATE INDEX IF NOT EXISTS idx_coa_tenant_entity ON chart_of_accounts(tenant_id, entity_id);
      CREATE INDEX IF NOT EXISTS idx_inv_items_tenant_entity ON inventory_items(tenant_id, entity_id);
      CREATE INDEX IF NOT EXISTS idx_inv_items_neg_stock ON inventory_items(tenant_id, entity_id) WHERE qty_on_hand < 0;
      CREATE INDEX IF NOT EXISTS idx_journal_lines_tenant_account ON journal_lines(tenant_id, account_id);
      CREATE INDEX IF NOT EXISTS idx_vch_inv_item_created ON voucher_inventory_lines(item_id, created_at DESC) WHERE rate > 0;
      CREATE INDEX IF NOT EXISTS idx_ml_model_registry_key ON ml_model_registry(model_key);
      CREATE INDEX IF NOT EXISTS idx_unit_masters_tenant_entity ON unit_masters(tenant_id, entity_id);
      CREATE INDEX IF NOT EXISTS idx_account_groups_tenant_entity ON account_groups(tenant_id, entity_id);
      CREATE INDEX IF NOT EXISTS idx_voucher_types_tenant_entity ON voucher_types(tenant_id, entity_id);
      CREATE INDEX IF NOT EXISTS idx_party_profiles_tenant_pan ON party_profiles(tenant_id, pan) WHERE pan <> '';
      CREATE INDEX IF NOT EXISTS idx_party_profiles_tenant_entity ON party_profiles(tenant_id, entity_id);
      CREATE INDEX IF NOT EXISTS idx_party_profiles_tenant_gstin ON party_profiles(tenant_id, gstin);
      CREATE INDEX IF NOT EXISTS idx_vouchers_tenant_party_gstin ON vouchers(tenant_id, party_gstin) WHERE party_gstin <> '';
      CREATE INDEX IF NOT EXISTS idx_vouchers_tenant_entity_date ON vouchers(tenant_id, entity_id, posting_date);
      CREATE INDEX IF NOT EXISTS idx_entities_tenant_parent ON entities(tenant_id, parent_entity_id);

      -- Safe text -> jsonb parser for non-accounting unstructured/ML/archive tables ONLY (core accounting SQL tables untouched)
      CREATE OR REPLACE FUNCTION safe_parse_jsonb(raw text, fallback jsonb)
      RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
      BEGIN
        IF raw IS NULL OR btrim(raw) = '' THEN
          RETURN fallback;
        END IF;
        RETURN raw::jsonb;
      EXCEPTION WHEN OTHERS THEN
        RETURN fallback;
      END;
      $$;

      -- Native PostgreSQL jsonb columns on non-accounting / unstructured document / ML / portal / import-job tables
      ALTER TABLE import_document_archives ADD COLUMN IF NOT EXISTS file_names_jsonb jsonb NOT NULL DEFAULT '[]'::jsonb;
      ALTER TABLE import_document_archives ADD COLUMN IF NOT EXISTS payload_jsonb jsonb NOT NULL DEFAULT '{}'::jsonb;
      ALTER TABLE import_document_archives ADD COLUMN IF NOT EXISTS extra_unstructured_jsonb jsonb NOT NULL DEFAULT '{}'::jsonb;
      ALTER TABLE import_archive_boe_details ADD COLUMN IF NOT EXISTS igst_slabs_jsonb jsonb NOT NULL DEFAULT '[]'::jsonb;
      ALTER TABLE import_archive_tensors ADD COLUMN IF NOT EXISTS shape_jsonb jsonb NOT NULL DEFAULT '[]'::jsonb;
      ALTER TABLE import_archive_tensors ADD COLUMN IF NOT EXISTS tensor_values_jsonb jsonb NOT NULL DEFAULT '[]'::jsonb;
      ALTER TABLE gst_portal_records ADD COLUMN IF NOT EXISTS raw_jsonb jsonb NOT NULL DEFAULT '{}'::jsonb;
      ALTER TABLE ml_model_registry ADD COLUMN IF NOT EXISTS parameters_jsonb jsonb NOT NULL DEFAULT '{}'::jsonb;
      ALTER TABLE xml_import_jobs ADD COLUMN IF NOT EXISTS summary_jsonb jsonb NOT NULL DEFAULT '{}'::jsonb;

      -- GIN indexes for fast ML & unstructured JSONB queries
      CREATE INDEX IF NOT EXISTS idx_import_doc_archives_payload_gin
        ON import_document_archives USING gin (payload_jsonb jsonb_path_ops);
      CREATE INDEX IF NOT EXISTS idx_import_doc_archives_extra_gin
        ON import_document_archives USING gin (extra_unstructured_jsonb jsonb_path_ops);
      CREATE INDEX IF NOT EXISTS idx_import_doc_archives_files_gin
        ON import_document_archives USING gin (file_names_jsonb);
      CREATE INDEX IF NOT EXISTS idx_import_boe_slabs_gin
        ON import_archive_boe_details USING gin (igst_slabs_jsonb);
      CREATE INDEX IF NOT EXISTS idx_import_tensors_vals_gin
        ON import_archive_tensors USING gin (tensor_values_jsonb);
      CREATE INDEX IF NOT EXISTS idx_gst_portal_raw_gin
        ON gst_portal_records USING gin (raw_jsonb jsonb_path_ops);
      CREATE INDEX IF NOT EXISTS idx_ml_model_params_gin
        ON ml_model_registry USING gin (parameters_jsonb jsonb_path_ops);
      CREATE INDEX IF NOT EXISTS idx_xml_import_summary_gin
        ON xml_import_jobs USING gin (summary_jsonb jsonb_path_ops);

      -- Auto-sync triggers so legacy text JSON writes (e.g. raw SQL / Python / cron scripts) always populate jsonb
      CREATE OR REPLACE FUNCTION trg_sync_import_doc_archives_jsonb()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (TG_OP = 'INSERT' AND (NEW.payload_jsonb = '{}'::jsonb AND NEW.payload_json NOT IN ('', '{}')))
           OR (TG_OP = 'UPDATE' AND NEW.payload_json IS DISTINCT FROM OLD.payload_json AND NEW.payload_jsonb IS NOT DISTINCT FROM OLD.payload_jsonb) THEN
          NEW.payload_jsonb := safe_parse_jsonb(NEW.payload_json, '{}'::jsonb);
        END IF;
        IF (TG_OP = 'INSERT' AND (NEW.file_names_jsonb = '[]'::jsonb AND NEW.file_names_json NOT IN ('', '[]')))
           OR (TG_OP = 'UPDATE' AND NEW.file_names_json IS DISTINCT FROM OLD.file_names_json AND NEW.file_names_jsonb IS NOT DISTINCT FROM OLD.file_names_jsonb) THEN
          NEW.file_names_jsonb := safe_parse_jsonb(NEW.file_names_json, '[]'::jsonb);
        END IF;
        RETURN NEW;
      END;
      $$;
      DROP TRIGGER IF EXISTS sync_import_doc_archives_jsonb ON import_document_archives;
      CREATE TRIGGER sync_import_doc_archives_jsonb
        BEFORE INSERT OR UPDATE ON import_document_archives
        FOR EACH ROW EXECUTE FUNCTION trg_sync_import_doc_archives_jsonb();

      CREATE OR REPLACE FUNCTION trg_sync_boe_slabs_jsonb()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (TG_OP = 'INSERT' AND (NEW.igst_slabs_jsonb = '[]'::jsonb AND NEW.igst_slabs_json NOT IN ('', '[]')))
           OR (TG_OP = 'UPDATE' AND NEW.igst_slabs_json IS DISTINCT FROM OLD.igst_slabs_json AND NEW.igst_slabs_jsonb IS NOT DISTINCT FROM OLD.igst_slabs_jsonb) THEN
          NEW.igst_slabs_jsonb := safe_parse_jsonb(NEW.igst_slabs_json, '[]'::jsonb);
        END IF;
        RETURN NEW;
      END;
      $$;
      DROP TRIGGER IF EXISTS sync_boe_slabs_jsonb ON import_archive_boe_details;
      CREATE TRIGGER sync_boe_slabs_jsonb
        BEFORE INSERT OR UPDATE ON import_archive_boe_details
        FOR EACH ROW EXECUTE FUNCTION trg_sync_boe_slabs_jsonb();

      CREATE OR REPLACE FUNCTION trg_sync_archive_tensors_jsonb()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (TG_OP = 'INSERT' AND (NEW.shape_jsonb = '[]'::jsonb AND NEW.shape_json NOT IN ('', '[]')))
           OR (TG_OP = 'UPDATE' AND NEW.shape_json IS DISTINCT FROM OLD.shape_json AND NEW.shape_jsonb IS NOT DISTINCT FROM OLD.shape_jsonb) THEN
          NEW.shape_jsonb := safe_parse_jsonb(NEW.shape_json, '[]'::jsonb);
        END IF;
        IF (TG_OP = 'INSERT' AND (NEW.tensor_values_jsonb = '[]'::jsonb AND NEW.tensor_values_json NOT IN ('', '[]')))
           OR (TG_OP = 'UPDATE' AND NEW.tensor_values_json IS DISTINCT FROM OLD.tensor_values_json AND NEW.tensor_values_jsonb IS NOT DISTINCT FROM OLD.tensor_values_jsonb) THEN
          NEW.tensor_values_jsonb := safe_parse_jsonb(NEW.tensor_values_json, '[]'::jsonb);
        END IF;
        RETURN NEW;
      END;
      $$;
      DROP TRIGGER IF EXISTS sync_archive_tensors_jsonb ON import_archive_tensors;
      CREATE TRIGGER sync_archive_tensors_jsonb
        BEFORE INSERT OR UPDATE ON import_archive_tensors
        FOR EACH ROW EXECUTE FUNCTION trg_sync_archive_tensors_jsonb();

      CREATE OR REPLACE FUNCTION trg_sync_gst_portal_raw_jsonb()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (TG_OP = 'INSERT' AND (NEW.raw_jsonb = '{}'::jsonb AND NEW.raw_json NOT IN ('', '{}')))
           OR (TG_OP = 'UPDATE' AND NEW.raw_json IS DISTINCT FROM OLD.raw_json AND NEW.raw_jsonb IS NOT DISTINCT FROM OLD.raw_jsonb) THEN
          NEW.raw_jsonb := safe_parse_jsonb(NEW.raw_json, '{}'::jsonb);
        END IF;
        RETURN NEW;
      END;
      $$;
      DROP TRIGGER IF EXISTS sync_gst_portal_raw_jsonb ON gst_portal_records;
      CREATE TRIGGER sync_gst_portal_raw_jsonb
        BEFORE INSERT OR UPDATE ON gst_portal_records
        FOR EACH ROW EXECUTE FUNCTION trg_sync_gst_portal_raw_jsonb();

      CREATE OR REPLACE FUNCTION trg_sync_ml_registry_params_jsonb()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (TG_OP = 'INSERT' AND (NEW.parameters_jsonb = '{}'::jsonb AND NEW.parameters_json NOT IN ('', '{}')))
           OR (TG_OP = 'UPDATE' AND NEW.parameters_json IS DISTINCT FROM OLD.parameters_json AND NEW.parameters_jsonb IS NOT DISTINCT FROM OLD.parameters_jsonb) THEN
          NEW.parameters_jsonb := safe_parse_jsonb(NEW.parameters_json, '{}'::jsonb);
        END IF;
        RETURN NEW;
      END;
      $$;
      DROP TRIGGER IF EXISTS sync_ml_registry_params_jsonb ON ml_model_registry;
      CREATE TRIGGER sync_ml_registry_params_jsonb
        BEFORE INSERT OR UPDATE ON ml_model_registry
        FOR EACH ROW EXECUTE FUNCTION trg_sync_ml_registry_params_jsonb();

      CREATE OR REPLACE FUNCTION trg_sync_xml_jobs_summary_jsonb()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (TG_OP = 'INSERT' AND (NEW.summary_jsonb = '{}'::jsonb AND NEW.summary_json NOT IN ('', '{}')))
           OR (TG_OP = 'UPDATE' AND NEW.summary_json IS DISTINCT FROM OLD.summary_json AND NEW.summary_jsonb IS NOT DISTINCT FROM OLD.summary_jsonb) THEN
          NEW.summary_jsonb := safe_parse_jsonb(NEW.summary_json, '{}'::jsonb);
        END IF;
        RETURN NEW;
      END;
      $$;
      DROP TRIGGER IF EXISTS sync_xml_jobs_summary_jsonb ON xml_import_jobs;
      CREATE TRIGGER sync_xml_jobs_summary_jsonb
        BEFORE INSERT OR UPDATE ON xml_import_jobs
        FOR EACH ROW EXECUTE FUNCTION trg_sync_xml_jobs_summary_jsonb();
    `);

    // Best-effort pgvector extension + HNSW cosine vector indexes (gracefully skipped if OS package isn't installed on a host)
    try {
      await pool.query(`
        CREATE EXTENSION IF NOT EXISTS vector;
        ALTER TABLE import_document_archives ADD COLUMN IF NOT EXISTS embedding_vector vector;
        ALTER TABLE import_document_archives ADD COLUMN IF NOT EXISTS embedding_vec_256 vector(256);
        ALTER TABLE import_document_archives ADD COLUMN IF NOT EXISTS embedding_vec_768 vector(768);
        ALTER TABLE import_archive_tensors ADD COLUMN IF NOT EXISTS embedding_vec_128 vector(128);
        CREATE INDEX IF NOT EXISTS idx_import_doc_archives_vec256_hnsw
          ON import_document_archives USING hnsw (embedding_vec_256 vector_cosine_ops);
        CREATE INDEX IF NOT EXISTS idx_import_doc_archives_vec768_hnsw
          ON import_document_archives USING hnsw (embedding_vec_768 vector_cosine_ops)
          WHERE embedding_vec_768 IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_import_tensors_vec128_hnsw
          ON import_archive_tensors USING hnsw (embedding_vec_128 vector_cosine_ops)
          WHERE embedding_vec_128 IS NOT NULL;
      `);
    } catch (vecErr) {
      console.warn("[ensureErpSchemaReady pgvector optional skip]", vecErr instanceof Error ? vecErr.message : vecErr);
    }

    // Permanent Append-Only Edit Log & Deletion History + Granular RBAC Columns + pg_trgm Fuzzy Search
    try {
      await pool.query(`
        ALTER TABLE tenant_members ADD COLUMN IF NOT EXISTS display_name text NOT NULL DEFAULT '';
        ALTER TABLE tenant_members ADD COLUMN IF NOT EXISTS access_preset text NOT NULL DEFAULT 'FULL';
        ALTER TABLE tenant_members ADD COLUMN IF NOT EXISTS permissions_jsonb jsonb NOT NULL DEFAULT '{}'::jsonb;

        CREATE TABLE IF NOT EXISTS erp_audit_edit_log (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
          entity_id uuid REFERENCES entities(id) ON DELETE SET NULL,
          seq integer NOT NULL DEFAULT 0,
          action text NOT NULL,
          resource_type text NOT NULL,
          resource_id text NOT NULL,
          voucher_number text NOT NULL DEFAULT '',
          party_name text NOT NULL DEFAULT '',
          total_amount numeric(16,2) NOT NULL DEFAULT 0,
          actor_user_id text NOT NULL DEFAULT '',
          actor_email text NOT NULL DEFAULT '',
          summary text NOT NULL DEFAULT '',
          before_jsonb jsonb,
          after_jsonb jsonb,
          prev_hash text NOT NULL DEFAULT 'GENESIS',
          entry_hash text NOT NULL DEFAULT '',
          created_at timestamptz NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS idx_audit_edit_log_tenant_time
          ON erp_audit_edit_log (tenant_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_audit_edit_log_tenant_action
          ON erp_audit_edit_log (tenant_id, action, created_at DESC);

        CREATE EXTENSION IF NOT EXISTS pg_trgm;
        CREATE EXTENSION IF NOT EXISTS fuzzystrmatch;
        CREATE EXTENSION IF NOT EXISTS unaccent;
        CREATE INDEX IF NOT EXISTS idx_coa_name_trgm ON chart_of_accounts USING gin (name gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS idx_coa_glcode_trgm ON chart_of_accounts USING gin (gl_code gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS idx_parties_name_trgm ON party_profiles USING gin (name gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS idx_parties_gstin_trgm ON party_profiles USING gin (gstin gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS idx_items_name_trgm ON inventory_items USING gin (name gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS idx_items_hsn_trgm ON inventory_items USING gin (hsn_code gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS idx_vouchers_party_trgm ON vouchers USING gin (party_name gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS idx_vouchers_vchno_trgm ON vouchers USING gin (voucher_number gin_trgm_ops);

        CREATE TABLE IF NOT EXISTS master_documents (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
          entity_id uuid REFERENCES entities(id) ON DELETE SET NULL,
          master_kind text NOT NULL,
          master_id uuid NOT NULL,
          doc_label text NOT NULL DEFAULT 'Document',
          file_name text NOT NULL,
          mime_type text NOT NULL DEFAULT 'application/octet-stream',
          file_size bigint NOT NULL DEFAULT 0,
          provider text NOT NULL DEFAULT 'VPS_SERVER',
          storage_path text NOT NULL,
          uploaded_by text NOT NULL DEFAULT '',
          created_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_master_docs_tenant_target
          ON master_documents (tenant_id, master_kind, master_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_voucher_attachments_tenant_voucher
          ON voucher_attachments (tenant_id, voucher_id);
        ALTER TABLE voucher_attachments ADD COLUMN IF NOT EXISTS link_source text NOT NULL DEFAULT 'USER';
        CREATE INDEX IF NOT EXISTS idx_voucher_attachments_tenant_source
          ON voucher_attachments (tenant_id, link_source, voucher_id);

        CREATE TABLE IF NOT EXISTS gst_api_usage_logs (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          tenant_id uuid REFERENCES tenants(id) ON DELETE SET NULL,
          entity_id uuid REFERENCES entities(id) ON DELETE SET NULL,
          actor_user_id text NOT NULL DEFAULT '',
          actor_email text NOT NULL DEFAULT '',
          provider text NOT NULL DEFAULT 'gstinapi.in',
          action_name text NOT NULL DEFAULT '',
          api_path text NOT NULL,
          http_method text NOT NULL DEFAULT 'GET',
          http_status integer NOT NULL DEFAULT 0,
          ok boolean NOT NULL DEFAULT false,
          is_test_mode boolean NOT NULL DEFAULT false,
          is_cache_hit boolean NOT NULL DEFAULT false,
          is_billable boolean NOT NULL DEFAULT false,
          credits_used numeric(10,2) NOT NULL DEFAULT 0,
          credit_rate_inr numeric(10,4) NOT NULL DEFAULT 0.5000,
          cost_inr numeric(12,4) NOT NULL DEFAULT 0,
          credit_source text NOT NULL DEFAULT 'ESTIMATED_DOCS',
          attempts integer NOT NULL DEFAULT 1,
          latency_ms integer NOT NULL DEFAULT 0,
          target_ref text NOT NULL DEFAULT '',
          api_key_source text NOT NULL DEFAULT 'PLATFORM_ENV',
          error_message text NOT NULL DEFAULT '',
          source_route text NOT NULL DEFAULT '',
          created_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_gst_api_usage_created ON gst_api_usage_logs (created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_gst_api_usage_tenant ON gst_api_usage_logs (tenant_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_gst_api_usage_actor ON gst_api_usage_logs (actor_email, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_gst_api_usage_action ON gst_api_usage_logs (action_name, created_at DESC);
      `);
    } catch (rbacTrgmErr) {
      console.warn("[ensureErpSchemaReady audit/trgm optional skip]", rbacTrgmErr instanceof Error ? rbacTrgmErr.message : rbacTrgmErr);
    }

    erpSchemaEnsured = true;
  } catch (err) {
    console.error("[ensureErpSchemaReady warning]", err);
  } finally {
    erpSchemaPromise = null;
  }
  })();
  return erpSchemaPromise;
}

export async function seedEntityDefaults(
  tenantId: string,
  entityId: string,
  branchCode: string,
  opts: {
    isGstRegistered?: boolean;
    enableTds?: boolean;
    enableTcs?: boolean;
    enablePayroll?: boolean;
    enableManufacturing?: boolean;
    enableIncomeTax?: boolean;
  } = {}
) {
  await ensureErpSchemaReady();

  const accountsToSeed = [
    ...CORE_SAP_GL_ACCOUNTS,
    ...(opts.isGstRegistered === true ? GST_ELECTRONIC_LEDGERS : []),
    ...(opts.enableTds === true ? TDS_AUTO_LEDGERS : []),
    ...(opts.enableTcs === true ? TCS_AUTO_LEDGERS : []),
    ...(opts.enablePayroll === true ? PAYROLL_AUTO_LEDGERS : []),
    ...(opts.enableManufacturing === true ? MANUFACTURING_AUTO_LEDGERS : []),
    ...(opts.enableIncomeTax === true ? INCOME_TAX_AUTO_LEDGERS : []),
  ];

  await db.insert(chartOfAccounts).values(
    accountsToSeed.map((acc) => ({
      tenant_id: tenantId,
      entity_id: entityId,
      gl_code: acc.gl_code,
      name: acc.name,
      account_group: acc.account_group,
      sub_group: acc.sub_group,
      parent_group_name: acc.sub_group,
      tds_section: "tds_section" in acc ? acc.tds_section : "",
      tds_rate: "tds_rate" in acc ? acc.tds_rate : "0",
      opening_balance: "0",
    }))
  );

  await db.insert(costCenters).values([
    {
      tenant_id: tenantId,
      entity_id: entityId,
      code: `${branchCode}-HO`,
      name: "Head Office Control",
      department: "Finance & Admin",
    },
    {
      tenant_id: tenantId,
      entity_id: entityId,
      code: `${branchCode}-OPS`,
      name: "Operations & Sales",
      department: "Operations",
    },
  ]);

  await db.insert(unitMasters).values(
    DEFAULT_UNIT_MASTERS.map((u) => ({
      tenant_id: tenantId,
      entity_id: entityId,
      symbol: u.symbol,
      formal_name: u.formal_name,
      uqc_code: u.uqc_code,
      decimal_places: u.decimal_places,
      is_simple_unit: true,
    }))
  );

  await db.insert(godowns).values({
    tenant_id: tenantId,
    entity_id: entityId,
    name: "Main Location",
    parent_godown_name: "",
  });

  await db.insert(voucherTypes).values(
    DEFAULT_VOUCHER_TYPES.map((vt) => ({
      tenant_id: tenantId,
      entity_id: entityId,
      name: vt.name,
      parent_type: vt.parent_type,
      affects_stock: vt.affects_stock,
      is_tax_invoice: vt.is_tax_invoice,
    }))
  );
}

export async function ensureFeatureLedgers(
  tenantId: string,
  entityId: string,
  flags: Partial<EntityFeatureFlags>
) {
  const desired = [
    ...(flags.gst ? GST_ELECTRONIC_LEDGERS : []),
    ...(flags.tds ? TDS_AUTO_LEDGERS : []),
    ...(flags.tcs ? TCS_AUTO_LEDGERS : []),
    ...(flags.payroll ? PAYROLL_AUTO_LEDGERS : []),
    ...(flags.manufacturing || flags.bom || flags.jobWork ? MANUFACTURING_AUTO_LEDGERS : []),
    ...(flags.incomeTax ? INCOME_TAX_AUTO_LEDGERS : []),
  ];
  if (desired.length === 0) return;

  const existing = await db
    .select({ gl_code: chartOfAccounts.gl_code })
    .from(chartOfAccounts)
    .where(and(eq(chartOfAccounts.tenant_id, tenantId), eq(chartOfAccounts.entity_id, entityId)));

  const existingCodes = new Set(existing.map((e) => e.gl_code));
  const missing = desired.filter((acc) => !existingCodes.has(acc.gl_code));
  if (missing.length === 0) return;

  await db.insert(chartOfAccounts).values(
    missing.map((acc) => ({
      tenant_id: tenantId,
      entity_id: entityId,
      gl_code: acc.gl_code,
      name: acc.name,
      account_group: acc.account_group,
      sub_group: acc.sub_group,
      parent_group_name: acc.sub_group,
      tds_section: "tds_section" in acc ? acc.tds_section : "",
      tds_rate: "tds_rate" in acc ? acc.tds_rate : "0",
      opening_balance: "0",
    }))
  );
}

export async function getUserTenants(userId: string, userEmail?: string | null) {
  const owned = await db
    .select()
    .from(tenants)
    .where(eq(tenants.owner_user_id, userId))
    .orderBy(desc(tenants.created_at));

  const memberWhere = userEmail
    ? or(eq(tenantMembers.user_id, userId), eq(tenantMembers.user_email, userEmail.toLowerCase()))
    : eq(tenantMembers.user_id, userId);

  const memberRows = await db.select().from(tenantMembers).where(memberWhere);
  const memberTenantIds = memberRows
    .map((m) => m.tenant_id)
    .filter((id) => !owned.some((t) => t.id === id));

  const shared =
    memberTenantIds.length > 0
      ? await db.select().from(tenants).where(inArray(tenants.id, memberTenantIds))
      : [];

  return [...owned, ...shared];
}

let payrollSchemaEnsured = false;
let payrollSchemaPromise: Promise<void> | null = null;

export async function ensurePayrollSchemaReady() {
  if (payrollSchemaEnsured) return;
  if (payrollSchemaPromise) return payrollSchemaPromise;
  payrollSchemaPromise = (async () => {
  try {
    const pre = await pool.query(
      `SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='payroll_runs' AND column_name='challan_status' LIMIT 1`
    );
    if (pre.rowCount && pre.rowCount > 0) {
      payrollSchemaEnsured = true;
      return;
    }
    await pool.query(`
      CREATE TABLE IF NOT EXISTS employees (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
        emp_code text NOT NULL,
        full_name text NOT NULL,
        father_or_spouse_name text NOT NULL DEFAULT '',
        relationship_type text NOT NULL DEFAULT 'FATHER',
        date_of_birth text NOT NULL DEFAULT '',
        gender text NOT NULL DEFAULT 'M',
        marital_status text NOT NULL DEFAULT 'SINGLE',
        date_of_joining text NOT NULL DEFAULT '2026-04-01',
        date_of_exit text NOT NULL DEFAULT '',
        exit_reason text NOT NULL DEFAULT '',
        designation text NOT NULL DEFAULT '',
        department text NOT NULL DEFAULT 'Operations',
        phone text NOT NULL DEFAULT '',
        email text NOT NULL DEFAULT '',
        pan text NOT NULL DEFAULT '',
        aadhaar_number text NOT NULL DEFAULT '',
        uan_number text NOT NULL DEFAULT '',
        previous_pf_member_id text NOT NULL DEFAULT '',
        esic_ip_number text NOT NULL DEFAULT '',
        esic_dispensary text NOT NULL DEFAULT '',
        nominee_name text NOT NULL DEFAULT '',
        nominee_relation text NOT NULL DEFAULT '',
        international_worker boolean NOT NULL DEFAULT false,
        bank_name text NOT NULL DEFAULT '',
        bank_account_no text NOT NULL DEFAULT '',
        bank_ifsc text NOT NULL DEFAULT '',
        basic_salary numeric(14,2) NOT NULL DEFAULT 15000,
        da_salary numeric(14,2) NOT NULL DEFAULT 0,
        hra numeric(14,2) NOT NULL DEFAULT 0,
        conveyance_allowance numeric(14,2) NOT NULL DEFAULT 0,
        special_allowance numeric(14,2) NOT NULL DEFAULT 0,
        epf_applicable boolean NOT NULL DEFAULT true,
        epf_cap_15k boolean NOT NULL DEFAULT true,
        esi_applicable boolean NOT NULL DEFAULT true,
        pt_applicable boolean NOT NULL DEFAULT false,
        pt_amount numeric(10,2) NOT NULL DEFAULT 0,
        tds_monthly numeric(12,2) NOT NULL DEFAULT 0,
        status text NOT NULL DEFAULT 'ACTIVE',
        profile_history text NOT NULL DEFAULT '[]',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE employees ADD COLUMN IF NOT EXISTS profile_history text NOT NULL DEFAULT '[]';
      CREATE TABLE IF NOT EXISTS attendance_logs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
        employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        attendance_date text NOT NULL,
        month_key text NOT NULL,
        status text NOT NULL DEFAULT 'PRESENT',
        overtime_hours numeric(6,2) NOT NULL DEFAULT 0,
        remarks text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS employee_id uuid REFERENCES employees(id) ON DELETE SET NULL;
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS month_key text NOT NULL DEFAULT '';
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS esic_ip_number text DEFAULT '';
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS working_days numeric(6,2) NOT NULL DEFAULT 30;
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS paid_days numeric(6,2) NOT NULL DEFAULT 30;
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS ncp_days numeric(6,2) NOT NULL DEFAULT 0;
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS basic_earned numeric(14,2) NOT NULL DEFAULT 0;
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS hra_earned numeric(14,2) NOT NULL DEFAULT 0;
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS other_earned numeric(14,2) NOT NULL DEFAULT 0;
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS overtime_pay numeric(14,2) NOT NULL DEFAULT 0;
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS eps_employer numeric(14,2) NOT NULL DEFAULT 0;
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS epf_admin_charges numeric(14,2) NOT NULL DEFAULT 0;
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS professional_tax numeric(12,2) NOT NULL DEFAULT 0;
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS tds_deducted numeric(12,2) NOT NULL DEFAULT 0;
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS challan_status text NOT NULL DEFAULT 'POSTED';
    `);
    payrollSchemaEnsured = true;
  } catch (err) {
    console.error("[ensurePayrollSchemaReady warning]", err);
  } finally {
    payrollSchemaPromise = null;
  }
  })();
  return payrollSchemaPromise;
}

export async function getTenantWorkspaceData(
  tenantId: string,
  entityId?: string | null,
  opts?: {
    strictBranchOnly?: boolean;
    preloaded?: {
      entities?: Array<typeof entities.$inferSelect>;
      accountGroups?: Array<typeof accountGroups.$inferSelect>;
      chartOfAccounts?: Array<typeof chartOfAccounts.$inferSelect>;
    };
  }
) {
  await Promise.all([ensureErpSchemaReady(), ensurePayrollSchemaReady()]);
  const scopedEntityId = entityId && entityId !== "ALL" ? entityId : null;
  const strictBranchId = opts?.strictBranchOnly && scopedEntityId ? scopedEntityId : null;
  const vchScope = scopedEntityId
    ? and(eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, scopedEntityId))
    : eq(vouchers.tenant_id, tenantId);
  const invScope = scopedEntityId
    ? and(eq(inventoryItems.tenant_id, tenantId), eq(inventoryItems.entity_id, scopedEntityId))
    : eq(inventoryItems.tenant_id, tenantId);
  const movScope = scopedEntityId
    ? and(eq(inventoryMovements.tenant_id, tenantId), eq(inventoryMovements.entity_id, scopedEntityId))
    : eq(inventoryMovements.tenant_id, tenantId);
  const partyScope = scopedEntityId
    ? and(
        eq(partyProfiles.tenant_id, tenantId),
        or(eq(partyProfiles.entity_id, scopedEntityId), isNull(partyProfiles.entity_id))
      )
    : eq(partyProfiles.tenant_id, tenantId);

  const [
    entityList,
    memberList,
    accountGroupList,
    coaList,
    ccList,
    unitList,
    godownList,
    stockGroupList,
    stockCatList,
    voucherTypeList,
    voucherList,
    voucherCountRes,
    tdsList,
    payrollList,
    invItems,
    invCountRes,
    invMovements,
    parties,
    partyCountRes,
    mfgBoms,
    mfgOrders,
  ] = await Promise.all([
    opts?.preloaded?.entities
      ? Promise.resolve(opts.preloaded.entities)
      : db
          .select()
          .from(entities)
          .where(
            strictBranchId
              ? and(eq(entities.tenant_id, tenantId), eq(entities.id, strictBranchId))
              : eq(entities.tenant_id, tenantId)
          ),
    db
      .select()
      .from(tenantMembers)
      .where(
        strictBranchId
          ? and(eq(tenantMembers.tenant_id, tenantId), eq(tenantMembers.entity_id, strictBranchId))
          : eq(tenantMembers.tenant_id, tenantId)
      ),
    opts?.preloaded?.accountGroups
      ? Promise.resolve(opts.preloaded.accountGroups)
      : db.select().from(accountGroups).where(eq(accountGroups.tenant_id, tenantId)).catch(() => []),
    opts?.preloaded?.chartOfAccounts
      ? Promise.resolve(opts.preloaded.chartOfAccounts)
      : db
          .select()
          .from(chartOfAccounts)
          .where(
            strictBranchId
              ? and(eq(chartOfAccounts.tenant_id, tenantId), eq(chartOfAccounts.entity_id, strictBranchId))
              : eq(chartOfAccounts.tenant_id, tenantId)
          ),
    db
      .select()
      .from(costCenters)
      .where(
        strictBranchId
          ? and(eq(costCenters.tenant_id, tenantId), eq(costCenters.entity_id, strictBranchId))
          : eq(costCenters.tenant_id, tenantId)
      ),
    db.select().from(unitMasters).where(eq(unitMasters.tenant_id, tenantId)).catch(() => []),
    db
      .select()
      .from(godowns)
      .where(
        strictBranchId
          ? and(eq(godowns.tenant_id, tenantId), eq(godowns.entity_id, strictBranchId))
          : eq(godowns.tenant_id, tenantId)
      )
      .catch(() => []),
    db
      .select()
      .from(stockGroups)
      .where(
        strictBranchId
          ? and(eq(stockGroups.tenant_id, tenantId), eq(stockGroups.entity_id, strictBranchId))
          : eq(stockGroups.tenant_id, tenantId)
      )
      .catch(() => []),
    db
      .select()
      .from(stockCategories)
      .where(
        strictBranchId
          ? and(eq(stockCategories.tenant_id, tenantId), eq(stockCategories.entity_id, strictBranchId))
          : eq(stockCategories.tenant_id, tenantId)
      )
      .catch(() => []),
    db
      .select()
      .from(voucherTypes)
      .where(
        strictBranchId
          ? and(eq(voucherTypes.tenant_id, tenantId), eq(voucherTypes.entity_id, strictBranchId))
          : eq(voucherTypes.tenant_id, tenantId)
      )
      .catch(() => []),
    db
      .select()
      .from(vouchers)
      .where(vchScope)
      .orderBy(desc(vouchers.posting_date), desc(vouchers.created_at))
      .limit(100),
    db
      .select({
        cnt: sql<number>`count(*)::int`,
        journalsCnt: sql<number>`count(*) FILTER (WHERE ${vouchers.voucher_type} = 'JOURNAL' AND ${vouchers.status} = 'POSTED')::int`,
        bankTurnover: sql<string>`COALESCE(SUM(${vouchers.total_amount}) FILTER (WHERE ${vouchers.voucher_type} IN ('RECEIPT', 'PAYMENT', 'CONTRA', 'BANK') AND ${vouchers.status} = 'POSTED'), 0)::numeric(18,2)`,
      })
      .from(vouchers)
      .where(vchScope),
    db
      .select()
      .from(tdsChallans)
      .where(
        strictBranchId
          ? and(eq(tdsChallans.tenant_id, tenantId), eq(tdsChallans.entity_id, strictBranchId))
          : eq(tdsChallans.tenant_id, tenantId)
      )
      .orderBy(desc(tdsChallans.created_at))
      .limit(50),
    db
      .select()
      .from(payrollRuns)
      .where(
        strictBranchId
          ? and(eq(payrollRuns.tenant_id, tenantId), eq(payrollRuns.entity_id, strictBranchId))
          : eq(payrollRuns.tenant_id, tenantId)
      )
      .orderBy(desc(payrollRuns.created_at))
      .limit(50)
      .catch(() => []),
    db
      .select()
      .from(inventoryItems)
      .where(invScope)
      .orderBy(desc(inventoryItems.created_at))
      .limit(250),
    db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(inventoryItems)
      .where(invScope),
    db
      .select({
        ...getTableColumns(inventoryMovements),
        item_name: inventoryItems.name,
        party_name: vouchers.party_name,
      })
      .from(inventoryMovements)
      .leftJoin(inventoryItems, eq(inventoryMovements.item_id, inventoryItems.id))
      .leftJoin(vouchers, eq(inventoryMovements.voucher_id, vouchers.id))
      .where(movScope)
      .orderBy(desc(inventoryMovements.movement_date), desc(inventoryMovements.created_at))
      .limit(80),
    db
      .select()
      .from(partyProfiles)
      .where(partyScope)
      .orderBy(desc(partyProfiles.created_at))
      .limit(250),
    db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(partyProfiles)
      .where(partyScope),
    db
      .select()
      .from(manufacturingBoms)
      .where(
        strictBranchId
          ? and(eq(manufacturingBoms.tenant_id, tenantId), eq(manufacturingBoms.entity_id, strictBranchId))
          : eq(manufacturingBoms.tenant_id, tenantId)
      )
      .orderBy(desc(manufacturingBoms.created_at)),
    db
      .select()
      .from(manufacturingOrders)
      .where(
        strictBranchId
          ? and(eq(manufacturingOrders.tenant_id, tenantId), eq(manufacturingOrders.entity_id, strictBranchId))
          : eq(manufacturingOrders.tenant_id, tenantId)
      )
      .orderBy(desc(manufacturingOrders.created_at))
      .limit(50),
  ]);

  const sanitizedEntities = entityList.map((e) => ({
    ...e,
    eway_api_key_enc: e.eway_api_key_enc ? maskSecret(decryptSecret(e.eway_api_key_enc)) : "",
    eway_password_enc: e.eway_password_enc ? "SAVED" : "",
  }));

  const voucherIds = voucherList.map((v) => v.id);
  const [lines, invLines, attachments] =
    voucherIds.length > 0
      ? await Promise.all([
          db.select().from(journalLines).where(inArray(journalLines.voucher_id, voucherIds)),
          db
            .select()
            .from(voucherInventoryLines)
            .where(inArray(voucherInventoryLines.voucher_id, voucherIds))
            .catch(() => []),
          db
            .select()
            .from(voucherAttachments)
            .where(inArray(voucherAttachments.voucher_id, voucherIds)),
        ])
      : [[], [], []];

  return {
    entities: sanitizedEntities,
    members: memberList,
    accountGroups: accountGroupList,
    chartOfAccounts: coaList,
    costCenters: ccList,
    unitMasters: unitList,
    godowns: godownList,
    stockGroups: stockGroupList,
    stockCategories: stockCatList,
    voucherTypes: voucherTypeList,
    vouchers: voucherList,
    totalVouchersCount: Number(voucherCountRes[0]?.cnt ?? voucherList.length),
    totalJournalsCount: Number(voucherCountRes[0]?.journalsCnt ?? 0),
    totalBankTurnover: Number(voucherCountRes[0]?.bankTurnover ?? 0),
    journalLines: lines,
    voucherInventoryLines: invLines,
    attachments,
    tdsChallans: tdsList,
    payrollRuns: payrollList,
    inventoryItems: invItems,
    totalItemsCount: Number(invCountRes[0]?.cnt ?? invItems.length),
    inventoryMovements: invMovements,
    partyProfiles: parties,
    totalPartiesCount: Number(partyCountRes[0]?.cnt ?? parties.length),
    manufacturingBoms: mfgBoms,
    manufacturingOrders: mfgOrders,
  };
}

export async function computeFinancialStatements(
  tenantId: string,
  entityId?: string | null,
  opts?: {
    fromDate?: string | null;
    toDate?: string | null;
    preloaded?: {
      entities?: Array<typeof entities.$inferSelect>;
      accountGroups?: Array<typeof accountGroups.$inferSelect>;
      chartOfAccounts?: Array<typeof chartOfAccounts.$inferSelect>;
    };
  }
) {
  await ensureErpSchemaReady();

  const filterCondition = entityId
    ? and(eq(chartOfAccounts.tenant_id, tenantId), eq(chartOfAccounts.entity_id, entityId))
    : eq(chartOfAccounts.tenant_id, tenantId);

  const dateConds = [eq(vouchers.tenant_id, tenantId), eq(vouchers.status, "POSTED")];
  if (entityId) dateConds.push(eq(vouchers.entity_id, entityId));
  if (opts?.fromDate) dateConds.push(gte(vouchers.posting_date, opts.fromDate));
  if (opts?.toDate) dateConds.push(lte(vouchers.posting_date, opts.toDate));

  // Only aggregate journal lines belonging to POSTED vouchers via direct INNER JOIN (faster than IN subquery)
  const [accountsList, lineSums, groupRows] = await Promise.all([
    opts?.preloaded?.chartOfAccounts
      ? Promise.resolve(
          entityId
            ? opts.preloaded.chartOfAccounts.filter((a) => a.entity_id === entityId)
            : opts.preloaded.chartOfAccounts
        )
      : db
          .select({
            id: chartOfAccounts.id,
            entity_id: chartOfAccounts.entity_id,
            gl_code: chartOfAccounts.gl_code,
            name: chartOfAccounts.name,
            account_group: chartOfAccounts.account_group,
            sub_group: chartOfAccounts.sub_group,
            parent_group_name: chartOfAccounts.parent_group_name,
            opening_balance: chartOfAccounts.opening_balance,
            opening_balance_type: chartOfAccounts.opening_balance_type,
          })
          .from(chartOfAccounts)
          .where(filterCondition),
    db
      .select({
        accountId: journalLines.account_id,
        totalDebit: sql<string>`COALESCE(SUM(${journalLines.debit}), 0)::numeric(16,2)`,
        totalCredit: sql<string>`COALESCE(SUM(${journalLines.credit}), 0)::numeric(16,2)`,
      })
      .from(journalLines)
      .innerJoin(vouchers, eq(journalLines.voucher_id, vouchers.id))
      .where(
        and(
          eq(journalLines.tenant_id, tenantId),
          ...(entityId ? [eq(journalLines.entity_id, entityId)] : []),
          ...dateConds
        )
      )
      .groupBy(journalLines.account_id),
    opts?.preloaded?.accountGroups
      ? Promise.resolve(opts.preloaded.accountGroups)
      : db.select().from(accountGroups).where(eq(accountGroups.tenant_id, tenantId)).catch(() => []),
  ]);

  const sumMap = new Map(
    lineSums.map((s) => [s.accountId, { debit: Number(s.totalDebit ?? 0), credit: Number(s.totalCredit ?? 0) }])
  );
  const groupByName = new Map(groupRows.map((g) => [g.name.toLowerCase(), g]));

  const trialBalance = accountsList.map((acc) => {
    const s = sumMap.get(acc.id);
    const debit = s?.debit ?? 0;
    const credit = s?.credit ?? 0;
    const rawOpening = Number(acc.opening_balance ?? 0);
    const openingSigned =
      String(acc.opening_balance_type || "DR").toUpperCase() === "CR"
        ? -Math.abs(rawOpening)
        : Math.abs(rawOpening);
    const net = Number((openingSigned + debit - credit).toFixed(2));
    const grpMeta = groupByName.get((acc.parent_group_name || acc.sub_group || "").toLowerCase());
    return {
      accountId: acc.id,
      entityId: acc.entity_id,
      glCode: acc.gl_code,
      name: acc.name,
      accountGroup: acc.account_group,
      subGroup: acc.sub_group,
      parentGroupName: acc.parent_group_name || acc.sub_group,
      affectsGrossProfit: Boolean(
        grpMeta?.affects_gross_profit ||
          /purchase|sales|direct expense|direct cost/i.test(`${acc.sub_group} ${acc.parent_group_name}`)
      ),
      openingBalance: String(openingSigned),
      totalDebit: debit,
      totalCredit: credit,
      netBalance: net,
    };
  });

  const totals = {
    totalDebit: Number(trialBalance.reduce((s, r) => s + r.totalDebit, 0).toFixed(2)),
    totalCredit: Number(trialBalance.reduce((s, r) => s + r.totalCredit, 0).toFixed(2)),
    revenue: Number(
      trialBalance
        .filter((r) => r.accountGroup === "REVENUE")
        .reduce((s, r) => s + (r.totalCredit - r.totalDebit), 0)
        .toFixed(2)
    ),
    expenses: Number(
      trialBalance
        .filter((r) => r.accountGroup === "EXPENSE")
        .reduce((s, r) => s + (r.totalDebit - r.totalCredit), 0)
        .toFixed(2)
    ),
    assets: Number(
      trialBalance
        .filter((r) => r.accountGroup === "ASSET")
        .reduce((s, r) => s + r.netBalance, 0)
        .toFixed(2)
    ),
    liabilities: Number(
      trialBalance
        .filter((r) => r.accountGroup === "LIABILITY" || r.accountGroup === "EQUITY")
        .reduce((s, r) => s + -r.netBalance, 0)
        .toFixed(2)
    ),
  };

  const netProfit = Number((totals.revenue - totals.expenses).toFixed(2));
  const liabilitiesAndEquity = Number((totals.liabilities + netProfit).toFixed(2));

  const vchConds = [eq(vouchers.tenant_id, tenantId)];
  if (entityId) vchConds.push(eq(vouchers.entity_id, entityId));
  if (opts?.fromDate) vchConds.push(gte(vouchers.posting_date, opts.fromDate));
  if (opts?.toDate) vchConds.push(lte(vouchers.posting_date, opts.toDate));

  // Bill-wise AR/AP aging is an "as-of" balance sheet view: include ALL POSTED vouchers <= toDate
  // (do NOT apply fromDate, otherwise cross-FY invoices paid this FY look falsely open!).
  const asOfConds = [eq(vouchers.tenant_id, tenantId), eq(vouchers.status, "POSTED")];
  if (entityId) asOfConds.push(eq(vouchers.entity_id, entityId));
  if (opts?.toDate) asOfConds.push(lte(vouchers.posting_date, opts.toDate));
  const asOfPostedVchSubq = db
    .select({ id: vouchers.id })
    .from(vouchers)
    .where(and(...asOfConds));

  // Query slim voucher projections & SQL summaries (avoids downloading 23MB+ full QR/narration blobs per load)
  const [entityRows, tenantVouchersRaw, invAggRows, billRowsRaw, dnDirRes] = await Promise.all([
    opts?.preloaded?.entities
      ? Promise.resolve(opts.preloaded.entities)
      : db.select().from(entities).where(eq(entities.tenant_id, tenantId)),
    db
      .select({
        id: vouchers.id,
        entity_id: vouchers.entity_id,
        voucher_number: vouchers.voucher_number,
        voucher_type: vouchers.voucher_type,
        voucher_sub_type: vouchers.voucher_sub_type,
        posting_date: vouchers.posting_date,
        due_date: vouchers.due_date,
        party_name: vouchers.party_name,
        party_gstin: vouchers.party_gstin,
        supplier_invoice_no: vouchers.supplier_invoice_no,
        supplier_invoice_date: vouchers.supplier_invoice_date,
        taxable_amount: vouchers.taxable_amount,
        gst_amount: vouchers.gst_amount,
        tds_amount: vouchers.tds_amount,
        cess_amount: vouchers.cess_amount,
        round_off_amount: vouchers.round_off_amount,
        total_amount: vouchers.total_amount,
        paid_amount: vouchers.paid_amount,
        payment_status: vouchers.payment_status,
        eway_bill_no: vouchers.eway_bill_no,
        is_import: vouchers.is_import,
        is_eligible_for_itc: vouchers.is_eligible_for_itc,
        gst_registration_type: vouchers.gst_registration_type,
        gst_return_section: vouchers.gst_return_section,
        gst_recon_status: vouchers.gst_recon_status,
        gst_uncertain_reason: vouchers.gst_uncertain_reason,
        status: vouchers.status,
        narration: sql<string>`LEFT(COALESCE(${vouchers.narration}, ''), 160)`,
      })
      .from(vouchers)
      .where(and(...vchConds))
      .orderBy(desc(vouchers.posting_date)),
    db
      .select({
        entityId: inventoryItems.entity_id,
        totalSkus: sql<number>`count(*)::int`,
        totalVal: sql<string>`COALESCE(SUM(CASE WHEN ${inventoryItems.qty_on_hand} > 0 AND ${inventoryItems.avg_cost} > 0 THEN ${inventoryItems.qty_on_hand} * ${inventoryItems.avg_cost} ELSE 0 END), 0)::numeric(16,2)`,
        lowStockCount: sql<number>`count(*) FILTER (WHERE ${inventoryItems.qty_on_hand} <= ${inventoryItems.reorder_level})::int`,
      })
      .from(inventoryItems)
      .where(eq(inventoryItems.tenant_id, tenantId))
      .groupBy(inventoryItems.entity_id),
    db
      .select({
        entity_id: billAllocations.entity_id,
        voucher_id: billAllocations.voucher_id,
        party_name: billAllocations.party_name,
        bill_name: billAllocations.bill_name,
        bill_date: billAllocations.bill_date,
        due_date: billAllocations.due_date,
        amount: billAllocations.amount,
        dr_cr: billAllocations.dr_cr,
      })
      .from(billAllocations)
      .innerJoin(vouchers, eq(billAllocations.voucher_id, vouchers.id))
      .where(
        and(
          eq(billAllocations.tenant_id, tenantId),
          ...(entityId ? [eq(billAllocations.entity_id, entityId)] : []),
          ...asOfConds
        )
      )
      .catch(() => []),
    db
      .execute(sql`
        SELECT v.id,
          CASE
            WHEN COALESCE(SUM(CASE WHEN coa.account_group = 'REVENUE' THEN jl.credit ELSE 0 END), 0) > 0 THEN 'OUTWARD'
            WHEN COALESCE(SUM(CASE WHEN coa.account_group = 'EXPENSE' THEN jl.credit ELSE 0 END), 0) > 0 THEN 'INWARD'
            ELSE 'OTHER'
          END AS dir
        FROM vouchers v
        INNER JOIN journal_lines jl ON jl.voucher_id = v.id
        INNER JOIN chart_of_accounts coa ON coa.id = jl.account_id
        WHERE v.tenant_id = ${tenantId}::uuid
          AND v.status = 'POSTED'
          AND v.voucher_type = 'DEBIT_NOTE'
          ${entityId ? sql`AND v.entity_id = ${entityId}::uuid` : sql``}
        GROUP BY v.id
      `)
      .catch(() => ({ rows: [] })),
  ]);

  const tenantVouchers = tenantVouchersRaw as unknown as Array<typeof vouchers.$inferSelect>;
  const billRows = billRowsRaw as unknown as Array<typeof billAllocations.$inferSelect>;
  void asOfPostedVchSubq;
  const postedVouchers = tenantVouchers.filter((v) => v.status === "POSTED");
  const invAggMap = new Map(invAggRows.map((r) => [r.entityId, r]));

  const scopedEntityRows = entityId ? entityRows.filter((e) => e.id === entityId) : entityRows;
  const branchStatements = scopedEntityRows.map((ent) => {
    const branchAccounts = trialBalance.filter((r) => r.entityId === ent.id);
    const rev = Number(
      branchAccounts
        .filter((r) => r.accountGroup === "REVENUE")
        .reduce((s, r) => s + (r.totalCredit - r.totalDebit), 0)
        .toFixed(2)
    );
    const exp = Number(
      branchAccounts
        .filter((r) => r.accountGroup === "EXPENSE")
        .reduce((s, r) => s + (r.totalDebit - r.totalCredit), 0)
        .toFixed(2)
    );
    const branchAssets = Number(
      branchAccounts
        .filter((r) => r.accountGroup === "ASSET")
        .reduce((s, r) => s + r.netBalance, 0)
        .toFixed(2)
    );
    const branchLiab = Number(
      branchAccounts
        .filter((r) => r.accountGroup === "LIABILITY" || r.accountGroup === "EQUITY")
        .reduce((s, r) => s + -r.netBalance, 0)
        .toFixed(2)
    );
    const branchStockValue = Number(invAggMap.get(ent.id)?.totalVal ?? 0);
    return {
      entityId: ent.id,
      companyCode: ent.company_code,
      entityName: ent.name,
      isGstRegistered: ent.is_gst_registered,
      revenue: rev,
      expenses: exp,
      netProfit: Number((rev - exp).toFixed(2)),
      assets: branchAssets,
      liabilitiesAndEquity: Number((branchLiab + (rev - exp)).toFixed(2)),
      stockValue: branchStockValue,
    };
  });

  // AR / AP Payment Aging (prefers bill_allocations when present, falls back to open vouchers)
  const asOfRefMs = opts?.toDate ? new Date(`${opts.toDate}T00:00:00Z`).getTime() : NaN;
  const todayMs = Number.isFinite(asOfRefMs) ? asOfRefMs : Date.now();
  const agingBuckets = { current0to30: 0, days31to60: 0, days61to90: 0, over90: 0 };
  const openReceivables: Array<{
    voucherId: string;
    voucherNumber: string;
    partyName: string;
    voucherType: string;
    postingDate: string;
    dueDate: string;
    totalAmount: number;
    paidAmount: number;
    balanceDue: number;
    ageDays: number;
    paymentStatus: string;
  }> = [];

  const allocatedVoucherIds = new Set(billRows.map((b) => b.voucher_id));
  if (billRows.length > 0) {
    const billMap = new Map<
      string,
      { voucherId: string; billName: string; partyName: string; date: string; dueDate: string; dr: number; cr: number }
    >();
    for (const b of billRows) {
      const k = `${b.entity_id}::${b.party_name}::${b.bill_name}`;
      const cur = billMap.get(k) ?? {
        voucherId: b.voucher_id,
        billName: b.bill_name,
        partyName: b.party_name || "Party",
        date: b.bill_date || "",
        dueDate: b.due_date || b.bill_date || "",
        dr: 0,
        cr: 0,
      };
      const amt = Math.abs(Number(b.amount || 0));
      if (b.dr_cr === "DR") cur.dr += amt;
      else cur.cr += amt;
      if (!cur.date && b.bill_date) cur.date = b.bill_date;
      billMap.set(k, cur);
    }
    for (const item of billMap.values()) {
      const diff = Number((item.dr - item.cr).toFixed(2));
      if (Math.abs(diff) <= 0.01) continue;
      const balance = Math.abs(diff);
      const refDate =
        item.dueDate || item.date || new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
      const refMs = new Date(refDate).getTime();
      const ageDays = Number.isFinite(refMs) ? Math.max(0, Math.floor((todayMs - refMs) / 86400000)) : 0;
      if (ageDays <= 30) agingBuckets.current0to30 += balance;
      else if (ageDays <= 60) agingBuckets.days31to60 += balance;
      else if (ageDays <= 90) agingBuckets.days61to90 += balance;
      else agingBuckets.over90 += balance;

      if (openReceivables.length < 300) {
        openReceivables.push({
          voucherId: item.voucherId,
          voucherNumber: item.billName,
          partyName: item.partyName,
          voucherType: diff > 0 ? "SALES" : "PURCHASE",
          postingDate: item.date || refDate,
          dueDate: refDate,
          totalAmount: Math.max(item.dr, item.cr),
          paidAmount: Math.min(item.dr, item.cr),
          balanceDue: balance,
          ageDays,
          paymentStatus: Math.min(item.dr, item.cr) > 0 ? "PARTIAL" : "OPEN",
        });
      }
    }
  }
  // Always ALSO include posted Sales/Purchase invoices without bill_allocations so manual bills never vanish!
  for (const v of postedVouchers) {
    if (v.voucher_type !== "SALES" && v.voucher_type !== "PURCHASE") continue;
    if (allocatedVoucherIds.has(v.id)) continue;
    const total = Number(v.total_amount);
    const paid = Number(v.paid_amount ?? 0);
    const balance = Number(Math.max(0, total - paid).toFixed(2));
    if (balance <= 0.01) continue;

    const refDate = v.due_date && v.due_date !== "N/A" ? v.due_date : v.posting_date;
    const refMs = new Date(refDate).getTime();
    const ageDays = Number.isFinite(refMs) ? Math.max(0, Math.floor((todayMs - refMs) / 86400000)) : 0;
    if (ageDays <= 30) agingBuckets.current0to30 += balance;
    else if (ageDays <= 60) agingBuckets.days31to60 += balance;
    else if (ageDays <= 90) agingBuckets.days61to90 += balance;
    else agingBuckets.over90 += balance;

    if (openReceivables.length < 300) {
      openReceivables.push({
        voucherId: v.id,
        voucherNumber: v.voucher_number,
        partyName: v.party_name || "Counterparty",
        voucherType: v.voucher_type,
        postingDate: v.posting_date,
        dueDate: refDate,
        totalAmount: total,
        paidAmount: paid,
        balanceDue: balance,
        ageDays,
        paymentStatus: v.payment_status ?? "OPEN",
      });
    }
  }

  const scopedInvAggRows = entityId
    ? invAggRows.filter((r) => r.entityId === entityId)
    : invAggRows;
  const totalInventoryValue = Number(
    scopedInvAggRows.reduce((s, r) => s + Number(r.totalVal ?? 0), 0).toFixed(2)
  );
  const totalSkusCount = scopedInvAggRows.reduce((s, r) => s + Number(r.totalSkus ?? 0), 0);
  const lowStockCount = scopedInvAggRows.reduce((s, r) => s + Number(r.lowStockCount ?? 0), 0);

  const negativeStockRows = await db
    .select({
      id: inventoryItems.id,
      sku: inventoryItems.sku,
      name: inventoryItems.name,
      qtyOnHand: inventoryItems.qty_on_hand,
      unit: inventoryItems.unit,
    })
    .from(inventoryItems)
    .where(
      and(
        eq(inventoryItems.tenant_id, tenantId),
        ...(entityId ? [eq(inventoryItems.entity_id, entityId)] : []),
        sql`${inventoryItems.qty_on_hand} < 0`
      )
    )
    .limit(100);

  const negativeStock = negativeStockRows.map((i) => ({
    id: i.id,
    sku: i.sku,
    name: i.name,
    qtyOnHand: Number(i.qtyOnHand),
    unit: i.unit,
  }));

  const negativeLedgers = trialBalance
    .filter((r) => {
      if (r.accountGroup === "ASSET" || r.accountGroup === "EXPENSE") return r.netBalance < 0;
      return -r.netBalance < 0;
    })
    .slice(0, 100)
    .map((r) => ({
      accountId: r.accountId,
      glCode: r.glCode,
      name: r.name,
      accountGroup: r.accountGroup,
      balance:
        r.accountGroup === "ASSET" || r.accountGroup === "EXPENSE"
          ? r.netBalance
          : Number((-r.netBalance).toFixed(2)),
    }));

  const entityMap = new Map(entityRows.map((e) => [e.id, e]));
  const incompleteVouchers = tenantVouchers
    .filter((v) => {
      if (v.status === "CANCELLED" || v.status === "OPTIONAL") return false;
      const ent = entityMap.get(v.entity_id);
      const missingGstinOnB2B =
        Boolean(ent?.is_gst_registered) &&
        Number(v.gst_amount) > 0 &&
        !v.party_gstin &&
        !v.is_import;
      return v.status === "DRAFT" || Number(v.total_amount) <= 0 || missingGstinOnB2B;
    })
    .slice(0, 100)
    .map((v) => ({
      id: v.id,
      voucherNumber: v.voucher_number,
      voucherType: v.voucher_type,
      status: v.status,
      reason:
        v.status === "DRAFT"
          ? "Unposted DRAFT entry"
          : Number(v.total_amount) <= 0
          ? "Zero-amount voucher"
          : "GST voucher missing Party GSTIN",
    }));

  const statutoryAudit = evaluateStatutoryTaxAnd180DayExceptions({
    postedVouchers,
    allVouchers: tenantVouchers,
    entityMap,
    billRows,
  });

  const tdsExceptions =
    statutoryAudit.extendedTdsExceptions.length > 0
      ? statutoryAudit.extendedTdsExceptions
      : postedVouchers
          .filter((v) => {
            if (v.voucher_type !== "PURCHASE" && v.voucher_type !== "EXPENSE") return false;
            const amt = Number(v.taxable_amount || v.total_amount);
            const text = `${v.narration} ${v.party_name}`.toLowerCase();
            const kwHit = ["consulting", "software", "audit", "rent", "contractor", "freight", "commission", "legal"].some(
              (k) => text.includes(k)
            );
            return (amt >= 30000 || kwHit) && Number(v.tds_amount) <= 0;
          })
          .slice(0, 100)
          .map((v) => ({
            id: v.id,
            voucherNumber: v.voucher_number,
            partyName: v.party_name || "Vendor",
            amount: Number(v.total_amount),
            reason: "ML TDS Flag: Possible Sec 194C/194J/194I/194H/194Q/194T applicability but TDS = 0",
          }));

  const tcsExceptions = postedVouchers
    .filter((v) => {
      if (v.voucher_type !== "SALES") return false;
      const amt = Number(v.total_amount);
      const pDate = String(v.posting_date || "");
      const text = `${v.narration} ${v.party_name}`.toLowerCase();
      const isGoods206c1 = ["scrap", "timber", "tendu", "mineral"].some((k) => text.includes(k));
      const isMotorVehicle1F = text.includes("motor vehicle") && amt >= 1000000;
      const isLegacy1H = Boolean(pDate && pDate < "2025-04-01" && amt > 5000000);
      return (isGoods206c1 || isMotorVehicle1F || isLegacy1H) && Number(v.tds_amount) <= 0;
    })
    .slice(0, 100)
    .map((v) => {
      const text = `${v.narration} ${v.party_name}`.toLowerCase();
      const isScrap = text.includes("scrap");
      const is2025Act = String(v.posting_date || "") >= "2026-04-01";
      return {
        id: v.id,
        voucherNumber: v.voucher_number,
        partyName: v.party_name || "Customer",
        amount: Number(v.total_amount),
        reason: isScrap
          ? `ML TCS Flag: ${is2025Act ? "ITA 2025 Sec 394" : "Sec 206C(1)"} scrap TCS (${is2025Act ? "2%" : "1%"}) = 0`
          : text.includes("motor vehicle")
            ? "ML TCS Flag: Sec 206C(1F) motor vehicle >= ₹10L TCS (1%) = 0"
            : "ML TCS Flag: Possible Sec 206C(1)/(1H pre-Apr-2025) applicability but TCS = 0",
      };
    });

  const ewayExceptions = postedVouchers
    .filter((v) => {
      const ent = entityMap.get(v.entity_id);
      if (!ent?.is_gst_registered) return false;
      if (v.voucher_type !== "SALES" && v.voucher_type !== "PURCHASE") return false;
      return Number(v.total_amount) > 50000 && !v.eway_bill_no;
    })
    .slice(0, 100)
    .map((v) => ({
      id: v.id,
      voucherNumber: v.voucher_number,
      amount: Number(v.total_amount),
      reason: !v.party_gstin
        ? "Consignment > Rs 50,000 missing E-Way Bill & Party GSTIN"
        : "Consignment > Rs 50,000 saved without E-Way Bill number",
    }));

  const gstrExceptions = postedVouchers
    .filter((v) => {
      const ent = entityMap.get(v.entity_id);
      if (!ent?.is_gst_registered) return false;
      if (v.voucher_type !== "SALES" && v.voucher_type !== "PURCHASE") return false;
      const gst = Number(v.gst_amount);
      return (gst > 0 && !v.party_gstin && !v.is_import) || (Boolean(v.party_gstin) && !verifyGstinChecksum(v.party_gstin!));
    })
    .slice(0, 100)
    .map((v) => ({
      id: v.id,
      voucherNumber: v.voucher_number,
      reason:
        v.party_gstin && !verifyGstinChecksum(v.party_gstin)
          ? `GSTR-1/3B JSON Error: Invalid GSTIN format/checksum (${v.party_gstin})`
          : "GSTR-1 B2B / GSTR-2B Match Warning: Missing Party GSTIN on taxable invoice",
    }));

  // GSTR-9 / GSTR-9C & Annual Compliance Engine (accounts for Credit Notes, GL-classified Debit Notes & Imports on GST-registered entities only)
  const dnDirMap = new Map<string, string>(
    ((dnDirRes.rows ?? []) as Array<{ id: string; dir: string }>).map((r) => [String(r.id), String(r.dir)])
  );
  const gstPostedVouchers = postedVouchers.filter((v) => Boolean(entityMap.get(v.entity_id)?.is_gst_registered));
  const outwardDebitNotes = gstPostedVouchers.filter(
    (v) => v.voucher_type === "DEBIT_NOTE" && dnDirMap.get(v.id) === "OUTWARD"
  );
  const inwardDebitNotes = gstPostedVouchers.filter(
    (v) => v.voucher_type === "DEBIT_NOTE" && dnDirMap.get(v.id) !== "OUTWARD" && dnDirMap.get(v.id) !== "OTHER"
  );
  const isCommercialNote = (v: typeof vouchers.$inferSelect) =>
    v.gst_return_section === "EXCLUDED" ||
    /COMMERCIAL_(?:CN|DN)_NO_GST/i.test(v.voucher_sub_type || "");
  const gstSalesTurnover = Number(
    (
      gstPostedVouchers
        .filter((v) => v.voucher_type === "SALES")
        .reduce((s, v) => s + Number(v.taxable_amount || v.total_amount), 0) +
      outwardDebitNotes
        .filter((v) => !isCommercialNote(v))
        .reduce((s, v) => s + Number(v.taxable_amount || v.total_amount), 0) -
      gstPostedVouchers
        .filter((v) => v.voucher_type === "CREDIT_NOTE" && !isCommercialNote(v))
        .reduce((s, v) => s + Number(v.taxable_amount || v.total_amount), 0)
    ).toFixed(2)
  );
  const outputGstTotal = Number(
    (
      gstPostedVouchers
        .filter((v) => v.voucher_type === "SALES")
        .reduce((s, v) => s + Number(v.gst_amount), 0) +
      outwardDebitNotes
        .filter((v) => !isCommercialNote(v))
        .reduce((s, v) => s + Number(v.gst_amount), 0) -
      gstPostedVouchers
        .filter((v) => v.voucher_type === "CREDIT_NOTE" && !isCommercialNote(v))
        .reduce((s, v) => s + Number(v.gst_amount), 0)
    ).toFixed(2)
  );
  const purchaseVouchers = gstPostedVouchers.filter(
    (v) =>
      v.voucher_type === "PURCHASE" ||
      (v.voucher_type === "EXPENSE" && Number(v.gst_amount || 0) > 0) ||
      (v.voucher_type === "JOURNAL" &&
        Number(v.gst_amount || 0) > 0 &&
        v.is_eligible_for_itc !== false &&
        !/output|reversal|reclass|sales_tax_invoice|pmt/i.test(`${v.voucher_sub_type || ""} ${v.gst_return_section || ""}`) &&
        /itc_claim|purchase_tax_invoice|tds_gst_service|import_igst|rcm_liability|gst journal/i.test(v.voucher_sub_type || ""))
  );
  const debitNotes = inwardDebitNotes.filter((v) => !isCommercialNote(v) && v.is_eligible_for_itc !== false);
  const inputItcTotal = Number(
    Math.max(
      0,
      purchaseVouchers.reduce((s, v) => s + Number(v.gst_amount), 0) -
        debitNotes.reduce((s, v) => s + Number(v.gst_amount), 0)
    ).toFixed(2)
  );
  const eligiblePurchases = purchaseVouchers.filter(
    (v) => v.is_eligible_for_itc !== false && (v.is_import || Boolean(v.party_gstin && v.party_gstin.trim().length === 15))
  );
  const eligibleDebitNotes = debitNotes.filter(
    (v) => v.is_eligible_for_itc !== false && (v.is_import || Boolean(v.party_gstin && v.party_gstin.trim().length === 15))
  );
  const gstr2bEligibleItcTotal = Number(
    Math.max(
      0,
      eligiblePurchases.reduce((s, v) => s + Number(v.gst_amount), 0) -
        eligibleDebitNotes.reduce((s, v) => s + Number(v.gst_amount), 0)
    ).toFixed(2)
  );

  const seenPurchKeys = new Map<string, { voucherNumber: string; gst: number }>();
  const duplicatePurchaseWarnings: Array<{ voucherNumber: string; partyName: string; gstAmount: number; note: string }> = [];
  for (const v of purchaseVouchers) {
    const invKey = (v.supplier_invoice_no || v.voucher_number || "").trim().toLowerCase();
    const partyKey = (v.party_gstin || v.party_name || "").trim().toLowerCase();
    const composite = `${v.entity_id}::${partyKey}::${invKey}::${Number(v.taxable_amount).toFixed(2)}`;
    if (invKey && seenPurchKeys.has(composite)) {
      duplicatePurchaseWarnings.push({
        voucherNumber: v.voucher_number,
        partyName: v.party_name || "Vendor",
        gstAmount: Number(v.gst_amount),
        note: `Duplicate bill "${invKey}" entered multiple times (${v.supplier_invoice_no ? "Party Bill Match" : "Missing Supplier Bill No"})`,
      });
    } else if (invKey) {
      seenPurchKeys.set(composite, { voucherNumber: v.voucher_number, gst: Number(v.gst_amount) });
    }
  }
  const roundOffVariances = purchaseVouchers
    .map((v) => {
      const calcTotal = Number(
        (
          Number(v.taxable_amount) +
          Number(v.gst_amount) +
          Number(v.cess_amount || 0) +
          Number(v.round_off_amount || 0)
        ).toFixed(2)
      );
      const storedTotal = Number(Number(v.total_amount).toFixed(2));
      const diff = Number((storedTotal - calcTotal).toFixed(2));
      return {
        voucherNumber: v.voucher_number,
        partyName: v.party_name || "Vendor",
        calcTotal,
        storedTotal,
        diff,
        isImport: Boolean(v.is_import),
      };
    })
    .filter((x) => Math.abs(x.diff) > 1.0 && !x.isImport)
    .map(({ isImport: _omit, ...rest }) => {
      void _omit;
      return rest;
    })
    .slice(0, 100);

  const glBalanceByCode = (code: string) => {
    const rows = trialBalance.filter((t) => t.glCode === code);
    if (rows.length === 0) return 0;
    return Number(
      rows
        .reduce(
          (s, row) => s + (row.accountGroup === "ASSET" ? row.netBalance : -row.netBalance),
          0
        )
        .toFixed(2)
    );
  };

  const gstCompliance = {
    aggregateTurnover: gstSalesTurnover,
    compositionEligible: gstSalesTurnover <= 15000000,
    gstr9Applicable: gstSalesTurnover > 20000000,
    gstr9Status:
      gstSalesTurnover > 20000000
        ? "MANDATORY (> Rs 2 Cr)"
        : "OPTIONAL (Turnover <= Rs 2 Cr)",
    gstr9cApplicable: gstSalesTurnover > 50000000,
    gstr9cStatus:
      gstSalesTurnover > 50000000
        ? "MANDATORY Self-Certified Reconciliation (> Rs 5 Cr)"
        : "EXEMPT (Turnover <= Rs 5 Cr)",
    preparedGstr9: {
      fy: (() => {
        const ist = new Date(Date.now() + 330 * 60_000);
        const ref = opts?.fromDate || ist.toISOString().slice(0, 10);
        const y = Number(ref.slice(0, 4)) || ist.getUTCFullYear();
        const m = Number(ref.slice(5, 7)) || (ist.getUTCMonth() + 1);
        const sy = m >= 4 ? y : y - 1;
        return `${sy}-${String((sy + 1) % 100).padStart(2, "0")}`;
      })(),
      table4_outwardTaxable: gstSalesTurnover,
      table4_outputTax: outputGstTotal,
      table6_itcAvailed: gstr2bEligibleItcTotal,
      table6_booksPurchaseItcGross: inputItcTotal,
      table6_duplicateItcFlagged: Number(
        duplicatePurchaseWarnings.reduce((s, d) => s + d.gstAmount, 0).toFixed(2)
      ),
      table9_netTaxPayable: Number(Math.max(0, outputGstTotal - gstr2bEligibleItcTotal).toFixed(2)),
    },
    preparedGstr9c: {
      fy: (() => {
        const ist = new Date(Date.now() + 330 * 60_000);
        const ref = opts?.fromDate || ist.toISOString().slice(0, 10);
        const y = Number(ref.slice(0, 4)) || ist.getUTCFullYear();
        const m = Number(ref.slice(5, 7)) || (ist.getUTCMonth() + 1);
        const sy = m >= 4 ? y : y - 1;
        return `${sy}-${String((sy + 1) % 100).padStart(2, "0")}`;
      })(),
      table5_auditedBookTurnover: totals.revenue,
      table5_gstr9Turnover: gstSalesTurnover,
      table5_unreconciledDiff: Number((totals.revenue - gstSalesTurnover).toFixed(2)),
      table9_netPayableAsPerAudit: Number(Math.max(0, outputGstTotal - gstr2bEligibleItcTotal).toFixed(2)),
    },
    reconciliationTables: {
      gstr1OutwardTax: outputGstTotal,
      gstr3bOutputDeclared: outputGstTotal,
      gstr1Vs3bDiff: null as number | null,
      gstr1Vs3bStatus: "AWAITING_PORTAL_DATA" as const,
      booksPurchaseItc: inputItcTotal,
      gstr2bEligibleItc: gstr2bEligibleItcTotal,
      imsPendingCount: purchaseVouchers.filter((v) => !v.party_gstin && !v.is_import).length,
      gstr2bVsBooksMismatch: Number((inputItcTotal - gstr2bEligibleItcTotal).toFixed(2)),
      duplicatePurchaseCount: duplicatePurchaseWarnings.length,
      duplicatePurchaseWarnings: duplicatePurchaseWarnings.slice(0, 50),
      roundOffVariances,
      electronicLedgersInBooks: {
        creditLedger_120100: glBalanceByCode("120100"),
        cashLedger_120200: glBalanceByCode("120200"),
        imsPending_120300: glBalanceByCode("120300"),
        liabilityLedger_210100: glBalanceByCode("210100"),
      },
      rateWiseProjectReport: [0, 3, 5, 12, 18, 28, 40].map((slab) => {
        const slabVouchers = postedVouchers.filter((v) => {
          if (
            v.voucher_type !== "SALES" &&
            v.voucher_type !== "PURCHASE" &&
            v.voucher_type !== "EXPENSE" &&
            v.voucher_type !== "CREDIT_NOTE" &&
            v.voucher_type !== "DEBIT_NOTE"
          ) {
            return false;
          }
          const base = Number(v.taxable_amount);
          const gst = Number(v.gst_amount);
          if (base <= 0) return slab === 0;
          const pct = Math.round((gst / base) * 100);
          return Math.abs(pct - slab) <= 1;
        });
        return {
          gstRatePct: slab,
          voucherCount: slabVouchers.length,
          taxableTotal: Number(slabVouchers.reduce((s, v) => s + Number(v.taxable_amount), 0).toFixed(2)),
          gstTotal: Number(slabVouchers.reduce((s, v) => s + Number(v.gst_amount), 0).toFixed(2)),
        };
      }),
    },
  };

  // Trading, Manufacturing, P&L & Cash Flow
  const netByPrefix = (prefixes: string[], side: "DEBIT" | "CREDIT") =>
    Number(
      trialBalance
        .filter((r) => prefixes.some((p) => r.glCode.startsWith(p)))
        .reduce((s, r) => s + (side === "DEBIT" ? r.totalDebit - r.totalCredit : r.totalCredit - r.totalDebit), 0)
        .toFixed(2)
    );

  const rawMaterialConsumed = Number(Math.abs(netByPrefix(["5301"], "DEBIT")).toFixed(2));
  const jobWorkAndConversion = Number(Math.abs(netByPrefix(["5302"], "DEBIT")).toFixed(2));
  const costOfProduction = Number(
    Math.max(rawMaterialConsumed + jobWorkAndConversion, netByPrefix(["1302"], "DEBIT")).toFixed(2)
  );
  const salesRevenue = totals.revenue;
  const directPurchasesAndExpenses = Number(
    trialBalance
      .filter((r) => r.accountGroup === "EXPENSE" && r.affectsGrossProfit)
      .reduce((s, r) => s + (r.totalDebit - r.totalCredit), 0)
      .toFixed(2)
  );
  const directPurchases = Math.max(0, directPurchasesAndExpenses || netByPrefix(["5001"], "DEBIT"));
  const closingStock = totalInventoryValue;
  const grossProfit = Number((salesRevenue + closingStock - (directPurchases + costOfProduction)).toFixed(2));
  const operatingExpenses = Number(
    Math.max(0, totals.expenses - directPurchases - (rawMaterialConsumed + jobWorkAndConversion)).toFixed(2)
  );
  const cashBankNet = Number(
    trialBalance
      .filter((r) => r.glCode.startsWith("1001") || r.glCode.startsWith("1002") || /bank|cash/i.test(r.subGroup))
      .reduce((s, r) => s + (r.totalDebit - r.totalCredit), 0)
      .toFixed(2)
  );
  const investingOutflow = Math.max(0, netByPrefix(["1301", "1401", "1501"], "DEBIT"));
  const financingInflow = netByPrefix(["2301", "3001"], "CREDIT");
  const operatingCashFlow = Number((cashBankNet + investingOutflow - financingInflow).toFixed(2));

  return {
    trialBalance,
    manufacturingAccount: {
      rawMaterialConsumed,
      jobWorkAndConversion,
      costOfProduction,
    },
    tradingAccount: {
      salesRevenue,
      directPurchases,
      costOfProduction,
      closingStock,
      grossProfit,
    },
    pnl: {
      revenue: totals.revenue,
      expenses: totals.expenses,
      operatingExpenses,
      netProfit,
    },
    balanceSheet: {
      assets: totals.assets,
      liabilitiesAndEquity,
    },
    cashFlow: {
      operatingCashFlow,
      investingCashFlow: Number((-investingOutflow).toFixed(2)),
      financingCashFlow: financingInflow,
      netCashClosing: cashBankNet,
    },
    branchStatements,
    aging: {
      buckets: agingBuckets,
      openItems: openReceivables,
    },
    inventorySummary: {
      totalSkus: totalSkusCount,
      totalValuation: totalInventoryValue,
      lowStockCount,
    },
    exceptions: {
      negativeStock,
      negativeLedgers,
      incompleteVouchers,
      tdsExceptions,
      tcsExceptions,
      ewayExceptions,
      gstrExceptions,
      incomeTaxExceptions: statutoryAudit.incomeTaxExceptions,
      gstComplianceExceptions: statutoryAudit.gstComplianceExceptions,
      gst180DayPaymentExceptions: statutoryAudit.gst180DayPaymentExceptions,
      exceptionSummary: statutoryAudit.exceptionSummary,
    },
    gstCompliance,
    totals,
  };
}

/**
 * Shared bootstrap loader that fetches entities, accountGroups, and chartOfAccounts ONCE
 * and feeds both workspace payload and financial statements in parallel — eliminates
 * duplicate 2.8MB chart_of_accounts scans on SSR and /api/accounting/bootstrap.
 */
export async function getBootstrapBundle(
  tenantId: string,
  entityId?: string | null,
  opts?: { strictBranchOnly?: boolean; fromDate?: string | null; toDate?: string | null }
) {
  await Promise.all([ensureErpSchemaReady(), ensurePayrollSchemaReady()]);
  const strictBranchId = opts?.strictBranchOnly && entityId && entityId !== "ALL" ? entityId : null;
  const [sharedEntities, sharedGroups, sharedCoa] = await Promise.all([
    db
      .select()
      .from(entities)
      .where(
        strictBranchId
          ? and(eq(entities.tenant_id, tenantId), eq(entities.id, strictBranchId))
          : eq(entities.tenant_id, tenantId)
      ),
    db.select().from(accountGroups).where(eq(accountGroups.tenant_id, tenantId)).catch(() => []),
    db
      .select()
      .from(chartOfAccounts)
      .where(
        strictBranchId
          ? and(eq(chartOfAccounts.tenant_id, tenantId), eq(chartOfAccounts.entity_id, strictBranchId))
          : eq(chartOfAccounts.tenant_id, tenantId)
      ),
  ]);
  const preloaded = {
    entities: sharedEntities,
    accountGroups: sharedGroups,
    chartOfAccounts: sharedCoa,
  };
  const [workspace, financials] = await Promise.all([
    getTenantWorkspaceData(tenantId, entityId, { strictBranchOnly: opts?.strictBranchOnly, preloaded }),
    computeFinancialStatements(tenantId, entityId, {
      fromDate: opts?.fromDate ?? null,
      toDate: opts?.toDate ?? null,
      preloaded,
    }),
  ]);
  return { workspace, financials };
}
