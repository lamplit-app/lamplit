import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { chapterDocument, storyDocument } from '../../wire/documents.mjs';
import { createEdits, TRIES } from '../src/mcp/edits.js';
import { createAgentDoor } from '../src/mcp/index.js';
import { KEEP, createJournal } from '../src/mcp/journal.js';
import { Refusal } from '../src/mcp/library.js';
import { INSTRUCTIONS, LIMITS } from '../src/mcp/tool-definitions.js';
import {
  KEY,
  StoreDouble,
  call,
  connect,
  seeded,
  without,
  writtenIn,
  writtenRows,
} from './mcp-fixtures.js';

/**
 * Every write tool: through the real door by the SDK's client for what it
 * does, and on `edits.js` directly, over a store that misbehaves on cue, for
 * what happens when the store will not cooperate — a document the window keeps
 * changing, a disk that fills between two writes.
 *
 * Above all of it, the rule this phase exists to keep: no tool adds, changes,
 * reorders or removes a prompt or a response.
 */

const clients = [];
const doors = [];
/** Every answer any tool gave through a door here, for the one assertion about the key. */
const said = [];

after(async () => {
  for (const client of clients) await client.close().catch(() => {});
  for (const door of doors) await door.close();
});

/** A seeded folder with a door open on it, and a client of that door. */
async function opened() {
  const folder = await seeded('lamplit-mcp-write-');
  const door = createAgentDoor({
    store: folder.store,
    version: '9.9.9',
    backupsDir: folder.backupsDir,
    port: 0,
    log: () => {},
  });
  await door.init();
  doors.push(door);
  const client = await connect(door, clients);
  const ask = async (name, args) => {
    const answer = await call(client, name, args);
    said.push(answer.text);
    return answer;
  };
  return { ...folder, door, ask };
}

/** The document as it is on disk now. */
const onDisk = (store, collection, id) => store.read(collection, id);

/** Keys of a document, nested a level, without the server's `rev`. */
function shapeOf(document) {
  const shape = {};
  for (const [key, value] of Object.entries(document)) {
    if (key === 'rev') continue;
    shape[key] =
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.keys(value).sort()
        : true;
  }
  return shape;
}

