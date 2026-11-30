import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { chapterDocument, loreEntry, storyDocument } from '../../wire/documents.mjs';
import { DocumentStore } from '../src/store.js';

/**
 * What the write and cast specs both start from: a data folder with a story
 * under way in it, a client of the real door, and a store that misbehaves on
 * cue. Not a spec itself — the test glob is `*.test.js`.
 */

export const KEY = 'sk-planted-0123456789abcdef';

/** The rows a chapter under way holds: the writer's, the model's, and a cast change. */
export function writtenRows() {
  return [
    {
      id: 'p0',
      role: 'user',
      content: 'I climb the stair.',
      createdAt: '2026-11-01T00:00:00.000Z',
    },
    {
      id: 'r0',
      role: 'assistant',
      content: 'Mara is waiting at the top.',
      speakerId: 'char-mara',
      speakerName: 'Mara',
      createdAt: '2026-11-01T00:00:01.000Z',
      meta: { model: 'some/model', promptTokens: 10, completionTokens: 7, finishReason: 'stop' },
    },
    {
      id: 'c0',
      kind: 'cast',
      role: 'system',
      content: '',
      createdAt: '2026-11-01T00:00:02.000Z',
      cast: {
        activeCharacterId: 'char-mara',
        enabled: ['char-mara', 'char-tobin'],
        was: { activeCharacterId: 'char-mara', enabled: ['char-mara'] },
      },
    },
    {
      id: 'p1',
      role: 'user',
      content: '',
      direction: 'Tobin should arrive.',
      createdAt: '2026-11-01T00:00:03.000Z',
    },
    {
      id: 'r1',
      role: 'assistant',
      content: 'Tobin comes up behind you.',
      reasoning: 'He was always going to.',
      speakerId: 'char-tobin',
      createdAt: '2026-11-01T00:00:04.000Z',
    },
  ];
}

/** A copy without the named fields, for comparing what should not have moved. */
export function without(document, ...fields) {
  return Object.fromEntries(Object.entries(document).filter(([key]) => !fields.includes(key)));
}

/** Every prompt and response of a chapter, in order: everything but the cast records. */
export function writtenIn(chapter) {
  return (chapter?.messages ?? []).filter((m) => m?.kind !== 'cast');
}

/**
 * A data folder with settings (and a key in them), one story with a cast, two
 * lore entries and a field no version of the app has written yet, and its
 * chapter 1 under way.
 */
export async function seeded(prefix = 'lamplit-mcp-') {
  const root = await mkdtemp(join(tmpdir(), prefix));
  const store = new DocumentStore(join(root, 'data'), { log: () => {} });
  await store.init();
  await store.write('settings', 'settings', {
    connection: { provider: 'openrouter', baseUrl: 'https://x.test/v1', apiKey: KEY, model: 'm' },
    generation: { temperature: 0.8 },
    ui: { theme: 'dark' },
    activeStoryId: 'story-a',
    somethingNewer: { kept: true },
  });
  const story = {
    ...storyDocument({
      id: 'story-a',
      title: 'The Stair',
      mode: 'roleplay',
      characters: [
        { id: 'char-mara', name: 'Mara', description: 'Keeps the light.', enabled: true },
        { id: 'char-tobin', name: 'Tobin', description: 'Her brother.', enabled: true },
      ],
      roleplay: { casting: 'one-at-a-time', activeCharacterId: 'char-mara' },
      world: {
        storySoFar: 'Ash came to the lighthouse.',
        entries: [
          loreEntry({ id: 'lore-lamp', title: 'The lamp', keys: ['lamp'], content: 'Never out.' }),
          loreEntry({ id: 'lore-sea', title: 'The sea', category: 'place', content: 'Grey.' }),
        ],
      },
      activeChapterId: 'chapter-1',
      chapterCounter: 1,
    }),
    futureField: { from: 'a newer Lamplit' },
  };
  await store.write('stories', story.id, story);
  await store.write('chapters', 'chapter-1', {
    ...chapterDocument('story-a', 1, 'The lighthouse stair.', 'Arrival'),
    id: 'chapter-1',
    messages: writtenRows(),
    futureField: 'kept',
  });
  return { root, store, dataDir: join(root, 'data'), backupsDir: join(root, 'backups') };
}

/**
 * The store, with two ways to misbehave: `meanwhile` runs before a write and
 * may change the document the way the open window would, and `fails` throws
 * instead of writing, the way a full disk would.
 */
export class StoreDouble {
  /** @param {DocumentStore} real */
  constructor(real) {
    this.real = real;
    this.writes = [];
    /** @type {null | ((collection: string, id: string, document: any) => Promise<void>)} */
    this.meanwhile = null;
    /** @type {null | ((collection: string, id: string) => boolean)} */
    this.fails = null;
  }

  read(collection, id) {
    return this.real.read(collection, id);
  }

  list(collection) {
    return this.real.list(collection);
  }

  remove(collection, id) {
    return this.real.remove(collection, id);
  }

  async write(collection, id, document, basedOn) {
    this.writes.push(`${collection}/${id}`);
    if (this.fails?.(collection, id)) throw new Error('ENOSPC: the disk is full');
    if (this.meanwhile) await this.meanwhile(collection, id, document);
    return this.real.write(collection, id, document, basedOn);
  }
}

/** A client of the door, connected; closed by whoever keeps the list. */
export async function connect(door, clients) {
  const client = new Client({ name: 'lamplit-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(door.status().url)));
  clients.push(client);
  return client;
}

/** A tool's answer: the JSON, or the refusal's sentence, and the raw text. */
export async function call(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = result.content[0].text;
  return { isError: result.isError === true, text, body: result.isError ? text : JSON.parse(text) };
}
