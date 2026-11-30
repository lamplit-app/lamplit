import { describe, expect, it, vi } from 'vitest';
import {
  CASTINGS,
  LORE_CATEGORIES,
  MOVABLE_BLOCKS,
  REPLY_LENGTHS,
  STORY_MODES,
  chapterDocument,
  storyDocument,
} from '@wire/documents';
import {
  BlockId,
  LoreCategory,
  ReplyLength,
  RoleplayCasting,
  Story,
  StoryMode,
} from '../core/models';
import { newId, normaliseChapter, normaliseStory } from './documents';

/**
 * What a document read off the disk is turned into before anything sees it.
 *
 * Everything here is about a file this build did not write: one from an older
 * version, or one written mid-stream and reloaded. The prompt the messages go
 * on to make is the prompt builder's spec; this is the reading of the file.
 */

describe('normaliseChapter', () => {
  /**
   * A reload mid-stream would otherwise restore a message stuck at "typing",
   * so a message with nothing in it is dropped — and a direction counts as
   * something in it. The author's voice is stored apart from the prose, and a
   * message that is nothing but a direction is a message all the same.
   */
  it('keeps a message whose only content is a direction', () => {
    const stored = {
      id: 'c1',
      storyId: 's1',
      number: 1,
      messages: [
        {
          id: 'm1',
          role: 'user' as const,
          content: '',
          direction: 'The storm arrives tonight.',
          createdAt: '',
        },
        { id: 'm2', role: 'user' as const, content: '', createdAt: '' },
      ],
    };

    // A document as it comes off disk, which is what the signature says it
    // takes: everything the chapter has not got yet is filled in from
    // `newChapter`, so the fixture is only the fields the case is about.
    const messages = normaliseChapter(stored).messages;
    expect(messages.map((m) => m.id)).toEqual(['m1']);
  });
});

/**
 * `roleplay` is the one field merged a level deeper than the rest, because the
 * instruction above the cast arrived after the casting did: a story written
 * between the two has a `roleplay` with a casting in it and no instruction, and
 * a shallow spread would leave it without one.
 */
describe('normaliseStory', () => {
  it('gives a story cast before there was an instruction the default one', () => {
    const story = normaliseStory({
      id: 's1',
      mode: 'roleplay',
      roleplay: { casting: 'one-at-a-time', activeCharacterId: 'nell' },
    } as Partial<Story>);

    expect(story.roleplay.instruction).toEqual({ useDefault: true, prompt: '' });
    // And the casting it did answer is untouched.
    expect(story.roleplay.casting).toBe('one-at-a-time');
    expect(story.roleplay.activeCharacterId).toBe('nell');
  });

  it('does the same for a story with no roleplay block at all', () => {
    const story = normaliseStory({ id: 's2', mode: 'roleplay' });
    expect(story.roleplay).toEqual({
      casting: 'ensemble',
      activeCharacterId: '',
      instruction: { useDefault: true, prompt: '' },
    });
  });

  it('keeps the writer’s own instruction when the document carries one', () => {
    const story = normaliseStory({
      id: 's3',
      roleplay: {
        casting: 'ensemble',
        activeCharacterId: '',
        instruction: { useDefault: false, prompt: 'Play them as three ghosts.' },
      },
    });
    expect(story.roleplay.instruction).toEqual({
      useDefault: false,
      prompt: 'Play them as three ghosts.',
    });
  });
});

/**
 * A phone reaches Lamplit over plain HTTP, and a browser withholds
 * `crypto.randomUUID` from a page that did — so the first id the phone needed
 * used to be a thrown TypeError and a blank page. The fallback has to be a
 * UUID all the same: the server files documents by id, and a reader who moves
 * between two devices is filing into the same folder from both.
 */
