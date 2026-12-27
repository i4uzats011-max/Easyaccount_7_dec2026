// Zero-dependency Code 128 (Set B / Set C for numeric pairs) encoder
// Matches official NIC e-Way Bill portal barcodes in both SVG and jsPDF vector output.

const CODE128_PATTERNS: readonly string[] = [
  "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312",
  "132212", "221213", "221312", "231212", "112232", "122132", "122231", "113222",
  "123122", "123221", "223211", "221132", "221231", "213212", "223112", "312131",
  "311222", "321122", "321221", "312212", "322112", "322211", "212123", "212321",
  "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313",
  "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121",
  "313121", "211331", "231131", "213113", "213311", "213131", "311123", "311321",
  "331121", "312113", "312311", "332111", "314111", "221411", "431111", "111224",
  "111422", "121124", "121421", "141122", "141221", "112214", "112412", "122114",
  "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
  "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112",
  "421211", "212141", "214121", "412121", "111143", "111341", "131141", "114113",
  "114311", "411113", "411311", "113141", "114131", "311141", "411131", "211412",
  "211214", "211232", "2331112",
];

const START_B = 104;
const START_C = 105;
const CODE_B_SWITCH = 100;
const STOP_CODE = 106;

export interface Code128Bar {
  x: number;
  width: number;
}

export interface Code128Encoded {
  bars: Code128Bar[];
  totalModules: number;
  value: string;
}

/**
 * Encodes ASCII printable strings into Code 128 module bars.
 * Uses compact Code 128C when the input is pure digits (even length, e.g., 12-digit E-Way Bill numbers),
 * otherwise falls back cleanly to Code 128B.
 */
export function encodeCode128(rawInput: string): Code128Encoded {
  const clean = (rawInput || "").replace(/[^\x20-\x7E]/g, "").trim() || "000000000000";
  const codes: number[] = [];

  if (/^\d{4,}$/.test(clean)) {
    codes.push(START_C);
    let i = 0;
    while (i + 1 < clean.length) {
      codes.push(Number(clean.slice(i, i + 2)));
      i += 2;
    }
    if (i < clean.length) {
      codes.push(CODE_B_SWITCH);
      codes.push(clean.charCodeAt(i) - 32);
    }
  } else {
    codes.push(START_B);
    for (let i = 0; i < clean.length; i++) {
      codes.push(clean.charCodeAt(i) - 32);
    }
  }

  let checksum = codes[0];
  for (let i = 1; i < codes.length; i++) {
    checksum += codes[i] * i;
  }
  codes.push(checksum % 103);
  codes.push(STOP_CODE);

  const quietModules = 8;
  let cursor = quietModules;
  const bars: Code128Bar[] = [];

  for (const code of codes) {
    const pattern = CODE128_PATTERNS[code] ?? CODE128_PATTERNS[0];
    for (let j = 0; j < pattern.length; j++) {
      const w = Number(pattern[j]);
      if (j % 2 === 0) {
        bars.push({ x: cursor, width: w });
      }
      cursor += w;
    }
  }

  return {
    bars,
    totalModules: cursor + quietModules,
    value: clean,
  };
}
