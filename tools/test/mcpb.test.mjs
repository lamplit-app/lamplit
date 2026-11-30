import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { TOOL_DEFINITIONS } from '../../server/src/mcp/tool-definitions.js';
import { readZip } from '../../server/test/read-zip.js';
import { startBridge } from '../../server/test/stdio-rpc.js';
import { DEFAULT_MCP_PORT } from '../../wire/contract.mjs';
import {
  BRIDGE,
  bridgeSources,
  buildExtension,
  extensionManifest,
  importsIn,
  isRuntimeFile,
} from '../lib/mcpb.mjs';

/**
 * `lamplit.mcpb`, built for real from this checkout and read back.
 *
 * What would go wrong is silent until a reader's Claude Desktop runs it: a
 * package the bridge imports left out, a relative import that resolves in the
 * repository and not in the archive's layout, a manifest that names a file the
 * archive does not hold. So the archive is unpacked into an empty folder and
 * the bridge is started from there, with nothing of the repository's around
 * it — the one check that proves the layout resolves.
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;

let folder;
/** @type {Map<string, { data: Buffer, mode: number }>} */
let archive;
let manifest;
let size;

before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'lamplit-mcpb-'));
  const target = join(folder, 'lamplit.mcpb');
  ({ size } = await buildExtension({ root: ROOT, version: VERSION, target }));
  archive = readZip(await readFile(target));
  manifest = JSON.parse(archive.get('manifest.json').data.toString('utf8'));
});

after(async () => {
  await rm(folder, { recursive: true, force: true });
});

describe('what the archive holds', () => {
  it('holds the manifest, a package.json that makes the server’s files ES modules, and the bridge', () => {
    assert.ok(archive.has('manifest.json'));
    const pkg = JSON.parse(archive.get('package.json').data.toString('utf8'));
    assert.equal(pkg.type, 'module');
    assert.equal(pkg.version, VERSION);
    assert.ok(archive.has(BRIDGE));
    assert.ok(archive.has(manifest.icon), 'the icon the manifest names');
    assert.ok(archive.has('LICENSE'));
  });

  it('holds every file the bridge loads, at the path it holds in the repository', () => {
    const { files } = bridgeSources(ROOT);
    for (const file of [
      BRIDGE,
      'server/src/mcp/bridge.js',
      'server/src/mcp/tool-definitions.js',
      'server/src/mcp/unknown-tools.js',
      'wire/contract.mjs',
      'wire/documents.mjs',
    ]) {
      assert.ok(files.includes(file), `${file} is not followed from the bridge`);
    }
    for (const file of files) {
      assert.deepEqual(
        archive.get(file)?.data,
        readFileSync(join(ROOT, ...file.split('/'))),
        `${file} is not in the archive as it is in the repository`,
      );
    }
  });

  it('holds every package the bridge imports, and the packages those need', () => {
    assert.deepEqual(bridgeSources(ROOT).packages, ['@modelcontextprotocol/server', 'zod']);
    for (const name of ['@modelcontextprotocol/server', '@modelcontextprotocol/core', 'zod']) {
      assert.ok(archive.has(`node_modules/${name}/package.json`), `${name} is missing`);
    }
  });

  it('leaves out what the bridge does not run: the rest of the server, and what Node never loads', () => {
    const names = [...archive.keys()];
    for (const unwanted of [
      'node_modules/express/',
      'node_modules/qrcode/',
      'server/src/store.js',
      'server/src/mcp/edits.js',
    ]) {
      assert.ok(!names.some((name) => name.startsWith(unwanted)), `${unwanted} is in it`);
    }
    assert.deepEqual(
      names.filter((name) => !isRuntimeFile(name)),
      [],
    );
    assert.ok(size < 3 * 1024 * 1024, `${size} bytes`);
  });

  it('is the same archive on every platform: nothing native, nothing built for one machine', () => {
    // Which is why the release builds it on one runner only.
    const native = [...archive.keys()].filter((name) =>
      /\.node$|binding\.gyp$|prebuilds\//.test(name),
    );
    assert.deepEqual(native, []);
  });
});

