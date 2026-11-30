import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { bootstrap } from '../src/bootstrap.js';
import {
  atTheDoor,
  fromThisMachine,
  namesThisMachine,
  notFromAPage,
  posted,
  refusalOf,
  saysJson,
} from '../src/mcp/guards.js';
import { createAgentDoor } from '../src/mcp/index.js';
import { DocumentStore } from '../src/store.js';

/**
 * Who gets through the agent door, and what happens when it cannot open.
 *
 * The rules first, each on a plain object, both ways: that is what
 * `guards.js` is shaped for. Then the same rules through a real listener,
 * because a rule that holds on an object and is never run in front of the
 * transport holds nothing — and the two things only a socket can show: that no
 * CORS allowance ever goes out, and that a 2025 client is answered in JSON
 * rather than an event stream.
 */

/** A request as the rules read it: from this machine, to the door, as JSON. */
function asked(changes = {}) {
  return {
    method: 'POST',
    url: '/mcp',
    socket: { remoteAddress: '127.0.0.1' },
    ...changes,
    headers: { host: '127.0.0.1:4170', 'content-type': 'application/json', ...changes.headers },
  };
}

describe('the rules, without a socket', () => {
  it('lets a well-formed request from this machine through', () => {
    assert.equal(refusalOf(asked()), null);
  });

  it('answers this machine only, by its socket', () => {
    for (const remoteAddress of ['127.0.0.1', '127.8.9.10', '::1', '::ffff:127.0.0.1']) {
      assert.equal(fromThisMachine(asked({ socket: { remoteAddress } })), null, remoteAddress);
    }
    for (const remoteAddress of ['192.168.1.20', '::ffff:10.0.0.2', 'fe80::1', '', undefined]) {
      assert.equal(
        fromThisMachine(asked({ socket: { remoteAddress } }))?.status,
        403,
        remoteAddress,
      );
    }
  });

  it('answers to the loopback names only, which is the DNS-rebinding guard', () => {
    for (const host of [
      'localhost',
      'localhost:4170',
      '127.0.0.1:4170',
      '[::1]:4170',
      'LOCALHOST',
    ]) {
      assert.equal(namesThisMachine(asked({ headers: { host } })), null, host);
    }
    // An IP literal that is not loopback, which `sameMachineOnly` would admit
    // for a phone's sake, is refused here: no phone comes through this door.
    for (const host of [
      'evil.example',
      'evil.example:4170',
      '192.168.1.20:4170',
      'app.localhost',
      '',
      undefined,
    ]) {
      assert.equal(namesThisMachine(asked({ headers: { host } }))?.status, 421, String(host));
    }
  });

  it('refuses a web page, by its Origin, and lets an absent or loopback one through', () => {
    for (const origin of [
      undefined,
      'http://localhost:4200',
      'http://127.0.0.1',
      'https://[::1]:8443',
    ]) {
      assert.equal(notFromAPage(asked({ headers: { origin } })), null, String(origin));
    }
    for (const origin of ['https://evil.example', 'null', 'http://192.168.1.20', 'file://', '']) {
      assert.equal(notFromAPage(asked({ headers: { origin } }))?.status, 403, origin);
    }
  });

  it('serves one path', () => {
    assert.equal(atTheDoor(asked({ url: '/mcp?x=1' })), null);
    assert.equal(atTheDoor(asked({ url: '/' }))?.status, 404);
    assert.equal(atTheDoor(asked({ url: '/api/docs/settings' }))?.status, 404);
  });

  it('takes POST only, and says so', () => {
    assert.equal(posted(asked()), null);
    for (const method of ['GET', 'DELETE', 'PUT', 'OPTIONS']) {
      const refused = posted(asked({ method }));
      assert.equal(refused?.status, 405, method);
      assert.equal(refused?.allow, 'POST');
    }
  });

  it('takes JSON only, which a form or a simple fetch cannot send', () => {
    for (const type of [
      'application/json',
      'application/json; charset=utf-8',
      'Application/JSON',
    ]) {
      assert.equal(saysJson(asked({ headers: { 'content-type': type } })), null, type);
    }
    for (const type of [
      'text/plain',
      'application/x-www-form-urlencoded',
      'multipart/form-data',
      undefined,
    ]) {
      assert.equal(
        saysJson(asked({ headers: { 'content-type': type } }))?.status,
        415,
        String(type),
      );
    }
  });

  it('refuses in a sentence', () => {
    const refused = refusalOf(asked({ headers: { origin: 'https://evil.example' } }));
    assert.match(refused.message, /^[A-Z].*\.$/);
  });
});

