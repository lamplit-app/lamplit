import { ROUTES } from '../../../wire/contract.mjs';

/**
 * Who may come through the agent door: something on this machine, speaking
 * MCP, and nothing a web page could have sent.
 *
 * The door has no key. The pairing cookie that locks the shared listener is a
 * thing a browser is handed by a redirect, and an MCP client sends headers,
 * not cookies; the app's own loopback listener has no lock either. So the
 * rule here is the one that listener lives by, made stricter: this machine
 * only, and only in a shape a browser tab cannot produce. Each rule is its own
 * function over a plain request — method, url, headers, socket — so every one
 * of them is a test without a socket, and `refusalOf` runs them in order.
 *
 * What a web page *could* do, and what each rule stops:
 *
 * - DNS rebinding — a page on `evil.example` whose name now resolves to
 *   127.0.0.1 — still names `evil.example` in `Host`. Only the three loopback
 *   names pass, which is narrower than `sameMachineOnly` in security.js: that
 *   one admits any IP literal because a phone types one, and no phone comes
 *   here.
 * - A page on any origin can POST at 127.0.0.1 without asking, as long as the
 *   request is "simple" — a form, or `fetch` with a text body. Its `Origin`
 *   gives it away (the MCP specification requires it be checked), and a
 *   simple request cannot carry `Content-Type: application/json`, so even a
 *   page whose `Origin` were somehow loopback would be stopped there. And no
 *   CORS header is ever sent from here, so the preflight a JSON body needs is
 *   always refused.
 * - The socket's own address, last: the listener is bound to 127.0.0.1 and
 *   nothing else can reach it, so this one only matters if that ever changes.
 *   Belt and braces, which is the point of braces.
 */

/**
 * A refusal: the status to answer with and a sentence saying what would have
 * been let in. `allow` is set for a 405, which must say what is allowed.
 *
 * @typedef {object} Refusal
 * @property {number} status
 * @property {string} message
 * @property {string} [allow]
 */

/**
 * The parts of a request these rules read, so a test can hand in an object.
 *
 * @typedef {object} RequestLike
 * @property {string} [method]
 * @property {string} [url]
 * @property {Record<string, string | string[] | undefined>} headers
 * @property {{ remoteAddress?: string }} [socket]
 */

/** The names a request from this machine calls it by. */
const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/** @param {RequestLike} request @returns {Refusal | null} */
export function fromThisMachine(request) {
  const address = request.socket?.remoteAddress ?? '';
  if (isLoopbackAddress(address)) return null;
  return { status: 403, message: 'The agent door answers this computer only.' };
}

/** @param {RequestLike} request @returns {Refusal | null} */
export function namesThisMachine(request) {
  const host = header(request, 'host');
  if (host && LOOPBACK_NAMES.has(hostnameOf(host))) return null;
  return {
    status: 421,
    message: 'Ask for this computer by name: http://127.0.0.1 or http://localhost.',
  };
}

/** @param {RequestLike} request @returns {Refusal | null} */
export function notFromAPage(request) {
  const origin = header(request, 'origin');
  // Absent is every MCP client; a browser always sends one cross-origin.
  if (origin === undefined) return null;
  if (isLoopbackOrigin(origin)) return null;
  return {
    status: 403,
    message: 'Web pages may not use the agent door; an MCP client sends no Origin.',
  };
}

/** @param {RequestLike} request @returns {Refusal | null} */
export function atTheDoor(request) {
  const path = (request.url ?? '/').split('?')[0];
  if (path === ROUTES.mcp) return null;
  return { status: 404, message: `The agent door is ${ROUTES.mcp}; there is nothing else here.` };
}

/**
 * POST only. A stateless server has no stream for a GET to open and no
 * session for a DELETE to end, and the specification answers both with 405.
 * OPTIONS is refused the same way, which is what keeps every preflight — and
 * so every cross-origin JSON request — from ever being allowed.
 *
 * @param {RequestLike} request
 * @returns {Refusal | null}
 */
export function posted(request) {
  if ((request.method ?? '').toUpperCase() === 'POST') return null;
  return {
    status: 405,
    message: 'The agent door takes POST only: there are no sessions and no streams.',
    allow: 'POST',
  };
}

/** @param {RequestLike} request @returns {Refusal | null} */
export function saysJson(request) {
  const type = header(request, 'content-type') ?? '';
  if (type.split(';')[0].trim().toLowerCase() === 'application/json') return null;
  return { status: 415, message: 'Send the request as Content-Type: application/json.' };
}

/**
 * The first rule the request breaks, or null to let it through. The order is
 * cheapest-and-most-telling first: who is asking, then what they asked for.
 *
 * @param {RequestLike} request
 * @returns {Refusal | null}
 */
export function refusalOf(request) {
  for (const rule of [
    fromThisMachine,
    namesThisMachine,
    notFromAPage,
    atTheDoor,
    posted,
    saysJson,
  ]) {
    const refused = rule(request);
    if (refused) return refused;
  }
  return null;
}

/**
 * A refusal as the body an MCP client can read: a JSON-RPC error with no id,
 * which is what the SDK's own transports answer a rejected request with.
 *
 * @param {Refusal} refusal
 */
export function refusalBody(refusal) {
  return { jsonrpc: '2.0', error: { code: -32000, message: refusal.message }, id: null };
}

/**
 * A JSON-RPC error with no id, written to the response: for a request the
 * guards turned away, and for one that never reached the SDK. Here rather than
 * beside the SDK, so that refusing a request needs nothing the SDK brings.
 */
export function answer(outgoing, status, message, extra = {}) {
  outgoing.writeHead(status, { 'content-type': 'application/json', ...extra });
  outgoing.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
}

/** 127.0.0.0/8, ::1, and the v4-mapped spelling of the first that Node reports. */
export function isLoopbackAddress(address) {
  const v4 = address.startsWith('::ffff:') ? address.slice('::ffff:'.length) : address;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4) || address === '::1';
}

/** `http(s)://` and one of the loopback names, with a port or without. */
function isLoopbackOrigin(origin) {
  let url;
  try {
    url = new URL(origin);
  } catch {
    // `null` — a sandboxed frame, a file — and anything else that is not a URL.
    return false;
  }
  return (
    (url.protocol === 'http:' || url.protocol === 'https:') && LOOPBACK_NAMES.has(url.hostname)
  );
}

/** The name in a Host header, lower-cased, brackets kept on a v6 literal. */
function hostnameOf(host) {
  const trimmed = host.trim().toLowerCase();
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    return end < 0 ? trimmed : trimmed.slice(0, end + 1);
  }
  return trimmed.replace(/:\d*$/, '');
}

/** One header, as a string; Node joins most repeats, and the rest are refused. */
function header(request, name) {
  const value = request.headers[name];
  if (Array.isArray(value)) return value.length === 1 ? value[0] : '';
  return value;
}
