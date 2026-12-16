// Usage: node scripts/bump-version.mjs        -> 1.7 becomes 1.8, and 1.9 becomes 2.0
//        node scripts/bump-version.mjs 2.3    -> sets an exact version
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const vjson = join(root, 'version.json');
const vjs = join(root, 'js', 'version.js');

const current = JSON.parse(readFileSync(vjson, 'utf8')).version;
let next = process.argv[2];
if (!next) {
  // Two numbers: major.minor, minor runs 0-9. (Old three-part tags like 1.0.6 continue as 1.7.)
  const p = current.split('.').map(Number);
  let major = p[0] || 1, minor = (p.length >= 3 ? p[2] : p[1] || 0) + 1;
  if (minor > 9) { major += 1; minor = 0; }
  next = `${major}.${minor}`;
}
writeFileSync(vjson, JSON.stringify({ version: next }) + '\n');
writeFileSync(vjs, readFileSync(vjs, 'utf8').replace(/APP_VERSION = '[^']*'/, `APP_VERSION = '${next}'`));
console.log(`Version ${current} -> ${next}. Now deploy the folder.`);
