// ===========================================
// Arabic-Indic Digit Converter
// Converts Western digits 0123456789 to Arabic-Indic digits ٠١٢٣٤٥٦٧٨٩
// ===========================================

const DIGIT_MAP: Record<string, string> = {
  '0': '٠',
  '1': '١',
  '2': '٢',
  '3': '٣',
  '4': '٤',
  '5': '٥',
  '6': '٦',
  '7': '٧',
  '8': '٨',
  '9': '٩',
};

/**
 * Convert Western digits in a string to Arabic-Indic digits
 * Example: toArabicDigits("1234") => "١٢٣٤"
 */
export function toArabicDigits(input: string | number): string {
  const str = String(input);
  return str.replace(/[0-9]/g, (digit) => DIGIT_MAP[digit] || digit);
}

/** Convert Arabic-Indic and Persian digits (and the Arabic decimal mark) to Western ones. */
export function toWesternDigits(input: string): string {
  return input
    .replace(/[\u0660-\u0669]/g, digit => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, digit => String(digit.charCodeAt(0) - 0x06F0))
    .replace(/\u066B/g, '.');
}

/**
 * Read a typed grade in either digit system. Returns null for an empty value
 * and NaN for anything that is not a plain decimal number.
 */
export function parseGradeNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : Number.NaN;
  if (typeof value !== 'string') return Number.NaN;
  const text = toWesternDigits(value).trim();
  if (text === '') return null;
  return /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : Number.NaN;
}

/**
 * Format a number with Arabic-Indic digits and optional comma separators
 * Example: formatArabicNumber(1234) => "١٬٢٣٤"
 */
export function formatArabicNumber(num: number): string {
  const formatted = new Intl.NumberFormat('ar-SA').format(num);
  return formatted.replace(/[0-9]/g, (digit) => DIGIT_MAP[digit] || digit);
}

/**
 * Convert a date string to Arabic-Indic digits
 */
export function toArabicDate(dateStr: string): string {
  return toArabicDigits(dateStr);
}