describe('the manifest', () => {
  it('is this checkout’s version, and names no email address anywhere', () => {
    assert.equal(manifest.version, VERSION);
    assert.equal(manifest.manifest_version, '0.3');
    assert.doesNotMatch(JSON.stringify(manifest), /@[a-z0-9-]+\.[a-z]/i);
    assert.equal(manifest.author.email, undefined);
    assert.equal(manifest.repository.url, 'https://github.com/lamplit-app/lamplit');
  });

  it('runs the bridge it carries under node, and hands it the port setting', () => {
    assert.equal(manifest.server.type, 'node');
    assert.equal(manifest.server.entry_point, BRIDGE);
    assert.deepEqual(manifest.server.mcp_config.args, [`\${__dirname}/${BRIDGE}`]);
    assert.equal(manifest.server.mcp_config.command, 'node');
    assert.deepEqual(manifest.server.mcp_config.env, { LAMPLIT_MCP_PORT: '${user_config.port}' });
    assert.equal(manifest.user_config.port.type, 'number');
    assert.equal(manifest.user_config.port.default, DEFAULT_MCP_PORT);
  });

  it('lists the tools the bridge lists, and says it makes no others', () => {
    assert.deepEqual(
      manifest.tools.map((tool) => tool.name),
      TOOL_DEFINITIONS.map((tool) => tool.name),
    );
    assert.equal(manifest.tools_generated, false);
  });

  it('asks for the Node the server asks for', () => {
    const server = JSON.parse(readFileSync(join(ROOT, 'server', 'package.json'), 'utf8'));
    assert.equal(manifest.compatibility.runtimes.node, server.engines.node);
    assert.deepEqual(extensionManifest({ version: '1.2.3', node: '>=20' }).compatibility, {
      runtimes: { node: '>=20' },
    });
  });
});

describe('unpacked, with nothing of the repository around it', () => {
  let unpacked;

  before(async () => {
    unpacked = join(folder, 'unpacked');
    for (const [name, { data }] of archive) {
      if (name.endsWith('/')) continue;
      const at = join(unpacked, ...name.split('/'));
      await mkdir(dirname(at), { recursive: true });
      await writeFile(at, data);
    }
  });

  it('starts, answers the handshake and lists every tool', async () => {
    // Port 1: nothing listens there, and no call is made anyway.
    const bridge = startBridge(join(unpacked, ...manifest.server.entry_point.split('/')), {
      LAMPLIT_MCP_PORT: '1',
    });
    try {
      const { result, error } = await bridge.initialise();
      assert.equal(error, undefined, bridge.stderr());
      assert.equal(result.serverInfo.name, 'lamplit');
      assert.equal(result.serverInfo.version, VERSION, 'read from the archive’s own package.json');
      const listed = await bridge.request('tools/list');
      assert.equal(listed.result.tools.length, TOOL_DEFINITIONS.length);
      const called = await bridge.request('tools/call', { name: 'get_overview', arguments: {} });
      assert.match(called.result.content[0].text, /start Lamplit, then ask again/);
      assert.deepEqual(bridge.stray, []);
    } finally {
      assert.deepEqual(await bridge.close(), { code: 0, signal: null });
    }
  });
});

describe('following the imports', () => {
  it('reads static, re-exported and dynamic imports', () => {
    const source = [
      "import { a } from './a.js';",
      "export { b } from '../b.mjs';",
      "import './side-effect.js';",
      "const c = await import('@scope/pkg/sub');",
      "import { d } from 'node:fs';",
    ].join('\n');
    assert.deepEqual(importsIn(source), [
      './a.js',
      '../b.mjs',
      './side-effect.js',
      '@scope/pkg/sub',
      'node:fs',
    ]);
  });

  it('does not follow a module that is only named in a comment or a JSDoc type', () => {
    const source = [
      "/** @param {import('../log.js').Log} log */",
      "// import { x } from './commented-out.js';",
      "import { y } from './real.js';",
    ].join('\n');
    assert.deepEqual(importsIn(source), ['./real.js']);
  });
});
