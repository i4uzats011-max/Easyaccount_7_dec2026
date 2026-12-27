import { csvSafeCell } from "./csv-safe";

export type ResourceCategory =
  | "MACHINERY"
  | "VEHICLE"
  | "IT_EQUIPMENT"
  | "FACILITY"
  | "TOOLING"
  | "MANPOWER";

export type ResourceStatus = "AVAILABLE" | "IN_USE" | "MAINTENANCE" | "RETIRED";

export interface ErpResourceItem {
  id: string;
  code: string;
  name: string;
  category: ResourceCategory;
  department: string;
  custodian: string;
  location: string;
  unitLabel: string;
  capacityPerDay: number;
  hourlyRateInr: number;
  status: ResourceStatus;
  nextMaintenanceDate?: string;
  notes?: string;
  updatedAt: string;
}

export interface ResourceAllocation {
  id: string;
  resourceId: string;
  projectOrCostCenter: string;
  assignedTo: string;
  startDate: string;
  endDate: string;
  allocatedUnits: number;
  rateInr: number;
  totalEstimatedCost: number;
  status: "PLANNED" | "ACTIVE" | "COMPLETED" | "CANCELLED";
  notes?: string;
  createdAt: string;
}

export interface ResourceHubStore {
  resources: ErpResourceItem[];
  allocations: ResourceAllocation[];
}

export function emptyResourceHubStore(): ResourceHubStore {
  return { resources: [], allocations: [] };
}

export function computeResourceSummary(
  store: ResourceHubStore,
  asOfIso = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10)
) {
  const activeResources = store.resources.filter((r) => r.status !== "RETIRED");
  const inUseCount = activeResources.filter((r) => r.status === "IN_USE").length;
  const maintenanceCount = activeResources.filter((r) => r.status === "MAINTENANCE").length;
  const availableCount = activeResources.filter((r) => r.status === "AVAILABLE").length;
  const overdueMaintenance = activeResources.filter(
    (r) => Boolean(r.nextMaintenanceDate) && (r.nextMaintenanceDate as string) < asOfIso
  );

  const activeAllocs = store.allocations.filter((a) => a.status === "PLANNED" || a.status === "ACTIVE");
  const totalAllocatedBudget = Number(
    activeAllocs.reduce((s, a) => s + (Number(a.totalEstimatedCost) || 0), 0).toFixed(2)
  );

  // Detect overlapping ACTIVE/PLANNED allocations on the same resourceId
  const conflicts: Array<{ resourceId: string; firstProject: string; secondProject: string; overlapRange: string }> = [];
  const byRes = new Map<string, ResourceAllocation[]>();
  for (const a of activeAllocs) {
    const arr = byRes.get(a.resourceId) || [];
    arr.push(a);
    byRes.set(a.resourceId, arr);
  }
  for (const [resourceId, list] of byRes.entries()) {
    const sorted = [...list].sort((x, y) => x.startDate.localeCompare(y.startDate));
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
    const startDate = String(sorted[j].startDate || "").trim();
    const prevEnd = String(sorted[i].endDate || "").trim();
    const curEnd = String(sorted[j].endDate || "").trim();
    const prevStart = String(sorted[i].startDate || "").trim();
    if (!startDate || !prevEnd || !curEnd || !prevStart) continue;
    if (startDate <= prevEnd && curEnd >= prevStart) {
          conflicts.push({
            resourceId,
            firstProject: sorted[i].projectOrCostCenter,
            secondProject: sorted[j].projectOrCostCenter,
            overlapRange: `${startDate} to ${prevEnd < curEnd ? prevEnd : curEnd}`,
          });
        }
      }
    }
  }

  const byCategory: Record<string, { count: number; inUse: number; budget: number }> = {};
  const resById = new Map(store.resources.map((r) => [r.id, r]));
  for (const r of activeResources) {
    const b = byCategory[r.category] || { count: 0, inUse: 0, budget: 0 };
    b.count += 1;
    if (r.status === "IN_USE") b.inUse += 1;
    byCategory[r.category] = b;
  }
  for (const a of activeAllocs) {
    const r = resById.get(a.resourceId);
    if (!r) continue;
    const b = byCategory[r.category] || { count: 0, inUse: 0, budget: 0 };
    b.budget = Number((b.budget + (Number(a.totalEstimatedCost) || 0)).toFixed(2));
    byCategory[r.category] = b;
  }

  const utilisationPct =
    activeResources.length > 0 ? Number(((inUseCount / activeResources.length) * 100).toFixed(1)) : 0;

  return {
    totalResources: activeResources.length,
    inUseCount,
    availableCount,
    maintenanceCount,
    overdueMaintenanceCount: overdueMaintenance.length,
    overdueMaintenance,
    activeAllocationsCount: activeAllocs.length,
    totalAllocatedBudget,
    utilisationPct,
    conflicts,
    byCategory,
  };
}

export function exportResourceAllocationsCsv(store: ResourceHubStore): string {
  const resMap = new Map(store.resources.map((r) => [r.id, r]));
  const header = "Allocation ID,Resource Code,Resource Name,Category,Project / Cost Center,Assigned To,Start Date,End Date,Units,Rate (INR),Estimated Cost (INR),Status";
  const rows = store.allocations.map((a) => {
    const r = resMap.get(a.resourceId);
    return [
      csvSafeCell(a.id),
      csvSafeCell(r?.code || ""),
      csvSafeCell(r?.name || a.resourceId),
      csvSafeCell(r?.category || ""),
      csvSafeCell(a.projectOrCostCenter),
      csvSafeCell(a.assignedTo),
      csvSafeCell(a.startDate),
      csvSafeCell(a.endDate),
      Number(a.allocatedUnits || 0),
      Number(a.rateInr || 0).toFixed(2),
      Number(a.totalEstimatedCost || 0).toFixed(2),
      csvSafeCell(a.status),
    ].join(",");
  });
  return [header, ...rows].join("\n");
}