describe('create_story', () => {
  it('makes a story and its chapter 1 the app would have made, and opens it', async () => {
    const { store, ask } = await opened();
    const settingsBefore = await onDisk(store, 'settings', 'settings');
    const { isError, body } = await ask('create_story', {
      title: '  The Ferry  ',
      mode: 'roleplay',
      narrator: 'Tell it plainly.',
      roleplay: { casting: 'one-at-a-time', instruction: 'Stay in character.' },
      persona: { name: 'Ash', description: 'A passenger.' },
      style: { reply_length: 'short', dialogue_on_own_line: false },
      characters: [
        { name: 'Wren', description: 'The ferryman.' },
        { name: 'Ida', enabled: false },
      ],
      lore: [
        { title: 'The river', keys: ['river'], content: 'Wide and slow.' },
        { title: 'The fare', category: 'fact', content: 'One coin.', always_on: true },
      ],
      story_so_far: 'Nothing yet.',
      closing_instruction: 'Be brief.',
      scan: { depth: 6 },
      extract_lore: true,
      opening: { scene: 'The jetty at dawn.', title: 'Crossing' },
    });
    assert.equal(isError, false);
    const story = await onDisk(store, 'stories', body.story_id);
    const chapter = await onDisk(store, 'chapters', body.chapter_id);

    // The shape a fresh story and chapter have, key for key, a level down.
    assert.deepEqual(shapeOf(story), shapeOf(storyDocument()));
    assert.deepEqual(shapeOf(chapter), shapeOf(chapterDocument('x', 1)));
    assert.deepEqual(Object.keys(story.characters[0]).sort(), [
      'description',
      'enabled',
      'id',
      'name',
    ]);
    assert.deepEqual(Object.keys(story.world.entries[0]).sort(), [
      'alwaysOn',
      'category',
      'content',
      'enabled',
      'id',
      'keys',
      'title',
    ]);

    assert.equal(story.title, 'The Ferry');
    assert.deepEqual(story.narrator, { useDefault: false, prompt: 'Tell it plainly.' });
    assert.equal(story.roleplay.casting, 'one-at-a-time');
    assert.deepEqual(story.roleplay.instruction, {
      useDefault: false,
      prompt: 'Stay in character.',
    });
    assert.deepEqual(story.style, { dialogueOnOwnLine: false, replyLength: 'short' });
    assert.deepEqual(
      story.characters.map((c) => [c.name, c.enabled, 'colour' in c]),
      [
        ['Wren', true, false],
        ['Ida', false, false],
      ],
    );
    assert.equal(story.world.entries[1].alwaysOn, true);
    assert.deepEqual(story.world.summary, { useDefault: false, prompt: 'Be brief.' });
    assert.deepEqual(story.world.scan, { depth: 6, caseSensitive: false, matchWholeWords: false });
    assert.equal(story.world.extractLore, true);
    assert.equal(story.chapterCounter, 1);
    assert.equal(story.activeChapterId, chapter.id);
    assert.equal(chapter.storyId, story.id);
    assert.equal(chapter.number, 1);
    assert.equal(chapter.scene, 'The jetty at dawn.');
    assert.equal(chapter.title, 'Crossing');
    assert.deepEqual(chapter.messages, []);

    // Only `activeStoryId` moved in the settings; the key is where it was.
    const settingsAfter = await onDisk(store, 'settings', 'settings');
    assert.equal(body.made_active, true);
    assert.equal(settingsBefore.activeStoryId, 'story-a');
    assert.equal(settingsAfter.activeStoryId, story.id);
    assert.deepEqual(
      without(settingsAfter, 'rev', 'activeStoryId'),
      without(settingsBefore, 'rev', 'activeStoryId'),
    );
    assert.equal(settingsAfter.connection.apiKey, KEY);
  });

  it('leaves the settings alone with make_active false, and fills the rest with defaults', async () => {
    const { store, ask } = await opened();
    const settingsBefore = await onDisk(store, 'settings', 'settings');
    const { body } = await ask('create_story', {
      title: 'Bare',
      opening: { scene: 'A room.' },
      make_active: false,
    });
    assert.equal(body.made_active, false);
    assert.deepEqual(await onDisk(store, 'settings', 'settings'), settingsBefore);
    const story = await onDisk(store, 'stories', body.story_id);
    const fresh = storyDocument();
    for (const field of ['mode', 'narrator', 'roleplay', 'persona', 'style']) {
      assert.deepEqual(story[field], fresh[field], field);
    }
    assert.deepEqual(story.world.summary, fresh.world.summary);
  });
});

describe('update_story', () => {
  it('changes the fields given and keeps every field it does not know', async () => {
    const { store, ask } = await opened();
    const before = await onDisk(store, 'stories', 'story-a');
    const { isError, body } = await ask('update_story', {
      story_id: 'story-a',
      title: 'The Long Stair',
      mode: 'narrator',
      narrator: 'Slowly.',
      persona: { name: 'Ash' },
      style: { reply_length: 'long' },
      story_so_far: 'Ash climbed.',
      scan: { match_whole_words: true },
      extract_lore: true,
      prompt_order: ['scene', 'lore', 'story-so-far', 'persona'],
      auto_theme: true,
    });
    assert.equal(isError, false, body);
    assert.deepEqual(body.changed, [
      'title',
      'mode',
      'narrator',
      'persona',
      'style',
      'story_so_far',
      'scan',
      'extract_lore',
      'prompt_order',
      'auto_theme',
    ]);
    const after = await onDisk(store, 'stories', 'story-a');
    assert.equal(after.title, 'The Long Stair');
    assert.deepEqual(after.narrator, { useDefault: false, prompt: 'Slowly.' });
    assert.deepEqual(after.persona, { name: 'Ash', description: '' });
    assert.deepEqual(after.style, { dialogueOnOwnLine: true, replyLength: 'long' });
    assert.equal(after.world.storySoFar, 'Ash climbed.');
    assert.deepEqual(after.world.scan, { depth: 4, caseSensitive: false, matchWholeWords: true });
    assert.deepEqual(after.world.entries, before.world.entries);
    assert.deepEqual(after.promptOrder, ['scene', 'lore', 'story-so-far', 'persona']);
    assert.equal(after.autoTheme, true);
    assert.deepEqual(after.futureField, { from: 'a newer Lamplit' });
    assert.deepEqual(after.characters, before.characters);
    assert.notEqual(after.updatedAt, before.updatedAt);
  });

  it('hands an instruction back to the default with null, keeping the text', async () => {
    const { store, ask } = await opened();
    await ask('update_story', { story_id: 'story-a', closing_instruction: 'Mine.' });
    await ask('update_story', { story_id: 'story-a', closing_instruction: null });
    const after = await onDisk(store, 'stories', 'story-a');
    assert.deepEqual(after.world.summary, { useDefault: true, prompt: 'Mine.' });
  });
});

