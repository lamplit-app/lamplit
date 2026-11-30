import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Lamplit's Claude Desktop extension: a stdio MCP server that is a bridge to
 * the agent door on this computer's loopback.
 *
 *   Claude Desktop ──stdio──▶ this ──POST /mcp──▶ 127.0.0.1:4170 (the door)
 *
 * Claude Desktop's chat cannot be given an address like the door's (it wants
 * a public HTTPS one), but it runs local MCP servers as processes it talks to
 * over stdin and stdout, on a Node it ships itself. Packaged as `lamplit.mcpb`
 * by `tools/mcpb.mjs`, and runnable with anyone's own `node` as well, which is
 * the route for a machine whose organisation blocks extensions.
 *
 * **It answers `initialize` and `tools/list` itself, and forwards only
 * `tools/call`.** Claude Desktop starts its extensions when it starts, which
 * is usually before Lamplit is open. A blind pipe to the door would fail that
 * first handshake, and the tools would then be missing until Claude Desktop
 * was restarted. Answered from `tool-definitions.js` — the tool list with no
 * handlers and nothing that reads a document — the tools are always listed,
 * and a call made while Lamplit is closed comes back as one sentence: start
 * Lamplit, then ask again. How a call is forwarded, and why that way, is in
 * `bridge.js`.
 *
 * The list is the one this was built with. An extension from another version
 * of Lamplit can list a tool the running door does not have; the door answers
 * that call by saying to reinstall the extension from the copy that is running
 * (`unknown-tools.js`), and the instructions below tell the agent to compare
 * the two versions.
 *
 * **Stdout carries protocol messages and nothing else**: a stray line there is
 * a message Claude Desktop cannot parse. Everything this says goes to stderr,
 * which Claude Desktop keeps in its log for the extension — and `console.log`
 * is sent there too before anything that might call it is loaded.
 */

/** @param {string} line */
const say = (line) => process.stderr.write(`lamplit extension: ${line}\n`);

for (const method of /** @type {const} */ (['log', 'info', 'debug'])) {
  console[method] = (...parts) => console.error(...parts);
}

// A failure inside one call is that call's result (see bridge.js); anything
// that still escapes is said and survived, because Claude Desktop does not
// start an extension again until it is itself restarted.
process.on('unhandledRejection', (error) => say(`unexpected: ${error?.stack ?? error}`));
process.on('uncaughtException', (error) => say(`unexpected: ${error?.stack ?? error}`));

const version = ownVersion();

// Loaded after the console is pointed at stderr, so nothing they do while
// loading can write to stdout.
const [
  { McpServer },
  { serveStdio },
  { INSTRUCTIONS, SERVER_NAME, TOOL_DEFINITIONS },
  { answerUnknownTools },
  { bridgeInstructions, forward, portFrom },
] = await Promise.all([
  import('@modelcontextprotocol/server'),
  import('@modelcontextprotocol/server/stdio'),
  import('./tool-definitions.js'),
  import('./unknown-tools.js'),
  import('./bridge.js'),
]);

const port = portFrom(process.env, say);
let mismatchSaid = false;

serveStdio(
  () => {
    const server = new McpServer(
      { name: SERVER_NAME, version },
      { instructions: `${INSTRUCTIONS}\n\n${bridgeInstructions(version)}` },
    );
    for (const { name, ...config } of TOOL_DEFINITIONS) {
      server.registerTool(name, config, async (args, ctx) => {
        const result = await forward({
          port,
          name,
          args,
          signal: /** @type {any} */ (ctx)?.mcpReq?.signal,
        });
        if (name === 'get_overview') noticeVersion(result);
        return /** @type {any} */ (result);
      });
    }
    answerUnknownTools(
      server,
      TOOL_DEFINITIONS.map((tool) => tool.name),
    );
    return server;
  },
  { onerror: (error) => say(error.message) },
);

say(`started, version ${version}, forwarding to http://127.0.0.1:${port}/mcp`);

/**
 * This extension's version: the package.json at the top of whatever this
 * file sits in — the `.mcpb`, an unzipped Lamplit, the desktop app's
 * resources, or the repository — which is three folders up in every one of
 * them. Nothing to install should fail over a number, so a missing file is
 * said and survived.
 */
function ownVersion() {
  try {
    const manifest = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../../package.json', import.meta.url)), 'utf8'),
    );
    return String(manifest.version ?? '0.0.0');
  } catch (error) {
    say(`could not read its own version: ${error.message}`);
    return '0.0.0';
  }
}

/**
 * Read, never changed: the door's overview says which Lamplit answered, and a
 * different version from this one is worth a line in Claude Desktop's log for
 * whoever is reading it after something did not work.
 */
function noticeVersion(result) {
  if (mismatchSaid || result?.isError) return;
  try {
    const app = JSON.parse(result.content[0].text).app;
    if (app?.version && app.version !== version) {
      mismatchSaid = true;
      say(
        `Lamplit ${app.version} answered, and this extension is ${version}: ` +
          'reinstall the extension from that Lamplit (Preferences → Advanced).',
      );
    }
  } catch {
    // Not the overview's shape: nothing to compare.
  }
}
