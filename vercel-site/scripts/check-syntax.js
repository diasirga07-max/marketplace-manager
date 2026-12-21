'use strict';
// Syntax check for every JS file served or executed by this Vercel project.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const dirs = ['api', 'lib', 'lib/analytics', 'lib/quality', 'lib/consumables', 'lib/flip', 'lib/reviews', 'lib/cards', 'lib/demping', 'lib/kaspi-login', 'lib/kaspi-robot', 'lib/priemka', 'lib/ntin', 'lib/sostav', 'public', 'scripts'];
// Files temporarily excluded from the check (none at the moment).
const KNOWN_BROKEN = new Set([]);
let count = 0;
let skipped = 0;
for (const dir of dirs) {
  const full = path.join(root, dir);
  if (!fs.existsSync(full)) continue;
  for (const file of fs.readdirSync(full)) {
    if (!file.endsWith('.js')) continue;
    if (KNOWN_BROKEN.has(`${dir}/${file}`)) { skipped += 1; continue; }
    execFileSync(process.execPath, ['--check', path.join(full, file)], { stdio: 'inherit' });
    count += 1;
  }
}
// Team «Dias» is on Vercel Pro: the Hobby limit of 12 functions no longer applies.
const functionCount = fs.readdirSync(path.join(root, 'api')).filter((f) => f.endsWith('.js')).length;
for (const dir of ['api', 'lib/analytics', 'lib/quality', 'lib/consumables', 'lib/flip', 'lib/reviews', 'lib/cards', 'lib/demping', 'lib/kaspi-login', 'lib/kaspi-robot', 'lib/priemka', 'lib/ntin', 'lib/sostav']) {
  for (const file of fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith('.js') && !KNOWN_BROKEN.has(`${dir}/${f}`))) {
    require(path.join(root, dir, file));
  }
}
console.log(`Syntax OK: ${count} files; modules load; ${functionCount} functions.${skipped ? ` Skipped known-broken: ${[...KNOWN_BROKEN].join(', ')}` : ''}`);
