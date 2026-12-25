/**
 * Indian Pincode Utilities, Region Coordinates Fallback & NIC E-Way Bill Validity Rules
 * Safe for both Client & Server components.
 */

export interface PinCoordHint {
  lat: number;
  lon: number;
  label: string;
}

export function normalizePincode(raw?: string | number | null): string {
  const digits = String(raw ?? "").replace(/\D/g, "");
  return digits.length >= 6 ? digits.slice(0, 6) : digits;
}

export function isValidIndianPincode(raw?: string | number | null): boolean {
  const clean = normalizePincode(raw);
  return /^[1-9][0-9]{5}$/.test(clean);
}

export interface PincodeStateInfo {
  stateCode: number;
  gstCode: string;
  stateName: string;
}

const GST_STATE_MAP: Record<number, string> = {
  1: "Jammu & Kashmir",
  2: "Himachal Pradesh",
  3: "Punjab",
  4: "Chandigarh",
  5: "Uttarakhand",
  6: "Haryana",
  7: "Delhi",
  8: "Rajasthan",
  9: "Uttar Pradesh",
  10: "Bihar",
  11: "Sikkim",
  12: "Arunachal Pradesh",
  13: "Nagaland",
  14: "Manipur",
  15: "Mizoram",
  16: "Tripura",
  17: "Meghalaya",
  18: "Assam",
  19: "West Bengal",
  20: "Jharkhand",
  21: "Odisha",
  22: "Chhattisgarh",
  23: "Madhya Pradesh",
  24: "Gujarat",
  26: "Dadra & Nagar Haveli and Daman & Diu",
  27: "Maharashtra",
  29: "Karnataka",
  30: "Goa",
  31: "Lakshadweep",
  32: "Kerala",
  33: "Tamil Nadu",
  34: "Puducherry",
  35: "Andaman & Nicobar Islands",
  36: "Telangana",
  37: "Andhra Pradesh",
  38: "Ladakh",
};

function buildStateInfo(stateCode: number): PincodeStateInfo | null {
  const name = GST_STATE_MAP[stateCode];
  if (!name) return null;
  return {
    stateCode,
    gstCode: String(stateCode).padStart(2, "0"),
    stateName: name,
  };
}

/**
 * Derives exact Indian GST State Code (01-38) and official State Name from any valid 6-digit Indian PIN code.
 */
