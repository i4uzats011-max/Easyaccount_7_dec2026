export type VoucherRowAction = "cancel" | "delete";

export type VoucherActionResult =
  | { ok: true; message: string }
  | { ok: false; aborted: true }
  | { ok: false; aborted?: false; error: string };

/**
 * Shared Cancel (PATCH status="CANCELLED") / Delete (DELETE permanent) helper
 * used across Ledger Statement, Alt+H History, Cash Book, Payment/Receipt/Contra/Day Book
 * registers, and Drill-Down modals.
 */
export async function cancelOrDeleteVoucher({
  tenantId,
  voucherId,
  voucherNumber,
  action,
}: {
  tenantId: string;
  voucherId: string;
  voucherNumber?: string;
  action: VoucherRowAction;
}): Promise<VoucherActionResult> {
  if (!tenantId || !voucherId) {
    return { ok: false, error: "Missing company or voucher identifier." };
  }
  const label = voucherNumber?.trim() || voucherId.slice(0, 8);
  const prompt =
    action === "cancel"
      ? `Cancel voucher ${label}?\n\n• Sets status = CANCELLED\n• Removes amount from Ledger, Trial Balance & Stock\n• Keeps serial number for GSTR-1 Table 13 & Audit Trail`
      : `Permanently DELETE voucher ${label}?\n\nThis cannot be undone and removes the voucher along with its journal/inventory lines (requires Delete permission).`;
  if (typeof window !== "undefined" && !window.confirm(prompt)) {
    return { ok: false, aborted: true };
  }

  try {
    const res =
      action === "cancel"
        ? await fetch("/api/accounting/vouchers", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ tenantId, voucherId, status: "CANCELLED" }),
          })
        : await fetch(
            `/api/accounting/vouchers?tenantId=${encodeURIComponent(tenantId)}&voucherId=${encodeURIComponent(voucherId)}`,
            { method: "DELETE" }
          );
    const json = (await res.json().catch(() => ({}))) as { error?: unknown };
    if (!res.ok) {
      return {
        ok: false,
        error:
          typeof json.error === "string" && json.error.trim()
            ? json.error
            : `HTTP ${res.status}: Could not ${action} voucher ${label}.`,
      };
    }
    return {
      ok: true,
      message:
        action === "cancel"
          ? `Voucher ${label} cancelled (status = CANCELLED).`
          : `Voucher ${label} deleted permanently.`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : `Network error while trying to ${action} voucher ${label}.`,
    };
  }
}
