import { request as httpRequest } from 'node:http';
import { DEFAULT_MCP_PORT, ROUTES } from '../../../wire/contract.mjs';

/**
 * What the Claude Desktop extension does, as functions a test can call.
 * `stdio-bridge.js` is the process; this is everything in it that is not
 * starting one.
 *
 * The extension is a stdio MCP server that answers `initialize` and
 * `tools/list` itself and forwards only `tools/call` to the agent door. The
 * forward is one JSON-RPC POST over `node:http`, not the SDK's HTTP client:
 *
 * - The door is stateless (`protocol.js`): a bare `tools/call`, with no
 *   `initialize` before it, is a whole exchange on its 2025 leg, and the
 *   answer is one JSON body. The SDK's client would open every call with a
 *   handshake the door forgets at once, and would check the door's result
 *   against its own schema before handing it on — a second reading of an
 *   answer whose whole point here is to arrive unchanged.
 * - The client package brings `cross-spawn`, `eventsource`, `jose` and
 *   `pkce-challenge` with it, for transports and sign-in this bridge has no
 *   use for; every one of them would travel in the `.mcpb`.
 * - `node:http` rather than `fetch` because nothing on the loopback should go
 *   through a proxy, and `fetch` takes one from the environment on newer
 *   Nodes when asked to; `node:http` never does, on any Node there is.
 *
 * Every way a call can fail ends in a result with `isError` and one sentence
 * for whoever is reading — the agent, and through it the writer. None of them
 * throws, and none of them ends the process: Claude Desktop starts this once
 * and keeps it, so a bridge that exited on a closed Lamplit would be a bridge
 * that stayed gone until Claude Desktop was restarted.
 */

/** Long enough for the slowest tool, `close_chapter`, on a slow disk; short enough to be a bound. */
export const FORWARD_TIMEOUT_MS = 30_000;

/** Far past anything a tool answers (each page is held under ~30,000 characters). */
const ANSWER_LIMIT = 8 * 1024 * 1024;

/**
 * The port to forward to: `LAMPLIT_MCP_PORT` when it is one — Claude Desktop
 * sets it from the extension's one setting — and the door's own default
 * otherwise, with a line on stderr saying the setting was not usable.
 *
 * @param {Record<string, string | undefined>} env
 * @param {(line: string) => void} [log]
 * @returns {number}
 */
export function portFrom(env, log = () => {}) {
  const given = env['LAMPLIT_MCP_PORT'];
  if (given === undefined || given.trim() === '') return DEFAULT_MCP_PORT;
  const port = Number(given);
  if (Number.isInteger(port) && port >= 1 && port <= 65535) return port;
  log(
    `LAMPLIT_MCP_PORT is ${JSON.stringify(given)}, which is not a port; using ${DEFAULT_MCP_PORT}`,
  );
  return DEFAULT_MCP_PORT;
}

/**
 * The sentences, in one place, so a test can hold each failure to its words.
 *
 * @param {number} port
 */
export function sentences(port) {
  return {
    closed:
      'Lamplit is not running on this computer, so nothing was read or changed: ' +
      'start Lamplit, then ask again.',
    timedOut:
      `Lamplit did not answer within ${FORWARD_TIMEOUT_MS / 1000} seconds, so a change may or ` +
      'may not have been saved: make sure Lamplit is running, read the story again, then ask again.',
    cutOff:
      'Lamplit stopped answering partway through, so a change may or may not have been saved: ' +
      'make sure Lamplit is running, read the story again, then ask again.',
    notTheDoor: (/** @type {string} */ what) =>
      `Something on port ${port} answered (${what}), but not as Lamplit's agent door: make sure ` +
      'Lamplit is running and that the port in this extension’s settings is the one Lamplit ' +
      'shows in Preferences → Advanced, then ask again.',
  };
}

/** A result that says something went wrong, the way every refusal in Lamplit is said. */
export function failure(text) {
  return { content: [{ type: 'text', text }], isError: true };
}

/**
 * The extra paragraph the bridge adds to the door's `instructions`: which
 * version of the extension this is, and what to do when the Lamplit it
 * reaches is another one. The door's own `get_overview` says the app's
 * version, so the agent has both numbers in front of it.
 *
 * @param {string} version
 */
