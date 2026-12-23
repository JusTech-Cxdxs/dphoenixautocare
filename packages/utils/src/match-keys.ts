/**
 * How a phone number and a plate are compared when searching and when checking for a duplicate: by what they say, not
 * how they were typed. "0803 791 1001", "08037911001" and "+234 803 791 1001" are one phone; "LAG 456 KJ", "lag-456-kj"
 * and "LAG456KJ" are one plate. Pure.
 */

/** The digits of a phone number without the country code or the leading zero: "8037911001". Empty when there are none. */
export function phoneKey(raw: string | null | undefined): string {
  const digits = String(raw ?? '').replace(/\D/g, '');
  return digits.replace(/^(?:234|0+)/, '');
}

/** The letters and digits of a plate, upper case: "LAG456KJ". */
export function plateKey(raw: string | null | undefined): string {
  return String(raw ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
}

/** Whether what was typed reads as a phone number (digits, spaces, + - ( )), and has enough digits to search by. */
export function looksLikePhone(raw: string, minDigits = 4): boolean {
  return /^[\d\s\-+()]+$/.test(raw.trim()) && phoneKey(raw).length >= minDigits;
}
