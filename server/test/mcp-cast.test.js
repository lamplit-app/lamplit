import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { castState, withCastRecord } from '../../wire/cast.mjs';
import { createEdits } from '../src/mcp/edits.js';
import { Refusal } from '../src/mcp/library.js';
import { StoreDouble, seeded, without, writtenIn, writtenRows } from './mcp-fixtures.js';

/**
 * The one row a tool may write into a chapter: the record of a change of cast.
 *
 * Filed by the same rules the window files it by, because it is the same
 * function — `withCastRecord` on the wire — and these cases are the ones
 * `ChapterStore.setActiveCharacter`, `setCharacterEnabled` and `recordCast`
 * are held to: one record at the end saying the cast now and as it was; two
 * changes with nothing between them are one record that keeps the older
 * `was`; a change undone is none; an empty chapter gets none; adding or
 * removing somebody files none.
 *
 * On `edits.js` directly, over a real store: none of this needs a socket.
 */

/** A seeded folder, with the chapter's rows ending on a prompt rather than on the seed's cast row. */
async function under(way = writtenRows()) {
  const folder = await seeded('lamplit-mcp-cast-');
  const chapter = await folder.store.read('chapters', 'chapter-1');
  await folder.store.write('chapters', 'chapter-1', { ...chapter, messages: way });
  const double = new StoreDouble(folder.store);
  return { ...folder, double, edits: createEdits({ store: double, log: () => {} }) };
}

const rowsOf = async (store) => (await store.read('chapters', 'chapter-1')).messages;
/** The records filed here: not the one the seed carries mid-chapter (`c0`). */
const castRows = async (store) =>
  (await rowsOf(store)).filter((m) => m.kind === 'cast' && m.id !== 'c0');

/** A record without the two things no two records share: an id and a moment. */
const bare = (record) => without(record, 'id', 'createdAt');

