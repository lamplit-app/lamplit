import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { ROUTES } from '../../wire/contract.mjs';
import { createApp } from '../src/app.js';
import { SHARE_FILE, createSharing, newToken } from '../src/share.js';
import { DocumentStore } from '../src/store.js';

/**
 * `GET /api/server/agent`: where the agent door is, for Preferences to say.
 *
 * The door here is a double whose state the test moves, because the thing
 * worth checking is that the route asks it at request time — `bootstrap`
 * hands the door to the app before opening it — and that the shared listener
 * never gets an answer. The door itself is `mcp-guards.test.js`'s business.
 */

const closing = [];
after(async () => {
  for (const close of closing.reverse()) await close();
});

/** A door that says whatever the test last told it to. */
function doorSaying(state) {
  const door = { state, status: () => door.state };
  return door;
}

const OPEN = { on: true, port: 4170, url: 'http://127.0.0.1:4170/mcp', error: '' };
const BUSY = {
  on: false,
  port: 0,
  url: '',
  error: 'port 4170 is in use — another copy of Lamplit may be running.',
};
const OFF = { on: false, port: 0, url: '', error: '' };

/** The app on the loopback, with sharing on and a phone already paired to it. */
async function serve({ agent, extension }) {
  const dataDir = await mkdtemp(join(tmpdir(), 'lamplit-agent-route-'));
  const token = newToken();
  await writeFile(join(dataDir, SHARE_FILE), JSON.stringify({ share: true, token }), 'utf8');
  const sharing = createSharing({ dataDir, port: 0, host: '127.0.0.1', log: () => {} });
  const store = new DocumentStore(dataDir, { log: () => {} });
  const app = createApp({
    dataDir,
    sharing,
    store,
    log: () => {},
    ...(agent ? { agent } : {}),
    ...(extension ? { extension } : {}),
  });
  sharing.serve(app);
  await store.init();
  await sharing.init();
  const own = await new Promise((fulfil) => {
    const instance = app.listen(0, '127.0.0.1', () => fulfil(instance));
  });
  closing.push(async () => {
    await sharing.close();
    await new Promise((fulfil) => {
      own.close(fulfil);
      own.closeAllConnections();
    });
  });
  const shared = (path, init) => fetch(`http://127.0.0.1:${sharing.port}${path}`, init);
  const paired = await shared(`/pair/${token}`, { redirect: 'manual' });
  const cookie = (paired.headers.get('set-cookie') ?? '').split(';')[0];
  return {
    call: (path, init) => fetch(`http://127.0.0.1:${own.address().port}${path}`, init),
    shared,
    cookie,
  };
}

describe('where the agent door is', () => {
  it('answers what the door says now, not what it said when the app was made', async () => {
    const agent = doorSaying(OFF);
    const api = await serve({ agent });

    agent.state = OPEN;
    assert.deepEqual(await (await api.call(ROUTES.agent)).json(), { ...OPEN, extension: false });

    agent.state = BUSY;
    assert.deepEqual(await (await api.call(ROUTES.agent)).json(), { ...BUSY, extension: false });

    agent.state = OFF;
    assert.deepEqual(await (await api.call(ROUTES.agent)).json(), { ...OFF, extension: false });
  });

  it('is the computer’s own: refused on the shared listener, paired or not', async () => {
    const api = await serve({ agent: doorSaying(OPEN) });
    assert.ok(api.cookie, 'the phone was paired');

    const paired = await api.shared(ROUTES.agent, { headers: { cookie: api.cookie } });
    assert.equal(paired.status, 403);
    // Nothing about the door in the refusal: not its port, not its address.
    assert.doesNotMatch(await paired.text(), /4170|mcp/);

    assert.equal((await api.shared(ROUTES.agent)).status, 401);
  });

  it('only reads: there is nothing to change and nothing written down', async () => {
    const api = await serve({ agent: doorSaying(OPEN) });
    const put = await api.call(ROUTES.agent, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ on: false }),
    });
    assert.equal(put.status, 404);
  });

  it('is not there at all when no door was handed in', async () => {
    const api = await serve({ agent: null });
    assert.equal((await api.call(ROUTES.agent)).status, 404);
    assert.equal((await api.call(ROUTES.agentExtension)).status, 404);
  });
});

/**
 * `GET /api/server/agent/extension`: the Claude Desktop extension, handed over
 * as a download. Where the file is, is `findExtension`'s business (and
 * `staged-tree.test.mjs`'s); here it is a function the test points somewhere,
 * asked at request time like the door.
 */
describe('the Claude Desktop extension', () => {
  /** A file that stands in for the `.mcpb`, and a function that says where it is, or not. */
  async function aBundle() {
    const folder = await mkdtemp(join(tmpdir(), 'lamplit-extension-route-'));
    const file = join(folder, 'lamplit.mcpb');
    // The zip signature, so the bytes are recognisably what they claim to be.
    const bytes = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(60, 7)]);
    await writeFile(file, bytes);
    const where = { file };
    return { bytes, where, extension: () => where.file };
  }

  it('is offered, and downloads under its one name, when this copy has one', async () => {
    const { bytes, extension } = await aBundle();
    const api = await serve({ agent: doorSaying(OPEN), extension });

    assert.equal((await (await api.call(ROUTES.agent)).json()).extension, true);

    const response = await api.call(ROUTES.agentExtension);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/zip');
    // Saved, not shown — by a browser tab and by the Electron window alike —
    // and saved as the name Claude Desktop opens.
    assert.match(
      response.headers.get('content-disposition') ?? '',
      /^attachment; filename="lamplit\.mcpb"/,
    );
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  });

  it('is a 404 with a sentence, and not offered, when this copy has none', async () => {
    const { where, extension } = await aBundle();
    where.file = null;
    const api = await serve({ agent: doorSaying(OPEN), extension });

    assert.equal((await (await api.call(ROUTES.agent)).json()).extension, false);
    const response = await api.call(ROUTES.agentExtension);
    assert.equal(response.status, 404);
    const body = await response.json();
    assert.equal(body.ok, false);
    assert.match(body.error, /no Claude Desktop extension/);
    assert.match(body.error, /npm run mcpb/);
  });

  it('looks when asked, so one built while the server runs is offered', async () => {
    const { where, extension } = await aBundle();
    const file = where.file;
    where.file = null;
    const api = await serve({ agent: doorSaying(OPEN), extension });
    assert.equal((await api.call(ROUTES.agentExtension)).status, 404);
    where.file = file;
    assert.equal((await api.call(ROUTES.agentExtension)).status, 200);
  });

  it('is the computer’s own: refused on the shared listener, paired or not', async () => {
    const { extension } = await aBundle();
    const api = await serve({ agent: doorSaying(OPEN), extension });

    const paired = await api.shared(ROUTES.agentExtension, { headers: { cookie: api.cookie } });
    assert.equal(paired.status, 403);
    assert.notEqual(paired.headers.get('content-type'), 'application/zip');
    assert.equal((await api.shared(ROUTES.agentExtension)).status, 401);
  });
});