describe('newId', () => {
  const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  it('is a v4 UUID where the browser has randomUUID', () => {
    expect(newId()).toMatch(V4);
  });

  it('is a v4 UUID where the browser withholds it, as a phone on plain HTTP does', () => {
    // A `crypto` with the one method a page over plain HTTP still has.
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
    try {
      const ids = new Set(Array.from({ length: 50 }, () => newId()));
      for (const id of ids) expect(id).toMatch(V4);
      expect(ids.size).toBe(50);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

/**
 * The wire's factories and this file's readers are two halves of one shape:
 * the server makes a document with the first, the app opens it with the
 * second. Reading has to be a no-op on what making produced — anything the
 * reader filled in or dropped is a field the two disagree about, and a story
 * made on the server would change the first time the app saved it. The one
 * thing reading adds on purpose is a character's colour, which is the app's
 * to give.
 */
describe('a document made on the wire, read by the app', () => {
  const uncoloured = (story: Story) => ({
    ...story,
    characters: story.characters.map(({ colour: _colour, ...rest }) => rest),
  });

  it('reads a story made from nothing back as it was made', () => {
    const made = storyDocument();
    const read = normaliseStory(structuredClone(made));
    expect(uncoloured(read)).toEqual(made);
  });

  it('reads a story made from every field back as it was made', () => {
    const made = storyDocument({
      id: 'story-1',
      title: 'The Lantern Fair',
      createdAt: '2026-11-01T10:00:00.000Z',
      updatedAt: '2026-11-02T10:00:00.000Z',
      mode: 'roleplay',
      narrator: { useDefault: false, prompt: 'Tell it as a ballad.' },
      characters: [
        { id: 'nell', name: 'Nell', description: 'A lamplighter.', enabled: true },
        { name: 'Owen', description: 'Her brother.', enabled: false },
      ],
      roleplay: {
        casting: 'one-at-a-time',
        activeCharacterId: 'nell',
        instruction: { useDefault: false, prompt: 'Play one voice at a time.' },
      },
      persona: { name: 'Ada', description: 'A traveller.' },
      style: { dialogueOnOwnLine: false, replyLength: 'long' },
      world: {
        storySoFar: 'Ada arrived at the fair at dusk.',
        summary: { useDefault: false, prompt: 'Keep it to a paragraph.' },
        entries: [
          {
            id: 'fair',
            title: 'The fair',
            category: 'place',
            keys: ['fair', 'lanterns'],
            content: 'Held once a year on the river.',
            enabled: true,
            alwaysOn: true,
            caseSensitive: true,
            matchWholeWords: true,
          },
          { title: 'The toll', keys: ['toll'], content: 'A penny a lantern.' },
        ],
        scan: { depth: 8, caseSensitive: true, matchWholeWords: true },
        extractLore: true,
      },
      activeChapterId: 'chapter-1',
      chapterCounter: 3,
      promptOrder: ['scene', 'lore', 'story-so-far', 'persona'],
      autoTheme: true,
    });

    // Everything given is kept, and what was not is filled in.
    expect(made.characters[1]?.id).toMatch(/[0-9a-f-]{36}/);
    expect(made.world.entries[1]?.category).toBe('fact');

    const read = normaliseStory(structuredClone(made));
    expect(read.characters.every((c) => c.colour)).toBe(true);
    expect(uncoloured(read)).toEqual(made);
  });

  it('reads a chapter made from the least it needs back as it was made', () => {
    const made = chapterDocument('story-1', 1);
    expect(normaliseChapter(structuredClone(made))).toEqual(made);
  });

  it('reads a chapter made from every argument back as it was made', () => {
    const made = chapterDocument('story-1', 4, 'The river at dawn.', 'Low water');
    expect(normaliseChapter(structuredClone(made))).toEqual(made);
  });
});

/**
 * The wire lists every value a closed field may hold, for a server to check
 * what it is given against; the app's models say the same as unions. These
 * fail to compile, not to run, when the two stop agreeing.
 */
describe('the wire’s enumerations', () => {
  type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

  it('are the app’s unions, value for value', () => {
    const agree: [
      Same<(typeof STORY_MODES)[number], StoryMode>,
      Same<(typeof CASTINGS)[number], RoleplayCasting>,
      Same<(typeof REPLY_LENGTHS)[number], ReplyLength>,
      Same<(typeof LORE_CATEGORIES)[number], LoreCategory>,
      Same<(typeof MOVABLE_BLOCKS)[number] | 'mode' | 'style' | 'author', BlockId>,
    ] = [true, true, true, true, true];
    expect(agree.every(Boolean)).toBe(true);
  });
});
