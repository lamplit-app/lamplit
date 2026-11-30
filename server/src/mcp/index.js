import { createServer } from 'node:http';
import { DEFAULT_MCP_PORT, ROUTES } from '../../../wire/contract.mjs';
import { defaultLog } from '../log.js';
import { answer, refusalOf } from './guards.js';

/**
 * The agent door: an MCP server on a loopback listener of its own, so that an
 * agent on this computer — Claude Code, or Claude Desktop through its
 * extension — can read everything in Lamplit and configure its stories. The
 * writes go through the same store and the same `rev` guard as the window's,
 * and never touch a prompt or a response (`edits.js` says how that is held).
 *
 * **This folder is the one place on the server that knows what a story is.**
 * `documents-router.js` says the server owns nothing but the bytes and the
 * client owns every document shape, and `store.js`, the router and the rest of
 * `server/src` stay exactly that ignorant. An agent cannot be handed bytes and
 * told to get on with it, though: it needs a story's world, a chapter's
 * transcript, the instruction actually in force. So that knowledge is here,
 * and in the shapes on the wire (`wire/documents.mjs`, `wire/cast.mjs`), and
 * nowhere else in `server/src`. A change to what a story is changes `app/`,
 * the wire, and this folder.
 *
 * Why a listener of its own rather than a route on the app's: the desktop
 * window's port is whatever the operating system handed out at launch, and a
 * registered MCP URL must not move. So the door has a fixed port,
 * `DEFAULT_MCP_PORT`, in every way of running Lamplit, and it does not walk:
 * a URL that moved silently is a registration that silently broke. A busy
 * port is said, in `status().error` and in the log, and the app starts anyway.
 *
 * Always open, unless `LAMPLIT_MCP=0` says otherwise for a run: the extension
 * has to work without a step in Lamplit first. Bound to 127.0.0.1 and nothing
 * else, and behind the rules in `guards.js`, it exposes no more than the
 * loopback `/api` already does to a process on this machine — and one thing
 * less, the API key, which no tool returns.
 *
 * Its lifetime is modelled on sharing's (`share.js`): made by `bootstrap`,
 * opened by `init`, closed by whoever owns the process.
 */

/**
 * @param {object} options
 * @param {{ read: Function, list: Function, write: Function, remove: Function }} options.store
 *   the server's DocumentStore, the one the app writes through
 * @param {string} options.version         said in `initialize` and in `get_overview`
 * @param {string} [options.backupsDir]    where the journal of agent writes goes; none, no journal
 * @param {boolean} [options.enabled]      false for a run with the door shut
 * @param {number} [options.port]          0 takes whatever is free, which is for tests
 * @param {string} [options.host]          loopback; an option only so a test can say so
 * @param {import('../log.js').Log} [options.log]
 */
export function createAgentDoor({
  store,
  version,
  backupsDir,
  enabled = true,
  port = DEFAULT_MCP_PORT,
  host = '127.0.0.1',
  log = defaultLog,
}) {
  return new AgentDoor({ store, version, backupsDir, enabled, port, host, log });
}

class AgentDoor {
  #store;
  #version;
  #backupsDir;
  #enabled;
  #wantedPort;
  #host;
  #log;
  /** @type {import('node:http').Server | null} */
  #server = null;
  /** @type {ReturnType<typeof import('./protocol.js').createProtocol> | null} */
  #protocol = null;
  #port = 0;
  #error = '';

  constructor({ store, version, backupsDir, enabled, port, host, log }) {
    this.#store = store;
    this.#version = version;
    this.#backupsDir = backupsDir;
    this.#enabled = enabled;
    this.#wantedPort = port;
    this.#host = host;
    this.#log = log;
  }

  /**
   * Opens the listener, unless the run said not to. Never throws: a door that
   * will not open is a sentence in `status().error`, and the app must still
   * start without it.
   *
   * @returns {Promise<import('../../../wire/contract.mjs').AgentState>}
   */
  async init() {
    if (!this.#enabled || this.#server) return this.status();
    if (!Number.isInteger(this.#wantedPort) || this.#wantedPort < 0 || this.#wantedPort > 65535) {
      this.#error = `LAMPLIT_MCP_PORT must be a port number, and ${this.#wantedPort} is not one.`;
      this.#log(`agent door not opened: ${this.#error}`);
      return this.status();
    }
    // Loaded here, not at the top of the file: the SDK and the schemas behind
    // the tools are most of what this server takes to load, and `bootstrap`
    // opens the door after the app's own listener is up — so the window is
    // never kept waiting for a door it does not use.
    const [
      { createLibrary },
      { createJournal },
      { createEdits },
      { createProtocol },
      { createTools },
    ] = await Promise.all([
      import('./library.js'),
      import('./journal.js'),
      import('./edits.js'),
      import('./protocol.js'),
      import('./tools.js'),
    ]);
    const library = createLibrary({ store: this.#store, version: this.#version });
    const journal = createJournal({ backupsDir: this.#backupsDir, log: this.#log });
    const edits = createEdits({ store: this.#store, journal, log: this.#log });
    const protocol = createProtocol({
      tools: createTools({ library, edits, log: this.#log }),
      version: this.#version,
      log: this.#log,
    });
    const server = createServer((request, response) => void this.#serve(request, response));
    try {
      await listen(server, this.#wantedPort, this.#host);
    } catch (error) {
      await protocol.close().catch(() => {});
      this.#error =
        error.code === 'EADDRINUSE'
          ? `port ${this.#wantedPort} is in use — another copy of Lamplit may be running. ` +
            'Close it, or start this one with LAMPLIT_MCP_PORT set to another port.'
          : `could not listen on port ${this.#wantedPort}: ${error.message}`;
      this.#log(`agent door not opened: ${this.#error}`);
      return this.status();
    }
    this.#server = server;
    this.#protocol = protocol;
    this.#port = server.address().port;
    this.#error = '';
    return this.status();
  }

  /** @returns {import('../../../wire/contract.mjs').AgentState} */
  status() {
    const on = this.#server !== null;
    return {
      on,
      port: this.#port,
      url: on ? `http://127.0.0.1:${this.#port}${ROUTES.mcp}` : '',
      error: this.#error,
    };
  }

  /** Drops every socket rather than draining them, as sharing does: Quit means quit. */
  async close() {
    const server = this.#server;
    const protocol = this.#protocol;
    this.#server = null;
    this.#protocol = null;
    this.#port = 0;
    if (!server) return;
    await protocol?.close().catch(() => {});
    await new Promise((fulfil) => {
      server.close(() => fulfil());
      server.closeIdleConnections();
      server.closeAllConnections();
    });
  }

  async #serve(request, response) {
    const refused = refusalOf(request);
    if (refused) {
      // Nothing reads the body of a refused request, and a body left unread
      // is a socket Node has to throw away rather than answer on.
      request.resume();
      return answer(
        response,
        refused.status,
        refused.message,
        refused.allow ? { allow: refused.allow } : {},
      );
    }
    try {
      await this.#protocol?.handle(request, response);
    } catch (error) {
      this.#log(`agent door: ${error?.stack ?? error}`);
      if (!response.headersSent) answer(response, 500, 'server error');
      else response.destroy();
    }
  }
}

/** Listens once, on exactly the port asked for: the door does not walk. */
function listen(server, port, host) {
  return new Promise((fulfil, reject) => {
    const failed = (error) => {
      server.removeListener('listening', listening);
      reject(error);
    };
    const listening = () => {
      server.removeListener('error', failed);
      fulfil();
    };
    server.once('error', failed);
    server.once('listening', listening);
    server.listen(port, host);
  });
}
