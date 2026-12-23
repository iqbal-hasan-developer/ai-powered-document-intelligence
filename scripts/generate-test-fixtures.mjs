import fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import * as XLSX from 'xlsx';

XLSX.set_fs(fsSync);

const dir = path.resolve('tests/fixtures');
await fs.mkdir(dir, { recursive: true });

const scanSvg = (invoiceNo, total, supplier = 'Northwind Supply') => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1100"><rect width="100%" height="100%" fill="white"/><g font-family="Arial, sans-serif" fill="#111"><text x="110" y="150" font-size="60" font-weight="bold">INVOICE</text><text x="110" y="270" font-size="42">Invoice No: ${invoiceNo}</text><text x="110" y="350" font-size="42">Date: 2026-12-18</text><text x="110" y="430" font-size="42">Supplier: ${supplier}</text><text x="110" y="510" font-size="42">Customer: Harbor Office</text><text x="110" y="640" font-size="42">Subtotal: 200.00</text><text x="110" y="720" font-size="42">Tax: 10.00</text><text x="110" y="800" font-size="48" font-weight="bold">Total: ${total}</text><text x="110" y="900" font-size="42">Currency: USD</text></g></svg>`);

const scannedPng = path.join(dir, 'scanned-page.png');
await sharp(scanSvg('SCAN-100', '210.00')).png().toFile(scannedPng);
await sharp(scanSvg('IMAGE-201', '210.00')).jpeg({ quality: 92 }).toFile(path.join(dir, 'invoice.jpg'));
await sharp(scanSvg('IMAGE-202', '210.00')).png().toFile(path.join(dir, 'invoice.png'));
await sharp(scanSvg('IMAGE-203', '210.00')).tiff({ compression: 'lzw' }).toFile(path.join(dir, 'invoice.tiff'));
await sharp([scanSvg('TIFF-301', '210.00'), scanSvg('TIFF-302', '310.00', 'Cedar Works')], { join: { animated: true } }).tiff({ compression: 'lzw' }).toFile(path.join(dir, 'multipage.tiff'));
await sharp(scanSvg('IMAGE-204', '210.00')).blur(3).png().toFile(path.join(dir, 'poor-quality.png'));
await fs.writeFile(path.join(dir, 'invalid-image.png'), Buffer.from('not a PNG image'));
await fs.writeFile(path.join(dir, 'corrupt.pdf'), Buffer.from('not a PDF file'));

async function makePdf(filename, pages) {
  const output = path.join(dir, filename);
  const doc = new PDFDocument({ size: 'LETTER', margin: 54, autoFirstPage: true });
  const stream = (await import('node:fs')).createWriteStream(output);
  doc.pipe(stream);
  for (let i = 0; i < pages.length; i += 1) {
    if (i > 0) doc.addPage();
    if (pages[i].text) doc.fontSize(16).text(pages[i].text, { lineGap: 8 });
    if (pages[i].image) doc.image(pages[i].image, { fit: [500, 700] });
  }
  doc.end();
  await once(stream, 'finish');
}

const digitalText = 'Invoice No: PDF-001\nDate: 2026-12-18\nSupplier: Northwind Supply\nCustomer: Harbor Office\nSubtotal: 200.00\nTax: 10.00\nTotal: 210.00\nCurrency: USD';
await makePdf('digital.pdf', [{ text: digitalText }]);
await makePdf('digital-multipage.pdf', [{ text: digitalText }, { text: 'Page two notes\nPurchase order: PO-44' }]);
await makePdf('scanned.pdf', [{ image: scannedPng }]);
await makePdf('mixed.pdf', [{ text: digitalText }, { image: scannedPng }]);
await makePdf('empty.pdf', [{}]);
await makePdf('too-many-pages.pdf', Array.from({ length: 101 }, (_, index) => ({ text: `Page fixture ${index + 1}` })));

const book = XLSX.utils.book_new();
const mainRows = [
  ['Example vendor invoice register'],
  [],
  ['Bill No', 'Invoice Date', 'Vendor', 'Buyer', 'Net Amount', 'VAT', 'Grand Total', 'Currency', 'Item Description', 'Qty', 'Rate', 'Line Total'],
  ['XLSX-401', new Date('2026-12-18T00:00:00Z'), 'Cedar Works', 'Harbor Office', 30, 3, 33, 'USD', 'Paper', 2, 10, 20],
  ['XLSX-401', new Date('2026-12-18T00:00:00Z'), 'Cedar Works', 'Harbor Office', 30, 3, 33, 'USD', 'Pens', null, 10, 10],
  [],
  ['XLSX-402', new Date('2026-12-19T00:00:00Z'), 'Blue Lake', 'Harbor Office', 50, 5, 55, 'USD', 'Folders', 5, null, 50],
];
const mainSheet = XLSX.utils.aoa_to_sheet(mainRows);
mainSheet.G4 = { t: 'n', f: 'E4+F4', v: 33, z: '0.00' };
XLSX.utils.book_append_sheet(book, mainSheet, 'Invoices');
XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Invoice No', 'Description', 'Qty'], ['OTHER-1', 'Stamps', 3]]), 'Additional');
await XLSX.writeFile(book, path.join(dir, 'multiple.xlsx'), { bookType: 'xlsx', cellDates: true });
await XLSX.writeFile(book, path.join(dir, 'multiple.xls'), { bookType: 'xls', cellDates: true });
const noHeader = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(noHeader, XLSX.utils.aoa_to_sheet([['Unknown field', 'Value'], ['A', 5]]), 'Unmapped');
await XLSX.writeFile(noHeader, path.join(dir, 'missing-headers.xlsx'), { bookType: 'xlsx' });
await fs.writeFile(path.join(dir, 'corrupt.xlsx'), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0x42, 0x41, 0x44]));
await fs.writeFile(path.join(dir, 'multiple.csv'), 'Invoice No,Invoice Date,Supplier,Customer,Subtotal,Tax,Total,Currency\nCSV-501,2026-12-18,Northwind Supply,Harbor Office,100.00,5.00,105.00,USD\nCSV-502,2026-12-19,Cedar Works,Harbor Office,50.00,5.00,55.00,USD\n');

console.log(`Generated parser fixtures under ${path.relative(process.cwd(), dir)}.`);
