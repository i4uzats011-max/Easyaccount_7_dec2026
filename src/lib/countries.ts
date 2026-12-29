export const TRADE_COUNTRIES: string[] = [
  "India",
  "China",
  "Hong Kong",
  "United Arab Emirates",
  "United States",
  "United Kingdom",
  "Germany",
  "Japan",
  "Singapore",
  "South Korea",
  "Taiwan",
  "Vietnam",
  "Thailand",
  "Malaysia",
  "Indonesia",
  "Bangladesh",
  "Sri Lanka",
  "Nepal",
  "Bhutan",
  "Saudi Arabia",
  "Qatar",
  "Kuwait",
  "Oman",
  "Bahrain",
  "France",
  "Italy",
  "Spain",
  "Netherlands",
  "Belgium",
  "Switzerland",
  "Austria",
  "Sweden",
  "Denmark",
  "Norway",
  "Finland",
  "Poland",
  "Czech Republic",
  "Turkey",
  "Russia",
  "Australia",
  "New Zealand",
  "Canada",
  "Mexico",
  "Brazil",
  "Argentina",
  "South Africa",
  "Egypt",
  "Kenya",
  "Nigeria",
  "Israel",
  "Philippines",
  "Pakistan",
];

export const COUNTRY_ALIASES: Record<string, string> = {
  UAE: "United Arab Emirates",
  USA: "United States",
  US: "United States",
  UK: "United Kingdom",
  PRC: "China",
  HK: "Hong Kong",
  KOREA: "South Korea",
};

export function normalizeCountryOption(raw?: string | null): string {
  const clean = (raw || "").trim();
  if (!clean) return "India";
  const alias = COUNTRY_ALIASES[clean.toUpperCase()];
  if (alias) return alias;
  const hit = TRADE_COUNTRIES.find((c) => c.toLowerCase() === clean.toLowerCase());
  return hit || clean;
}
