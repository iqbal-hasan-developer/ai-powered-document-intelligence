import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

function runNode(source, dataDir) {
  return new Promise((resolve, reject) => {
    const childEnv = { ...process.env, DATA_DIR: dataDir };
    delete childEnv.FORCE_COLOR;
    const child = spawn(process.execPath, ['--input-type=module', '-e', source], {
      cwd: process.cwd(), env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', reject);
    child.on('exit', (code) => code === 0 ? resolve(stdout.trim()) : reject(new Error(`Child exited ${code}: ${stderr}`)));
  });
}

test('JSON persistence serializes concurrent updates and survives a process restart', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledgerline-persistence-'));
  try {
    const write = "import { saveDocument } from './server/store.js'; await Promise.all(Array.from({ length: 30 }, (_, index) => saveDocument({ id: `doc-${index}`, status: 'completed' })));";
    await runNode(write, dataDir);
    const read = "import { allDocuments } from './server/store.js'; process.stdout.write(JSON.stringify(allDocuments().length));";
    assert.equal(JSON.parse(await runNode(read, dataDir)), 30);
    const contents = JSON.parse(await fs.readFile(path.join(dataDir, 'documents.json'), 'utf8'));
    assert.equal(contents.length, 30);
    assert.equal((await fs.readdir(dataDir)).filter((name) => name.endsWith('.tmp')).length, 0);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('restart recovery marks interrupted jobs failed with a retryable history entry', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledgerline-recovery-'));
  try {
    await runNode("import { saveDocument } from './server/store.js'; await saveDocument({ id: 'interrupted-job', status: 'processing', processingStatus: 'processing' });", dataDir);
    await runNode("import { recoverInterruptedDocuments } from './server/store.js'; await recoverInterruptedDocuments();", dataDir);
    const result = await runNode("import { getDocument } from './server/store.js'; process.stdout.write(JSON.stringify(getDocument('interrupted-job')));", dataDir);
    const document = JSON.parse(result);
    assert.equal(document.status, 'failed');
    assert.equal(document.processingStatus, 'failed');
    assert(document.error.includes('application restart'));
    assert(document.processingHistory.some((item) => item.reason === 'interrupted_by_restart'));
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('malformed JSON is preserved and startup reports the data error', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledgerline-malformed-'));
  const dbPath = path.join(dataDir, 'documents.json');
  const original = '{broken-json';
  try {
    await fs.writeFile(dbPath, original);
    await assert.rejects(runNode("import './server/store.js';", dataDir));
    assert.equal(await fs.readFile(dbPath, 'utf8'), original);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
