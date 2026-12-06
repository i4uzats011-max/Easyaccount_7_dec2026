export interface EntityFeatureFlags {
  gst: boolean;
  ewayBill: boolean;
  tds: boolean;
  tcs: boolean;
  incomeTax: boolean;
  manufacturing: boolean;
  bom: boolean;
  jobWork: boolean;
  batchTracking: boolean;
  payroll: boolean;
}

export const DEFAULT_ENTITY_FEATURE_FLAGS: EntityFeatureFlags = {
  gst: false,
  ewayBill: false,
  tds: false,
  tcs: false,
  incomeTax: false,
  manufacturing: false,
  bom: false,
  jobWork: false,
  batchTracking: false,
  payroll: false,
};

export function parseEntityFeatures(
  rawJson: string | null | undefined,
  isGstRegistered?: boolean
): EntityFeatureFlags {
  let parsed: Partial<EntityFeatureFlags> = {};
  if (rawJson) {
    try {
      parsed = JSON.parse(rawJson) as Partial<EntityFeatureFlags>;
    } catch {
      parsed = {};
    }
  }
  return {
    ...DEFAULT_ENTITY_FEATURE_FLAGS,
    ...parsed,
    gst: typeof parsed.gst === "boolean" ? parsed.gst : Boolean(isGstRegistered),
  };
}
