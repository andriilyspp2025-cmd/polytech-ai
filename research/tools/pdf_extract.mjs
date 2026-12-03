// Extract text from a PDF using pdfjs-dist (legacy build, Node).
// usage: node pdf_extract.mjs <in.pdf> <out.txt>
import { readFileSync, writeFileSync } from 'node:fs';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

const [inPath, outPath] = process.argv.slice(2);
const data = new Uint8Array(readFileSync(inPath));
const doc = await pdfjs.getDocument({ data, useSystemFonts: true }).promise;
let out = '';
for (let p = 1; p <= doc.numPages; p++) {
  const page = await doc.getPage(p);
  const tc = await page.getTextContent();
  out += tc.items.map((i) => i.str).join(' ') + '\n';
}
writeFileSync(outPath, out.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n'), 'utf8');
console.log(`${inPath}: ${doc.numPages} pages -> ${outPath} (${out.length} chars)`);
