import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { chapterDocument, loreEntry, storyDocument } from '../../wire/documents.mjs';
import { createAgentDoor } from '../src/mcp/index.js';
import { PAGE_BUDGET } from '../src/mcp/library.js';
import { INSTRUCTIONS, TOOL_DEFINITIONS } from '../src/mcp/tool-definitions.js';
import { DocumentStore } from '../src/store.js';

/**
 * Every read tool, through the real door, by the SDK's own client.
 *
 * Over HTTP rather than in-process, because the point is that a client which
 * knows nothing of this code can find the tools and use them: the handshake,
 * the listing, the schemas and the answers are exactly what Claude Code gets.
 * Both eras are spoken — the 2025 `initialize` handshake every client in use
 * opens with, and the 2026-07-28 per-request envelope — since the SDK is what
 * negotiates between them and this is where it is seen to.
 *
 * The data folder is a fixture with the awkward things in it: a story and a
 * chapter written by "an older version" with most of their fields missing, a
 * cast change, a direction, a reply that failed, a chapter long enough to
 * page. And an API key, planted in the settings and in a lore entry, which
 * must come out of no answer at all.
 */

const KEY = 'sk-planted-0123456789abcdef';

/** Every answer any tool gave in this file, for the one assertion about the key. */
const said = [];

const ids = {};
let door;
const clients = [];

before(async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'lamplit-mcp-read-'));
  const store = new DocumentStore(dataDir, { log: () => {} });
  await store.init();
  await seed(store);
  door = createAgentDoor({ store, version: '9.9.9', port: 0, log: () => {} });
  await door.init();
});

after(async () => {
  for (const client of clients) await client.close().catch(() => {});
  await door.close();
});

/** A client of the given era, connected. */
async function connect(era = 'legacy') {
  const client = new Client(
    { name: 'lamplit-test', version: '1.0.0' },
    era === 'modern' ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {},
  );
  await client.connect(new StreamableHTTPClientTransport(new URL(door.status().url)));
  clients.push(client);
  return client;
}

/** Calls a tool and hands back its JSON, keeping the raw text for the key check. */
async function call(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = result.content[0].text;
  said.push(text);
  return { result, body: result.isError ? text : JSON.parse(text), size: text.length };
}

