// Copies the MediaPipe WebAssembly runtime out of node_modules into public/
// so it is served from our own origin (same version as the installed package).
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const from = join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const to = join(root, 'public', 'mediapipe', 'wasm');

if (!existsSync(from)) {
  console.error('Missing @mediapipe/tasks-vision. Run `npm install` first.');
  process.exit(1);
}
mkdirSync(to, { recursive: true });
cpSync(from, to, { recursive: true });
console.log('Copied MediaPipe wasm runtime to public/mediapipe/wasm');
