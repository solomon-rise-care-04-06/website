// Generates the photo fixtures used by the unit tests and the Playwright
// acceptance test (plan §2 file layout, §8).
//   node test/fixtures/make-fixtures.js
//
// Why generate instead of using real photos: real phone photos can carry a
// real person's face and the GPS of someone's home. These are synthetic, so
// they're safe to commit, and the script documents exactly what's inside them.
//
// The pixels come from a seeded random generator, so re-running the script
// produces the same files (no noisy git diffs).
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

// mulberry32: a tiny seeded PRNG. Math.random() can't be seeded in JS
// (unlike Python's random.seed), so we bring our own.
function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Noise is the worst case for JPEG (it can't compress it), which is exactly
// what we want: it proves the phone and server resize/recompress paths really
// shrink a big file. A light blur keeps the size near a real 12 MP photo
// instead of blowing far past it.
function noise(width, height, seed) {
  const rand = rng(seed);
  const buf = Buffer.alloc(width * height * 3);
  for (let i = 0; i < buf.length; i++) buf[i] = Math.floor(rand() * 256);
  return sharp(buf, { raw: { width, height, channels: 3 } }).blur(0.6);
}

async function main() {
  const dir = __dirname;

  // 1. ~4 MB, 4000x3000: what a phone camera hands the app before compression.
  const big = await noise(4000, 3000, 42).jpeg({ quality: 74 }).toBuffer();
  await sharp(big).toFile(path.join(dir, 'photo-4mb.jpg'));

  // 2. Portrait photo stored sideways with EXIF orientation 6 (how most phone
  //    cameras save portrait shots) plus a fake GPS position. The tests check
  //    that orientation is applied and that GPS/EXIF is gone after processing.
  //    The coordinates are open water off Honiara, not anyone's house.
  await noise(1600, 1200, 7)
    .jpeg({ quality: 85 })
    .withExif({
      IFD0: { Make: 'TestPhone', Model: 'Fixture 1' },
      IFD3: {
        GPSLatitudeRef: 'S', GPSLatitude: '9/1 25/1 0/1',
        GPSLongitudeRef: 'E', GPSLongitude: '159/1 57/1 0/1',
      },
    })
    // Orientation has its own option: an Orientation key inside withExif gets
    // overwritten by sharp's default of 1.
    .withMetadata({ orientation: 6 })
    .toFile(path.join(dir, 'photo-portrait-exif.jpg'));

  for (const f of ['photo-4mb.jpg', 'photo-portrait-exif.jpg']) {
    const m = await sharp(path.join(dir, f)).metadata();
    console.log(f, `${m.width}x${m.height}`, `orientation=${m.orientation ?? '-'}`, `${Math.round(fs.statSync(path.join(dir, f)).size / 1024)} KB`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