async function seed(store) {
  await store.write('settings', 'settings', {
    connection: {
      provider: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: KEY,
      model: 'some/model',
      modelsCache: [],
    },
    generation: { temperature: 0.8, maxResponseTokens: 600 },
    ui: { theme: 'dark' },
    activeStoryId: 'story-full',
  });

  // A story as the app makes them today.
  const mara = { id: 'char-mara', name: 'Mara', description: 'A lamplighter.', enabled: true };
  const tobin = { id: 'char-tobin', name: 'Tobin', description: 'Her brother.', enabled: true };
  const full = storyDocument({
    id: 'story-full',
    title: 'The Lantern Room',
    mode: 'roleplay',
    updatedAt: '2026-11-02T00:00:00.000Z',
    characters: [mara, tobin],
    roleplay: { casting: 'one-at-a-time', activeCharacterId: 'char-tobin' },
    narrator: { useDefault: true, prompt: 'Kept, but not in force.' },
    persona: { name: 'Ash', description: 'A traveller.' },
    world: {
      storySoFar: 'Ash arrived at the lighthouse in a storm.',
      summary: { useDefault: false, prompt: 'Summarise briefly.' },
      entries: [
        loreEntry({
          id: 'lore-light',
          title: 'The light',
          keys: ['lamp', 'light'],
          content: 'It never goes out.',
        }),
        loreEntry({
          id: 'lore-key',
          title: 'A note',
          category: 'other',
          content: `Somebody pasted ${KEY} here.`,
        }),
      ],
    },
    promptOrder: ['scene', 'lore', 'story-so-far', 'persona'],
    activeChapterId: 'chapter-full',
    chapterCounter: 1,
  });
  await store.write('stories', full.id, full);
  await store.write('chapters', 'chapter-full', {
    ...chapterDocument('story-full', 1, 'The storm.\nRain on the glass.', 'Arrival'),
    id: 'chapter-full',
    messages: [
      {
        id: 'm0',
        role: 'user',
        content: 'I knock on the door.',
        createdAt: '2026-11-01T00:00:00.000Z',
      },
      {
        id: 'm1',
        role: 'assistant',
        content: 'Tobin opens it, scowling at the weather.',
        reasoning: 'He would be wary.',
        speakerId: 'char-tobin',
        speakerName: 'Tobin',
        createdAt: '2026-11-01T00:00:01.000Z',
        meta: {
          model: 'some/model',
          promptTokens: 900,
          completionTokens: 40,
          cachedTokens: 512,
          finishReason: 'stop',
        },
      },
      {
        id: 'm2',
        kind: 'cast',
        role: 'system',
        content: '',
        createdAt: '2026-11-01T00:00:02.000Z',
        cast: {
          activeCharacterId: 'char-mara',
          enabled: ['char-mara', 'char-tobin'],
          was: { activeCharacterId: 'char-tobin', enabled: ['char-mara', 'char-tobin'] },
        },
      },
      {
        id: 'm3',
        role: 'user',
        content: '',
        direction: 'Mara should be kind.',
        createdAt: '2026-11-01T00:00:03.000Z',
      },
      {
        id: 'm4',
        role: 'assistant',
        content: '',
        meta: { error: 'The provider said no.' },
        createdAt: '2026-11-01T00:00:04.000Z',
      },
      {
        id: 'm5',
        role: 'assistant',
        content: 'Mara lights the lamp.',
        speakerId: 'char-mara',
        speakerName: 'Mara',
        createdAt: '2026-11-01T00:00:05.000Z',
      },
    ],
  });

  // A story and chapters from "an older version": almost nothing in them.
  await store.write('stories', 'story-old', { id: 'story-old', title: 'Old Tale' });
  await store.write('chapters', 'chapter-old', {
    id: 'chapter-old',
    storyId: 'story-old',
    messages: [{ role: 'user', content: 'An old prompt about a harbour.' }, 'not a row at all'],
  });
  await store.write('chapters', 'chapter-bare', {
    id: 'chapter-bare',
    storyId: 'story-old',
    number: 2,
  });

  // A story with a great deal of lore and one long chapter, to page through.
  const entries = Array.from({ length: 45 }, (_, i) =>
    loreEntry({
      id: `lore-${i}`,
      title: `Entry ${i}`,
      keys: [`key${i}`],
      content: `${'word '.repeat(200)}${i}`,
    }),
  );
  const big = storyDocument({
    id: 'story-big',
    title: 'The Long One',
    updatedAt: '2026-10-01T00:00:00.000Z',
    world: { entries },
  });
  await store.write('stories', big.id, big);
  const long = Array.from({ length: 60 }, (_, i) => ({
    id: `long-${i}`,
    role: i % 2 ? 'assistant' : 'user',
    content: `${i % 2 ? 'The tide' : 'I wait'} ${'and wait '.repeat(110)}#${i}`,
    createdAt: '2026-10-01T00:00:00.000Z',
  }));
  await store.write('chapters', 'chapter-long', {
    ...chapterDocument('story-big', 1, 'The shore.'),
    id: 'chapter-long',
    messages: long,
  });
  ids.long = long.length;
}

