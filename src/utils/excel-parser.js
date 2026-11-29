const XLSX = require('xlsx');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');

function extractPhonesFromText(text) {
  const results = [];
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const matches = trimmed.match(/\+?\d[\d\s().-]{6,18}\d/g);
    if (!matches) continue;
    for (const m of matches) {
      results.push({ phone: m.trim(), name: null });
    }
  }
  return results;
}

function isImageBuffer(buf) {
  if (!buf || buf.length < 12) return false;
  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  // PNG
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
  // GIF
  if (buf.slice(0, 4).toString('ascii') === 'GIF8') return true;
  // BMP
  if (buf[0] === 0x42 && buf[1] === 0x4d) return true;
  // WEBP
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return true;
  // TIFF
  if ((buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0x00) ||
      (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && buf[3] === 0x2a)) return true;
  return false;
}

function ocrImage(imagePath) {
  const text = execFileSync('tesseract', [imagePath, 'stdout', '--psm', '6'], {
    encoding: 'utf8',
    maxBuffer: 25 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return extractPhonesFromText(text);
}

function ocrPdf(pdfPath) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-pdf-ocr-'));
  try {
    const prefix = path.join(tmpDir, 'page');
    execFileSync('pdftoppm', ['-png', '-r', '200', pdfPath, prefix], {
      maxBuffer: 25 * 1024 * 1024,
    });
    const pages = fs.readdirSync(tmpDir).filter((f) => f.endsWith('.png')).sort();
    const all = [];
    for (const pg of pages) {
      all.push(...ocrImage(path.join(tmpDir, pg)));
    }
    return all;
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
}

function parseVcfText(text) {
  const results = [];
  const cards = String(text || '').split(/BEGIN:VCARD/i);
  for (const card of cards) {
    if (!card.trim()) continue;
    const fnMatch = card.match(/^FN[^:]*:(.+)$/im);
    const name = fnMatch ? fnMatch[1].trim() : null;
    const telRegex = /^TEL[^:]*:(.+)$/gim;
    let m;
    while ((m = telRegex.exec(card)) !== null) {
      const phone = m[1].trim();
      if (phone) results.push({ phone, name });
    }
  }
  return results.length ? results : extractPhonesFromText(text);
}

function extractXmlDocText(filePath) {
  const py = `
import sys, zipfile, xml.etree.ElementTree as ET
p = sys.argv[1]
with zipfile.ZipFile(p) as z:
    for name in ('word/document.xml', 'content.xml'):
        if name in z.namelist():
            root = ET.fromstring(z.read(name))
            print('\\n'.join(t.strip() for t in root.itertext() if t and t.strip()))
`;
  return execFileSync('python3', ['-c', py, filePath], {
    encoding: 'utf8',
    maxBuffer: 25 * 1024 * 1024,
  });
}

function parseExcel(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const fd = fs.openSync(filePath, 'r');
  const head = Buffer.alloc(16);
  const bytesRead = fs.readSync(fd, head, 0, 16, 0);
  fs.closeSync(fd);
  const magic = head.slice(0, bytesRead);

  // 1. Real magic-byte check for images (even if named .vcf / anything else)
  if (isImageBuffer(magic) || ['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tif', '.tiff'].includes(ext)) {
    return ocrImage(filePath);
  }

  // 2. PDF (text extraction first, OCR fallback for scanned PDFs)
  if (magic.slice(0, 5).toString('ascii') === '%PDF-' || ext === '.pdf') {
    const text = execFileSync('pdftotext', [filePath, '-'], {
      encoding: 'utf8',
      maxBuffer: 25 * 1024 * 1024,
    });
    const textPhones = extractPhonesFromText(text);
    if (textPhones.length > 0) return textPhones;
    return ocrPdf(filePath);
  }

  // 3. Word / ODT
  if (ext === '.docx' || ext === '.odt') {
    return extractPhonesFromText(extractXmlDocText(filePath));
  }

  // 4. vCard
  if (ext === '.vcf') {
    const text = fs.readFileSync(filePath, 'utf8');
    return parseVcfText(text);
  }

  // 5. Plain text / RTF / HTML
  if (['.txt', '.rtf', '.html', '.htm'].includes(ext)) {
    const text = fs.readFileSync(filePath, 'utf8');
    return extractPhonesFromText(text);
  }

  // 6. Excel / ODS / CSV / TSV
  const workbook = XLSX.readFile(filePath);
  const sheetName = workbook.SheetNames[0];
  const sheet = workbook.Sheets[sheetName];
  const grid = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
  if (!grid.length) return [];

  const firstRow = grid[0].map((v) => String(v || '').trim());
  const hasHeader = firstRow.some((cell) =>
    /phone|telefon|gsm|numara|mobile|cel|tel|téléphone|telephone|numero|numéro|name|isim|ad|nom|prenom|prénom/i.test(cell)
  );

  if (!hasHeader) {
    const out = [];
    for (const row of grid) {
      for (const cell of row) {
        const val = String(cell || '').trim();
        if (val && /\d{7,}/.test(val.replace(/\D/g, ''))) {
          out.push({ phone: val, name: null });
          break;
        }
      }
    }
    return out;
  }

  const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });
  if (!rows.length) return [];
  const keys = Object.keys(rows[0]);

  const phoneKey = keys.find((k) =>
    /phone|telefon|gsm|numara|mobile|cel|tel|téléphone|telephone|numero|numéro/i.test(k)
  ) || keys[0];

  const nameKey = keys.find((k) =>
    /name|isim|ad|adsoy|firstname|fullname|nom|prenom|prénom/i.test(k)
  ) || null;

  return rows
    .map((row) => ({
      phone: String(row[phoneKey] || '').trim(),
      name: nameKey ? String(row[nameKey] || '').trim() || null : null,
    }))
    .filter((r) => r.phone);
}

module.exports = { parseExcel };
