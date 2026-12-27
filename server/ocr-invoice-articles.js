/** Extract position/code tables without treating carry-forward values as rows. */
export function extractOcrArticleRows(text) {
  const items = [];
  const uncertainFields = [];
  const rows = String(text).split('\n');
  const article = /^(\d{3})\s*\|\s*([^|\s]+)(?:\s*\|\s*|\s+)(.+)$/;
  const columns = /^(.+?)\s+(\d[\d,]*)\s+[\[|]?(pcs|pes|roll|froll)\s+(\d[\d,]*\.\d{2,})\s+(\d[\d,]*\.\d{2})$/i;
  for (const line of rows) {
    const row = line.trim().match(article);
    if (!row || !/[a-z0-9]/i.test(row[2]) || !/[-\d]/.test(row[2])) continue;
    const fields = row[3].match(columns);
    const index = items.length;
    const source = { position: row[1], articleCode: row[2] };
    if (fields) {
      const [, description, quantity, unit, unitPrice, amount] = fields;
      source.unit = unit;
      items.push({ description, quantity: quantity.replace(/,/g, ''), unitPrice, amount, source });
      if (!/^(?:pcs|roll)$/i.test(unit)) uncertainFields.push('lineItems.' + index + '.source.unit');
      uncertainFields.push('lineItems.' + index + '.source.articleCode');
    } else {
      const amount = row[3].match(/\s+(\d[\d,]*\.\d{2})$/);
      items.push({ description: amount ? row[3].slice(0, amount.index).trim() : row[3], quantity: null, unitPrice: null, amount: amount?.[1] ?? null, source });
      uncertainFields.push('lineItems.' + index + '.quantity', 'lineItems.' + index + '.unitPrice');
    }
    uncertainFields.push('lineItems.' + index + '.description');
  }
  return { items, uncertainFields };
}