describe('characters and lore', () => {
  it('upsert_characters changes by id, adds without, and adding the same twice is one', async () => {
    const { store, ask } = await opened();
    const args = {
      story_id: 'story-a',
      characters: [
        { id: 'char-tobin', description: 'Her older brother.' },
        { name: 'Wren', description: 'A visitor.' },
      ],
    };
    const first = (await ask('upsert_characters', args)).body;
    assert.deepEqual(first.updated, ['char-tobin']);
    assert.equal(first.added.length, 1);
    const second = (await ask('upsert_characters', args)).body;
    assert.deepEqual(second.added, []);
    const story = await onDisk(store, 'stories', 'story-a');
    assert.deepEqual(
      story.characters.map((c) => [c.name, c.description]),
      [
        ['Mara', 'Keeps the light.'],
        ['Tobin', 'Her older brother.'],
        ['Wren', 'A visitor.'],
      ],
    );
    assert.equal('colour' in story.characters[2], false);
  });

  it('remove_characters removes them', async () => {
    const { store, ask } = await opened();
    const { body } = await ask('remove_characters', { story_id: 'story-a', ids: ['char-tobin'] });
    assert.deepEqual(body.removed, ['char-tobin']);
    const story = await onDisk(store, 'stories', 'story-a');
    assert.deepEqual(
      story.characters.map((c) => c.id),
      ['char-mara'],
    );
  });

  it('upsert_lore rewrites in place, appends the rest, and is harmless twice', async () => {
    const { store, ask } = await opened();
    await ask('upsert_lore', {
      story_id: 'story-a',
      entries: [{ id: 'lore-sea', case_sensitive: true }],
    });
    const args = {
      story_id: 'story-a',
      entries: [
        { id: 'lore-lamp', content: 'Never out, not once.', case_sensitive: null },
        { id: 'lore-sea', case_sensitive: null, keys: ['sea', 'tide'] },
        { title: 'The keeper', category: 'person', keys: ['keeper'], content: 'Old.' },
      ],
    };
    const first = (await ask('upsert_lore', args)).body;
    assert.deepEqual(first.updated, ['lore-lamp', 'lore-sea']);
    assert.equal(first.added.length, 1);
    assert.equal((await ask('upsert_lore', args)).body.added.length, 0);
    const { world } = await onDisk(store, 'stories', 'story-a');
    assert.deepEqual(
      world.entries.map((e) => e.title),
      ['The lamp', 'The sea', 'The keeper'],
    );
    assert.equal(world.entries[0].content, 'Never out, not once.');
    assert.equal('caseSensitive' in world.entries[1], false);
    assert.deepEqual(world.entries[1].keys, ['sea', 'tide']);
    assert.equal(world.entries[2].category, 'person');
  });

  it('remove_lore removes them', async () => {
    const { store, ask } = await opened();
    await ask('remove_lore', { story_id: 'story-a', ids: ['lore-lamp'] });
    const { world } = await onDisk(store, 'stories', 'story-a');
    assert.deepEqual(
      world.entries.map((e) => e.id),
      ['lore-sea'],
    );
  });
});

describe('update_chapter', () => {
  it('sets the scene and the title and nothing else', async () => {
    const { store, ask } = await opened();
    const before = await onDisk(store, 'chapters', 'chapter-1');
    await ask('update_chapter', {
      chapter_id: 'chapter-1',
      scene: 'The top of the stair.',
      title: '',
    });
    const after = await onDisk(store, 'chapters', 'chapter-1');
    assert.equal(after.scene, 'The top of the stair.');
    assert.equal(after.title, '');
    const moved = ['rev', 'updatedAt', 'scene', 'title'];
    assert.deepEqual(without(after, ...moved), without(before, ...moved));
    assert.equal(after.futureField, 'kept');
  });
});