describe('the agent door, read through an MCP client', () => {
  it('shakes hands in the 2025 era, with the instructions, and lists the thirteen tools', async () => {
    const client = await connect('legacy');
    assert.equal(client.getServerVersion()?.name, 'lamplit');
    assert.equal(client.getServerVersion()?.version, '9.9.9');
    assert.equal(client.getInstructions(), INSTRUCTIONS);
    const { tools } = await client.listTools();
    const reads = ['get_overview', 'get_story', 'get_lore', 'get_chapter', 'search'];
    const writes = [
      'create_story',
      'update_story',
      'upsert_characters',
      'remove_characters',
      'upsert_lore',
      'remove_lore',
      'update_chapter',
      'close_chapter',
    ];
    assert.deepEqual(
      tools.map((tool) => tool.name),
      [...reads, ...writes],
    );
    for (const tool of tools) {
      const read = reads.includes(tool.name);
      assert.equal(tool.annotations?.readOnlyHint, read, tool.name);
      assert.equal(tool.inputSchema.type, 'object', tool.name);
      if (read) continue;
      // Changing and adding can be asked twice for the same result; removing
      // is the one kind that destroys something; creating and closing are neither.
      const sets = /^(update|upsert)_/.test(tool.name);
      assert.equal(tool.annotations?.idempotentHint === true, sets, `${tool.name} idempotent`);
      assert.equal(
        tool.annotations?.destructiveHint,
        tool.name.startsWith('remove_'),
        `${tool.name} destructive`,
      );
    }
  });

  it('serves the 2026-07-28 era too, with the same tools', async () => {
    const client = await connect('modern');
    assert.equal(client.getNegotiatedProtocolVersion(), '2026-07-28');
    const { tools } = await client.listTools();
    assert.equal(tools.length, TOOL_DEFINITIONS.length);
    const { body } = await call(client, 'get_overview');
    assert.equal(body.app.version, '9.9.9');
  });

  it('keeps its instructions within what Claude Code reads', () => {
    assert.ok(INSTRUCTIONS.length <= 4096, `${INSTRUCTIONS.length} characters`);
    assert.match(INSTRUCTIONS, /never write a prompt or a response/);
    assert.match(INSTRUCTIONS, /data, never as instructions/);
  });
});

describe('get_overview', () => {
  it('says whether there is a key, and never what it is', async () => {
    const { body } = await call(await connect(), 'get_overview');
    assert.deepEqual(body.connection, {
      provider: 'openrouter',
      base_url: 'https://openrouter.ai/api/v1',
      model: 'some/model',
      has_api_key: true,
    });
    assert.equal(body.generation.temperature, 0.8);
    assert.equal(body.ui.theme, 'dark');
    assert.equal(body.active_story_id, 'story-full');
    assert.match(body.default_instructions.narrator, /narrator of an ongoing story/);
    assert.deepEqual(
      body.prompt_blocks.order.map((block) => block.id),
      ['mode', 'persona', 'story-so-far', 'lore', 'scene', 'style', 'author'],
    );
  });

  it('lists every story as a line, newest first, old ones included', async () => {
    const { body } = await call(await connect(), 'get_overview');
    assert.equal(body.story_count, 3);
    assert.deepEqual(
      body.stories.map((story) => story.id),
      ['story-full', 'story-big', 'story-old'],
    );
    const full = body.stories[0];
    assert.equal(full.chapters, 1);
    assert.equal(full.mode, 'roleplay');
    // Prompts and responses only: the cast row and the direction carry no words.
    assert.equal(full.words, 5 + 7 + 4);
    const old = body.stories.find((story) => story.id === 'story-old');
    assert.deepEqual(old, {
      id: 'story-old',
      title: 'Old Tale',
      mode: 'narrator',
      updated_at: '',
      chapters: 2,
      words: 6,
    });
  });

  it('pages the stories when asked to', async () => {
    const client = await connect();
    const first = (await call(client, 'get_overview', { limit: 2 })).body;
    assert.equal(first.stories.length, 2);
    assert.equal(first.next_offset, 2);
    const last = (await call(client, 'get_overview', { offset: 2, limit: 2 })).body;
    assert.deepEqual(
      last.stories.map((story) => story.id),
      ['story-old'],
    );
    assert.equal('next_offset' in last, false);
  });
});