// -- through a real listener ---------------------------------------------------

const closing = [];
after(async () => {
  for (const close of closing) await close();
});

async function openDoor(options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'lamplit-mcp-guards-'));
  const store = new DocumentStore(dataDir, { log: () => {} });
  await store.init();
  const door = createAgentDoor({ store, version: '9.9.9', port: 0, log: () => {}, ...options });
  await door.init();
  closing.push(() => door.close());
  return door;
}

/** `node:http` rather than `fetch`, which will not send a Host it did not choose. */
function raw(port, { method = 'POST', path = '/mcp', headers = {}, body } = {}) {
  return new Promise((fulfil, reject) => {
    const outgoing = httpRequest(
      { host: '127.0.0.1', port, method, path, headers, agent: false },
      (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => (text += chunk));
        response.on('end', () =>
          fulfil({ status: response.statusCode, headers: response.headers, text }),
        );
      },
    );
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

const INITIALIZE = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'curl', version: '1' },
  },
});

const JSON_HEADERS = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
};

describe('the door, listening', () => {
  it('answers a 2025 initialize with JSON, not an event stream', async () => {
    const door = await openDoor();
    const answer = await raw(door.status().port, { headers: JSON_HEADERS, body: INITIALIZE });
    assert.equal(answer.status, 200);
    assert.match(answer.headers['content-type'], /^application\/json/);
    const body = JSON.parse(answer.text);
    assert.equal(body.result.serverInfo.name, 'lamplit');
    // Stateless: nothing to come back with.
    assert.equal(answer.headers['mcp-session-id'], undefined);
  });

  it('answers GET and DELETE with 405, and OPTIONS too, with no CORS allowance anywhere', async () => {
    const door = await openDoor();
    for (const method of ['GET', 'DELETE', 'OPTIONS']) {
      const answer = await raw(door.status().port, {
        method,
        headers: { origin: 'http://localhost:4200', 'access-control-request-method': 'POST' },
      });
      assert.equal(answer.status, 405, method);
      assert.equal(answer.headers['allow'], 'POST');
      const cors = Object.keys(answer.headers).filter((name) => name.startsWith('access-control-'));
      assert.deepEqual(cors, [], method);
    }
    const posted = await raw(door.status().port, { headers: JSON_HEADERS, body: INITIALIZE });
    assert.deepEqual(
      Object.keys(posted.headers).filter((name) => name.startsWith('access-control-')),
      [],
    );
  });

  it('refuses a foreign Host and a foreign Origin, and lets their loopback twins in', async () => {
    const door = await openDoor();
    const port = door.status().port;
    const host = await raw(port, {
      headers: { ...JSON_HEADERS, host: 'evil.example' },
      body: INITIALIZE,
    });
    assert.equal(host.status, 421);
    assert.match(JSON.parse(host.text).error.message, /Ask for this computer by name/);
    const origin = await raw(port, {
      headers: { ...JSON_HEADERS, origin: 'https://evil.example' },
      body: INITIALIZE,
    });
    assert.equal(origin.status, 403);
    const local = await raw(port, {
      headers: { ...JSON_HEADERS, host: `localhost:${port}`, origin: 'http://localhost:4200' },
      body: INITIALIZE,
    });
    assert.equal(local.status, 200);
  });

  it('refuses a body that is not said to be JSON, and a path that is not the door', async () => {
    const door = await openDoor();
    const port = door.status().port;
    const plain = await raw(port, { headers: { 'content-type': 'text/plain' }, body: INITIALIZE });
    assert.equal(plain.status, 415);
    const elsewhere = await raw(port, {
      path: '/api/docs/settings',
      headers: JSON_HEADERS,
      body: '{}',
    });
    assert.equal(elsewhere.status, 404);
  });

  it('is shut when the run says so, with nothing to report', async () => {
    const door = await openDoor({ enabled: false });
    assert.deepEqual(door.status(), { on: false, port: 0, url: '', error: '' });
  });

  it('says a port that is not a port, rather than throwing', async () => {
    const door = await openDoor({ port: Number('forty') });
    assert.equal(door.status().on, false);
    assert.match(door.status().error, /must be a port number/);
  });
});