describe('close_chapter', () => {
  it('saves the lore and the story so far, closes the chapter, and opens the next', async () => {
    const { store, ask } = await opened();
    const args = {
      chapter_id: 'chapter-1',
      story_so_far: '  Ash climbed the stair and met Mara and Tobin.  ',
      lore: [
        { id: 'lore-lamp', content: 'Lit by Mara.' },
        { title: 'The stair', keys: ['stair'], content: 'Ninety steps.' },
      ],
      next: { scene: 'The lamp room.', title: 'Light' },
    };
    const { isError, body } = await ask('close_chapter', args);
    assert.equal(isError, false, body);
    const story = await onDisk(store, 'stories', 'story-a');
    const closed = await onDisk(store, 'chapters', 'chapter-1');
    const next = await onDisk(store, 'chapters', body.next_chapter.id);
    assert.equal(story.world.storySoFar, 'Ash climbed the stair and met Mara and Tobin.');
    assert.equal(closed.status, 'closed');
    assert.equal(closed.summary, story.world.storySoFar);
    assert.deepEqual(
      story.world.entries.map((e) => e.title),
      ['The lamp', 'The sea', 'The stair'],
    );
    assert.equal(story.chapterCounter, 2);
    assert.equal(story.activeChapterId, next.id);
    assert.deepEqual(
      [next.number, next.scene, next.title, next.status, next.messages],
      [2, 'The lamp room.', 'Light', 'writing', []],
    );
    assert.deepEqual(shapeOf(next), shapeOf(chapterDocument('x', 2)));

    // Asked again, it finds everything done and does none of it twice.
    const again = await ask('close_chapter', args);
    assert.equal(again.isError, false, again.body);
    assert.equal(again.body.next_chapter.id, next.id);
    const chapters = (await store.list('chapters')).filter((c) => c.storyId === 'story-a');
    assert.equal(chapters.length, 2);
    const storyAgain = await onDisk(store, 'stories', 'story-a');
    assert.equal(storyAgain.rev, story.rev);
  });

  it('refuses a closed chapter, a blank summary, a blank next scene', async () => {
    const { ask } = await opened();
    await ask('close_chapter', { chapter_id: 'chapter-1', story_so_far: 'Done.' });
    const closed = await ask('close_chapter', { chapter_id: 'chapter-1', story_so_far: 'Other.' });
    assert.equal(closed.isError, true);
    assert.match(closed.body, /already closed/);
    const blank = await ask('close_chapter', { chapter_id: 'chapter-1', story_so_far: '   ' });
    assert.match(blank.body, /cannot be blank/);
    const scene = await ask('close_chapter', {
      chapter_id: 'chapter-1',
      story_so_far: 'Done.',
      next: { scene: '  ' },
    });
    assert.match(scene.body, /next\.scene/);
  });
});

describe('what no tool does', () => {
  it('leaves every prompt and response as it was, in order, after every write tool', async () => {
    const { store, ask } = await opened();
    const rows = writtenIn(await onDisk(store, 'chapters', 'chapter-1'));
    assert.deepEqual(rows, writtenIn({ messages: writtenRows() }));
    const untouched = async (tool) => {
      const now = writtenIn(await onDisk(store, 'chapters', 'chapter-1'));
      assert.deepEqual(now, rows, `${tool} changed a prompt or a response`);
    };
    const calls = [
      ['create_story', { title: 'Other', opening: { scene: 'Elsewhere.' }, make_active: false }],
      ['update_story', { story_id: 'story-a', title: 'Renamed', story_so_far: 'Changed.' }],
      ['update_story', { story_id: 'story-a', roleplay: { active_character_id: 'char-tobin' } }],
      [
        'upsert_characters',
        { story_id: 'story-a', characters: [{ id: 'char-mara', enabled: false }] },
      ],
      ['upsert_characters', { story_id: 'story-a', characters: [{ name: 'Wren' }] }],
      ['remove_characters', { story_id: 'story-a', ids: ['char-mara'] }],
      ['upsert_lore', { story_id: 'story-a', entries: [{ title: 'New', content: 'Thing.' }] }],
      ['remove_lore', { story_id: 'story-a', ids: ['lore-sea'] }],
      ['update_chapter', { chapter_id: 'chapter-1', scene: 'New scene.', title: 'New' }],
      [
        'close_chapter',
        { chapter_id: 'chapter-1', story_so_far: 'All of it.', next: { scene: 'On.' } },
      ],
    ];
    const tools = new Set();
    for (const [tool, args] of calls) {
      const { isError, body } = await ask(tool, args);
      assert.equal(isError, false, `${tool}: ${body}`);
      tools.add(tool);
      await untouched(tool);
    }
    assert.equal(tools.size, 8, 'every write tool ran');
    // The cast changes did file their records — the one row a tool may write.
    const casts = (await onDisk(store, 'chapters', 'chapter-1')).messages.filter(
      (m) => m.kind === 'cast',
    );
    assert.equal(casts.length, 2);
  });

  it('never returns or changes the API key', async () => {
    const { store, ask } = await opened();
    await ask('create_story', { title: KEY, opening: { scene: 'x' } });
    const settings = await onDisk(store, 'settings', 'settings');
    assert.equal(settings.connection.apiKey, KEY);
    assert.ok(said.length > 10);
    for (const text of said) assert.equal(text.includes(KEY), false, text.slice(0, 200));
  });
});

