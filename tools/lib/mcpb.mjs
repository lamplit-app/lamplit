import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { collectEntries, writeZip } from '../../server/src/zip.js';
import { TOOL_DEFINITIONS } from '../../server/src/mcp/tool-definitions.js';
import { DEFAULT_MCP_PORT } from '../../wire/contract.mjs';
import { productionClosure } from './production-closure.mjs';
import { readJson } from './script.mjs';

/**
 * The Claude Desktop extension, `lamplit.mcpb`: what goes in it and what its
 * manifest says. `tools/mcpb.mjs` and `tools/package.mjs` write it; this is
 * the part a `node:test` can ask, for the same reason `staged-tree.mjs` is
 * split from `package.mjs`.
 *
 * The archive keeps the repository's own layout for everything the bridge
 * loads — `server/src/mcp/…`, `wire/…`, `node_modules/…` — so that every
 * relative import in those files and every package lookup resolves inside it
 * exactly as it does in a checkout, with nothing rewritten. A `package.json`
 * at the top says `type: module`, which is what makes Node read the server's
 * `.js` files as the ES modules they are.
 */

/** Where the bridge sits, in the repository and in the archive alike. */
export const BRIDGE = 'server/src/mcp/stdio-bridge.js';

const REPOSITORY = 'https://github.com/lamplit-app/lamplit';
const SITE = 'https://lamplit-app.github.io/lamplit/';

/**
 * The manifest, following the MCPB manifest specification at manifest version
 * 0.3 — https://github.com/modelcontextprotocol/mcpb/blob/main/MANIFEST.md,
 * which says "Current version: 0.3" and "Last updated: 2025-12-02" (the file
 * as of its commit a5d9ae8, read 2026-11-30), and whose
 * `schemas/mcpb-manifest-latest.schema.json` is 0.3 as well; checked with
 * `npx @anthropic-ai/mcpb@2.1.2 validate`, which passes. Required there:
 * `manifest_version`, `name`, `version`, `description`, `author` (a `name`;
 * `email` optional, and left out — this project's only contact is its
 * issues), `server`. Everything else below is optional and said because it is
 * true and useful at install:
 *
 * - `server.type: node` with the bridge as `entry_point`, and `mcp_config`
 *   running it under `node` from `${__dirname}`, the folder the extension is
 *   unpacked into. Claude Desktop runs `node` extensions on a Node it ships.
 * - One `user_config` setting, the port, handed to the bridge as
 *   `LAMPLIT_MCP_PORT` through `${user_config.port}` in `env` — the
 *   substitution the specification gives for passing a setting to a server.
 * - `tools`, the static list, names and titles, with `tools_generated` false:
 *   the bridge lists exactly these and makes none at run time.
 * - `compatibility.runtimes.node`, the server's own floor. No `platforms`,
 *   which the specification reads as all of them: nothing in it is native.
 * - No `privacy_policies`: the specification asks for them when the extension
 *   connects to an external service, and this one connects to nothing but
 *   Lamplit on the same computer.
 *
 * @param {object} what
 * @param {string} what.version   the app's version
 * @param {string} what.node      the Node range the server says it runs on
 */
export function extensionManifest({ version, node }) {
  return {
    manifest_version: '0.3',
    name: 'lamplit',
    display_name: 'Lamplit',
    version,
    description:
      'Read your Lamplit stories and set them up from a chat: seed a story, tend its world ' +
      'and cast, close a chapter. Lamplit has to be running on this computer.',
    long_description: [
      'Lamplit is a storytelling app on your computer. This extension lets Claude read every',
      'story in it and configure them — start a new one, change its world, its cast and its',
      'scene, close a chapter — through the agent door Lamplit opens on this computer. It',
      'never writes a prompt or a response.',
      '',
      'The tools are listed even while Lamplit is closed; a call made then says to start',
      'Lamplit and ask again. What Claude reads from your stories goes to Anthropic, the way',
      'your story goes to your own model. Every change keeps a copy of what it replaced in',
      'Lamplit’s backups folder.',
    ].join('\n'),
    author: { name: 'Lamplit', url: REPOSITORY },
    repository: { type: 'git', url: REPOSITORY },
    homepage: SITE,
    documentation: `${SITE}agent.html`,
    support: `${REPOSITORY}/issues`,
    icon: 'icon.png',
    server: {
      type: 'node',
      entry_point: BRIDGE,
      mcp_config: {
        command: 'node',
        args: [`\${__dirname}/${BRIDGE}`],
        env: { LAMPLIT_MCP_PORT: '${user_config.port}' },
      },
    },
    tools: TOOL_DEFINITIONS.map((tool) => ({ name: tool.name, description: tool.title })),
    tools_generated: false,
    keywords: ['lamplit', 'storytelling', 'fiction', 'writing', 'roleplay'],
    license: 'MIT',
    compatibility: { runtimes: { node } },
    user_config: {
      port: {
        type: 'number',
        title: 'Lamplit’s agent port',
        description:
          `The port of Lamplit’s agent door. Leave it at ${DEFAULT_MCP_PORT} unless Lamplit was ` +
          'started with LAMPLIT_MCP_PORT set to another one; Preferences → Advanced shows it.',
        default: DEFAULT_MCP_PORT,
        min: 1,
        max: 65535,
        required: false,
      },
    },
  };
}

