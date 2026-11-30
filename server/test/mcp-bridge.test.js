import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { DEFAULT_MCP_PORT } from '../../wire/contract.mjs';
import {
  FORWARD_TIMEOUT_MS,
  bridgeInstructions,
  forward,
  portFrom,
  sentences,
} from '../src/mcp/bridge.js';
import { createAgentDoor } from '../src/mcp/index.js';
import { INSTRUCTIONS, SERVER_NAME, TOOL_DEFINITIONS } from '../src/mcp/tool-definitions.js';
import { unknownToolSentence } from '../src/mcp/unknown-tools.js';
import { KEY, seeded } from './mcp-fixtures.js';
import { startBridge } from './stdio-rpc.js';

/**
 * The Claude Desktop extension: a stdio MCP server that answers the handshake
 * and the tool list itself and forwards each call to the agent door.
 *
 * Spawned as a child process and spoken to over its stdin and stdout, which is
 * the whole of how Claude Desktop meets it — so what is checked is what Claude
 * Desktop would see, line by line. The forward itself, and the sentences for
 * each way it can fail, are asked of `bridge.js` without a child.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const BRIDGE = join(HERE, '..', 'src', 'mcp', 'stdio-bridge.js');
const VERSION = JSON.parse(readFileSync(join(HERE, '..', '..', 'package.json'), 'utf8')).version;

/** A port nothing is listening on: taken from the system, then let go. */
async function closedPort() {
  const probe = createNetServer();
  await new Promise((fulfil) => probe.listen(0, '127.0.0.1', fulfil));
  const { port } = probe.address();
  await new Promise((fulfil) => probe.close(fulfil));
  return port;
}

