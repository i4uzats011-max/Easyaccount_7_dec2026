/**
 * Granular Per-User Role & Report Visibility Rights (RBAC).
 * Shared safely between Client UI and Server API routes.
 */

export type AccessPreset = "FULL" | "ENTRY_POST" | "ENTRY_ONLY" | "VIEW_ONLY" | "CUSTOM";
export type MemberRole = "MASTER_ADMIN" | "BRANCH_MANAGER" | "DATA_ENTRY" | "AUDITOR";

export interface GranularPermissions {
  entityId: string | null;
  preset: AccessPreset;
  canCreate: boolean;
  canPost: boolean;
  canAlter: boolean;
  canDelete: boolean;
  canViewConsolidated: boolean;
  canViewBalanceSheet: boolean;
  canViewPnl: boolean;
  canViewCashFlow: boolean;
  canViewGst: boolean;
  canViewTds: boolean;
  canViewAuditLog: boolean;
  canManageUsers: boolean;
}

export interface PermissionFieldMeta {
  key: keyof Omit<GranularPermissions, "entityId" | "preset">;
  label: string;
  short: string;
  category: "VOUCHER" | "REPORT" | "ADMIN";
}

export const PERMISSION_FIELDS: PermissionFieldMeta[] = [
  { key: "canCreate", label: "Create / Entry", short: "Entry", category: "VOUCHER" },
  { key: "canPost", label: "Post Vouchers", short: "Post", category: "VOUCHER" },
  { key: "canAlter", label: "Alter / Edit Entries", short: "Alter", category: "VOUCHER" },
  { key: "canDelete", label: "Delete Entries (Logged)", short: "Delete", category: "VOUCHER" },
  { key: "canViewBalanceSheet", label: "View Balance Sheet", short: "Bal. Sheet", category: "REPORT" },
  { key: "canViewPnl", label: "View Profit & Loss A/c", short: "P&L", category: "REPORT" },
  { key: "canViewCashFlow", label: "View Cash / Funds Flow", short: "Cash Flow", category: "REPORT" },
  { key: "canViewGst", label: "View GST Returns & Recon", short: "GST", category: "REPORT" },
  { key: "canViewTds", label: "View TDS & Income Tax", short: "TDS/IT", category: "REPORT" },
  { key: "canViewConsolidated", label: "View All Companies (Group)", short: "All Cos", category: "ADMIN" },
  { key: "canViewAuditLog", label: "View Edit Log & Deleted History", short: "Edit Log", category: "ADMIN" },
  { key: "canManageUsers", label: "Manage Users & Passwords", short: "Users", category: "ADMIN" },
];

export function presetToRole(preset: AccessPreset): MemberRole {
  switch (preset) {
    case "FULL":
      return "MASTER_ADMIN";
    case "ENTRY_POST":
      return "BRANCH_MANAGER";
    case "ENTRY_ONLY":
      return "DATA_ENTRY";
    case "VIEW_ONLY":
      return "AUDITOR";
    default:
      return "DATA_ENTRY";
  }
}