describe('refusals', () => {
  it('turns away bad values before anything is written, each in a sentence', async () => {
    const { store, ask } = await opened();
    const before = await onDisk(store, 'stories', 'story-a');
    const refused = [
      ['update_story', { story_id: 'story-a', mode: 'novel' }, /mode: Invalid option/],
      [
        'update_story',
        { story_id: 'story-a', prompt_order: ['scene', 'scene', 'lore', 'persona'] },
        /prompt_order must name each of persona, story-so-far, lore, scene exactly once/,
      ],
      [
        'update_story',
        { story_id: 'story-a', prompt_order: ['scene', 'lore'] },
        /prompt_order must name each/,
      ],
      ['update_story', { story_id: 'story-nope', title: 'x' }, /no story with id story-nope/],
      ['update_story', { story_id: '../settings', title: 'x' }, /no story with id/],
      [
        'update_story',
        { story_id: 'story-a', roleplay: { active_character_id: 'char-nobody' } },
        /no character with id char-nobody/,
      ],
      ['update_story', { story_id: 'story-a' }, /Nothing to change/],
      [
        'upsert_characters',
        { story_id: 'story-a', characters: [{ id: 'char-ghost', name: 'G' }] },
        /no character with id char-ghost/,
      ],
      [
        'upsert_characters',
        { story_id: 'story-a', characters: [{ description: 'x' }] },
        /needs a name/,
      ],
      ['remove_lore', { story_id: 'story-a', ids: ['lore-lamp', 'lore-ghost'] }, /lore-ghost/],
      ['upsert_lore', { story_id: 'story-a', entries: [{ id: 'lore-ghost' }] }, /lore-ghost/],
      ['upsert_lore', { story_id: 'story-a', entries: [{ content: 'x' }] }, /needs a title/],
      [
        'update_story',
        { story_id: 'story-a', title: 'x'.repeat(LIMITS.title + 1) },
        /title: Too big/,
      ],
      [
        'upsert_lore',
        { story_id: 'story-a', entries: [{ title: 'x', content: 'y'.repeat(LIMITS.text + 1) }] },
        /content: Too big/,
      ],
      ['update_chapter', { chapter_id: 'chapter-1', scene: '   ' }, /scene cannot be blank/],
      ['update_chapter', { chapter_id: 'chapter-1', scene: '' }, /scene: Too small/],
      ['update_chapter', { chapter_id: 'chapter-ghost', title: 'x' }, /no chapter with id/],
      ['create_story', { title: 'x', opening: { scene: '  ' } }, /opening\.scene/],
      ['create_story', { title: 'x' }, /opening: Invalid input/],
    ];
    for (const [tool, args, said] of refused) {
      const answer = await ask(tool, args);
      assert.equal(
        answer.isError,
        true,
        `${tool} ${JSON.stringify(args).slice(0, 80)} was accepted`,
      );
      assert.match(answer.text, said, `${tool}: ${answer.text}`);
    }
    const after = await onDisk(store, 'stories', 'story-a');
    assert.deepEqual(after, before);
    assert.deepEqual((await store.list('stories')).length, 1);
  });
});

