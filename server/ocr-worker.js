import sharp from 'sharp';
import { createWorker, PSM } from 'tesseract.js';

const maxImagePixels = Number(process.env.MAX_IMAGE_PIXELS || 40_000_000);
let worker;
let isClosing = false;

async function preprocess(input, page = 0) {
  return sharp(input, { page, pages: 1, limitInputPixels: maxImagePixels })
    .rotate()
    .resize({ width: 2800, height: 2800, fit: 'inside', withoutEnlargement: true })
    .greyscale()
    .normalize()
    .withMetadata({ density: 300 })
    .png()
    .toBuffer();
}

function send(message) {
  if (process.connected) process.send(message);
}

async function initialize() {
  try {
    worker = await createWorker('eng');
    send({ type: 'ready' });
  } catch (error) {
    send({ type: 'startup_error', error: error.message });
    process.exitCode = 1;
  }
}

process.on('message', async (message) => {
  if (message?.type === 'close') {
    isClosing = true;
    await worker?.terminate().catch(() => {});
    process.exit(0);
  }
  if (!worker || isClosing || !['recognize', 'metadata'].includes(message?.type)) return;
  try {
    if (message.type === 'metadata') {
      const metadata = await sharp(message.path, { pages: -1, limitInputPixels: maxImagePixels }).metadata();
      send({ id: message.id, metadata: { pages: metadata.pages || 1, width: metadata.width, height: metadata.height, orientation: metadata.orientation || null } });
      return;
    }
    const image = await preprocess(message.path, message.page || 0);
    const result = await worker.recognize(image);
    let headerOcr;
    if (message.includeHeader) {
      // Sparse text on a separate header view can recover colored mastheads
      // omitted by the full-page layout analysis. Keep this evidence separate.
      try {
        const { width, height } = await sharp(image).metadata();
        const header = await sharp(image).extract({ left: 0, top: 0, width, height: Math.max(1, Math.floor(height * 0.20)) }).png().toBuffer();
        await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
        const read = await worker.recognize(header);
        headerOcr = { text: read.data.text, confidence: read.data.confidence, source: 'image_header' };
      } catch {
        headerOcr = { text: '', confidence: null, source: 'image_header' };
      } finally {
        await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
      }
    }
    send({ id: message.id, text: result.data.text, confidence: result.data.confidence, ...(headerOcr ? { headerOcr } : {}) });
  } catch (error) {
    send({ id: message.id, error: error.message });
  }
});

void initialize();
