import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROUTES } from '@wire';
import { AgentStore } from './agent-store';

/** What `/api/server/agent` answers, and what was asked of it. */
function answering(body: unknown, status = 200): ReturnType<typeof vi.fn> {
  const fetched = vi.fn(() =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    ),
  );
  vi.stubGlobal('fetch', fetched);
  return fetched;
}

const OPEN = { on: true, port: 4170, url: 'http://127.0.0.1:4170/mcp', error: '' };

describe('AgentStore', () => {
  let agent: AgentStore;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    agent = TestBed.inject(AgentStore);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('holds nothing until it has asked', () => {
    expect(agent.available()).toBe(false);
    expect(agent.url()).toBe('');
  });

  it('keeps where the door is, asked of the computer’s own route and nothing else', async () => {
    const fetched = answering(OPEN);
    await agent.load();

    expect(fetched).toHaveBeenCalledTimes(1);
    expect(fetched.mock.calls[0]).toEqual([ROUTES.agent, expect.anything()]);
    expect((fetched.mock.calls[0] as unknown[])[1]).not.toHaveProperty('method');
    expect(agent.available()).toBe(true);
    expect(agent.on()).toBe(true);
    expect(agent.url()).toBe('http://127.0.0.1:4170/mcp');
    expect(agent.error()).toBe('');
  });

  it('says whether there is a Claude Desktop extension to hand over, and where', async () => {
    answering({ ...OPEN, extension: true });
    await agent.load();
    expect(agent.extension()).toBe(true);
    expect(agent.extensionUrl).toBe(ROUTES.agentExtension);

    answering({ ...OPEN, extension: false });
    await agent.load();
    expect(agent.extension()).toBe(false);

    // A server from before the field: no extension, rather than a guess.
    answering(OPEN);
    await agent.load();
    expect(agent.available()).toBe(true);
    expect(agent.extension()).toBe(false);
  });

  it('keeps why a door that was meant to be open is not', async () => {
    answering({ on: false, port: 0, url: '', error: 'port 4170 is in use.' });
    await agent.load();

    expect(agent.available()).toBe(true);
    expect(agent.on()).toBe(false);
    expect(agent.error()).toBe('port 4170 is in use.');
  });

  it('tells a door turned off for the run from one that failed', async () => {
    answering({ on: false, port: 0, url: '', error: '' });
    await agent.load();

    expect(agent.available()).toBe(true);
    expect(agent.on()).toBe(false);
    expect(agent.error()).toBe('');
  });

  it('is unavailable where there is no such route: an older server, or a paired phone', async () => {
    answering(OPEN);
    await agent.load();
    expect(agent.available()).toBe(true);

    answering({ ok: false, error: 'no such endpoint' }, 404);
    await agent.load();
    expect(agent.available()).toBe(false);

    answering({ ok: false, error: 'that is the computer’s own setting' }, 403);
    await agent.load();
    expect(agent.available()).toBe(false);
  });

  it('is unavailable when the answer is not the door’s, or there is none', async () => {
    answering({ share: true, port: 4177, addresses: [] });
    await agent.load();
    expect(agent.available()).toBe(false);

    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('failed to fetch'))),
    );
    await agent.load();
    expect(agent.available()).toBe(false);
  });
});