export function indianPincodeToState(rawPin?: string | number | null): PincodeStateInfo | null {
  const pin = normalizePincode(rawPin);
  if (!isValidIndianPincode(pin)) return null;
  const p3 = Number(pin.slice(0, 3));
  const p2 = Number(pin.slice(0, 2));

  // Specific 3-digit / range UT & split-state postal zones
  if (p3 === 160) return buildStateInfo(4); // Chandigarh
  if (p3 === 194) return buildStateInfo(38); // Ladakh
  if (p3 === 246 || p3 === 248 || p3 === 249 || p3 === 262 || p3 === 263 || pin.startsWith("2447")) {
    return buildStateInfo(5); // Uttarakhand
  }
  if (
    /^3962[1234]\d$/.test(pin) ||
    /^39619[123]$/.test(pin) ||
    /^362520$/.test(pin)
  ) {
    return buildStateInfo(26); // Daman & Diu / Dadra & Nagar Haveli
  }
  if (p3 === 403) return buildStateInfo(30); // Goa
  if (p3 === 605 || pin === "533464" || pin === "673310") return buildStateInfo(34); // Puducherry / Yanam / Mahe
  if (pin.startsWith("68255")) return buildStateInfo(31); // Lakshadweep
  if (p3 === 737) return buildStateInfo(11); // Sikkim
  if (p3 === 744) return buildStateInfo(35); // Andaman & Nicobar
  if (p3 >= 790 && p3 <= 792) return buildStateInfo(12); // Arunachal Pradesh
  if (p3 === 793 || p3 === 794) return buildStateInfo(17); // Meghalaya
  if (p3 === 795) return buildStateInfo(14); // Manipur
  if (p3 === 796) return buildStateInfo(15); // Mizoram
  if (p3 === 797 || p3 === 798) return buildStateInfo(13); // Nagaland
  if (p3 === 799) return buildStateInfo(16); // Tripura
  if (
    (p3 >= 814 && p3 <= 816) ||
    p3 === 822 ||
    (p3 >= 825 && p3 <= 829) ||
    (p3 >= 831 && p3 <= 835)
  ) {
    return buildStateInfo(20); // Jharkhand
  }

  // Standard 2-digit postal zones
  if (p2 === 11) return buildStateInfo(7); // Delhi
  if (p2 === 12 || p2 === 13) return buildStateInfo(6); // Haryana
  if (p2 >= 14 && p2 <= 16) return buildStateInfo(3); // Punjab
  if (p2 === 17) return buildStateInfo(2); // Himachal Pradesh
  if (p2 === 18 || p2 === 19) return buildStateInfo(1); // Jammu & Kashmir
  if (p2 >= 20 && p2 <= 28) return buildStateInfo(9); // Uttar Pradesh
  if (p2 >= 30 && p2 <= 34) return buildStateInfo(8); // Rajasthan
  if (p2 >= 36 && p2 <= 39) return buildStateInfo(24); // Gujarat
  if (p2 >= 40 && p2 <= 44) return buildStateInfo(27); // Maharashtra
  if (p2 >= 45 && p2 <= 48) return buildStateInfo(23); // Madhya Pradesh
  if (p2 === 49) return buildStateInfo(22); // Chhattisgarh
  if (p2 === 50) return buildStateInfo(36); // Telangana
  if (p2 >= 51 && p2 <= 53) return buildStateInfo(37); // Andhra Pradesh
  if (p2 >= 56 && p2 <= 59) return buildStateInfo(29); // Karnataka
  if (p2 >= 60 && p2 <= 64) return buildStateInfo(33); // Tamil Nadu
  if (p2 >= 67 && p2 <= 69) return buildStateInfo(32); // Kerala
  if (p2 >= 70 && p2 <= 74) return buildStateInfo(19); // West Bengal
  if (p2 >= 75 && p2 <= 77) return buildStateInfo(21); // Odisha
  if (p2 === 78) return buildStateInfo(18); // Assam
  if (p2 >= 80 && p2 <= 85) return buildStateInfo(10); // Bihar

  return null;
}

export function extractPincodeFromText(text?: string | null): string {
  if (!text) return "";
  const m = String(text).match(/\b([1-9][0-9]{5})\b/);
  return m ? m[1] : "";
}

/**
 * Rule 138 CGST E-Way Bill Validity:
 * - Normal cargo: 1 day per 200 km (or part thereof), minimum 1 day.
 * - Over Dimensional Cargo (ODC): 1 day per 20 km (or part thereof), minimum 1 day.
 */
