import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { castState, withCastRecord } from '../../wire/cast.mjs';
import {
  DEFAULT_STORY_TITLE,
  chapterDocument,
  character,
  loreEntry,
  storyDocument,
} from '../../wire/documents.mjs';

/**
 * The wire's factories, from Node's side of it.
 *
 * The app's specs hold the shapes to the app's models; what this checks is
 * that the same files run here at all — no import that only resolves in a
 * bundle, no global only a browser has — and that what they make in Node is a
 * document the app would recognise, before anything on the server makes one.
 */
describe('the wire’s documents, in Node', () => {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  it('makes a story with every field the app reads', () => {
    const story = storyDocument();
    assert.match(story.id, UUID);
    assert.equal(story.title, DEFAULT_STORY_TITLE);
    assert.deepEqual(Object.keys(story), [
      'id',
      'title',
      'createdAt',
      'updatedAt',
      'mode',
      'narrator',
      'characters',
      'roleplay',
      'persona',
      'style',
      'world',
      'activeChapterId',
      'chapterCounter',
      'autoTheme',
    ]);
    assert.deepEqual(Object.keys(story.world), [
      'storySoFar',
      'summary',
      'entries',
      'scan',
      'extractLore',
    ]);
  });

  it('fills in what a caller leaves out, and leaves alone what it gives', () => {
    const story = storyDocument({
      title: 'The Lantern Fair',
      roleplay: { casting: 'one-at-a-time' },
      characters: [{ name: 'Nell' }],
      world: { entries: [{ title: 'The fair', category: 'place' }] },
    });
    assert.equal(story.title, 'The Lantern Fair');
    assert.deepEqual(story.roleplay, {
      casting: 'one-at-a-time',
      activeCharacterId: '',
      instruction: { useDefault: true, prompt: '' },
    });
    assert.equal(story.characters[0].enabled, true);
    assert.equal('colour' in story.characters[0], false);
    assert.equal(story.world.entries[0].alwaysOn, false);
  });

  it('does not let a field given as undefined overwrite its default', () => {
    assert.equal(storyDocument({ title: undefined }).title, DEFAULT_STORY_TITLE);
    assert.equal(character({ enabled: undefined }).enabled, true);
    assert.equal(loreEntry({ category: undefined }).category, 'fact');
  });

  it('makes a chapter being written, with nothing in it', () => {
    const chapter = chapterDocument('story-1', 2, 'The river at dawn.');
    assert.match(chapter.id, UUID);
    assert.equal(chapter.status, 'writing');
    assert.equal(chapter.scene, 'The river at dawn.');
    assert.deepEqual(chapter.messages, []);
  });

  it('files a cast record in Node, carrying the cast as it was', () => {
    const before = storyDocument({ characters: [{ id: 'nell', name: 'Nell' }] });
    const was = castState(before);
    const after = { ...before, characters: [{ ...before.characters[0], enabled: false }] };
    const rows = withCastRecord([], after, was);
    assert.equal(rows.length, 1);
    assert.match(rows[0].id, UUID);
    assert.equal(rows[0].kind, 'cast');
    assert.deepEqual(rows[0].cast, {
      activeCharacterId: '',
      enabled: [],
      was: { activeCharacterId: 'nell', enabled: ['nell'] },
    });
  });
});