/** One JSON-RPC request straight to the door, as a 2025 client sends it, and the raw message. */
async function toDoor(door, method, params = {}) {
  const response = await fetch(door.status().url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  assert.equal(response.status, 200);
  return response.json();
}

const bridges = [];
after(async () => {
  for (const bridge of bridges) await bridge.close();
});

function bridgeOn(port, env = {}) {
  const bridge = startBridge(BRIDGE, { LAMPLIT_MCP_PORT: String(port), ...env });
  bridges.push(bridge);
  return bridge;
}

describe('with Lamplit closed', () => {
  let port;
  let bridge;

  before(async () => {
    port = await closedPort();
    bridge = bridgeOn(port);
  });

  it('answers the handshake itself, as Lamplit, at this copy’s version', async () => {
    const { result } = await bridge.initialise();
    assert.equal(result.serverInfo.name, SERVER_NAME);
    assert.equal(result.serverInfo.version, VERSION);
    // The door's own instructions, then the bridge's paragraph about versions.
    assert.ok(result.instructions.startsWith(INSTRUCTIONS));
    assert.ok(result.instructions.endsWith(bridgeInstructions(VERSION)));
    // Claude Code cuts instructions at 4,096 characters; the bridge's addition
    // must not push the door's past that for any client that does the same.
    assert.ok(result.instructions.length <= 4096, `${result.instructions.length} characters`);
    assert.ok(result.capabilities.tools, 'it says it has tools');
  });

  it('lists every tool, though nothing is there to answer them', async () => {
    const { result } = await bridge.request('tools/list');
    assert.deepEqual(
      result.tools.map((tool) => tool.name),
      TOOL_DEFINITIONS.map((tool) => tool.name),
    );
  });

  it('answers a call at once with the sentence that says to start Lamplit', async () => {
    for (const [name, args] of [
      ['get_overview', {}],
      ['create_story', { title: 'Nowhere', opening: { scene: 'A closed door.' } }],
    ]) {
      const started = Date.now();
      const { result, error } = await bridge.request('tools/call', { name, arguments: args });
      assert.equal(error, undefined, `${name} answered with a protocol error`);
      assert.deepEqual(result, {
        content: [{ type: 'text', text: sentences(port).closed }],
        isError: true,
      });
      assert.match(result.content[0].text, /start Lamplit, then ask again/);
      assert.ok(Date.now() - started < 3000, `${name} took ${Date.now() - started} ms`);
    }
  });

  it('is still there after a failed call, and still answers', async () => {
    assert.equal(bridge.child.exitCode, null);
    const { result } = await bridge.request('tools/list');
    assert.equal(result.tools.length, TOOL_DEFINITIONS.length);
  });

  it('says its unknown-tool sentence for a tool it never listed', async () => {
    const { result } = await bridge.request('tools/call', { name: 'paint_the_sky', arguments: {} });
    assert.equal(result.isError, true);
    assert.equal(result.content[0].text, unknownToolSentence('paint_the_sky'));
  });

  it('has written nothing to stdout but protocol messages, and said it started on stderr', () => {
    assert.deepEqual(bridge.stray, []);
    assert.match(bridge.stderr(), /lamplit extension: started/);
  });

  it('leaves when Claude Desktop closes its stdin, and leaves cleanly', async () => {
    const one = startBridge(BRIDGE, { LAMPLIT_MCP_PORT: String(port) });
    await one.initialise();
    assert.deepEqual(await one.close(), { code: 0, signal: null });
  });
});

describe('logging', () => {
  it('keeps stdout to protocol messages even when it has something to say', async () => {
    // A port setting that is not a port is said out loud, on stderr. No call is
    // made here: the fallback is 4170, which may be a developer's own Lamplit.
    const bridge = bridgeOn('not-a-port');
    const { result } = await bridge.initialise();
    assert.equal(result.serverInfo.name, SERVER_NAME);
    await bridge.request('tools/list');
    assert.match(bridge.stderr(), /LAMPLIT_MCP_PORT is "not-a-port", which is not a port/);
    assert.deepEqual(bridge.stray, []);
  });

  it('reads the port the way Claude Desktop hands it over, and falls back to the door’s', () => {
    const said = [];
    assert.equal(portFrom({ LAMPLIT_MCP_PORT: '4171' }), 4171);
    assert.equal(portFrom({}), DEFAULT_MCP_PORT);
    assert.equal(portFrom({ LAMPLIT_MCP_PORT: '' }), DEFAULT_MCP_PORT);
    // What an unsubstituted manifest variable would look like.
    assert.equal(
      portFrom({ LAMPLIT_MCP_PORT: '${user_config.port}' }, (l) => said.push(l)),
      4170,
    );
    assert.equal(
      portFrom({ LAMPLIT_MCP_PORT: '70000' }, (l) => said.push(l)),
      4170,
    );
    assert.equal(
      portFrom({ LAMPLIT_MCP_PORT: '0' }, (l) => said.push(l)),
      4170,
    );
    assert.equal(said.length, 3);
  });
});

describe('with a door to forward to', () => {
  let door;
  let root;
  let store;
  let bridge;
  const clients = [];

  before(async () => {
    ({ root, store } = await seeded('lamplit-mcp-bridge-'));
    // A version other than this checkout's, which is what an extension from
    // another copy of Lamplit meets.
    door = createAgentDoor({ store, version: '9.9.9', port: 0, log: () => {} });
    await door.init();
    bridge = bridgeOn(door.status().port);
    await bridge.initialise();
  });

  after(async () => {
    for (const client of clients) await client.close().catch(() => {});
    await door.close();
    await rm(root, { recursive: true, force: true });
  });

  /** A client straight to the door, of either era. */
  async function direct(era = 'legacy') {
    const client = new Client(
      { name: 'lamplit-test', version: '1.0.0' },
      era === 'modern' ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {},
    );
    await client.connect(new StreamableHTTPClientTransport(new URL(door.status().url)));
    clients.push(client);
    return client;
  }

  it('lists exactly what the door lists', async () => {
    const theirs = await toDoor(door, 'tools/list');
    const ours = await bridge.request('tools/list');
    assert.deepEqual(ours.result.tools, theirs.result.tools);
  });

  it('forwards a read and hands back the door’s answer as it came', async () => {
    const theirs = await toDoor(door, 'tools/call', {
      name: 'get_story',
      arguments: { story_id: 'story-a' },
    });
    const ours = await bridge.request('tools/call', {
      name: 'get_story',
      arguments: { story_id: 'story-a' },
    });
    assert.deepEqual(ours.result, theirs.result);
    assert.equal(JSON.parse(ours.result.content[0].text).title, 'The Stair');
  });

  it('forwards a write, which lands in the store', async () => {
    const { result } = await bridge.request('tools/call', {
      name: 'create_story',
      arguments: {
        title: 'The Ferry',
        opening: { scene: 'A night ferry; the engines have stopped.' },
        make_active: false,
      },
    });
    assert.equal(result.isError, undefined, result.content[0].text);
    const made = JSON.parse(result.content[0].text);
    const story = await store.read('stories', made.story_id);
    assert.equal(story.title, 'The Ferry');
  });

  it('passes the door’s own refusals through unchanged', async () => {
    const args = { name: 'get_story', arguments: { story_id: 'no-such-story' } };
    const theirs = await toDoor(door, 'tools/call', args);
    const ours = await bridge.request('tools/call', args);
    assert.equal(ours.result.isError, true);
    assert.deepEqual(ours.result, theirs.result);
  });

  it('passes the door’s redaction of the key through unchanged', async () => {
    const story = await store.read('stories', 'story-a');
    await store.write('stories', 'story-a', {
      ...story,
      persona: { name: 'Ash', description: `Keeps a note that says ${KEY}.` },
    });
    const { result } = await bridge.request('tools/call', {
      name: 'get_story',
      arguments: { story_id: 'story-a' },
    });
    assert.doesNotMatch(result.content[0].text, new RegExp(KEY));
    assert.match(result.content[0].text, /\[the API key\]/);
  });

  it('says on stderr when the Lamplit it reached is another version', async () => {
    const { result } = await bridge.request('tools/call', { name: 'get_overview', arguments: {} });
    assert.equal(JSON.parse(result.content[0].text).app.version, '9.9.9');
    assert.match(
      bridge.stderr(),
      new RegExp(
        `Lamplit 9\\.9\\.9 answered, and this extension is ${VERSION.replaceAll('.', '\\.')}`,
      ),
    );
    assert.deepEqual(bridge.stray, []);
  });

  it('tells an extension from another version to be reinstalled, in both eras', async () => {
    // The version-skew call: a tool the bridge lists and this door does not.
    const forwarded = await forward({
      port: door.status().port,
      name: 'tool_from_a_newer_lamplit',
      args: {},
    });
    assert.deepEqual(forwarded, {
      content: [{ type: 'text', text: unknownToolSentence('tool_from_a_newer_lamplit') }],
      isError: true,
    });
    assert.match(forwarded.content[0].text, /reinstall it from this copy/);

    for (const era of ['legacy', 'modern']) {
      const answer = await (await direct(era)).callTool({ name: 'nothing_here', arguments: {} });
      assert.equal(answer.isError, true, era);
      assert.equal(answer.content[0].text, unknownToolSentence('nothing_here'), era);
    }
    // And a tool it does have still goes through the SDK's own checking.
    const checked = await (await direct()).callTool({ name: 'get_story', arguments: {} });
    assert.equal(checked.isError, true);
    assert.match(checked.content[0].text, /story_id/);
  });
});

describe('the forward, when what answers is not the door', () => {
  const servers = [];
  after(async () => {
    for (const server of servers) {
      server.closeAllConnections();
      await new Promise((fulfil) => server.close(fulfil));
    }
  });

  async function serving(handler) {
    const server = createServer(handler);
    servers.push(server);
    await new Promise((fulfil) => server.listen(0, '127.0.0.1', fulfil));
    return server.address().port;
  }

  it('gives up after its bound, and says a change may or may not have landed', async () => {
    const port = await serving(() => {}); // takes the request and never answers
    const started = Date.now();
    const result = await forward({ port, name: 'get_overview', args: {}, timeoutMs: 300 });
    assert.ok(Date.now() - started < 2000);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /did not answer within/);
    assert.ok(FORWARD_TIMEOUT_MS >= 10_000, 'the real bound leaves a slow disk time');
  });

  it('says so when something else entirely has the port', async () => {
    const port = await serving((request, response) => {
      response.writeHead(404, { 'content-type': 'text/html' });
      response.end('<h1>Not here</h1>');
    });
    const result = await forward({ port, name: 'get_overview', args: {} });
    assert.equal(result.content[0].text, sentences(port).notTheDoor('HTTP 404'));
  });

  it('reads a result sent as an event stream, should the door ever stream one', async () => {
    const sent = { content: [{ type: 'text', text: '{"ok":true}' }] };
    const port = await serving((request, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(
        `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: sent })}\n\n`,
      );
    });
    assert.deepEqual(await forward({ port, name: 'get_overview', args: {} }), sent);
  });

  it('stops waiting when the client cancels the call', async () => {
    const port = await serving(() => {});
    const cancelling = new AbortController();
    const pending = forward({ port, name: 'get_overview', args: {}, signal: cancelling.signal });
    cancelling.abort();
    const result = await pending;
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /cancelled/);
  });
});
