import { spawn } from 'node:child_process';
import { once } from 'node:events';

/**
 * The Claude Desktop extension, started the way Claude Desktop starts it — a
 * child `node` with the bridge as its one argument — and spoken to the way
 * Claude Desktop speaks to it: newline-delimited JSON-RPC on stdin and stdout.
 *
 * Raw rather than through the SDK's stdio client, because one of the things
 * worth checking is exactly what arrives on stdout: every line has to be a
 * protocol message, and a client that skipped what it could not parse would
 * hide the one failure this is for. Not a spec itself — the test glob is
 * `*.test.js` — and shared with `tools/test/mcpb.test.mjs`, which runs the
 * bridge from an unpacked `.mcpb`.
 *
 * @param {string} file   the bridge to run
 * @param {Record<string, string>} [env]
 */
export function startBridge(file, env = {}) {
  const child = spawn(process.execPath, [file], {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  /** Every stdout line that did not parse as a JSON-RPC message. */
  const stray = [];
  let stderr = '';
  let pending = '';
  let next = 0;
  /** @type {Map<number, (message: any) => void>} */
  const waiting = new Map();

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => (stderr += chunk));
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    pending += chunk;
    let end;
    while ((end = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        stray.push(line);
        continue;
      }
      if (message?.jsonrpc !== '2.0') {
        stray.push(line);
        continue;
      }
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
    }
  });
  const exited = once(child, 'exit');

  return {
    child,
    stray,
    stderr: () => stderr,
    /** One request, and the whole response message (result or error). */
    request(method, params = {}) {
      const id = ++next;
      const answered = new Promise((fulfil) => waiting.set(id, fulfil));
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      return answered;
    },
    notify(method, params = {}) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    },
    /** A 2025-era opening, as Claude Desktop sends it today. */
    async initialise() {
      const answer = await this.request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'lamplit-test', version: '1.0.0' },
      });
      this.notify('notifications/initialized');
      return answer;
    },
    /** Closes stdin, which is how Claude Desktop says it is done, and waits for the exit. */
    async close() {
      if (child.exitCode === null && child.signalCode === null) {
        child.stdin.end();
        const timer = setTimeout(() => child.kill(), 5000);
        await exited;
        clearTimeout(timer);
      }
      return { code: child.exitCode, signal: child.signalCode };
    },
  };
}