export function bridgeInstructions(version) {
  return [
    `This connection is Lamplit’s Claude Desktop extension, version ${version}. Its tools are`,
    'listed even while Lamplit is closed, and a call made then says to start Lamplit.',
    'get_overview reports the version of the Lamplit it reached as app.version; if that is',
    `not ${version}, tell the writer to reinstall the extension from Lamplit (Preferences →`,
    'Advanced → Install in Claude Desktop), since a tool may be missing or behave differently.',
  ].join(' ');
}

/**
 * One `tools/call`, forwarded to the door, and the door's result exactly as
 * it came back — its `isError` refusals and its redaction of the API key
 * included. Never rejects.
 *
 * @param {object} call
 * @param {number} call.port
 * @param {string} call.name
 * @param {unknown} call.args
 * @param {AbortSignal} [call.signal]   the client cancelling the call
 * @param {number} [call.timeoutMs]
 * @returns {Promise<Record<string, unknown>>}
 */
export function forward({ port, name, args, signal, timeoutMs = FORWARD_TIMEOUT_MS }) {
  const said = sentences(port);
  const body = Buffer.from(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args ?? {} },
    }),
  );

  return new Promise((fulfil) => {
    let settled = false;
    let sent = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      fulfil(result);
    };

    const outgoing = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: ROUTES.mcp,
        method: 'POST',
        // A connection of its own for each call, closed after it: calls are a
        // few a minute at most, and an idle pooled socket is one more thing
        // that could keep this process alive after Claude Desktop has gone.
        agent: false,
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'content-length': body.length,
        },
      },
      (incoming) => {
        const chunks = [];
        let length = 0;
        incoming.on('data', (chunk) => {
          length += chunk.length;
          if (length > ANSWER_LIMIT) {
            incoming.destroy();
            done(failure(said.notTheDoor('an answer far too long to be one')));
            return;
          }
          chunks.push(chunk);
        });
        incoming.on('error', () => done(failure(said.cutOff)));
        incoming.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          done(readAnswer(incoming, text, said));
        });
      },
    );

    const timer = setTimeout(() => {
      outgoing.destroy();
      done(failure(said.timedOut));
    }, timeoutMs);
    const cancel = () => {
      outgoing.destroy();
      done(failure('The call was cancelled before Lamplit answered.'));
    };
    if (signal?.aborted) return cancel();
    signal?.addEventListener('abort', cancel, { once: true });

    outgoing.on('error', (error) => {
      // Refused, or no route to it at all, before a byte was sent: nothing
      // there is listening, which on the loopback means Lamplit is closed (or
      // was started with its door shut). Anything after the request went out
      // may have been half done, and is said differently.
      const nobody = ['ECONNREFUSED', 'EADDRNOTAVAIL', 'ENOTFOUND'].includes(
        /** @type {any} */ (error).code,
      );
      done(failure(nobody && !sent ? said.closed : said.cutOff));
    });
    outgoing.end(body, () => (sent = true));
  });
}

/**
 * The door's answer to one POST: its JSON-RPC result, untouched, or a
 * sentence when what answered was not the door. An event stream is read as
 * well as JSON, because a door that ever streams a result should not turn
 * into "not the door" for it.
 */
function readAnswer(incoming, text, said) {
  if (incoming.statusCode !== 200) {
    return failure(said.notTheDoor(`HTTP ${incoming.statusCode}`));
  }
  const type = String(incoming.headers['content-type'] ?? '');
  const message = type.includes('text/event-stream') ? lastEvent(text) : parse(text);
  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') {
    return failure(said.notTheDoor('not with JSON-RPC'));
  }
  if (message.result && typeof message.result === 'object') return message.result;
  if (message.error) {
    return failure(String(message.error.message ?? 'Lamplit refused the call.'));
  }
  return failure(said.notTheDoor('with neither a result nor an error'));
}

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** The last `data:` event carrying a response, from a `text/event-stream` body. */
function lastEvent(text) {
  let found = null;
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n');
    const message = data ? parse(data) : null;
    if (message && ('result' in message || 'error' in message)) found = message;
  }
  return found;
}
