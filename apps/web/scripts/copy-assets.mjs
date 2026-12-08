// Copies third-party runtime assets from node_modules into public/ so the app serves them
// itself (no CDN, works offline). Runs automatically before dev and build.
//   - MediaPipe WASM runtime (face tracking)
//   - pdf.js fonts, colour profiles, CMaps and WASM decoders (PDF slides)
import { cpSync, existsSync, mkdirSync, realpathSync } from 'node:fs';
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
  mkdirSync(to, { recursive: true });
  cpSync(from, to, { recursive: true });
  console.log(`[copy-assets] ${label} -> ${to}`);
}

const mediapipe = pkgDir('@mediapipe', 'tasks-vision');
copy(join(mediapipe, 'wasm'), join(appRoot, 'public', 'mediapipe', 'wasm'), 'MediaPipe WASM');

const pdfjs = pkgDir('pdfjs-dist');
for (const dir of ['standard_fonts', 'cmaps', 'iccs', 'wasm']) {
  copy(join(pdfjs, dir), join(appRoot, 'public', 'pdfjs', dir), `pdf.js ${dir}`);
}
