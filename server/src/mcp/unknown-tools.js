/**
 * What the door says to a call for a tool it does not have.
 *
 * The one way that happens is version skew. The Claude Desktop extension lists
 * the tools it was built with (`stdio-bridge.js` answers `tools/list` itself,
 * so that they are listed while Lamplit is closed), and an extension from a
 * newer Lamplit can offer a tool this copy has never heard of. The SDK's own
 * answer is a protocol error naming the tool, which tells the agent nothing it
 * can act on; this is a result with `isError`, like every other refusal the
 * door makes, saying what would fix it.
 *
 * Kept out of `protocol.js` because the bridge says the same thing to a client
 * that asks it for a tool it never listed, and the bridge must not load
 * anything that reads a document.
 */

/**
 * The sentence. The name is the caller's own string, so it is cut short rather
 * than repeated whole.
 *
 * @param {unknown} name
 * @returns {string}
 */
export function unknownToolSentence(name) {
  const said = String(name ?? '').slice(0, 80);
  return (
    `This copy of Lamplit has no tool called "${said}", so the Claude Desktop extension ` +
    'was made for another version of Lamplit: reinstall it from this copy (Preferences → ' +
    'Advanced → Install in Claude Desktop), then ask again.'
  );
}

/**
 * Puts the sentence in front of an `McpServer`'s own `tools/call` handler.
 * Called once the tools are registered, because registering the first one is
 * what installs that handler.
 *
 * `_getRequestHandler` is the SDK's protected accessor, there for exactly this
 * — a role that dispatches through the handler chain it already has — and the
 * only way to keep everything else the SDK does for a known tool (checking the
 * arguments against its schema, shaping the result for the protocol revision
 * in use) without copying it. The SDK is pinned to an exact version, and
 * `mcp-bridge.test.js` asks for an unknown tool on both servers, so a release
 * that moves this fails there rather than quietly.
 *
 * @param {import('@modelcontextprotocol/server').McpServer} server
 * @param {Iterable<string>} names  the tools registered on it
 */
export function answerUnknownTools(server, names) {
  const low = /** @type {any} */ (server.server);
  const known = low._getRequestHandler('tools/call');
  if (typeof known !== 'function') {
    throw new Error('the SDK has no tools/call handler to put the unknown-tool answer in front of');
  }
  const registered = new Set(names);
  low.setRequestHandler('tools/call', (request, ctx) => {
    const name = request?.params?.name;
    if (registered.has(name)) return known(request, ctx);
    return low.projectCallToolResult({
      content: [{ type: 'text', text: unknownToolSentence(name) }],
      isError: true,
    });
  });
}