describe('the instructions', () => {
  it('say both workflows and the rule, within what Claude Code reads', () => {
    assert.ok(INSTRUCTIONS.length <= 4096, `${INSTRUCTIONS.length} characters`);
    assert.match(
      INSTRUCTIONS,
      /you configure the story; you never write a prompt or a response, and no tool lets you/i,
    );
    assert.match(INSTRUCTIONS, /Seeding a story/);
    assert.match(INSTRUCTIONS, /Closing a chapter, in order/);
    assert.match(INSTRUCTIONS, /mid-turn/);
  });
});

// -- edits.js on its own, over a store that will not cooperate ------------------

/** edits.js over a seeded folder, through a double of its store. */
async function editsOver(prefix) {
  const folder = await seeded(prefix);
  const double = new StoreDouble(folder.store);
  const lines = [];
  const edits = createEdits({ store: double, log: (line) => lines.push(line) });
  return { ...folder, double, edits, lines };
}

describe('a document the window keeps changing', () => {
  it('is read again and the change applied again, and the window’s change is kept', async () => {
    const { store, double, edits } = await editsOver('lamplit-mcp-conflict-');
    let left = 2;
    double.meanwhile = async (collection, id) => {
      if (collection !== 'stories' || left-- <= 0) return;
      const current = await store.read(collection, id);
      await store.write(collection, id, {
        ...current,
        persona: { name: `Window ${left}`, description: '' },
      });
    };
    const answer = await edits.updateStory({ story_id: 'story-a', story_so_far: 'Mine.' });
    assert.equal(answer.saved, true);
    const story = await store.read('stories', 'story-a');
    assert.equal(story.world.storySoFar, 'Mine.');
    assert.equal(story.persona.name, 'Window 0');
    assert.equal(double.writes.length, 3);
  });

  it(`gives up after ${TRIES} tries, in a sentence, having changed nothing`, async () => {
    const { store, double, edits } = await editsOver('lamplit-mcp-conflict-');
    double.meanwhile = async (collection, id) => {
      const current = await store.read(collection, id);
      await store.write(collection, id, { ...current, touched: Math.random() });
    };
    await assert.rejects(
      edits.updateStory({ story_id: 'story-a', story_so_far: 'Mine.' }),
      (error) =>
        error instanceof Refusal &&
        /kept changing in Lamplit .*3 tries.*read it again and repeat/.test(error.message),
    );
    assert.equal(
      (await store.read('stories', 'story-a')).world.storySoFar,
      'Ash came to the lighthouse.',
    );
  });
});

describe('close_chapter when the disk gives out part way', () => {
  const args = {
    chapter_id: 'chapter-1',
    story_so_far: 'The whole story, rewritten.',
    lore: [{ title: 'The stair', content: 'Ninety steps.' }],
    next: { scene: 'The lamp room.' },
  };

  async function finished(store) {
    const story = await store.read('stories', 'story-a');
    const chapters = (await store.list('chapters')).filter((c) => c.storyId === 'story-a');
    const next = chapters.find((c) => c.id === story.activeChapterId);
    assert.equal(chapters.length, 2, 'one next chapter, not two');
    assert.equal(story.chapterCounter, 2);
    assert.equal(next.number, 2);
    assert.equal(next.scene, 'The lamp room.');
    assert.equal(story.world.storySoFar, args.story_so_far);
    assert.equal(story.world.entries.filter((e) => e.title === 'The stair').length, 1);
    const closed = await store.read('chapters', 'chapter-1');
    assert.equal(closed.status, 'closed');
    assert.equal(closed.summary, args.story_so_far);
    assert.deepEqual(writtenIn(closed), writtenIn({ messages: writtenRows() }));
  }

  it('at step 2: says the story landed and the chapter did not, and a second call finishes', async () => {
    const { store, double, edits } = await editsOver('lamplit-mcp-close2-');
    double.fails = (collection, id) => collection === 'chapters' && id === 'chapter-1';
    await assert.rejects(
      edits.closeChapter(args),
      (error) =>
        error instanceof Refusal &&
        /only partly closed: the story so far and the lore were saved, but chapter 1 .* could not be marked closed/.test(
          error.message,
        ) &&
        /Call close_chapter again with the same arguments/.test(error.message),
    );
    assert.equal((await store.read('chapters', 'chapter-1')).status, 'writing');
    double.fails = null;
    const done = await edits.closeChapter(args);
    assert.equal(done.next_chapter.number, 2);
    await finished(store);
  });

  it('at step 3: says the chapter is closed and the next was not made, and a second call finishes', async () => {
    const { store, double, edits } = await editsOver('lamplit-mcp-close3-');
    double.fails = (collection, id) => collection === 'chapters' && id !== 'chapter-1';
    await assert.rejects(
      edits.closeChapter(args),
      (error) =>
        error instanceof Refusal &&
        /the story so far and the lore were saved, and chapter 1 .* is closed, but chapter 2 could not be made/.test(
          error.message,
        ),
    );
    double.fails = null;
    await edits.closeChapter(args);
    await finished(store);
    // And a third call, with everything done, writes nothing at all.
    const writes = double.writes.length;
    await edits.closeChapter(args);
    assert.equal(double.writes.length, writes);
  });

  it('at step 1: nothing landed, and says so as the plain failure it is', async () => {
    const { store, double, edits } = await editsOver('lamplit-mcp-close1-');
    double.fails = (collection) => collection === 'stories';
    await assert.rejects(edits.closeChapter(args), /disk is full/);
    assert.equal((await store.read('chapters', 'chapter-1')).status, 'writing');
    double.fails = null;
    await edits.closeChapter(args);
    await finished(store);
  });
});

