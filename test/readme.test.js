// The README and demo/README.md stay true to the repo: links and images exist, npm scripts exist, the model id matches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODEL } from '../chat.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const scripts = JSON.parse(read('package.json')).scripts;

for (const doc of ['README.md', 'demo/README.md']) {
  test(`${doc}: relative links and images exist, npm scripts exist`, () => {
    const text = read(doc);
    // [text](target "optional title"); a target may be <angle-bracketed> or %-encoded.
    for (const [, raw] of text.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g)) {
      if (/^(https?:|mailto:|#)/.test(raw)) continue;
      const target = decodeURIComponent(raw.split('#')[0]);
      assert.ok(fs.existsSync(path.join(root, path.dirname(doc), target)), `${doc} links to missing ${raw}`);
    }
    for (const [, name] of text.matchAll(/npm run ([\w:-]+)/g)) assert.ok(Object.hasOwn(scripts, name), `${doc} mentions npm run ${name}`);
  });
}

test('README names the model the app uses', () => {
  const ids = new Set(read('README.md').match(/claude-[a-z0-9-]+/g));
  assert.deepEqual([...ids], [MODEL]);
});

// The privacy facts most likely to drift: Read with AI sends the age (never the birth date); growth never forwards "why".
test('README privacy section: Read with AI sends the age, not the birth date', () => {
  const lines = read('README.md').split('\n');
  const reading = lines.find((l) => l.startsWith('- **Read with AI**'));
  assert.match(reading, /your age on the document's date \(not your birth date\)/);
  const growth = lines.find((l) => l.startsWith('- **Growing the graph:**'));
  assert.doesNotMatch(growth, /why/i);
  assert.match(growth, /Never a record, value, note or document\./);
});