export function buildPresetPermissions(
  preset: AccessPreset,
  entityId: string | null = null
): GranularPermissions {
  if (preset === "FULL") {
    return {
      entityId,
      preset: "FULL",
      canCreate: true,
      canPost: true,
      canAlter: true,
      canDelete: true,
      canViewConsolidated: true,
      canViewBalanceSheet: true,
      canViewPnl: true,
      canViewCashFlow: true,
      canViewGst: true,
      canViewTds: true,
      canViewAuditLog: true,
      canManageUsers: true,
    };
  }
  if (preset === "ENTRY_POST") {
    return {
      entityId,
      preset: "ENTRY_POST",
      canCreate: true,
      canPost: true,
      canAlter: true,
      canDelete: false,
      canViewConsolidated: false,
      canViewBalanceSheet: true,
      canViewPnl: true,
      canViewCashFlow: true,
      canViewGst: true,
      canViewTds: true,
      canViewAuditLog: true,
      canManageUsers: false,
    };
  }
  if (preset === "ENTRY_ONLY") {
    return {
      entityId,
      preset: "ENTRY_ONLY",
      canCreate: true,
      canPost: false,
      canAlter: false,
      canDelete: false,
      canViewConsolidated: false,
      canViewBalanceSheet: false,
      canViewPnl: false,
      canViewCashFlow: false,
      canViewGst: true,
      canViewTds: false,
      canViewAuditLog: false,
      canManageUsers: false,
    };
  }
  // VIEW_ONLY
  return {
    entityId,
    preset: "VIEW_ONLY",
    canCreate: false,
    canPost: false,
    canAlter: false,
    canDelete: false,
    canViewConsolidated: true,
    canViewBalanceSheet: true,
    canViewPnl: true,
    canViewCashFlow: true,
    canViewGst: true,
    canViewTds: true,
    canViewAuditLog: true,
    canManageUsers: false,
  };
}

export function resolveMemberPermissions(member: {
  role?: string | null;
  entity_id?: string | null;
  access_preset?: string | null;
  can_create_voucher?: boolean | null;
  can_post_voucher?: boolean | null;
  can_delete_voucher?: boolean | null;
  can_view_consolidated?: boolean | null;
  permissions_jsonb?: Record<string, unknown> | null;
}): GranularPermissions {
  const role = String(member.role || "DATA_ENTRY").toUpperCase();
  const basePreset: AccessPreset =
    role === "MASTER_ADMIN"
      ? "FULL"
      : role === "BRANCH_MANAGER"
        ? "ENTRY_POST"
        : role === "AUDITOR"
          ? "VIEW_ONLY"
          : "ENTRY_ONLY";
  const defaults = buildPresetPermissions(
    (member.access_preset as AccessPreset) || basePreset,
    member.entity_id ?? null
  );
  const j = member.permissions_jsonb && typeof member.permissions_jsonb === "object"
    ? member.permissions_jsonb
    : {};
  const boolOr = (val: unknown, fallback: boolean) =>
    typeof val === "boolean" ? val : fallback;

  // Primary MASTER_ADMIN always keeps full control unless explicitly customized off
  if (role === "MASTER_ADMIN" && Object.keys(j).length === 0) {
    return buildPresetPermissions("FULL", member.entity_id ?? null);
  }

  return {
    entityId: member.entity_id ?? null,
    preset: (["FULL", "ENTRY_POST", "ENTRY_ONLY", "VIEW_ONLY", "CUSTOM"].includes(String(member.access_preset || ""))
      ? (member.access_preset as AccessPreset)
      : basePreset),
    canCreate: boolOr(member.can_create_voucher, boolOr(j.canCreate, defaults.canCreate)),
    canPost: boolOr(member.can_post_voucher, boolOr(j.canPost, defaults.canPost)),
    canAlter: boolOr(j.canAlter, defaults.canAlter || boolOr(member.can_post_voucher, false)),
    canDelete: boolOr(member.can_delete_voucher, boolOr(j.canDelete, defaults.canDelete)),
    canViewConsolidated: boolOr(
      member.can_view_consolidated,
      boolOr(j.canViewConsolidated, defaults.canViewConsolidated)
    ),
    canViewBalanceSheet: boolOr(j.canViewBalanceSheet, defaults.canViewBalanceSheet),
    canViewPnl: boolOr(j.canViewPnl, defaults.canViewPnl),
    canViewCashFlow: boolOr(j.canViewCashFlow, defaults.canViewCashFlow),
    canViewGst: boolOr(j.canViewGst, defaults.canViewGst),
    canViewTds: boolOr(j.canViewTds, defaults.canViewTds),
    canViewAuditLog: boolOr(j.canViewAuditLog, defaults.canViewAuditLog),
    canManageUsers: boolOr(j.canManageUsers, role === "MASTER_ADMIN"),
  };
}
