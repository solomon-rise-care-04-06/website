// Files staff upload for the public site (routes/admin-public-site.js). Owner: Michael.
//
//   readForm      a small multipart/form-data reader for the admin forms (one
//                 file and a few text fields). express.raw has already
//                 capped the whole body, so this only splits it up.
//   teamPhoto     JPEG/PNG/WebP in -> a 600x600 JPEG out, at most 200 KB.
//   partnerLogo   JPEG/PNG/WebP in -> a 320x160 WebP out (transparent edges).
//   checkPdf      PDF only, at most 10 MB, checked by its first bytes, never
//                 by its name or the browser's claimed type.
//
// Images go through the same sharp settings as field photos (lib/storage.js):
// a pixel cap against "decompression bombs", EXIF orientation applied, and
// all metadata (including GPS) dropped because withMetadata() is never called.
//
// "Virus-safe" here means: the bytes must really be a PDF, and a PDF that
// carries script, launch actions or embedded files is refused. It is not a
// virus scanner. Documents are served with a sandbox CSP and nosniff
// (routes/site-media.js), so a browser treats them only as a document.
const sharp = require('sharp');

const MAX_INPUT_PIXELS = 40_000_000;
const MAX_PHOTO_BYTES = 200 * 1024;
const MAX_LOGO_BYTES = 100 * 1024;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
// The whole request (file + fields). A bigger body is refused before it's read.
const MAX_FORM_BYTES = 12 * 1024 * 1024;

class UploadError extends Error {
  constructor(message) { super(message); this.code = 'BAD_UPLOAD'; }
}

const CRLF = Buffer.from('\r\n');

// buffer + Content-Type header -> { fields: {name: string}, files: {name: {filename, type, data}} }
// A file input left empty arrives with filename="" and no bytes; it's dropped.
function readForm(buffer, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(String(contentType || ''));
  if (!m || !Buffer.isBuffer(buffer)) throw new UploadError('The form didn’t arrive in one piece. Try again.');
  const boundary = Buffer.from(`--${m[1] || m[2]}`);
  const fields = {};
  const files = {};
  let pos = buffer.indexOf(boundary);
  if (pos !== 0) throw new UploadError('The form didn’t arrive in one piece. Try again.');
  for (let parts = 0; parts < 40; parts += 1) {
    pos += boundary.length;
    if (buffer.subarray(pos, pos + 2).toString() === '--') return { fields, files };
    pos += 2; // CRLF after the boundary
    const headEnd = buffer.indexOf('\r\n\r\n', pos);
    if (headEnd < 0) break;
    const head = buffer.subarray(pos, headEnd).toString('utf8');
    const end = buffer.indexOf(Buffer.concat([CRLF, boundary]), headEnd + 4);
    if (end < 0) break;
    const data = buffer.subarray(headEnd + 4, end);
    const disp = /content-disposition:\s*form-data;\s*name="([^"]*)"(?:;\s*filename="([^"]*)")?/i.exec(head);
    if (disp) {
      const [, name, filename] = disp;
      if (filename === undefined) {
        if (!(name in fields)) fields[name] = data.toString('utf8');
      } else if (data.length) {
        const type = /content-type:\s*([^\r\n;]+)/i.exec(head)?.[1]?.trim() || '';
        files[name] = { filename, type, data };
      }
    }
    pos = end + 2;
  }
  throw new UploadError('The form didn’t arrive in one piece. Try again.');
}

// What the first bytes say the file is (never trusts the name or type).
function sniff(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  return null;
}

async function decodable(buf) {
  if (!['jpeg', 'png', 'webp'].includes(sniff(buf))) {
    throw new UploadError('Choose a photo saved as JPEG, PNG or WebP.');
  }
  try {
    const meta = await sharp(buf, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
    if (!meta.width || !meta.height) throw new Error('no size');
  } catch {
    throw new UploadError('That image couldn’t be read. Save it again as JPEG or PNG and retry.');
  }
}

// Lower the quality step by step until the file fits.
async function encodeUnder(make, maxBytes) {
  for (const quality of [82, 74, 66, 58, 50, 42]) {
    const out = await make(quality);
    if (out.length <= maxBytes) return out;
  }
  throw new UploadError('That image is too detailed to shrink enough. Try a simpler or smaller photo.');
}

async function teamPhoto(buf) {
  await decodable(buf);
  const data = await encodeUnder((quality) => sharp(buf, { limitInputPixels: MAX_INPUT_PIXELS })
    .rotate()
    .resize({ width: 600, height: 600, fit: 'cover', position: 'attention' })
    .jpeg({ quality, mozjpeg: true })
    .toBuffer(), MAX_PHOTO_BYTES);
  return { data, contentType: 'image/jpeg', ext: 'jpg', width: 600, height: 600 };
}

async function partnerLogo(buf) {
  await decodable(buf);
  const data = await encodeUnder((quality) => sharp(buf, { limitInputPixels: MAX_INPUT_PIXELS })
    .rotate()
    .resize({ width: 320, height: 160, fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .webp({ quality })
    .toBuffer(), MAX_LOGO_BYTES);
  return { data, contentType: 'image/webp', ext: 'webp', width: 320, height: 160 };
}

// Names a PDF uses for script, launch and attachment actions. Written as
// /Name followed by a delimiter, so /JBIG2Decode etc. don't match.
const PDF_ACTIVE = /\/(JavaScript|JS|Launch|EmbeddedFile|RichMedia|XFA)(?=[\s/<>[\]()])/;

function checkPdf(buf) {
  if (!buf || !buf.length) throw new UploadError('Choose a PDF file.');
  if (buf.length > MAX_PDF_BYTES) throw new UploadError(`That file is ${(buf.length / 1048576).toFixed(1)} MB. The most is 10 MB.`);
  if (sniff(buf) !== 'pdf') throw new UploadError('That isn’t a PDF. Save the document as PDF and upload that.');
  if (!buf.subarray(-1024).toString('latin1').includes('%%EOF')) {
    throw new UploadError('That PDF looks cut off. Save it again and retry.');
  }
  if (PDF_ACTIVE.test(buf.toString('latin1'))) {
    throw new UploadError('That PDF contains scripts, attachments or actions, so it can’t go on the public site. Print it to a new PDF and upload that.');
  }
  return { data: buf, contentType: 'application/pdf', ext: 'pdf', bytes: buf.length };
}

module.exports = {
  readForm, sniff, teamPhoto, partnerLogo, checkPdf, UploadError,
  MAX_PHOTO_BYTES, MAX_LOGO_BYTES, MAX_PDF_BYTES, MAX_FORM_BYTES,
};
