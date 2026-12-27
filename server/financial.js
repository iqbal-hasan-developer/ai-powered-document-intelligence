const precisionByCurrency = { BHD: 3, IQD: 3, JOD: 3, KWD: 3, OMR: 3, TND: 3, CLP: 0, ISK: 0, JPY: 0, KRW: 0 };

export function currencyPrecision(currency) {
  return precisionByCurrency[String(currency || '').toUpperCase()] ?? 2;
}

export function currencyRoundingTolerance(currency, override) {
  if (Number.isFinite(override) && override >= 0) return override;
  const precision = currencyPrecision(currency);
  const minorUnit = 10 ** -precision;
  const configured = Number(process.env.FINANCIAL_ROUNDING_TOLERANCE || 0.02);
  const safeConfigured = Number.isFinite(configured) && configured >= 0 ? configured : 0.02;
  return Math.max(minorUnit / 2, Math.min(safeConfigured, minorUnit));
}

export function formatFinancialAmount(value, currency) {
  return Number.isFinite(value) ? value.toFixed(currencyPrecision(currency)) : null;
}
