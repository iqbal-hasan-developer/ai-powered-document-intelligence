import { parentPort, workerData } from 'node:worker_threads';
import xlsx from 'xlsx';

try {
  const book = xlsx.readFile(workerData.path, { cellDates: true });
  const sheets = book.SheetNames.map((name) => ({ name, rows: xlsx.utils.sheet_to_json(book.Sheets[name], { header: 1, raw: false, defval: '' }) }));
  const text = sheets.map(({ name, rows }) => `Sheet: ${name}\n${rows.map((row) => row.join(',')).join('\n')}`).join('\n\n');
  parentPort.postMessage({ text, rows: sheets.flatMap((sheet) => sheet.rows) });
} catch (error) {
  parentPort.postMessage({ error: error.message });
}