describe('a character switched in or out mid-chapter', () => {
  it('files one record at the end, with the cast as it stands and as it stood', async () => {
    const { store, edits } = await under();
    const before = await rowsOf(store);
    const answer = await edits.upsertCharacters({
      story_id: 'story-a',
      characters: [{ id: 'char-tobin', enabled: false }],
    });
    assert.equal(answer.cast_record, 'filed');
    const rows = await rowsOf(store);
    assert.equal(rows.length, before.length + 1);
    assert.deepEqual(rows.slice(0, -1), before);
    const record = rows.at(-1);
    assert.equal(record.kind, 'cast');
    assert.equal(record.role, 'system');
    assert.equal(record.content, '');
    assert.deepEqual(record.cast, {
      activeCharacterId: 'char-mara',
      enabled: ['char-mara'],
      was: { activeCharacterId: 'char-mara', enabled: ['char-mara', 'char-tobin'] },
    });
  });

  it('is byte for byte the row withCastRecord makes for the same inputs', async () => {
    const { store, edits } = await under();
    const storyBefore = await store.read('stories', 'story-a');
    const rowsBefore = await rowsOf(store);
    await edits.upsertCharacters({
      story_id: 'story-a',
      characters: [{ id: 'char-mara', enabled: false }],
    });
    const storyAfter = await store.read('stories', 'story-a');
    const expected = withCastRecord(rowsBefore, storyAfter, castState(storyBefore));
    const filed = await rowsOf(store);
    assert.equal(filed.length, expected.length);
    assert.deepEqual(filed.slice(0, -1), expected.slice(0, -1));
    assert.deepEqual(bare(filed.at(-1)), bare(expected.at(-1)));
    assert.deepEqual(Object.keys(filed.at(-1)), Object.keys(expected.at(-1)));
    assert.match(filed.at(-1).id, /^[0-9a-f-]{36}$/);
  });

  it('a second change with nothing between replaces the record and keeps the older was', async () => {
    const { store, edits } = await under();
    await edits.upsertCharacters({
      story_id: 'story-a',
      characters: [{ id: 'char-tobin', enabled: false }],
    });
    const first = (await castRows(store)).at(-1);
    await edits.updateStory({
      story_id: 'story-a',
      roleplay: { active_character_id: 'char-tobin' },
    });
    const casts = await castRows(store);
    assert.equal(casts.length, 1, 'one record for the two changes');
    assert.notEqual(casts[0].id, first.id);
    assert.deepEqual(casts[0].cast.was, first.cast.was);
    // Tobin is named but out of the scene, so the first one in it is played.
    assert.deepEqual(casts[0].cast.activeCharacterId, 'char-mara');
  });

  it('switched out and back in leaves no record at all', async () => {
    const { store, edits } = await under();
    const before = await rowsOf(store);
    await edits.upsertCharacters({
      story_id: 'story-a',
      characters: [{ id: 'char-tobin', enabled: false }],
    });
    const answer = await edits.upsertCharacters({
      story_id: 'story-a',
      characters: [{ id: 'char-tobin', enabled: true }],
    });
    assert.match(answer.cast_record, /^none \(this undid the change before it/);
    assert.deepEqual(await rowsOf(store), before);
  });

  it('changing who is played files a record; naming the same one again files nothing', async () => {
    const { store, double, edits } = await under();
    const answer = await edits.updateStory({
      story_id: 'story-a',
      roleplay: { active_character_id: 'char-tobin' },
    });
    assert.equal(answer.cast_record, 'filed');
    const [record] = await castRows(store);
    assert.deepEqual(record.cast, {
      activeCharacterId: 'char-tobin',
      enabled: ['char-mara', 'char-tobin'],
      was: { activeCharacterId: 'char-mara', enabled: ['char-mara', 'char-tobin'] },
    });
    const writes = double.writes.length;
    const again = await edits.updateStory({
      story_id: 'story-a',
      roleplay: { active_character_id: 'char-tobin' },
    });
    assert.equal('cast_record' in again, false);
    assert.equal(double.writes.length, writes, 'nothing to write');
  });
});

describe('when nothing is filed', () => {
  it('an empty chapter gets no record, and the story still changes', async () => {
    const { store, edits } = await under([]);
    const answer = await edits.upsertCharacters({
      story_id: 'story-a',
      characters: [{ id: 'char-tobin', enabled: false }],
    });
    assert.match(answer.cast_record, /none/);
    assert.deepEqual(await rowsOf(store), []);
    const story = await store.read('stories', 'story-a');
    assert.equal(story.characters[1].enabled, false);
  });

  it('adding or removing a character files nothing, as in the app', async () => {
    const { store, edits } = await under();
    const before = await rowsOf(store);
    const added = await edits.upsertCharacters({
      story_id: 'story-a',
      characters: [{ name: 'Wren', description: 'A visitor.' }],
    });
    assert.equal('cast_record' in added, false);
    await edits.removeCharacters({ story_id: 'story-a', ids: ['char-tobin'] });
    assert.deepEqual(await rowsOf(store), before);
  });

  it('an edit to a character’s words files nothing, even alongside a flip', async () => {
    const { store, edits } = await under();
    await edits.upsertCharacters({
      story_id: 'story-a',
      characters: [
        { id: 'char-mara', description: 'Older now.' },
        { name: 'Wren' },
        { id: 'char-tobin', enabled: false },
      ],
    });
    const [record] = await castRows(store);
    const wren = (await store.read('stories', 'story-a')).characters[2];
    // The newcomer was there before the flip and is there after it: the
    // record says only what the flip did.
    assert.deepEqual(record.cast.was.enabled, ['char-mara', 'char-tobin', wren.id]);
    assert.deepEqual(record.cast.enabled, ['char-mara', wren.id]);
  });
});

describe('a record that cannot be filed', () => {
  it('says the cast changed and the record was not filed, with the story saved', async () => {
    const { store, double, edits } = await under();
    const before = await rowsOf(store);
    // The window writes the chapter every time this tries to: three conflicts.
    double.meanwhile = async (collection, id) => {
      if (collection !== 'chapters') return;
      const current = await store.read(collection, id);
      await store.write(collection, id, { ...current, palette: `p${Math.random()}` });
    };
    await assert.rejects(
      edits.upsertCharacters({
        story_id: 'story-a',
        characters: [{ id: 'char-tobin', enabled: false }],
      }),
      (error) =>
        error instanceof Refusal &&
        /^The cast changed and the story is saved, but the record of the change could not be filed in chapter 1/.test(
          error.message,
        ),
    );
    assert.equal((await store.read('stories', 'story-a')).characters[1].enabled, false);
    assert.deepEqual(writtenIn({ messages: await rowsOf(store) }), writtenIn({ messages: before }));
    assert.equal((await castRows(store)).length, 0, 'only the seed’s own record');
  });
});