describe('the door, beside the app', () => {
  const started = [];
  after(async () => {
    for (const it of started) {
      await it.sharing.close().catch(() => {});
      await it.agent.close().catch(() => {});
      await new Promise((fulfil) => {
        it.server.close(fulfil);
        it.server.closeAllConnections();
      });
    }
  });

  async function start(options) {
    const root = await mkdtemp(join(tmpdir(), 'lamplit-mcp-boot-'));
    const it = await bootstrap({
      root,
      dataDir: join(root, 'data'),
      backupsDir: join(root, 'backups'),
      publicDir: join(root, 'public'),
      port: 0,
      backup: false,
      updateCheck: false,
      shareHost: '127.0.0.1',
      sharePort: 0,
      log: () => {},
      ...options,
    });
    started.push(it);
    return it;
  }

  it('reports a busy port, and the app starts anyway', async () => {
    // Something else has the port: another copy of Lamplit, most likely.
    const squatter = createServer();
    await new Promise((fulfil) => squatter.listen(0, '127.0.0.1', fulfil));
    const taken = squatter.address().port;
    closing.push(() => new Promise((fulfil) => squatter.close(fulfil)));

    const it = await start({ mcpPort: taken });
    assert.equal(it.agent.status().on, false);
    assert.match(it.agent.status().error, new RegExp(`port ${taken} is in use`));
    assert.match(it.agent.status().error, /LAMPLIT_MCP_PORT/);
    // And the app is up and answering, which is the point.
    assert.equal((await (await fetch(`${it.url}api/health`)).json()).ok, true);
  });

  it('is not reachable through the app’s listener, nor through the shared one', async () => {
    const it = await start({ mcpPort: 0 });
    assert.equal(it.agent.status().on, true);
    const app = await raw(it.server.address().port, { headers: JSON_HEADERS, body: INITIALIZE });
    assert.equal(app.status, 404);
    await it.sharing.set(true);
    const shared = await raw(it.sharing.port, { headers: JSON_HEADERS, body: INITIALIZE });
    // Turned away by the pairing lock before anything else looks at it; and
    // past the lock there is still no /mcp on the app.
    assert.equal(shared.status, 401);
    await it.sharing.set(false);
  });

  it('stays shut when told to', async () => {
    const it = await start({ mcp: false });
    assert.deepEqual(it.agent.status(), { on: false, port: 0, url: '', error: '' });
  });

  it('is where the app’s own listener says it is, although the app was made before it opened', async () => {
    const it = await start({ mcpPort: 0 });
    const said = await (await fetch(`${it.url}api/server/agent`)).json();
    assert.equal(said.on, true);
    assert.ok(said.port > 0);
    // The door's own state, and beside it whether this copy has a Claude
    // Desktop extension to hand over — which a temporary root does not.
    assert.deepEqual(said, { ...it.agent.status(), extension: false });
  });
});
