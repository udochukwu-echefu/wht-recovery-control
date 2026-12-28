export function moneyToKobo(value: string) {
  const match = /^(?:₦|NGN)?\s*(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?$/i.exec(value.trim());
  if (!match) return Number.NaN;
  const kobo = Number(match[1].replaceAll(",", "") + (match[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(kobo) ? kobo : Number.NaN;
}