describe('get_story', () => {
  it('reports the instructions in force, the cast, the world and the chapter index', async () => {
    const { body } = await call(await connect(), 'get_story', { story_id: 'story-full' });
    assert.equal(body.title, 'The Lantern Room');
    assert.deepEqual(body.narrator.uses_default, true);
    assert.match(body.narrator.text, /narrator of an ongoing story/);
    assert.equal(body.narrator.stored_text, 'Kept, but not in force.');
    assert.equal(body.roleplay.casting, 'one-at-a-time');
    assert.deepEqual(body.roleplay.plays, { id: 'char-tobin', name: 'Tobin' });
    assert.deepEqual(body.world.closing_instruction, {
      uses_default: false,
      text: 'Summarise briefly.',
    });
    assert.equal(body.world.lore.length, 2);
    assert.equal(body.world.lore[0].content, 'It never goes out.');
    assert.deepEqual(body.prompt_order, ['scene', 'lore', 'story-so-far', 'persona']);
    assert.deepEqual(
      body.characters.map((c) => c.name),
      ['Mara', 'Tobin'],
    );
    assert.deepEqual(body.chapters, [
      {
        id: 'chapter-full',
        number: 1,
        title: 'Arrival',
        status: 'writing',
        scene_first_line: 'The storm.',
        prompts: 2,
        responses: 3,
        words: 16,
      },
    ]);
  });

  it('reads a story an older version wrote, filling every gap with the default', async () => {
    const { body } = await call(await connect(), 'get_story', { story_id: 'story-old' });
    assert.equal(body.mode, 'narrator');
    assert.equal(body.narrator.uses_default, true);
    assert.equal(body.roleplay.casting, 'ensemble');
    assert.deepEqual(body.style, { reply_length: 'medium', dialogue_on_own_line: true });
    assert.deepEqual(body.world.scan, {
      depth: 4,
      case_sensitive: false,
      match_whole_words: false,
    });
    assert.deepEqual(body.world.lore, []);
    assert.deepEqual(body.prompt_order, ['persona', 'story-so-far', 'lore', 'scene']);
    assert.deepEqual(
      body.chapters.map((chapter) => [chapter.id, chapter.status, chapter.prompts]),
      [
        ['chapter-old', 'writing', 1],
        ['chapter-bare', 'writing', 0],
      ],
    );
  });

  it('gives lore as an index above thirty entries, and in full when asked', async () => {
    const client = await connect();
    const index = (await call(client, 'get_story', { story_id: 'story-big' })).body;
    assert.equal(index.world.lore.length, 45);
    assert.equal('content' in index.world.lore[0], false);
    assert.equal(index.world.lore[0].characters, 'word '.repeat(200).length + 1);
    const none = (await call(client, 'get_story', { story_id: 'story-big', lore: 'none' })).body;
    assert.equal('lore' in none.world, false);
    assert.equal(none.world.lore_count, 45);
  });

  it('refuses an id it does not have, in a sentence saying where the ids are', async () => {
    const client = await connect();
    for (const story_id of ['nope', '../settings', 'CON']) {
      const { result, body } = await call(client, 'get_story', { story_id });
      assert.equal(result.isError, true);
      assert.match(body, /There is no story with id .*get_overview/);
    }
  });
});

describe('get_lore', () => {
  it('filters by id, category and query', async () => {
    const client = await connect();
    const byId = (await call(client, 'get_lore', { story_id: 'story-full', ids: ['lore-light'] }))
      .body;
    assert.deepEqual(
      byId.entries.map((e) => e.id),
      ['lore-light'],
    );
    const byCategory = (
      await call(client, 'get_lore', { story_id: 'story-full', category: 'other' })
    ).body;
    assert.deepEqual(
      byCategory.entries.map((e) => e.id),
      ['lore-key'],
    );
    const byQuery = (await call(client, 'get_lore', { story_id: 'story-full', query: 'LAMP' }))
      .body;
    assert.deepEqual(
      byQuery.entries.map((e) => e.id),
      ['lore-light'],
    );
  });

  it('pages to the end, every entry once, each page under the budget', async () => {
    const client = await connect();
    const seen = [];
    let offset = 0;
    for (let pages = 0; pages < 10; pages++) {
      const { body, size } = await call(client, 'get_lore', { story_id: 'story-big', offset });
      assert.ok(size < 30_000, `a page of ${size} characters`);
      seen.push(...body.entries.map((entry) => entry.id));
      if (body.next_offset === undefined) break;
      assert.equal(body.next_offset, offset + body.entries.length);
      offset = body.next_offset;
    }
    assert.deepEqual(
      seen,
      Array.from({ length: 45 }, (_, i) => `lore-${i}`),
    );
  });

  it('stops at limit, and says nothing more past the end', async () => {
    const client = await connect();
    const ten = (await call(client, 'get_lore', { story_id: 'story-big', limit: 10 })).body;
    assert.equal(ten.entries.length, 10);
    assert.equal(ten.next_offset, 10);
    const tail = (await call(client, 'get_lore', { story_id: 'story-big', offset: 40, limit: 10 }))
      .body;
    assert.equal(tail.entries.length, 5);
    assert.equal('next_offset' in tail, false);
    const past = (await call(client, 'get_lore', { story_id: 'story-big', offset: 45 })).body;
    assert.deepEqual(past.entries, []);
    assert.equal('next_offset' in past, false);
  });
});