describe('the journal', () => {
  it('keeps a copy before each write, under the backups folder, by document', async () => {
    const { ask, backupsDir } = await opened();
    await ask('update_story', { story_id: 'story-a', title: 'One' });
    await ask('update_chapter', { chapter_id: 'chapter-1', title: 'Two' });
    const names = await readdir(join(backupsDir, 'agent'));
    assert.ok(
      names.some((n) => /^stories-story-a-\d{4}-\d{2}-\d{2}T[\d-]+Z\.json$/.test(n)),
      names,
    );
    assert.ok(
      names.some((n) => n.startsWith('chapters-chapter-1-')),
      names,
    );
    const copy = JSON.parse(
      await readFile(
        join(
          backupsDir,
          'agent',
          names.find((n) => n.startsWith('stories-')),
        ),
        'utf8',
      ),
    );
    assert.equal(copy.title, 'The Stair');
  });

  it(`keeps the newest ${KEEP} per document and blanks the key in the settings`, async () => {
    const { backupsDir } = await seeded('lamplit-mcp-journal-');
    let at = Date.parse('2026-11-30T10:00:00.000Z');
    const journal = createJournal({ backupsDir, log: () => {}, clock: () => at });
    for (let i = 0; i < KEEP + 5; i++) {
      at += 1000;
      await journal.keep('stories', 'story-a', { title: `v${i}` });
    }
    await journal.keep('stories', 'story-b', { title: 'other' });
    await journal.keep('settings', 'settings', { connection: { apiKey: KEY, model: 'm' } });
    const names = (await readdir(join(backupsDir, 'agent'))).sort();
    const mine = names.filter((n) => n.startsWith('stories-story-a-'));
    assert.equal(mine.length, KEEP);
    const oldest = JSON.parse(await readFile(join(backupsDir, 'agent', mine[0]), 'utf8'));
    assert.equal(oldest.title, 'v5');
    assert.equal(names.filter((n) => n.startsWith('stories-story-b-')).length, 1);
    const settings = names.find((n) => n.startsWith('settings-'));
    const text = await readFile(join(backupsDir, 'agent', settings), 'utf8');
    assert.equal(text.includes(KEY), false);
    assert.equal(JSON.parse(text).connection.model, 'm');
    // Windows will make a file of every one of these names.
    for (const name of names) assert.doesNotMatch(name, /[:<>"|?*]/);
  });

  it('logs a copy it could not keep, and the write goes ahead', async () => {
    const { root } = await seeded('lamplit-mcp-journal-');
    const lines = [];
    // A file where the folder should be: nothing can be made under it.
    const { writeFile } = await import('node:fs/promises');
    await writeFile(join(root, 'not-a-folder'), 'x');
    const journal = createJournal({
      backupsDir: join(root, 'not-a-folder'),
      log: (l) => lines.push(l),
    });
    await journal.keep('stories', 'story-a', { title: 'x' });
    assert.equal(lines.length, 1);
    assert.match(lines[0], /could not keep a copy of stories\/story-a.*went ahead without one/);
  });
});
