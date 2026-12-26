// Copies third-party runtime assets from node_modules into public/ so the app serves them
// itself (no CDN, works offline). Runs automatically before dev and build.
//   - MediaPipe WASM runtime (face tracking)
//   - pdf.js fonts, colour profiles, CMaps and WASM decoders (PDF slides)
//   - their licence texts
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function pkgDir(...parts) {
  const link = join(appRoot, 'node_modules', ...parts);
  if (!existsSync(link)) {
    console.error(`[copy-assets] ${parts.join('/')} is not installed. Run \`pnpm install\` first.`);
    process.exit(1);
  }
  return realpathSync(link);
}

function copy(from, to, label) {
  if (!existsSync(from)) {
    console.error(`[copy-assets] Expected ${label} at ${from} but it is missing.`);
    process.exit(1);
  }
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to, { recursive: true });
  console.log(`[copy-assets] ${label} -> ${to}`);
}

const mediapipe = pkgDir('@mediapipe', 'tasks-vision');
copy(join(mediapipe, 'wasm'), join(appRoot, 'public', 'mediapipe', 'wasm'), 'MediaPipe WASM');

const pdfjs = pkgDir('pdfjs-dist');
for (const dir of ['standard_fonts', 'cmaps', 'iccs', 'wasm']) {
  copy(join(pdfjs, dir), join(appRoot, 'public', 'pdfjs', dir), `pdf.js ${dir}`);
}

// Licence texts for everything the site serves, listed on public/licences.html. They come from
// the installed packages, so they always match the versions in use. All get a .txt name, because
// GitHub Pages offers a file without one as a download instead of showing it.
const licenses = join(appRoot, 'public', 'licenses');
rmSync(licenses, { recursive: true, force: true });
const isLicence = (name) => /^(licen[cs]e|copying|notice)/i.test(name);
for (const [from, name] of [
  [join(appRoot, '..', '..', 'LICENSE'), 'GazePrompter.txt'],
  [join(mediapipe, 'LICENSE'), 'MediaPipe-LICENSE.txt'],
  [join(mediapipe, 'NOTICE'), 'MediaPipe-NOTICE.txt'],
  [join(pdfjs, 'LICENSE'), 'pdfjs-LICENSE.txt'],
  ...['standard_fonts', 'cmaps', 'iccs', 'wasm'].flatMap((dir) =>
    readdirSync(join(pdfjs, dir)).filter(isLicence).map((name) => [join(pdfjs, dir, name), `pdfjs-${dir}-${name}.txt`]),
  ),
  [join(pkgDir('fflate'), 'LICENSE'), 'fflate-LICENSE.txt'],
]) {
  copy(from, join(licenses, name), `licence ${name}`);
}

// Stop the build if the page and the texts do not match, for example after a package gains one.
const page = readFileSync(join(appRoot, 'public', 'licences.html'), 'utf8');
const linked = new Set([...page.matchAll(/href="\.\/licenses\/([^"]+)"/g)].map((m) => m[1]));
const copied = new Set(readdirSync(licenses));
const problems = [
  ...[...linked].filter((name) => !copied.has(name)).map((name) => `linked but missing: ${name}`),
  ...[...copied].filter((name) => !linked.has(name)).map((name) => `not listed on the page: ${name}`),
];
if (problems.length) {
  console.error(`[copy-assets] public/licences.html does not match the licence texts:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
