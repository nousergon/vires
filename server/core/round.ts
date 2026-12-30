/** Round like Python: to nearest, with exact ties going to even. */
export function round(value: number, digits: 1 | 2): number {
  const fraction = Math.abs(value % 1);
  const scale = 10 ** digits;
  // A binary fraction is exactly halfway at this decimal place only when this is odd.
  const halves = fraction * 2 ** (digits + 1);
  if (halves % 2 === 1 && Math.trunc(fraction * scale) % 2 === 0) return Math.trunc(value * scale) / scale;
  return Number(value.toFixed(digits));
}
