import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { SERVER_NAME, TOOL_DEFINITIONS } from '../server/src/mcp/tool-definitions.js';
import { DEFAULT_PORT } from '../server/src/ports.js';
import { EXTENSION_FILE, ROUTES } from '../wire/contract.mjs';
import { rootVersion, run, step, waitForHealth } from './lib/script.mjs';

/**
 * `npm run smoke` — a completely fresh install, in one command.
 *
 * Builds the package, unzips the archive (not the staging folder: the archive
 * is part of what is being tested) into an empty directory, and starts it the
 * way anyone else would, through start.bat or start.sh.
 *
 * An empty `data/` folder is all it takes to be empty: the browser keeps no
 * documents of its own, so there is nothing else that could carry a story over
 * from the last run. (It was not always so. This script used to rotate the port
 * every run, because browser storage is keyed by origin and a browser holding
 * documents would upload them into the new install. Deleting that storage
 * deleted the need for the trick.)
 *
 * Ctrl+C stops it. Run it again and the folder and the data are both new.
 *
 *   --no-build   reuse the last archive
 *   --port N     listen somewhere other than the default
 *   --check      stop as soon as it answers, and the agent door and the
 *                Claude Desktop extension with it, and exit 0 — for CI
 *
 * `--check` is the same walk with nobody to walk it: it proves that what was
 * packaged unzips, starts and serves. Nothing else covers that. A dependency
 * npm put somewhere tools/package.mjs did not look is invisible until then —
 * the stage is written, the zip is made, the installers are built, and the
 * server dies on the reader's machine with ERR_MODULE_NOT_FOUND. It runs in
 * .github/actions/verify, so it is no longer a thing to remember.
 *
 * The automated half of the same walk is e2e/specs/journey.spec.ts; the script
 * to follow here is e2e/LIVE-TEST.md.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WINDOWS = process.platform === 'win32';
const BUILD = join(ROOT, 'build');

const version = rootVersion(ROOT);
const zip = join(BUILD, `lamplit-${version}.zip`);
const fresh = join(BUILD, 'fresh-install');

const { values: flags } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: false,
  options: {
    'no-build': { type: 'boolean', default: false },
    check: { type: 'boolean', default: false },
    port: { type: 'string' },
  },
});
const skipBuild = flags['no-build'];
const check = flags.check;
const port = flags.port === undefined ? DEFAULT_PORT : Number(flags.port);
const url = `http://127.0.0.1:${port}/`;

let server = null;
let stopping = false;

await main().catch(async (error) => {
  console.error(`\nsmoke: ${error.message}`);
  await stop(1);
});

async function main() {
  if (skipBuild && !existsSync(zip))
    throw new Error(`no archive at ${zip}. Run without --no-build.`);
  if (!skipBuild) {
    step('packaging');
    run(process.execPath, [join(ROOT, 'tools', 'package.mjs')], { cwd: ROOT });
  }

  step('unpacking into an empty folder');
  try {
    await rm(fresh, { recursive: true, force: true });
  } catch (error) {
    // Almost always the server from the last smoke run, still holding it open.
    if (error.code !== 'EBUSY' && error.code !== 'EPERM') throw error;
    throw new Error(
      `${fresh} is locked — a server from an earlier smoke run is probably still ` +
        'going. Stop it (Ctrl+C in its window) and try again.',
      { cause: error },
    );
  }
  extract(zip, fresh);
  const app = join(fresh, `lamplit-${version}`);
  if (!existsSync(app)) throw new Error(`the archive did not unpack as expected into ${fresh}`);

  step('starting it the way anyone else would');
  console.log(`   ${app}`);
  // cmd.exe splits its command line on spaces, and the temporary folder this
  // unpacked into may well contain one, so the script is named as an argument
  // to be run rather than as the command line itself.
  const script = join(app, WINDOWS ? 'start.bat' : 'start.sh');
  server = spawn(WINDOWS ? 'cmd.exe' : script, WINDOWS ? ['/c', script] : [], {
    cwd: app,
    stdio: 'inherit',
    // No browser under --check: there is nobody to show it to, and on a CI
    // runner the call either fails or opens something nothing will close.
    // And under --check the agent door on any free port: it still opens, which
    // is what proves the SDK was packaged, without taking 4170 from a Lamplit
    // the developer has open. A walk by hand gets the door a reader gets.
    env: {
      ...process.env,
      LAMPLIT_PORT: String(port),
      LAMPLIT_OPEN: check ? '0' : '1',
      ...(check ? { LAMPLIT_MCP_PORT: '0' } : {}),
    },
  });
  server.on('exit', (code) => stop(code ?? 0));
  server.on('error', (error) => {
    console.error(`smoke: ${error.message}`);
    void stop(1);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(0));

  // `stopped` because Ctrl+C during the wait is the common way out of this
  // script, and it must not then go on to announce that the server is up.
  const up = await waitForHealth(url, { stopped: () => stopping });
  if (!up) process.exit(0);

  if (check) {
    step('it answered /api/health');
    console.log(`   ${url}api/health — what was packaged runs.`);
    step('asking the agent door what it is');
    await askTheDoor(url);
    step('asking for the Claude Desktop extension');
    await askForTheExtension(url, app);
    await stop(0);
    return;
  }

  // By hand the door is the reader's, on 4170, and a Lamplit already open here
  // holds that port: worth a line, not worth ending the walk over.
  await askTheDoor(url).catch((error) => console.warn(`\n   the agent door: ${error.message}`));

  console.log(`\n   ${url}`);
  console.log('   an empty data folder and no key: it opens on the connection sheet.');
  console.log('   the script to follow is e2e/LIVE-TEST.md. Ctrl+C stops it.\n');
}

// -- the pieces --------------------------------------------------------------

/**
 * The agent door, asked the way a client asks it: where it is, from the
 * status route the Advanced panel reads, then a real `initialize` and a
 * `tools/list` over plain HTTP, with no SDK on this side.
 *
 * `/api/health` cannot say any of this. The door runs on the MCP SDK and
 * zod, which nothing else on the server imports, so a packaged copy missing
 * either one still answers health — and says only on its console that no
 * agent can reach it. The tool names are compared with this checkout's, so a
 * stage built from stale sources is caught as well as one that is short.
 *
 * Throws a sentence; the caller decides whether that ends the run.
 */