/** What the archive's own package.json says: enough for Node to read ES modules. */
export function extensionPackage({ version }) {
  return {
    name: 'lamplit-claude-desktop',
    version,
    private: true,
    type: 'module',
    description: 'Lamplit’s Claude Desktop extension: a stdio bridge to the agent door.',
    license: 'MIT',
  };
}

/**
 * Every file of this repository the bridge loads, followed import by import
 * from the bridge itself, and every package those files import by name.
 *
 * Followed rather than listed, because a list is what falls behind: a new
 * import in `tool-definitions.js` would ship an extension that cannot start,
 * and nothing at build time would say so. Comments are skipped first, so a
 * JSDoc type that names a module (`import('../log.js').Log`) does not pull a
 * file in that nothing runs.
 *
 * @param {string} root
 * @returns {{ files: string[], packages: string[] }}  files as `/`-separated
 *   paths from the root; packages by name, `@scope/name` whole
 */
export function bridgeSources(root) {
  const files = new Set();
  const packages = new Set();
  const queue = [BRIDGE];
  while (queue.length) {
    const file = /** @type {string} */ (queue.shift());
    if (files.has(file)) continue;
    files.add(file);
    for (const specifier of importsIn(readFileSync(join(root, ...file.split('/')), 'utf8'))) {
      if (specifier.startsWith('node:')) continue;
      if (specifier.startsWith('.')) {
        queue.push(posix.normalize(posix.join(posix.dirname(file), specifier)));
        continue;
      }
      const parts = specifier.split('/');
      packages.add(specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]);
    }
  }
  return { files: [...files].sort(), packages: [...packages].sort() };
}

/** Every module specifier a file imports, statically or with `import()`. */
export function importsIn(source) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const found = [];
  const pattern =
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|\b(?:import|export)\b[^'";]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*['"]([^'"]+)['"]/g;
  for (const match of code.matchAll(pattern)) found.push(match[1] ?? match[2] ?? match[3]);
  return found;
}

/**
 * Whether a file inside a package is something Node loads. Source maps and
 * TypeScript (declarations, and zod's own sources) are for an editor; they
 * are well over half of what the SDK and zod weigh, and nothing in the
 * extension reads them.
 *
 * @param {string} name
 */
export function isRuntimeFile(name) {
  return !/\.map$|\.[cm]?ts$/.test(name);
}

/**
 * The archive's entries, in a fixed order: the manifest, the package.json,
 * the icon and the licence first, then the bridge's own files, then the
 * packages — each at the path it holds in the repository.
 *
 * @param {object} what
 * @param {string} what.root
 * @param {string} what.version
 * @returns {Promise<Array<{ name: string, data?: Buffer }>>}
 */
export async function extensionEntries({ root, version }) {
  const server = readJson(join(root, 'server', 'package.json'));
  const text = (value) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
  const entries = [
    {
      name: 'manifest.json',
      data: text(extensionManifest({ version, node: server.engines.node })),
    },
    { name: 'package.json', data: text(extensionPackage({ version })) },
    { name: 'icon.png', data: await readFile(join(root, 'electron', 'icons', 'icon.png')) },
    { name: 'LICENSE', data: await readFile(join(root, 'LICENSE')) },
  ];

  const { files, packages } = bridgeSources(root);
  for (const file of files) {
    entries.push({ name: file, data: await readFile(join(root, ...file.split('/'))) });
  }

  // From the server's folder, because that is where the bridge resolves them
  // from; narrowed to the packages it imports, so Express and the QR code
  // library stay behind.
  const closure = productionClosure({ root, from: join(root, 'server'), only: packages });
  for (const [place, from] of closure) {
    for (const entry of await collectEntries(from, place)) {
      // Files only: whatever unpacks it makes the folders, and a folder entry
      // would be kept for a folder whose every file was left out.
      if (!entry.name.endsWith('/') && isRuntimeFile(entry.name)) entries.push(entry);
    }
  }
  return entries;
}

/**
 * Writes the archive. Returns its size and what is in it.
 *
 * @param {object} what
 * @param {string} what.root
 * @param {string} what.version
 * @param {string} what.target   the `.mcpb` to write
 */
export async function buildExtension({ root, version, target }) {
  const entries = await extensionEntries({ root, version });
  const size = await writeZip(target, entries);
  return { size, entries: entries.map((entry) => entry.name), target, folder: dirname(target) };
}
