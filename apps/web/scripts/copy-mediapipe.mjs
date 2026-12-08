// Copies the MediaPipe WASM runtime from node_modules into public/ so the app
// serves it itself (no CDN, works offline). Runs automatically before dev/build.
import { cpSync, existsSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkgLink = join(appRoot, 'node_modules', '@mediapipe', 'tasks-vision');

if (!existsSync(pkgLink)) {
  console.error('[copy-mediapipe] @mediapipe/tasks-vision is not installed. Run `pnpm install` first.');
  process.exit(1);
}

const src = join(realpathSync(pkgLink), 'wasm');
const dest = join(appRoot, 'public', 'mediapipe', 'wasm');

if (!existsSync(src)) {
  console.error(`[copy-mediapipe] Expected WASM files at ${src} but the folder is missing.`);
  process.exit(1);
}

mkdirSync(dest, { recursive: true });
cpSync(src, dest, { recursive: true });
console.log(`[copy-mediapipe] Copied WASM runtime to ${dest}`);
