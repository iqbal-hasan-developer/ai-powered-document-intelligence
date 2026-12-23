import fs from 'node:fs/promises';
import path from 'node:path';

export const rootDir = path.resolve(process.env.DATA_DIR || 'data');
export const uploadDir = path.join(rootDir, 'uploads');
const dbPath = path.join(rootDir, 'documents.json');

await fs.mkdir(uploadDir, { recursive: true });

let documents = [];
try {
  documents = JSON.parse(await fs.readFile(dbPath, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

let pendingSave = Promise.resolve();
export function allDocuments() { return documents; }
export function getDocument(id) { return documents.find((doc) => doc.id === id); }
export function saveDocument(doc) {
  const index = documents.findIndex((item) => item.id === doc.id);
  if (index < 0) documents.unshift(doc);
  else documents[index] = doc;
  pendingSave = pendingSave.then(() => fs.writeFile(dbPath, JSON.stringify(documents, null, 2)));
  return pendingSave;
}
export function removeDocument(id) {
  const index = documents.findIndex((item) => item.id === id);
  if (index < 0) return false;
  documents.splice(index, 1);
  pendingSave = pendingSave.then(() => fs.writeFile(dbPath, JSON.stringify(documents, null, 2)));
  return pendingSave.then(() => true);
}
