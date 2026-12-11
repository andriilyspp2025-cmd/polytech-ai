/**
 * File attachments for the chat — fully client-side extraction + sealed OCR.
 *
 * Privacy model: files NEVER leave the browser in plaintext and are never
 * persisted by the app. Text-like files and PDF text layers are extracted in the
 * browser (pdf.js). Images and scanned PDFs are sealed with the same E2E PQC
 * v2 envelope as chat messages and sent to the worker's /ocr endpoint, which
 * forwards them once to the Mistral OCR subprocessor (the same boundary the
 * LLM prompts already cross) and returns the extracted text sealed+signed.
 * The final text is embedded into the user message — the same envelope, the
 * same zero-retention path.
 *
 * Supported: txt/md/csv/json/log + code files; PDF (text layer, OCR fallback);
 * images png/jpg/webp/gif/heic (OCR); .docx (mammoth, in-browser).
 */

const MAX_RAW_BYTES = 8 * 1024 * 1024; // images / pdf / docx
const MAX_TEXT_RAW_BYTES = 5 * 1024 * 1024; // plain text files
export const MAX_TEXT_CHARS = 20_000;

/** OCR transport injected from chat.astro (has session token + PQC keys).
 *  Returns extracted text, or an error string. */
export type OcrFn = (file: File) => Promise<string>;

const TEXT_EXT = [
  '.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.log', '.xml', '.yml', '.yaml', '.ini',
  '.py', '.js', '.mjs', '.ts', '.tsx', '.jsx', '.cpp', '.cc', '.c', '.h', '.hpp', '.java',
  '.cs', '.sql', '.html', '.css', '.go', '.rs', '.kt', '.php', '.sh', '.bat', '.m',
];

export interface Attachment { name: string; text: string; truncated: boolean }

export function isPdf(f: File): boolean {
  return /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
}
export function isImage(f: File): boolean {
  return /^image\/(png|jpe?g|webp|gif|heic|heif)$/i.test(f.type) || /\.(png|jpe?g|webp|gif|heic|heif)$/i.test(f.name);
}
export function isDocx(f: File): boolean {
  return /\.docx$/i.test(f.name);
}
export function isTextLike(f: File): boolean {
  return TEXT_EXT.some((e) => f.name.toLowerCase().endsWith(e)) || f.type.startsWith('text/');
}

const busy = { reading: false };

/** Read a user-picked file into capped plaintext. Errors come back as strings. */
export async function readAttachment(f: File, ocr?: OcrFn, status?: (state: AttachmentStatus) => void): Promise<Attachment | string> {
  if (busy.reading) return 'Зачекай — попередній файл ще обробляється.';
  busy.reading = true;
  try {
    const rawCap = isTextLike(f) ? MAX_TEXT_RAW_BYTES : MAX_RAW_BYTES;
    if (f.size > rawCap) {
      return `Файл завеликий (${(f.size / 1024 / 1024).toFixed(1)} МБ) — максимум ${(rawCap / 1024 / 1024)} МБ.`;
    }
    let text: string;

    if (isImage(f)) {
      if (!ocr) return 'OCR потребує захищеного з’єднання.';
      status?.('ocr-image');
      text = await cachedOcr(f, ocr);
      if (!text.trim()) return 'На фото не вдалося знайти тексту.';
    } else if (isDocx(f)) {
      try {
        const module = await import('mammoth/mammoth.browser');
        const mammoth = module.default ?? module;
        const { value } = await mammoth.extractRawText({ arrayBuffer: await f.arrayBuffer() });
        text = value || '';
        if (!text.trim()) return 'У цьому .docx немає тексту (можливо, лише зображення).';
      } catch {
        return 'Не вдалося прочитати .docx — спробуй скопіювати текст або зберегти як PDF.';
      }
    } else if (isPdf(f)) {
      const extracted = await extractPdfText(f).catch(() => null);
      if (extracted?.reliable) {
        text = extracted.text;
      } else {
        if (!ocr) return 'PDF потребує розпізнавання тексту.';
        status?.('ocr-pdf');
        text = await cachedOcr(f, ocr);
        if (!text.trim()) return 'OCR не розпізнав текст у PDF.';
      }
    } else if (isTextLike(f)) {
      text = await f.text();
    } else {
      return 'Цей формат не підтримується. Додай текстовий файл, код, PDF, фото (png/jpg) або .docx.';
    }

    const truncated = text.length > MAX_TEXT_CHARS;
    if (truncated) text = text.slice(0, MAX_TEXT_CHARS);
    return { name: f.name, text, truncated };
  } finally {
    busy.reading = false;
  }
}

export type AttachmentStatus = 'ocr-image' | 'ocr-pdf';

const ocrCache = new Map<string, string>();
const OCR_CACHE_LIMIT = 8;

async function cachedOcr(file: File, ocr: OcrFn): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  const key = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  const cached = ocrCache.get(key);
  if (cached !== undefined) return cached;
  const text = (await ocr(file)).slice(0, MAX_TEXT_CHARS + 1);
  if (text.trim()) {
    if (ocrCache.size >= OCR_CACHE_LIMIT) ocrCache.delete(ocrCache.keys().next().value!);
    ocrCache.set(key, text);
  }
  return text;
}

function readablePage(text: string): boolean {
  const content = text.replace(/\s+/g, '');
  const broken = content.match(/[\u0000-\u001f\ufffd\ue000-\uf8ff]/g)?.length ?? 0;
  const mojibake = content.match(/(?:[ÐÑ][^\x00-\x7f]){3,}|(?:[РС][\u0400-\u045f\u00a0-\u00bf\u2010-\u203a]){4,}/g)
    ?.reduce((length, run) => length + run.length, 0) ?? 0;
  const readable = content.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
  return content.length >= 50 && (broken + mojibake) / content.length <= 0.06 && readable / content.length >= 0.55;
}

async function extractPdfText(file: File): Promise<{ text: string; reliable: boolean }> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  try {
    const document = await task.promise;
    const parts: string[] = [];
    let length = 0;
    let reliable = true;
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      const content = await page.getTextContent();
      const text = content.items.map(item => 'str' in item ? item.str : '').join(' ');
      if (!readablePage(text)) {
        reliable = false;
        break;
      }
      if (length <= MAX_TEXT_CHARS) {
        const part = `— сторінка ${number} —\n${text}`;
        parts.push(part);
        length += part.length + 1;
      }
      page.cleanup();
    }
    return { text: parts.join('\n'), reliable };
  } finally {
    await task.destroy().catch(() => {});
  }
}

/** The plaintext that goes into the sealed message envelope. */
export function composeWithAttachment(userText: string, att: Attachment): string {
  const note = att.truncated ? ` (обрізано до перших ${MAX_TEXT_CHARS} символів)` : '';
  return (
    `${userText.trim()}\n\n` +
    `[СТУДЕНТ ДОДАВ ФАЙЛ «${att.name}»${note}. Зміст файлу нижче — використовуй його як контекст запиту.]\n` +
    `<файл ${att.name}>\n${att.text}\n</файл>`
  );
}

/** Short marker for the visible bubble and the conversation history (not the full text). */
export function attachmentMarker(att: Attachment): string {
  return `📎 ${att.name}`;
}
