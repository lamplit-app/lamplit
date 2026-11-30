import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  McpServer,
  WebStandardStreamableHTTPServerTransport,
  createMcpHandler,
  isLegacyRequest,
} from '@modelcontextprotocol/server';
import { defaultLog } from '../log.js';
import { answer } from './guards.js';
import { INSTRUCTIONS, SERVER_NAME } from './tool-definitions.js';
import { answerUnknownTools } from './unknown-tools.js';

/**
 * The MCP server itself, on the official TypeScript SDK (v2), stateless.
 *
 * Nothing about the protocol is written here: which revision a client speaks,
 * the handshake, the headers each revision requires, the JSON-RPC framing and
 * the checking of a call's arguments against a tool's schema are all the SDK's.
 * The specification moved to a stateless model in revision 2026-07-28 while
 * every client in use today still opens with the 2025 `initialize` handshake,
 * and keeping up with that is exactly what a hand-rolled server would get
 * wrong first.
 *
 * Two legs, because there are two eras, and both are per-request:
 *
 * - **2026-07-28**, which carries its revision on every request, goes to the
 *   SDK's `createMcpHandler` with JSON responses — a fresh `McpServer` for each
 *   request, and no streams.
 * - **2025**, recognised by the SDK's own `isLegacyRequest`, goes to a fresh
 *   `McpServer` on a fresh transport with no session id and JSON responses: the
 *   established stateless idiom. The SDK's built-in fallback for this leg
 *   answers with an event stream rather than JSON; this is the same leg with
 *   `enableJsonResponse` on, which is the one difference and the only reason it
 *   is spelt out here.
 *
 * No sessions means nothing to hold between requests, nothing to expire, and
 * nothing for the GET stream or the DELETE that ends a session to address —
 * which is why `guards.js` refuses both before anything here runs.
 *
 * What is here is the seam between Node's `http` and the SDK's web-standard
 * `Request` and `Response`: a dozen lines each way.
 */

/** What a request body may be, which is the SDK's own default bound. */
export const BODY_LIMIT = 4 * 1024 * 1024;

/**
 * @param {object} options
 * @param {Array<{ name: string, title: string, description: string, inputSchema: any,
 *   annotations: object, handler: (args: any) => Promise<any> }>} options.tools
 * @param {string} options.version                  said in `initialize`
 * @param {import('../log.js').Log} [options.log]
 */
export function createProtocol({ tools, version, log = defaultLog }) {
  /** One server, made fresh for every request of either era. */
  const factory = () => {
    const server = new McpServer({ name: SERVER_NAME, version }, { instructions: INSTRUCTIONS });
    for (const { name, handler, ...config } of tools) {
      server.registerTool(name, config, (args) => handler(args));
    }
    // A call for a tool this copy does not have comes from an extension built
    // with another version's list; say how to fix that rather than "not found".
    answerUnknownTools(
      server,
      tools.map((tool) => tool.name),
    );
    return server;
  };

  const onerror = (error) => log(`agent door: ${error.message}`);
  // `auto` rather than `json`, though what comes back is JSON either way: the
  // two differ only when a handler sends something before its result, which
  // no tool here does, and `json` says so on the console at every start.
  const modern = createMcpHandler(factory, { legacy: 'reject', responseMode: 'auto', onerror });

  async function legacy(request) {
    const server = factory();
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    try {
      return await transport.handleRequest(request);
    } finally {
      // JSON responses are whole by the time they are handed back, so there
      // is nothing left in flight to wait for.
      await transport.close().catch(() => {});
      await server.close().catch(() => {});
    }
  }

  return {
    /**
     * Answers one request that has already passed the guards.
     *
     * @param {import('node:http').IncomingMessage} incoming
     * @param {import('node:http').ServerResponse} outgoing
     */
    async handle(incoming, outgoing) {
      const body = await readBody(incoming);
      if (body === null) {
        return answer(outgoing, 413, 'The request is larger than the agent door reads.');
      }
      // A client that hangs up mid-request takes its exchange with it.
      const hangUp = new AbortController();
      outgoing.on('close', () => hangUp.abort());
      const request = new Request(`http://${incoming.headers.host}${incoming.url}`, {
        method: incoming.method,
        headers: headersOf(incoming),
        body,
        signal: hangUp.signal,
      });
      const response = (await isLegacyRequest(request))
        ? await legacy(request)
        : await modern.fetch(request);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      if (!response.body) return void outgoing.end();
      await pipeline(Readable.fromWeb(response.body), outgoing);
    },

    /** Ends anything the modern leg still has in flight. */
    async close() {
      await modern.close();
    },
  };
}

/**
 * The body, whole, or null past the limit. Read rather than streamed because
 * the SDK reads it whole too, and a bound checked here is a bound that holds
 * before anything is parsed.
 */
async function readBody(incoming) {
  const chunks = [];
  let length = 0;
  for await (const chunk of incoming) {
    length += chunk.length;
    if (length > BODY_LIMIT) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function headersOf(incoming) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (value === undefined) continue;
    for (const one of Array.isArray(value) ? value : [value]) headers.append(name, one);
  }
  return headers;
}
