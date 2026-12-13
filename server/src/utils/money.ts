/**
 * Exact integer minor-unit (paise/cents) monetary arithmetic helpers.
 * Avoids IEEE-754 floating-point drift in all financial calculations.
 */

export function toMinorUnits(amount: number | string | { toString(): string }): number {
  const str = typeof amount === 'number' ? amount.toFixed(2) : String(amount);
  const negative = str.startsWith('-');
  const clean = negative ? str.slice(1) : str;
  const [wholePart = '0', fracPart = ''] = clean.split('.');
  const paddedFrac = (fracPart + '00').slice(0, 2);
  const minor = parseInt(wholePart, 10) * 100 + parseInt(paddedFrac, 10);
  return negative ? -minor : minor;
}

export function fromMinorUnits(minorUnits: number): number {
  const sign = minorUnits < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(minorUnits));
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return Number(`${sign}${whole}.${frac}`);
}

export function divideMinorUnitsEvenly(totalMinorUnits: number, count: number): number {
  if (count <= 0) return totalMinorUnits;
  return Math.round(totalMinorUnits / count);
}