async function askTheDoor(base) {
  const status = await fetch(new URL(ROUTES.agent, base)).then(
    (response) => (response.ok ? response.json() : null),
    () => null,
  );
  if (!status) throw new Error(`${ROUTES.agent} did not answer, so there is no door to ask.`);
  if (!status.on) {
    throw new Error(
      status.error
        ? `the door is shut: ${status.error}`
        : 'the door is shut, and nothing says why — was LAMPLIT_MCP=0 set?',
    );
  }

  const initialised = await rpc(status.url, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'lamplit-smoke', version },
  });
  if (initialised.serverInfo?.name !== SERVER_NAME) {
    throw new Error(
      `initialize answered as ${JSON.stringify(initialised.serverInfo?.name)}, not ${SERVER_NAME}.`,
    );
  }
  if (initialised.serverInfo.version !== version) {
    throw new Error(
      `the door says it is ${initialised.serverInfo.version}, and this package is ${version}.`,
    );
  }

  const listed = await rpc(status.url, 'tools/list', {}, initialised.protocolVersion);
  const names = (listed.tools ?? []).map((tool) => tool.name);
  const wanted = TOOL_DEFINITIONS.map((tool) => tool.name);
  if (names.join() !== wanted.join()) {
    throw new Error(
      `tools/list named ${names.join(', ') || 'nothing'}; expected ${wanted.join(', ')}.`,
    );
  }
  console.log(`   ${status.url} — initialize answered (${initialised.protocolVersion}),`);
  console.log(`   and tools/list named all ${names.length} tools.`);
}

/**
 * The Claude Desktop extension, the way the Install link in Preferences gets
 * it: the status route says there is one, and the download is a zip. A
 * package that forgot to stage it still runs, and simply never offers it, so
 * nothing but this would say so before a release.
 */
async function askForTheExtension(base, app) {
  if (!existsSync(join(app, EXTENSION_FILE))) {
    throw new Error(`there is no ${EXTENSION_FILE} in the unpacked folder.`);
  }
  const status = await fetch(new URL(ROUTES.agent, base)).then((response) => response.json());
  if (status.extension !== true) {
    throw new Error(`${ROUTES.agent} says this copy has no extension to hand over.`);
  }
  const response = await fetch(new URL(ROUTES.agentExtension, base));
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!response.ok || bytes.subarray(0, 2).toString('latin1') !== 'PK') {
    throw new Error(`${ROUTES.agentExtension} answered ${response.status}, not a zip.`);
  }
  console.log(`   ${ROUTES.agentExtension} — ${EXTENSION_FILE}, ${bytes.length} bytes.`);
}

/** One JSON-RPC request to the door, as a 2025 client sends it, and its result. */
async function rpc(door, method, params, protocolVersion) {
  let response;
  try {
    response = await fetch(door, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(protocolVersion ? { 'mcp-protocol-version': protocolVersion } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
  } catch (error) {
    throw new Error(`${method} could not reach ${door}: ${error.message}`, { cause: error });
  }
  const body = await response.text();
  if (!response.ok) throw new Error(`${method} was answered ${response.status}: ${body}`);
  let answer;
  try {
    answer = JSON.parse(body);
  } catch {
    throw new Error(
      `${method} was answered with something that is not JSON: ${body.slice(0, 200)}`,
    );
  }
  if (answer.error) throw new Error(`${method} was refused: ${answer.error.message}`);
  return answer.result ?? {};
}

async function stop(code) {
  if (stopping) return;
  stopping = true;
  // start.bat is a cmd.exe that spawned node: killing it leaves the server
  // holding the port and, with nobody at the keyboard, the pipe the CI step is
  // waiting on. Ctrl+C by hand signals the whole group and never needed this,
  // which is why it took until --check to notice.
  if (WINDOWS && server?.pid) {
    spawnSync('taskkill', ['/pid', String(server.pid), '/t', '/f'], { stdio: 'ignore' });
  } else {
    server?.kill();
  }
  process.exit(code);
}

/** Whatever unzips archives on this machine; both are there by default. */
function extract(archive, into) {
  const result = WINDOWS
    ? spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `Expand-Archive -Path '${archive}' -DestinationPath '${into}' -Force`,
        ],
        { stdio: 'inherit' },
      )
    : spawnSync('unzip', ['-q', archive, '-d', into], { stdio: 'inherit' });
  if (result.error) throw new Error(`could not unzip: ${result.error.message}`);
  if (result.status !== 0) throw new Error('unzip failed');
}