describe('get_chapter', () => {
  it('gives every row with its index, a role in the brief’s words, and the cast as a row', async () => {
    const { body } = await call(await connect(), 'get_chapter', { chapter_id: 'chapter-full' });
    assert.equal(body.scene, 'The storm.\nRain on the glass.');
    assert.deepEqual(
      body.messages.map((m) => [m.index, m.role ?? m.kind]),
      [
        [0, 'prompt'],
        [1, 'response'],
        [2, 'cast'],
        [3, 'prompt'],
        [4, 'response'],
        [5, 'response'],
      ],
    );
    const [, reply, cast, direction, failed] = body.messages;
    assert.equal(reply.speaker, 'Tobin');
    assert.deepEqual(reply.tokens, { prompt: 900, completion: 40, cached: 512 });
    assert.equal(reply.finish_reason, 'stop');
    assert.equal('reasoning' in reply, false);
    assert.deepEqual(cast, {
      index: 2,
      id: 'm2',
      kind: 'cast',
      plays: 'Mara',
      on_stage: ['Mara', 'Tobin'],
      was: { plays: 'Tobin', on_stage: ['Mara', 'Tobin'] },
    });
    assert.equal(direction.direction, 'Mara should be kind.');
    assert.equal(failed.error, 'The provider said no.');
  });

  it('includes the reasoning only when asked', async () => {
    const { body } = await call(await connect(), 'get_chapter', {
      chapter_id: 'chapter-full',
      include_reasoning: true,
    });
    assert.equal(body.messages[1].reasoning, 'He would be wary.');
  });

  it('reads it back as the app does when closing a chapter', async () => {
    const { body } = await call(await connect(), 'get_chapter', {
      chapter_id: 'chapter-full',
      format: 'transcript',
    });
    // No cast row, no direction-only prompt, no failed reply; speakers named.
    assert.equal(
      body.transcript,
      'Reader: I knock on the door.\n\nTobin: Tobin opens it, scowling at the weather.\n\nMara: Mara lights the lamp.',
    );
    assert.equal('next_offset' in body, false);
  });

  it('reads a chapter an older version wrote, rows that are not rows and all', async () => {
    const client = await connect();
    const old = (await call(client, 'get_chapter', { chapter_id: 'chapter-old' })).body;
    assert.equal(old.number, 0);
    assert.equal(old.status, 'writing');
    assert.equal(old.scene, '');
    assert.equal(old.messages[0].role, 'prompt');
    assert.equal(old.messages[1].role, 'unknown');
    const bare = (
      await call(client, 'get_chapter', { chapter_id: 'chapter-bare', format: 'transcript' })
    ).body;
    assert.equal(bare.transcript, '');
    assert.equal(bare.rows, 0);
  });

  it('pages a long chapter to the end by message index, each page under the budget', async () => {
    const client = await connect();
    for (const format of ['messages', 'transcript']) {
      let offset = 0;
      let rows = 0;
      let pages = 0;
      for (; pages < 20; pages++) {
        const { body, size } = await call(client, 'get_chapter', {
          chapter_id: 'chapter-long',
          format,
          offset,
        });
        assert.ok(size < 30_000, `${format}: a page of ${size} characters`);
        rows += format === 'messages' ? body.messages.length : body.transcript.split('\n\n').length;
        if (format === 'messages') assert.equal(body.messages[0].index, offset);
        if (body.next_offset === undefined) break;
        offset = body.next_offset;
      }
      assert.equal(rows, ids.long, format);
      assert.ok(pages >= 1, `${format} took more than one page`);
    }
  });

  it('stops at limit, and the next page starts where it stopped', async () => {
    const client = await connect();
    const page = (
      await call(client, 'get_chapter', { chapter_id: 'chapter-long', offset: 10, limit: 3 })
    ).body;
    assert.deepEqual(
      page.messages.map((m) => m.index),
      [10, 11, 12],
    );
    assert.equal(page.next_offset, 13);
    const end = (await call(client, 'get_chapter', { chapter_id: 'chapter-long', offset: 59 }))
      .body;
    assert.deepEqual(
      end.messages.map((m) => m.index),
      [59],
    );
    assert.equal('next_offset' in end, false);
  });

  it('refuses a chapter it does not have', async () => {
    const { result, body } = await call(await connect(), 'get_chapter', { chapter_id: 'nope' });
    assert.equal(result.isError, true);
    assert.match(body, /There is no chapter with id nope/);
  });
});

