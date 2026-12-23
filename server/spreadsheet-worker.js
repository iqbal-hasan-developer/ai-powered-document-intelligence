import { parentPort, workerData } from 'node:worker_threads';
import * as fs from 'node:fs';
import * as XLSX from 'xlsx';

XLSX.set_fs(fs);

function serializable(value) {
  return value instanceof Date ? value.toISOString().slice(0, 10) : value ?? null;
}

try {
  const book = XLSX.readFile(workerData.path, { cellDates: true, cellFormula: true, cellNF: true, WTF: true });
  if (book.SheetNames.length > workerData.maxSheets) throw new Error(`Workbook has ${book.SheetNames.length} sheets; limit is ${workerData.maxSheets}.`);
  const sheets = book.SheetNames.map((name) => {
    const worksheet = book.Sheets[name];
    if (!worksheet?.['!ref']) return { name, rows: [], rowCount: 0, columnCount: 0 };
    const range = XLSX.utils.decode_range(worksheet['!ref']);
    const rowCount = range.e.r - range.s.r + 1;
    const columnCount = range.e.c - range.s.c + 1;
    if (rowCount > workerData.maxRows) throw new Error(`Sheet "${name}" has ${rowCount} rows; limit is ${workerData.maxRows}.`);
    if (columnCount > workerData.maxColumns) throw new Error(`Sheet "${name}" has ${columnCount} columns; limit is ${workerData.maxColumns}.`);
    const rows = [];
    for (let r = range.s.r; r <= range.e.r; r += 1) {
      const cells = [];
      for (let c = range.s.c; c <= range.e.c; c += 1) {
        const cell = worksheet[XLSX.utils.encode_cell({ r, c })];
        cells.push(cell ? {
          value: serializable(cell.v),
          display: cell.w ?? null,
          formula: cell.f ?? null,
          type: cell.t ?? null,
          numberFormat: cell.z ?? null,
        } : null);
      }
      if (cells.some((cell) => cell && (cell.value != null || cell.formula))) rows.push({ rowNumber: r + 1, cells });
    }
    return { name, rows, rowCount, columnCount, hidden: Boolean(book.Workbook?.Sheets?.[book.SheetNames.indexOf(name)]?.Hidden) };
  });
  parentPort.postMessage({ sheets, metadata: { sheetCount: sheets.length, sheetNames: book.SheetNames } });
} catch (error) {
  parentPort.postMessage({ error: error.message });
}
