import { createServer } from 'node:http';
import { createApp } from './app.js';
import { backupOnStartup } from './backup.js';
import { findExtension } from './cli.js';
import { DEFAULT_PORT, listenWalking } from './ports.js';
import { defaultLog } from './log.js';
import { createSharing, localAddresses } from './share.js';
import { DEFAULT_MCP_PORT } from '../../wire/contract.mjs';
import { createAgentDoor } from './mcp/index.js';
import { DocumentStore } from './store.js';
import { createUpdateChecker } from './updates.js';
import { readBuildInfo, recordRun, versionLine } from './version.js';

/**
 * Starting Lamplit, once, for both of the things that start it.
 *
 * There are two front doors — `start.bat` running `index.js`, and the Electron
 * shell — and behind them there is one app. Everything between "a folder of
 * documents" and "a URL to open it at" is here rather than in each of them:
 * which build this is, what ran here last, the update checker, sharing, the
 * Express app, the store, the listener, the agent door, the daily backup. The shell used to
 * re-implement the sequence through six imports of this folder's private
 * modules, and the two orders had already drifted apart.
 *
 * What is *not* here is everything the two doors legitimately disagree about:
 * where the documents live, which port to ask for, and what to say out loud
 * once it is up. A console the reader is watching and a window with a menu bar
 * are different answers to that last one, and neither belongs in here.
 *
 * This is also the only module either door needs to import. Anything the
 * caller still wants by name — the default port, the machine's addresses, the
 * version line — comes back out through here.
 */

export { DEFAULT_PORT, localAddresses, versionLine };

/**
 * @typedef {object} Started
 * @property {import('./version.js').BuildInfo} build   which build this is
 * @property {string | null} previousVersion            the version that ran here last
 * @property {boolean} upgraded                         whether that was a different one
 * @property {object} updates                           the update checker the API serves
 * @property {object} sharing                           the second listener, whoever owns it
 * @property {{share: boolean, error: string}} shared   whether it opened, and why not
 * @property {{status(): import('../../wire/contract.mjs').AgentState, close(): Promise<void>}} agent
 *   the agent door; `status()` says where it is, or why it is not
 * @property {import('express').Express} app
 * @property {object} store
 * @property {import('node:http').Server} server        listening already
 * @property {string} url                               where to point a window or a browser
 * @property {Promise<string | null>} backup            the archive taken, or null; never rejects
 */

/**
 * @param {object} options
 * @param {string} options.root        the folder the app was unzipped or cloned into
 * @param {string} options.dataDir     the documents
 * @param {string} options.backupsDir  where the daily archive goes
 * @param {string} options.publicDir   the built app, or somewhere it is not
 * @param {string} [options.channel]   'desktop' | 'zip' | 'dev'; see version.js
 * @param {string} [options.host]      what to bind; '0.0.0.0' is every interface
 * @param {number} [options.port]      what to ask for; 0 takes whatever is free
 * @param {boolean} [options.devCors]  whether another page on this machine may call the API
 * @param {import('./log.js').Log} [options.log] where everything below says things out loud
 * @returns {Promise<Started>}
 */
export async function bootstrap({
  root,
  dataDir,
  backupsDir,
  publicDir,
  channel,
  host = '127.0.0.1',
  port = DEFAULT_PORT,
  devCors = false,
  // One log for the store, the port walk, the error middleware, sharing, the
  // update check and the backup. Every one of them used to reach for
  // `console.warn` where it stood, and every test that did not want the noise
  // monkey-patched the console to cope.
  log = defaultLog,
  // The three switches both doors read the same way, so they are read once.
  // Nothing is asked of GitHub until the app calls /api/updates, and the app
  // only calls it when the reader has left the check on; this is the same
  // switch from the environment, for a copy started by a script.
  updateCheck = process.env['LAMPLIT_UPDATE_CHECK'] !== '0',
  backup = process.env['LAMPLIT_BACKUP'] !== '0',
  sharePort = Number(process.env['LAMPLIT_SHARE_PORT'] ?? DEFAULT_PORT),
  // Every interface, which is the point of sharing. Narrower is for a machine
  // with a reason to offer one adapter, and for this project's own e2e suite.
  shareHost = process.env['LAMPLIT_SHARE_HOST'],
  // The agent door: always open, on a port that does not move, unless a run
  // says otherwise. Port 0 is any free one, which is what the test harnesses
  // ask for so that they never take the port a reader's own Lamplit has.
  mcp = process.env['LAMPLIT_MCP'] !== '0',
  mcpPort = process.env['LAMPLIT_MCP_PORT']
    ? Number(process.env['LAMPLIT_MCP_PORT'])
    : DEFAULT_MCP_PORT,
}) {
  // Which build this is: the stamp next to the built app in a packaged copy,
  // package.json and git when running from the repository.
  const build = readBuildInfo({ root, publicDir, channel });

  // What ran here last. A data folder written by an older version is the only
  // signal that an upgrade happened, and the app shows one notice for it.
  const { previousVersion, upgraded } = await recordRun(dataDir, build.version);

  const updates = createUpdateChecker({ version: build.version, enabled: updateCheck, log });

  // Ours, and opened before anything can be asked of it. The app used to make
  // one and hand it back through `app.locals`, so every caller reached in and
  // called `init()` on a thing it had not asked for — a two-phase start that
  // no signature admitted to.
  const store = new DocumentStore(dataDir, { log });

  // Over the same store the app writes through, so the two writers' `rev`
  // guards are one guard. Opened last, below, once there is an app to be
  // beside: a door left open by a start that then failed would hold its port.
  const agent = createAgentDoor({
    store,
    version: build.version,
    // The journal of what the agent replaced goes beside the daily archives,
    // whether or not this run takes one: it is undo for today, not a backup.
    backupsDir,
    enabled: mcp,
    port: mcpPort,
    log,
  });

  // Made before the app because the app registers the routes that read it, and
  // handed the app straight after because it is the app it puts behind the
  // lock. Off until somebody turns it on, or until `server.json` says it is.
  const sharing = createSharing({
    dataDir,
    port: sharePort,
    log,
    ...(shareHost ? { host: shareHost } : {}),
  });

  const app = createApp({
    dataDir,
    publicDir,
    build,
    previousVersion,
    updates,
    // A host it was told to bind to is a name it should answer to as well.
    hosts: host === '0.0.0.0' ? [] : [host],
    devCors,
    sharing,
    // Handed in shut: the route asks it where it is at request time, and by
    // the first request it has been opened below.
    agent,
    // The Claude Desktop extension, beside the server in a packaged copy or in
    // `build/` in a checkout; looked for when it is asked for.
    extension: () => findExtension(root),
    store,
    log,
  });
  sharing.serve(app);

  await store.init();
  const shared = await sharing.init();

  const server = await listenWalking(createServer(app), port, host, log);

  // Never throws: a busy port is `agent.status().error`, and the app is up
  // either way.
  await agent.init();

  return {
    build,
    previousVersion,
    upgraded,
    updates,
    sharing,
    shared,
    agent,
    app,
    store,
    server,
    url: `http://${host === '0.0.0.0' ? 'localhost' : host}:${server.address().port}/`,
    // Not awaited: a zip of the documents takes as long as the documents are
    // big, and nothing about the app waits for it. The failure is said out
    // loud here because both doors said the same thing about it; what to do
    // with the archive's name is the caller's, and it is handed one.
    backup: backup
      ? backupOnStartup(dataDir, backupsDir).catch((error) => {
          log(`backup failed: ${error.message}`);
          return null;
        })
      : Promise.resolve(null),
  };
}
