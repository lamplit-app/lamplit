import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { EXTENSION_FILE } from '../wire/contract.mjs';
import { buildExtension } from './lib/mcpb.mjs';
import { rootVersion, script } from './lib/script.mjs';

/**
 * `npm run mcpb` — Lamplit's Claude Desktop extension, `build/lamplit.mcpb`.
 *
 * A zip of the stdio bridge (`server/src/mcp/stdio-bridge.js`), the files it
 * imports, the packages they need and a manifest; what goes in it and why is
 * in `tools/lib/mcpb.mjs`. `npm run package` makes the same file and puts it
 * beside the packaged server, which is where the Install in Claude Desktop
 * link in Preferences finds it; this is the way to make one without packaging
 * anything, which is also what a development run's link needs.
 *
 *   --out <file>   write it somewhere other than build/lamplit.mcpb
 */

const { step, fail } = script('mcpb');

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

let flags;
try {
  ({ values: flags } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: false,
    options: { out: { type: 'string' } },
  }));
} catch (error) {
  fail(String(error.message).split('. ')[0]);
}

const version = rootVersion(ROOT);
const target = resolve(flags.out ?? join(ROOT, 'build', EXTENSION_FILE));

step(`Lamplit ${version}'s Claude Desktop extension → ${target}`);
await mkdir(dirname(target), { recursive: true });
try {
  const { size, entries } = await buildExtension({ root: ROOT, version, target });
  step('done');
  console.log(`   ${target}  (${(size / 1024 / 1024).toFixed(1)} MB, ${entries.length} files)`);
} catch (error) {
  fail(error.message);
}
