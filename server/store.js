import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export const rootDir = path.resolve(process.env.DATA_DIR || 'data');
export const uploadDir = path.join(rootDir, 'uploads');
const dbPath = path.join(rootDir, 'documents.json');
const comparisonsPath = path.join(rootDir, 'comparisons.json');

await fs.mkdir(uploadDir, { recursive: true });

let documents = [];
let comparisons = [];
try {
  documents = JSON.parse(await fs.readFile(dbPath, 'utf8'));
  if (!Array.isArray(documents)) throw new Error('Expected an array of documents.');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
try {
  comparisons = JSON.parse(await fs.readFile(comparisonsPath, 'utf8'));
  if (!Array.isArray(comparisons)) throw new Error('Expected an array of comparisons.');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

async function writeJsonAtomically(filePath, value) {
  const temporaryPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporaryPath, JSON.stringify(value, null, 2), { encoding: 'utf8', flag: 'wx' });
    await fs.rename(temporaryPath, filePath);
  } catch (error) {
    await fs.unlink(temporaryPath).catch(() => {});
    throw error;
  }
}

let pendingSave = Promise.resolve();
let pendingComparisonSave = Promise.resolve();
export function allDocuments() { return documents; }
export function getDocument(id) { return documents.find((doc) => doc.id === id); }
export async function recoverInterruptedDocuments() {
  let repaired = 0;
  for (const doc of documents) {
    const lastEvent = doc.processingHistory?.at(-1);
    if (['queued', 'processing'].includes(doc.status) && lastEvent?.status === 'completed' && doc.processingStatus !== 'failed') {
      doc.status = doc.reviewStatus === 'reviewed' ? 'reviewed' : 'needs_review';
      doc.processingStatus = 'completed';
      repaired += 1;
    }
  }
  const interrupted = documents.filter((doc) => doc.status === 'queued' || doc.status === 'processing');
  if (!interrupted.length && !repaired) return 0;
  const timestamp = new Date().toISOString();
  for (const doc of interrupted) {
    doc.status = 'failed';
    doc.processingStatus = 'failed';
    doc.reviewStatus = 'needs_attention';
    doc.error = 'Processing was interrupted by an application restart. Reprocess this document to retry.';
    doc.updatedAt = timestamp;
    doc.processingHistory ||= [];
    doc.processingHistory.push({ status: 'failed', at: timestamp, reason: 'interrupted_by_restart' });
    doc.history ||= [];
    doc.history.push({ at: timestamp, action: 'processing_interrupted' });
  }
  await saveDocumentsSnapshot();
  return interrupted.length + repaired;
}
function saveDocumentsSnapshot() {
  pendingSave = pendingSave.catch(() => {}).then(() => writeJsonAtomically(dbPath, documents));
  return pendingSave;
}
export function saveDocument(doc) {
  const index = documents.findIndex((item) => item.id === doc.id);
  if (index < 0) documents.unshift(doc);
  else documents[index] = doc;
  return saveDocumentsSnapshot();
}
export function removeDocument(id) {
  const index = documents.findIndex((item) => item.id === id);
  if (index < 0) return false;
  const [removed] = documents.splice(index, 1);
  return saveDocumentsSnapshot().then(() => true).catch((error) => {
    documents.splice(Math.min(index, documents.length), 0, removed);
    throw error;
  });
}

export function allComparisons() { return comparisons; }
export function getComparison(id) { return comparisons.find((comparison) => comparison.id === id); }
export function saveComparison(comparison) {
  const index = comparisons.findIndex((item) => item.id === comparison.id);
  if (index < 0) comparisons.unshift(comparison);
  else comparisons[index] = comparison;
  comparisons = comparisons.slice(0, 200);
  pendingComparisonSave = pendingComparisonSave.catch(() => {}).then(() => writeJsonAtomically(comparisonsPath, comparisons));
  return pendingComparisonSave;
}