export function computeEwayValidityDays(distanceKm: number, isOdc = false): number {
  const km = Math.max(1, Math.round(Number(distanceKm) || 0));
  const step = isOdc ? 20 : 200;
  return Math.max(1, Math.ceil(km / step));
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

// 3-digit PIN prefix hubs across major Indian commercial, port & industrial zones
export const PIN_3_PREFIX_COORDS: Record<string, PinCoordHint> = {
  "110": { lat: 28.6139, lon: 77.2090, label: "New Delhi" },
  "121": { lat: 28.4089, lon: 77.3178, label: "Faridabad, HR" },
  "122": { lat: 28.4595, lon: 77.0266, label: "Gurugram, HR" },
  "123": { lat: 28.1989, lon: 76.6191, label: "Rewari / Bawal, HR" },
  "124": { lat: 28.8955, lon: 76.6066, label: "Rohtak, HR" },
  "125": { lat: 29.1492, lon: 75.7217, label: "Hisar, HR" },
  "131": { lat: 28.9931, lon: 77.0151, label: "Sonipat, HR" },
  "132": { lat: 29.3909, lon: 76.9635, label: "Panipat / Karnal, HR" },
  "133": { lat: 30.3782, lon: 76.7767, label: "Ambala, HR" },
  "140": { lat: 30.7046, lon: 76.7179, label: "Mohali / Zirakpur, PB" },
  "141": { lat: 30.9010, lon: 75.8573, label: "Ludhiana, PB" },
  "143": { lat: 31.6340, lon: 74.8723, label: "Amritsar, PB" },
  "144": { lat: 31.3260, lon: 75.5762, label: "Jalandhar, PB" },
  "160": { lat: 30.7333, lon: 76.7794, label: "Chandigarh" },
  "173": { lat: 30.9578, lon: 76.7914, label: "Baddi / Solan, HP" },
  "180": { lat: 32.7266, lon: 74.8570, label: "Jammu, JK" },
  "190": { lat: 34.0837, lon: 74.7973, label: "Srinagar, JK" },
  "201": { lat: 28.5355, lon: 77.3910, label: "Noida / Ghaziabad, UP" },
  "202": { lat: 27.8974, lon: 78.0880, label: "Aligarh, UP" },
  "208": { lat: 26.4499, lon: 80.3319, label: "Kanpur, UP" },
  "211": { lat: 25.4358, lon: 81.8463, label: "Prayagraj, UP" },
  "221": { lat: 25.3176, lon: 82.9739, label: "Varanasi, UP" },
  "226": { lat: 26.8467, lon: 80.9462, label: "Lucknow, UP" },
  "243": { lat: 28.3670, lon: 79.4304, label: "Bareilly, UP" },
  "247": { lat: 29.9679, lon: 77.5510, label: "Saharanpur / Roorkee" },
  "248": { lat: 30.3165, lon: 78.0322, label: "Dehradun, UK" },
  "250": { lat: 28.9845, lon: 77.7064, label: "Meerut, UP" },
  "263": { lat: 29.2183, lon: 79.5130, label: "Rudrapur / Haldwani, UK" },
  "282": { lat: 27.1767, lon: 78.0081, label: "Agra, UP" },
  "301": { lat: 27.9949, lon: 76.3821, label: "Alwar / Kathuwas / Neemrana, RJ" },
  "302": { lat: 26.9124, lon: 75.7873, label: "Jaipur, RJ" },
  "305": { lat: 26.4499, lon: 74.6399, label: "Ajmer / Kishangarh, RJ" },
  "313": { lat: 24.5854, lon: 73.7125, label: "Udaipur, RJ" },
  "324": { lat: 25.2138, lon: 75.8648, label: "Kota, RJ" },
  "334": { lat: 28.0229, lon: 73.3119, label: "Bikaner, RJ" },
  "342": { lat: 26.2389, lon: 73.0243, label: "Jodhpur, RJ" },
  "360": { lat: 22.3039, lon: 70.8022, label: "Rajkot, GJ" },
  "361": { lat: 22.4707, lon: 70.0577, label: "Jamnagar, GJ" },
  "364": { lat: 21.7645, lon: 72.1519, label: "Bhavnagar, GJ" },
  "370": { lat: 22.8396, lon: 69.7213, label: "Mundra / Bhuj / Kutch, GJ" },
  "380": { lat: 23.0225, lon: 72.5714, label: "Ahmedabad, GJ" },
  "382": { lat: 23.2156, lon: 72.6369, label: "Gandhinagar / Sanand, GJ" },
  "388": { lat: 22.5645, lon: 72.9289, label: "Anand, GJ" },
  "390": { lat: 22.3072, lon: 73.1812, label: "Vadodara, GJ" },
  "395": { lat: 21.1702, lon: 72.8311, label: "Surat, GJ" },
  "396": { lat: 20.3718, lon: 72.9047, label: "Vapi / Daman, GJ" },
  "400": { lat: 19.0760, lon: 72.8777, label: "Mumbai, MH" },
  "401": { lat: 19.4559, lon: 72.8114, label: "Vasai / Bhiwandi / Palghar, MH" },
  "402": { lat: 18.9510, lon: 72.9502, label: "Nhava Sheva / Raigad, MH" },
  "410": { lat: 18.9894, lon: 73.1175, label: "Panvel / Navi Mumbai / JNPT, MH" },
  "411": { lat: 18.5204, lon: 73.8567, label: "Pune, MH" },
  "416": { lat: 16.7050, lon: 74.2433, label: "Kolhapur, MH" },
  "421": { lat: 19.2403, lon: 73.1305, label: "Kalyan / Bhiwandi, MH" },
  "422": { lat: 19.9975, lon: 73.7898, label: "Nashik, MH" },
  "431": { lat: 19.8762, lon: 75.3433, label: "Chh. Sambhajinagar, MH" },
  "440": { lat: 21.1458, lon: 79.0882, label: "Nagpur, MH" },
  "452": { lat: 22.7196, lon: 75.8577, label: "Indore, MP" },
  "462": { lat: 23.2599, lon: 77.4126, label: "Bhopal, MP" },
  "474": { lat: 26.2183, lon: 78.1828, label: "Gwalior, MP" },
  "482": { lat: 23.1815, lon: 79.9864, label: "Jabalpur, MP" },
  "492": { lat: 21.2514, lon: 81.6296, label: "Raipur, CG" },
  "500": { lat: 17.3850, lon: 78.4867, label: "Hyderabad, TG" },
  "515": { lat: 14.6819, lon: 77.6006, label: "Anantapur, AP" },
  "520": { lat: 16.5062, lon: 80.6480, label: "Vijayawada, AP" },
  "530": { lat: 17.6868, lon: 83.2185, label: "Visakhapatnam, AP" },
  "560": { lat: 12.9716, lon: 77.5946, label: "Bengaluru, KA" },
  "570": { lat: 12.2958, lon: 76.6394, label: "Mysuru, KA" },
  "575": { lat: 12.9141, lon: 74.8560, label: "Mangaluru, KA" },
  "580": { lat: 15.3647, lon: 75.1240, label: "Hubballi, KA" },
  "600": { lat: 13.0827, lon: 80.2707, label: "Chennai, TN" },
  "620": { lat: 10.7905, lon: 78.7047, label: "Tiruchirappalli, TN" },
  "625": { lat: 9.9252, lon: 78.1198, label: "Madurai, TN" },
  "636": { lat: 11.6643, lon: 78.1460, label: "Salem, TN" },
  "641": { lat: 11.0168, lon: 76.9558, label: "Coimbatore, TN" },
  "682": { lat: 9.9312, lon: 76.2673, label: "Kochi / Ernakulam, KL" },
  "695": { lat: 8.5241, lon: 76.9366, label: "Thiruvananthapuram, KL" },
  "700": { lat: 22.5726, lon: 88.3639, label: "Kolkata, WB" },
  "711": { lat: 22.5958, lon: 88.2636, label: "Howrah, WB" },
  "713": { lat: 23.5204, lon: 87.3119, label: "Durgapur / Asansol, WB" },
  "734": { lat: 26.7271, lon: 88.3953, label: "Siliguri, WB" },
  "751": { lat: 20.2961, lon: 85.8245, label: "Bhubaneswar, OD" },
  "753": { lat: 20.4625, lon: 85.8830, label: "Cuttack, OD" },
  "781": { lat: 26.1445, lon: 91.7362, label: "Guwahati, AS" },
  "800": { lat: 25.5941, lon: 85.1376, label: "Patna, BR" },
  "831": { lat: 22.8046, lon: 86.2029, label: "Jamshedpur, JH" },
  "834": { lat: 23.3441, lon: 85.3096, label: "Ranchi, JH" },
};

// 2-digit Indian Postal Region centroids covering ALL valid PINs (11xxxx - 85xxxx)
export const PIN_2_REGION_COORDS: Record<string, PinCoordHint> = {
  "11": { lat: 28.6139, lon: 77.2090, label: "Delhi" },
  "12": { lat: 28.4595, lon: 77.0266, label: "South Haryana" },
  "13": { lat: 29.6857, lon: 76.9905, label: "North Haryana" },
  "14": { lat: 30.9010, lon: 75.8573, label: "Punjab" },
  "15": { lat: 30.2110, lon: 74.9455, label: "West Punjab" },
  "16": { lat: 30.7333, lon: 76.7794, label: "Chandigarh" },
  "17": { lat: 31.1048, lon: 77.1734, label: "Himachal Pradesh" },
  "18": { lat: 32.7266, lon: 74.8570, label: "Jammu" },
  "19": { lat: 34.0837, lon: 74.7973, label: "Kashmir" },
  "20": { lat: 28.4744, lon: 77.5040, label: "West UP / NCR" },
  "21": { lat: 25.4358, lon: 81.8463, label: "Central-South UP" },
  "22": { lat: 26.8467, lon: 80.9462, label: "Central UP" },
  "23": { lat: 25.1337, lon: 82.5644, label: "East UP" },
  "24": { lat: 28.9845, lon: 78.7740, label: "Rohilkhand / Uttarakhand" },
  "25": { lat: 29.1500, lon: 77.7000, label: "Upper Doab, UP" },
  "26": { lat: 29.2183, lon: 79.5130, label: "Kumaon / Terai" },
  "27": { lat: 26.7606, lon: 83.3732, label: "Purvanchal, UP" },
  "28": { lat: 27.1767, lon: 78.0081, label: "Braj / Agra, UP" },
  "30": { lat: 26.9124, lon: 75.7873, label: "East Rajasthan" },
  "31": { lat: 24.5854, lon: 73.7125, label: "Mewar, Rajasthan" },
  "32": { lat: 25.2138, lon: 75.8648, label: "Hadoti, Rajasthan" },
  "33": { lat: 27.6094, lon: 75.1398, label: "Shekhawati / Bikaner, RJ" },
  "34": { lat: 26.2389, lon: 73.0243, label: "Marwar, Rajasthan" },
  "36": { lat: 22.3039, lon: 70.8022, label: "Saurashtra, Gujarat" },
  "37": { lat: 23.2420, lon: 69.6669, label: "Kutch, Gujarat" },
  "38": { lat: 23.0225, lon: 72.5714, label: "North/Central Gujarat" },
  "39": { lat: 21.1702, lon: 72.8311, label: "South Gujarat" },
  "40": { lat: 19.0760, lon: 72.8777, label: "Mumbai / Konkan, MH" },
  "41": { lat: 18.5204, lon: 73.8567, label: "West Maharashtra" },
  "42": { lat: 19.9975, lon: 73.7898, label: "North Maharashtra" },
  "43": { lat: 19.8762, lon: 75.3433, label: "Marathwada, MH" },
  "44": { lat: 21.1458, lon: 79.0882, label: "Vidarbha, MH" },
  "45": { lat: 22.7196, lon: 75.8577, label: "Malwa / Indore, MP" },
  "46": { lat: 23.2599, lon: 77.4126, label: "Central MP" },
  "47": { lat: 26.2183, lon: 78.1828, label: "Gwalior-Chambal, MP" },
  "48": { lat: 23.1815, lon: 79.9864, label: "Mahakoshal, MP" },
  "49": { lat: 21.2514, lon: 81.6296, label: "Chhattisgarh" },
  "50": { lat: 17.3850, lon: 78.4867, label: "Telangana" },
  "51": { lat: 14.4426, lon: 78.8242, label: "Rayalaseema, AP" },
  "52": { lat: 16.5062, lon: 80.6480, label: "Coastal Andhra" },
  "53": { lat: 17.6868, lon: 83.2185, label: "North Andhra" },
  "56": { lat: 12.9716, lon: 77.5946, label: "South Karnataka" },
  "57": { lat: 12.9141, lon: 75.6400, label: "Coastal/Central Karnataka" },
  "58": { lat: 15.8497, lon: 75.6400, label: "North Karnataka" },
  "59": { lat: 15.8497, lon: 74.4977, label: "Belagavi, Karnataka" },
  "60": { lat: 13.0827, lon: 80.2707, label: "North Tamil Nadu" },
  "61": { lat: 10.7870, lon: 79.1378, label: "Cauvery Delta, TN" },
  "62": { lat: 9.9252, lon: 78.1198, label: "South Tamil Nadu" },
  "63": { lat: 11.6643, lon: 78.1460, label: "Central Tamil Nadu" },
  "64": { lat: 11.0168, lon: 76.9558, label: "West Tamil Nadu" },
  "67": { lat: 11.2588, lon: 75.7804, label: "Malabar, Kerala" },
  "68": { lat: 9.9312, lon: 76.2673, label: "Central Kerala" },
  "69": { lat: 8.5241, lon: 76.9366, label: "South Kerala" },
  "70": { lat: 22.5726, lon: 88.3639, label: "Kolkata, WB" },
  "71": { lat: 22.9868, lon: 87.8550, label: "South Bengal" },
  "72": { lat: 22.4240, lon: 87.3190, label: "Paschim Medinipur, WB" },
  "73": { lat: 25.6000, lon: 88.1400, label: "North Bengal" },
  "74": { lat: 23.4000, lon: 88.5000, label: "Nadia / 24 Parganas, WB" },
  "75": { lat: 20.2961, lon: 85.8245, label: "Coastal Odisha" },
  "76": { lat: 19.3149, lon: 84.7941, label: "South Odisha" },
  "77": { lat: 21.4669, lon: 83.9812, label: "West Odisha" },
  "78": { lat: 26.1445, lon: 91.7362, label: "Assam" },
  "79": { lat: 25.5788, lon: 92.8933, label: "North East India" },
  "80": { lat: 25.5941, lon: 85.1376, label: "Central Bihar" },
  "81": { lat: 25.2425, lon: 86.9842, label: "East Bihar" },
  "82": { lat: 24.7914, lon: 85.0002, label: "Magadh / Gaya, BR" },
  "83": { lat: 23.3441, lon: 85.3096, label: "Jharkhand" },
  "84": { lat: 26.1209, lon: 85.3647, label: "North Bihar" },
  "85": { lat: 25.8500, lon: 86.6000, label: "Kosi / Purnia, BR" },
};

export function getLocalPinCoordHint(pin: string): PinCoordHint | null {
  const clean = normalizePincode(pin);
  if (!isValidIndianPincode(clean)) return null;
  return PIN_3_PREFIX_COORDS[clean.slice(0, 3)] ?? PIN_2_REGION_COORDS[clean.slice(0, 2)] ?? null;
}

export function extractCityFromPinHint(pin: string): string {
  const hint = getLocalPinCoordHint(pin);
  if (!hint?.label) return "";
  return hint.label.split(",")[0].split("/")[0].trim().toUpperCase();
}

/**
 * Synchronous instant fallback estimate (useful before server response returns).
 */
export function estimateLocalPinDistanceKm(fromPinRaw?: string | null, toPinRaw?: string | null): number | null {
  const fromPin = normalizePincode(fromPinRaw);
  const toPin = normalizePincode(toPinRaw);
  if (!isValidIndianPincode(fromPin) || !isValidIndianPincode(toPin)) return null;
  if (fromPin === toPin) return 5;
  const c1 = getLocalPinCoordHint(fromPin);
  const c2 = getLocalPinCoordHint(toPin);
  if (!c1 || !c2) return null;
  if (c1.lat === c2.lat && c1.lon === c2.lon) {
    // Same 3-digit cluster but different PIN: realistic intra-city road distance
    return Math.max(8, Math.min(35, Math.abs(Number(fromPin.slice(3)) - Number(toPin.slice(3))) % 25 + 8));
  }
  const air = haversineKm(c1.lat, c1.lon, c2.lat, c2.lon);
  return Math.max(5, Math.round(air * 1.24));
}
