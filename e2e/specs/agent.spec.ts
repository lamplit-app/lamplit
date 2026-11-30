import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { openPanel, openPreferences, panelSection } from './helpers';
import { expect, test } from './fixtures';
import { ensureExtension } from './persistence-server';

/**
 * An agent on this computer, writing beside the open window.
 *
 * The agent here is the test process speaking plain JSON-RPC to the door —
 * no SDK, so what is checked is the protocol as any client would send it, not
 * the SDK agreeing with itself. The window is never told: it finds out when
 * it is looked at again, which for a window that was beside the agent all
 * along is `focus` rather than `visibilitychange`.
 */

/** One tool call, as a 2025 client sends it: no session, a JSON answer. */
async function callTool(
  door: string,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const response = await fetch(door, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  expect(response.status).toBe(200);
  const answer = (await response.json()) as {
    result?: { isError?: boolean; content: { text: string }[] };
    error?: { message: string };
  };
  expect(answer.error).toBeUndefined();
  const [content] = answer.result!.content;
  expect(answer.result!.isError ?? false, content.text).toBe(false);
  return JSON.parse(content.text) as Record<string, unknown>;
}

/**
 * Waits for the window to have sent everything it was writing. It writes a
 * little as it opens and as the panel is opened, and a window with writing of
 * its own still to send does not catch up — that would report its own writing
 * as somebody else's. A reader coming back to it has long since saved.
 */
async function saved(page: Page): Promise<void> {
  await expect(page.locator('li-top-bar')).not.toContainText('Saving');
}

/** Clicking into the window, which is all a reader beside the agent does. */
async function lookAgain(page: Page): Promise<void> {
  await page.evaluate(() => window.dispatchEvent(new FocusEvent('focus')));
}

const OPENING = 'A night ferry across the strait. The engines have stopped.';
const NEXT = 'The far harbour at dawn, the ferry tied up and empty.';

test('a story an agent made opens when the window is looked at, and so does its next chapter', async ({
  page,
  server,
  app,
}) => {
  await app.open({ title: 'The Lighthouse' });
  await expect(page.locator('li-top-bar')).toContainText('The Lighthouse');
  await saved(page);
  const door = await server.agentUrl();

  const made = await callTool(door, 'create_story', {
    title: 'The Crossing',
    opening: { scene: OPENING },
  });
  expect(made['made_active']).toBe(true);

  // Nothing is pushed: until the window is looked at, it is as it was.
  await expect(page.locator('li-top-bar')).toContainText('The Lighthouse');

  await lookAgain(page);
  await expect(page.locator('li-top-bar')).toContainText('The Crossing');
  await expect(page.getByText('Changed outside this window; reloaded.')).toBeVisible();
  await openPanel(page);
  await expect(panelSection(page, 'scene').locator('textarea')).toHaveValue(OPENING);
  await saved(page);

  const closed = await callTool(door, 'close_chapter', {
    chapter_id: made['chapter_id'],
    story_so_far: 'The ferry crossed the strait in the dark.',
    next: { scene: NEXT },
  });
  expect(closed['next_chapter']).toMatchObject({ number: 2 });

  await lookAgain(page);
  await expect(page.locator('li-top-bar')).toContainText('Chapter 2');
  await expect(panelSection(page, 'scene').locator('textarea')).toHaveValue(NEXT);
});

test('Preferences says where the door is', async ({ page, server, app }) => {
  await app.open();
  const door = await server.agentUrl();

  await openPreferences(page);
  const preferences = page.getByRole('dialog');
  await preferences.getByRole('button', { name: 'Advanced' }).click();

  const section = preferences.getByRole('region', { name: 'An agent on this computer' });
  await expect(section).toBeVisible();
  await expect(section.locator('code')).toHaveText(door);
  await expect(section).toContainText('never writes a prompt or a response');
  await expect(section.getByRole('button', { name: 'Copy' })).toBeVisible();
});

/**
 * The Claude Desktop extension, from the link a reader clicks: saved as the
 * file Claude Desktop opens, byte for byte the one this copy carries. The
 * same link inside the Electron window is `desktop.spec.ts`'s.
 */
test('Preferences hands over the Claude Desktop extension', async ({ page, app }) => {
  const extension = await ensureExtension();
  await app.open();

  await openPreferences(page);
  const preferences = page.getByRole('dialog');
  await preferences.getByRole('button', { name: 'Advanced' }).click();
  const section = preferences.getByRole('region', { name: 'An agent on this computer' });
  await expect(section).toContainText('unsigned');

  const downloading = page.waitForEvent('download');
  await section.getByRole('link', { name: 'Install in Claude Desktop' }).click();
  const download = await downloading;

  expect(download.suggestedFilename()).toBe('lamplit.mcpb');
  const saved = await download.path();
  expect(await readFile(saved)).toEqual(await readFile(extension));
  // Still the app: the link saved a file rather than navigating away from it.
  await expect(section).toBeVisible();
});
