// Usage: node scripts/bump-version.mjs            -> 1.0.0 becomes 1.0.1
//        node scripts/bump-version.mjs 1.2.0      -> sets an exact version
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const vjson = join(root, 'version.json');
const vjs = join(root, 'js', 'version.js');

const current = JSON.parse(readFileSync(vjson, 'utf8')).version;
let next = process.argv[2];
if (!next) {
  const p = current.split('.').map(Number);
  p[2] = (p[2] || 0) + 1;
  next = p.join('.');
}
writeFileSync(vjson, JSON.stringify({ version: next }) + '\n');
writeFileSync(vjs, readFileSync(vjs, 'utf8').replace(/APP_VERSION = '[^']*'/, `APP_VERSION = '${next}'`));
console.log(`Version ${current} -> ${next}. Now deploy the folder.`);