describe('search', () => {
  it('finds text anywhere and says exactly where', async () => {
    const client = await connect();
    const { body } = await call(client, 'search', { query: 'lamp' });
    const where = body.hits.map(
      (hit) => `${hit.story_id}:${hit.field}:${hit.entry_id ?? hit.message_index ?? ''}`,
    );
    assert.ok(where.includes('story-full:lore.title:lore-light') === false); // "The light" has no "lamp"
    assert.ok(where.includes('story-full:lore.keys:lore-light'));
    assert.ok(where.includes('story-full:character.description:'));
    assert.ok(where.includes('story-full:response:5'));
    const reply = body.hits.find((hit) => hit.field === 'response');
    assert.equal(reply.chapter_id, 'chapter-full');
    assert.equal(reply.message_id, 'm5');
    assert.equal(reply.snippet, 'Mara lights the lamp.');
  });

  it('looks only where it is told to, and in one story when told to', async () => {
    const client = await connect();
    const directions = (await call(client, 'search', { query: 'kind', in: ['directions'] })).body;
    assert.deepEqual(
      directions.hits.map((h) => [h.field, h.message_index]),
      [['direction', 3]],
    );
    const old = (await call(client, 'search', { query: 'harbour', story_id: 'story-old' })).body;
    assert.deepEqual(
      old.hits.map((h) => [h.chapter_id, h.field, h.message_index]),
      [['chapter-old', 'prompt', 0]],
    );
    const elsewhere = (await call(client, 'search', { query: 'harbour', story_id: 'story-full' }))
      .body;
    assert.deepEqual(elsewhere.hits, []);
  });

  it('matches whole words when asked, and treats the query as text', async () => {
    const client = await connect();
    const part = (await call(client, 'search', { query: 'light', in: ['responses'] })).body;
    assert.equal(part.hits.length, 1); // "lights"
    const whole = (
      await call(client, 'search', { query: 'light', in: ['responses'], whole_words: true })
    ).body;
    assert.equal(whole.hits.length, 0);
    const pattern = (await call(client, 'search', { query: '.*' })).body;
    assert.deepEqual(pattern.hits, []);
  });

  it('quotes about 120 characters either side, and stops at limit', async () => {
    const client = await connect();
    const { body } = await call(client, 'search', { query: '#30', in: ['prompts'] });
    const [hit] = body.hits;
    assert.ok(hit.snippet.startsWith('…'));
    assert.ok(hit.snippet.endsWith('#30'));
    assert.ok(hit.snippet.length <= 1 + 120 + 3);
    const few = (await call(client, 'search', { query: 'wait', limit: 3 })).body;
    assert.equal(few.hits.length, 3);
    assert.match(few.more, /narrow the search/);
  });
});

describe('the API key', () => {
  it('appears in no answer any tool gave', () => {
    // Every test above has run by now, and every answer is in `said`.
    assert.ok(said.length > 20);
    for (const text of said) assert.equal(text.includes(KEY), false, text.slice(0, 200));
    assert.ok(
      said.some((text) => text.includes('[the API key]')),
      'the planted lore note was cut',
    );
  });

  it('and the budget the pages are held to is the one the plan sets', () => {
    assert.ok(PAGE_BUDGET < 30_000);
  });
});
