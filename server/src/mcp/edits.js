import { castState, withCastRecord } from '../../../wire/cast.mjs';
import { SETTINGS_ID, revisionOf } from '../../../wire/contract.mjs';
import {
  MOVABLE_BLOCKS,
  chapterDocument,
  character,
  loreEntry,
  newId,
  now,
  storyDocument,
} from '../../../wire/documents.mjs';
import { defaultLog } from '../log.js';
import { isId } from '../store.js';
import { Refusal } from './library.js';

/**
 * Every write the agent door makes, and the rules every one of them keeps.
 *
 * **One way to change a document.** `update` reads it, hands it to a pure
 * change, and writes what comes back with the `rev` it read — the same guard
 * the open window writes through (`store/persistence.ts`). A document that
 * moved in between is refused by the store and handed back as it now stands;
 * the change is applied again to that, up to {@link TRIES} times, and then the
 * agent is told in a sentence. The document read is spread first, so a field
 * this code has never heard of — one a newer app wrote — is written back as it
 * was found. A copy of what was there goes to the journal before every write.
 *
 * **No prompt and no response is ever written.** A chapter's rows are the
 * writer's and the narration model's, and nothing here may add, edit, reorder
 * or delete one. That is not a promise each tool keeps but a shape: there are
 * exactly two writers of an existing chapter, `patchChapter`, which copies
 * `scene`, `title`, `status` and `summary` and nothing else, and
 * `fileCastRecord`, which hands the rows to `withCastRecord` on the wire — the
 * function the app itself files a change of cast with — and writes back what
 * it returns. A new chapter is made by `chapterDocument`, which has no rows to
 * give it. A test runs every tool against a chapter with rows in it and holds
 * every row to what it was.
 *
 * **Several documents are several writes.** The store has no transaction, so
 * a tool that writes more than one says, when a later write fails, exactly
 * which earlier ones landed, and is written so that calling it again with the
 * same arguments finishes the job without doing any of it twice.
 */

/** How many times a change is tried against a document that keeps moving. */
export const TRIES = 3;

/** What a chapter patch may carry. `messages` is not among them, and never will be. */
const CHAPTER_FIELDS = /** @type {const} */ (['scene', 'title', 'status', 'summary']);

/**
 * @param {object} options
 * @param {{ read: Function, list: Function, write: Function, remove: Function }} options.store
 * @param {{ keep: (collection: string, id: string, document: unknown) => Promise<void> }} [options.journal]
 * @param {import('../log.js').Log} [options.log]
 */
export function createEdits({ store, journal = { keep: async () => {} }, log = defaultLog }) {
  // -- the one way to change a document ---------------------------------------

  /**
   * Reads, changes, writes conditionally; tries again on a conflict.
   *
   * `apply` gets the document as it stands and returns the top-level fields to
   * change, or null for nothing to do. It may run more than once — once per
   * try — so it must be pure, and anything it learns about the document it
   * learns again each time.
   *
   * @param {string} collection
   * @param {string} id
   * @param {(current: Record<string, any>) => Record<string, any> | null} apply
   * @param {{ tool: string, missing: string, stamp?: boolean }} how
   * @returns {Promise<{ document: Record<string, any>, wrote: boolean }>}
   */
  async function update(collection, id, apply, { tool, missing, stamp = true }) {
    let current = await store.read(collection, id);
    for (let tries = 1; ; tries++) {
      if (!isRecord(current)) throw new Refusal(missing);
      const patch = apply(current);
      if (patch === null) return { document: current, wrote: false };
      // The settings have no `updatedAt`, and a field the app never wrote is
      // not one to start writing for it.
      const next = { ...current, ...patch, ...(stamp ? { updatedAt: now() } : {}) };
      if (sameApartFromTime(current, next)) return { document: current, wrote: false };
      await journal.keep(collection, id, current);
      const result = await store.write(collection, id, next, revisionOf(current));
      if (result.ok) {
        log(`agent door: ${tool} wrote ${collection}/${id} (${titleOf(collection, next)})`);
        return { document: { ...next, rev: result.rev }, wrote: true };
      }
      if (tries >= TRIES) {
        throw new Refusal(
          `${describe(collection, current)} kept changing in Lamplit while this was being saved ` +
            `(${TRIES} tries), so nothing was changed; read it again and repeat the call.`,
        );
      }
      current = result.document;
    }
  }

  /**
   * A document that must not exist yet. `''` is the revision of nothing, so a
   * second document under the same id is a conflict rather than an overwrite.
   */
  async function create(collection, document, tool) {
    const result = await store.write(collection, document.id, document, '');
    if (!result.ok) {
      throw new Error(`${collection}/${document.id} already exists, which a fresh id never does`);
    }
    log(`agent door: ${tool} made ${collection}/${document.id} (${titleOf(collection, document)})`);
    return { ...document, rev: result.rev };
  }

  // -- reading what a write starts from ---------------------------------------

  async function chapterById(id) {
    const found = isId('chapters', id) ? await store.read('chapters', id) : null;
    if (!isRecord(found)) throw new Refusal(noChapter(id));
    return found;
  }

  async function chaptersOf(storyId) {
    return (await store.list('chapters'))
      .filter((chapter) => isRecord(chapter) && chapter.storyId === storyId)
      .sort((a, b) => count(a.number) - count(b.number));
  }

  /**
   * The chapter the open window would be writing in: the one the story names,
   * or the last when it names one that is not there — `ChapterStore.loadFor`'s
   * fallback, which is what the writer is looking at in that case.
   */
  async function activeChapterOf(story) {
    const id = text(story.activeChapterId);
    const named = isId('chapters', id) ? await store.read('chapters', id) : null;
    if (isRecord(named) && named.storyId === story.id) return named;
    return (await chaptersOf(story.id)).at(-1) ?? null;
  }

  function changeStory(storyId, apply, tool) {
    if (!isId('stories', storyId)) throw new Refusal(noStory(storyId));
    return update('stories', storyId, apply, { tool, missing: noStory(storyId) });
  }

  // -- the two writers of an existing chapter ---------------------------------

  /**
   * The chapter's scene, title, status and summary — and only those, whatever
   * `change` returns. The rows are never in the object this builds, so the
   * rows written back are the rows read.
   *
   * @param {string} id
   * @param {(chapter: Record<string, any>) => Partial<Record<(typeof CHAPTER_FIELDS)[number], string>> | null} change
   * @param {string} [tool]
   */
  function patchChapter(id, change, tool = 'patchChapter') {
    if (!isId('chapters', id)) throw new Refusal(noChapter(id));
    return update(
      'chapters',
      id,
      (chapter) => {
        const wanted = change(chapter);
        if (!wanted) return null;
        /** @type {Record<string, unknown>} */
        const patch = {};
        for (const field of CHAPTER_FIELDS) {
          if (Object.hasOwn(wanted, field)) patch[field] = wanted[field];
        }
        return patch;
      },
      { tool, missing: noChapter(id) },
    );
  }

  /**
   * A change of cast, filed where the chapter has got to — by `withCastRecord`,
   * the function `ChapterStore.recordCast` calls, so a change made here reads
   * exactly as one made in the window: two with nothing between them are one,
   * and one undone is none. And, as there, nothing is filed in a chapter with
   * nothing in it yet: the prompt's opening already says who is on stage.
   *
   * @param {string} chapterId
   * @param {Record<string, any>} story  the story as it now stands, cast changed
   * @param {import('../../../wire/cast.mjs').CastState} was  the cast before the change
   * @param {string} [tool]
   */
  function fileCastRecord(chapterId, story, was, tool = 'fileCastRecord') {
    if (!isId('chapters', chapterId)) throw new Refusal(noChapter(chapterId));
    const cast = castable(story);
    return update(
      'chapters',
      chapterId,
      (chapter) => {
        const messages = list(chapter.messages);
        if (!messages.length) return null;
        const filed = withCastRecord(messages, cast, was);
        const same = filed.length === messages.length && filed.every((m, i) => m === messages[i]);
        return same ? null : { messages: filed };
      },
      { tool, missing: noChapter(chapterId) },
    );
  }

  /**
   * After the story has been written with a new cast: the record, in the
   * chapter the writer is in. The story is already saved by now, so a failure
   * here is said as what it is — the cast changed, the note of it did not land.
   */
  async function recordCast(story, was, tool) {
    const chapter = await activeChapterOf(story);
    if (!chapter || !list(chapter.messages).length) return 'none (the chapter is empty)';
    try {
      const { document, wrote } = await fileCastRecord(text(chapter.id), story, was, tool);
      if (!wrote) return 'none (nothing changed on stage)';
      // Written and ending on no record: this change undid the one before it,
      // and that record went with it.
      return list(document.messages).at(-1)?.kind === 'cast'
        ? 'filed'
        : 'none (this undid the change before it, whose record was withdrawn)';
    } catch (error) {
      if (!(error instanceof Refusal))
        log(`agent door: ${tool} cast record: ${error?.stack ?? error}`);
      throw new Refusal(
        `The cast changed and the story is saved, but the record of the change could not be ` +
          `filed in ${chapterName(chapter)}: ${reasonOf(error)} Calling the tool again will not ` +
          'file it; the chapter simply has no note of this change.',
      );
    }
  }

  // -- the tools --------------------------------------------------------------

  return {
    patchChapter,
    fileCastRecord,

    async createStory(args) {
      const tool = 'create_story';
      const title = args.title.trim();
      const scene = args.opening.scene;
      if (!title) throw new Refusal('A story needs a title that is not blank.');
      if (!scene.trim()) {
        throw new Refusal('opening.scene must say where the story starts; it cannot be blank.');
      }
      for (const entry of args.lore ?? []) requireLoreTitle(entry);
      const id = newId();
      const made = storyDocument({
        id,
        title,
        mode: args.mode,
        narrator: instructionFrom(args.narrator),
        roleplay: {
          casting: args.roleplay?.casting,
          instruction: instructionFrom(args.roleplay?.instruction),
        },
        persona: { name: args.persona?.name, description: args.persona?.description },
        style: styleFrom(args.style),
        characters: (args.characters ?? []).map((c) => ({
          name: c.name.trim(),
          description: c.description,
          enabled: c.enabled,
        })),
        world: {
          storySoFar: args.story_so_far,
          summary: instructionFrom(args.closing_instruction),
          entries: (args.lore ?? []).map(loreFieldsFrom),
          scan: scanFrom(args.scan),
          extractLore: args.extract_lore,
        },
      });
      const chapter = chapterDocument(id, 1, scene, args.opening.title?.trim() ?? '');
      const story = { ...made, activeChapterId: chapter.id, chapterCounter: 1 };

      // The chapter first: a chapter whose story is not there yet is listed
      // nowhere, while a story whose chapter is not there yet is one the open
      // window would make a chapter for itself, and then a second chapter 1.
      await create('chapters', chapter, tool);
      try {
        await create('stories', story, tool);
      } catch (error) {
        await store.remove('chapters', chapter.id).catch(() => {});
        throw error;
      }

      const answer = { story_id: id, chapter_id: chapter.id, made_active: false };
      if (args.make_active === false) return answer;
      try {
        // The one field of the settings any tool changes; the rest of the
        // document, the key among it, is written back as it was read.
        const { document } = await update(
          SETTINGS_ID,
          SETTINGS_ID,
          (settings) => (settings.activeStoryId === id ? null : { activeStoryId: id }),
          { tool, missing: 'no settings', stamp: false },
        );
        return { ...answer, made_active: document.activeStoryId === id };
      } catch (error) {
        if (!(error instanceof Refusal))
          log(`agent door: ${tool} settings: ${error?.stack ?? error}`);
        return {
          ...answer,
          note:
            'The story was made but could not be made the open one; the writer can open it ' +
            'from the story list in Lamplit.',
        };
      }
    },

    async updateStory(args) {
      const tool = 'update_story';
      const changed = [];
      let was = null;
      let castMoved = false;
      const { document, wrote } = await changeStory(
        args.story_id,
        (story) => {
          changed.length = 0;
          was = null;
          castMoved = false;
          const patch = {};
          const roleplay = record(story.roleplay);
          const world = record(story.world);
          if (args.title !== undefined) {
            if (!args.title.trim()) throw new Refusal('A story’s title cannot be blank.');
            patch.title = args.title.trim();
            changed.push('title');
          }
          if (args.mode !== undefined) {
            patch.mode = args.mode;
            changed.push('mode');
          }
          if (args.narrator !== undefined) {
            patch.narrator = instructionPatch(story.narrator, args.narrator);
            changed.push('narrator');
          }
          if (args.roleplay) {
            const next = { ...roleplay };
            if (args.roleplay.casting !== undefined) next.casting = args.roleplay.casting;
            if (args.roleplay.instruction !== undefined) {
              next.instruction = instructionPatch(roleplay.instruction, args.roleplay.instruction);
            }
            const wanted = args.roleplay.active_character_id;
            if (wanted !== undefined && wanted !== text(roleplay.activeCharacterId)) {
              if (wanted && !list(story.characters).some((c) => isRecord(c) && c.id === wanted)) {
                throw new Refusal(noCharacter(wanted));
              }
              // As `ChapterStore.setActiveCharacter`: the cast as it stood,
              // taken before the story changes.
              was = castState(castable(story));
              castMoved = true;
              next.activeCharacterId = wanted;
            }
            patch.roleplay = next;
            changed.push('roleplay');
          }
          if (args.persona) {
            patch.persona = { ...record(story.persona), ...defined(args.persona) };
            changed.push('persona');
          }
          if (args.style) {
            patch.style = { ...record(story.style), ...styleFrom(args.style) };
            changed.push('style');
          }
          const nextWorld = { ...world };
          if (args.story_so_far !== undefined) {
            nextWorld.storySoFar = args.story_so_far;
            changed.push('story_so_far');
          }
          if (args.closing_instruction !== undefined) {
            nextWorld.summary = instructionPatch(world.summary, args.closing_instruction);
            changed.push('closing_instruction');
          }
          if (args.scan) {
            nextWorld.scan = { ...record(world.scan), ...scanFrom(args.scan) };
            changed.push('scan');
          }
          if (args.extract_lore !== undefined) {
            nextWorld.extractLore = args.extract_lore;
            changed.push('extract_lore');
          }
          if (changed.some((field) => WORLD_FIELDS.has(field))) patch.world = nextWorld;
          if (args.prompt_order !== undefined) {
            patch.promptOrder = permutation(args.prompt_order);
            changed.push('prompt_order');
          }
          if (args.auto_theme !== undefined) {
            patch.autoTheme = args.auto_theme;
            changed.push('auto_theme');
          }
          if (!changed.length) {
            throw new Refusal(
              'Nothing to change: give update_story at least one field besides story_id.',
            );
          }
          return patch;
        },
        tool,
      );
      const answer = { story_id: args.story_id, changed: [...changed], saved: wrote };
      if (!castMoved || !wrote) return answer;
      return { ...answer, cast_record: await recordCast(document, was, tool) };
    },

    async upsertCharacters(args) {
      const tool = 'upsert_characters';
      let summary = { added: [], updated: [] };
      let was = null;
      let flipped = false;
      const { document, wrote } = await changeStory(
        args.story_id,
        (story) => {
          summary = { added: [], updated: [] };
          const cast = [...list(story.characters)];
          /** @type {Map<number, boolean>} */
          const flips = new Map();
          for (const input of args.characters) {
            let at;
            if (input.id) {
              at = cast.findIndex((c) => isRecord(c) && c.id === input.id);
              if (at < 0) throw new Refusal(noCharacter(input.id));
            } else {
              const name = (input.name ?? '').trim();
              if (!name) {
                throw new Refusal(
                  'A character without an id is a new one, and needs a name; give the id ' +
                    'from get_story to change one that is already there.',
                );
              }
              // The same new character asked for twice is one character: that
              // is what makes calling this again harmless.
              at = cast.findIndex(
                (c) =>
                  isRecord(c) &&
                  text(c.name).trim() === name &&
                  text(c.description) === (input.description ?? ''),
              );
            }
            if (at < 0) {
              const made = character({
                name: input.name.trim(),
                description: input.description,
                enabled: input.enabled,
              });
              cast.push(made);
              summary.added.push(made.id);
              continue;
            }
            const existing = cast[at];
            const { enabled, ...fields } = defined({
              name: input.name?.trim(),
              description: input.description,
              enabled: input.enabled,
            });
            cast[at] = { ...existing, ...fields };
            // A flip of who is in the scene is held back, so the cast as it
            // stood is the cast with every other change made: the record then
            // says what the flips did, and nothing an edit or an addition did
            // — the app files nothing for those.
            if (enabled !== undefined && enabled !== flag(existing.enabled, true)) {
              flips.set(at, enabled);
            }
            summary.updated.push(text(existing.id));
          }
          was = castState(castable({ ...story, characters: cast }));
          flipped = flips.size > 0;
          for (const [at, enabled] of flips) cast[at] = { ...cast[at], enabled };
          return { characters: cast };
        },
        tool,
      );
      const answer = { story_id: args.story_id, ...summary, saved: wrote };
      if (!flipped || !wrote) return answer;
      return { ...answer, cast_record: await recordCast(document, was, tool) };
    },

    async removeCharacters(args) {
      const tool = 'remove_characters';
      const { wrote } = await changeStory(
        args.story_id,
        (story) => {
          const cast = list(story.characters);
          for (const id of args.ids) {
            if (!cast.some((c) => isRecord(c) && c.id === id)) throw new Refusal(noCharacter(id));
          }
          const gone = new Set(args.ids);
          return { characters: cast.filter((c) => !(isRecord(c) && gone.has(c.id))) };
        },
        tool,
      );
      return { story_id: args.story_id, removed: [...new Set(args.ids)], saved: wrote };
    },

    async upsertLore(args) {
      const tool = 'upsert_lore';
      let summary = { added: [], updated: [] };
      const { wrote } = await changeStory(
        args.story_id,
        (story) => {
          const world = record(story.world);
          const upserted = upsertLore(list(world.entries), args.entries);
          summary = upserted.summary;
          return { world: { ...world, entries: upserted.entries } };
        },
        tool,
      );
      return { story_id: args.story_id, ...summary, saved: wrote };
    },

    async removeLore(args) {
      const tool = 'remove_lore';
      const { wrote } = await changeStory(
        args.story_id,
        (story) => {
          const world = record(story.world);
          const entries = list(world.entries);
          for (const id of args.ids) {
            if (!entries.some((e) => isRecord(e) && e.id === id)) throw new Refusal(noLore(id));
          }
          const gone = new Set(args.ids);
          return {
            world: { ...world, entries: entries.filter((e) => !(isRecord(e) && gone.has(e.id))) },
          };
        },
        tool,
      );
      return { story_id: args.story_id, removed: [...new Set(args.ids)], saved: wrote };
    },

    async updateChapter(args) {
      const tool = 'update_chapter';
      if (args.scene === undefined && args.title === undefined) {
        throw new Refusal('Nothing to change: give update_chapter a scene, a title or both.');
      }
      if (args.scene !== undefined && !args.scene.trim()) {
        throw new Refusal(
          'A chapter’s scene cannot be blank: without one the writer cannot write in it.',
        );
      }
      const { wrote } = await patchChapter(
        args.chapter_id,
        () => defined({ scene: args.scene, title: args.title?.trim() }),
        tool,
      );
      return { chapter_id: args.chapter_id, saved: wrote };
    },

    async closeChapter(args) {
      const tool = 'close_chapter';
      const summary = args.story_so_far.trim();
      if (!summary) {
        throw new Refusal(
          'story_so_far is the whole new summary of the story and cannot be blank; write it ' +
            'following the closing instruction from get_story.',
        );
      }
      if (args.next && !args.next.scene.trim()) {
        throw new Refusal('next.scene must say where the next chapter opens; it cannot be blank.');
      }
      for (const entry of args.lore ?? []) if (!entry.id) requireLoreTitle(entry);

      const chapter = await chapterById(args.chapter_id);
      const name = chapterName(chapter);
      // Closed with exactly this summary is an earlier call of this one that
      // got that far: the rest is finished rather than refused.
      if (chapter.status === 'closed' && text(chapter.summary) !== summary) {
        throw new Refusal(
          `${capitalised(name)} is already closed. The writer can reopen it from the Chapters list in ` +
            'Lamplit; to change the story so far now, use update_story.',
        );
      }
      const storyId = text(chapter.storyId);
      const story = isId('stories', storyId) ? await store.read('stories', storyId) : null;
      if (!isRecord(story)) {
        throw new Refusal(
          `${capitalised(name)} belongs to a story that no longer exists, so it cannot be closed.`,
        );
      }
      const next = args.next ? await whereNextGoes(story, chapter, args.next) : null;

      // 1. The story: lore, the story so far, and where the next chapter goes.
      let lore = { added: [], updated: [] };
      await changeStory(
        storyId,
        (current) => {
          const world = record(current.world);
          const upserted = upsertLore(list(world.entries), args.lore ?? []);
          lore = upserted.summary;
          const patch = { world: { ...world, entries: upserted.entries, storySoFar: summary } };
          if (next?.advance) {
            next.number = Math.max(count(current.chapterCounter), next.highest) + 1;
            patch.chapterCounter = next.number;
          }
          if (next) patch.activeChapterId = next.id;
          return patch;
        },
        tool,
      );

      // 2. The chapter: closed, carrying the summary, as the app closes one.
      try {
        await patchChapter(
          args.chapter_id,
          (current) => {
            if (current.status === 'closed') {
              if (text(current.summary) === summary) return null;
              throw new Refusal(
                `${capitalised(name)} was closed in Lamplit meanwhile, with another summary.`,
              );
            }
            return { status: 'closed', summary };
          },
          tool,
        );
      } catch (error) {
        throw partly(
          name,
          ['the story so far and the lore were saved'],
          `${name} could not be marked closed`,
          error,
        );
      }

      // 3. The next chapter, opening on its scene so the writer can begin.
      if (next && !next.exists) {
        try {
          const made = chapterDocument(
            storyId,
            next.number,
            args.next.scene,
            args.next.title?.trim() ?? '',
          );
          await create('chapters', { ...made, id: next.id }, tool);
        } catch (error) {
          throw partly(
            name,
            ['the story so far and the lore were saved', `${name} is closed`],
            `chapter ${next.number} could not be made`,
            error,
          );
        }
      }

      return {
        story_id: storyId,
        closed_chapter_id: args.chapter_id,
        lore,
        ...(next ? { next_chapter: { id: next.id, number: next.number } } : {}),
      };
    },
  };

  /**
   * Where the next chapter goes, decided once from what is on disk — and, for
   * a call repeating one that failed part way, decided the way that call
   * decided it, so nothing is made or numbered twice:
   *
   * - the story already opens on a fresh chapter numbered by its counter, with
   *   this scene and nothing in it: an earlier call finished, and nothing is
   *   left to do here;
   * - the story names an open chapter that is not there, and its counter is
   *   past every chapter it has: an earlier call saved the story and stopped,
   *   and that chapter is the one still to make, under that id and number;
   * - otherwise a new id, and the number after the counter — or after the
   *   highest chapter, should the counter be behind, so no number is taken twice.
   */
  async function whereNextGoes(story, closing, wanted) {
    const own = await chaptersOf(story.id);
    const highest = own.reduce((top, c) => Math.max(top, count(c.number)), 0);
    const counter = count(story.chapterCounter);
    const activeId = text(story.activeChapterId);
    const active = own.find((c) => c.id === activeId);
    if (
      active &&
      active.id !== closing.id &&
      count(active.number) === counter &&
      active.status !== 'closed' &&
      text(active.scene) === wanted.scene &&
      text(active.title) === (wanted.title?.trim() ?? '') &&
      !list(active.messages).length
    ) {
      return { id: activeId, number: counter, advance: false, exists: true, highest };
    }
    if (activeId && !active && isId('chapters', activeId) && counter > highest) {
      return { id: activeId, number: counter, advance: false, exists: false, highest };
    }
    return {
      id: newId(),
      number: Math.max(counter, highest) + 1,
      advance: true,
      exists: false,
      highest,
    };
  }

  /** A refusal saying what landed, what did not, and that calling again finishes it. */
  function partly(name, landed, failed, error) {
    if (!(error instanceof Refusal)) log(`agent door: close_chapter: ${error?.stack ?? error}`);
    return new Refusal(
      `${capitalised(name)} was only partly closed: ${landed.join(', and ')}, but ${failed} — ` +
        `${reasonOf(error)} Call close_chapter again with the same arguments to finish; ` +
        'what is already done will not be done twice.',
    );
  }
}

// -- the pure parts -------------------------------------------------------------

const WORLD_FIELDS = new Set(['story_so_far', 'closing_instruction', 'scan', 'extract_lore']);

/**
 * `StoryStore.saveLore`'s rule: an entry named by id is rewritten where it
 * stands, the rest are appended. With one addition for calling twice: an entry
 * without an id whose title and content are already there is that entry, not
 * a copy of it. An id the story does not have is refused, by name.
 */
function upsertLore(entries, inputs) {
  const out = [...entries];
  const summary = { added: [], updated: [] };
  for (const input of inputs) {
    let at;
    if (input.id) {
      at = out.findIndex((e) => isRecord(e) && e.id === input.id);
      if (at < 0) throw new Refusal(noLore(input.id));
    } else {
      requireLoreTitle(input);
      at = out.findIndex(
        (e) =>
          isRecord(e) &&
          text(e.title) === input.title.trim() &&
          text(e.content) === (input.content ?? ''),
      );
    }
    if (at < 0) {
      const made = loreEntry(loreFieldsFrom(input));
      out.push(made);
      summary.added.push(made.id);
      continue;
    }
    const merged = { ...out[at], ...loreFieldsFrom(input) };
    // null puts the story's own scan setting back, which is said by saying nothing.
    if (input.case_sensitive === null) delete merged.caseSensitive;
    if (input.match_whole_words === null) delete merged.matchWholeWords;
    out[at] = merged;
    summary.updated.push(text(merged.id));
  }
  return { entries: out, summary };
}

function requireLoreTitle(input) {
  if (!input.title?.trim()) {
    throw new Refusal(
      'A lore entry without an id is a new one, and needs a title; give the id from get_lore ' +
        'to change one that is already there.',
    );
  }
}

/** The tool's words for a lore entry, in the document's; only what was given. */
function loreFieldsFrom(input) {
  return defined({
    title: input.title?.trim(),
    category: input.category,
    keys: input.keys,
    content: input.content,
    enabled: input.enabled,
    alwaysOn: input.always_on,
    caseSensitive: input.case_sensitive ?? undefined,
    matchWholeWords: input.match_whole_words ?? undefined,
  });
}

function styleFrom(style) {
  return defined({
    replyLength: style?.reply_length,
    dialogueOnOwnLine: style?.dialogue_on_own_line,
  });
}

function scanFrom(scan) {
  return defined({
    depth: scan?.depth,
    caseSensitive: scan?.case_sensitive,
    matchWholeWords: scan?.match_whole_words,
  });
}

/** Text is the writer's own instruction, taken over; nothing is ours. */
function instructionFrom(given) {
  return typeof given === 'string' ? { useDefault: false, prompt: given } : undefined;
}

/**
 * Text takes the instruction over; null gives it back to ours and keeps the
 * text that was there, as the Override switch in the app does.
 */
function instructionPatch(stored, given) {
  const current = record(stored);
  if (given === null) return { ...current, useDefault: true, prompt: text(current.prompt) };
  return { ...current, useDefault: false, prompt: given };
}

function permutation(order) {
  const named = new Set(order);
  if (
    order.length !== MOVABLE_BLOCKS.length ||
    named.size !== order.length ||
    !MOVABLE_BLOCKS.every((id) => named.has(id))
  ) {
    throw new Refusal(
      `prompt_order must name each of ${MOVABLE_BLOCKS.join(', ')} exactly once, in the order ` +
        'wanted; give that list in the shipped order to put it back.',
    );
  }
  return [...order];
}

/** The cast as `castState` reads it, from a story whatever version wrote it. */
function castable(story) {
  return {
    characters: list(story.characters)
      .filter(isRecord)
      .map((c) => ({ id: text(c.id), name: text(c.name), enabled: flag(c.enabled, true) })),
    roleplay: { activeCharacterId: text(record(story.roleplay).activeCharacterId) },
  };
}

function sameApartFromTime(a, b) {
  return JSON.stringify({ ...a, updatedAt: 0 }) === JSON.stringify({ ...b, updatedAt: 0 });
}

function titleOf(collection, document) {
  if (collection === 'stories') return `“${text(document.title)}”`;
  if (collection === 'chapters') return chapterName(document);
  return collection;
}

function describe(collection, document) {
  if (collection === 'stories') return `The story “${text(document.title)}”`;
  if (collection === 'chapters') return capitalised(chapterName(document));
  return 'Lamplit’s settings';
}

function capitalised(sentence) {
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

function chapterName(chapter) {
  const title = text(chapter.title).trim();
  return `chapter ${count(chapter.number)}${title ? ` (“${title}”)` : ''}`;
}

/** The sentence a failure ends on: a refusal's own, or a pointer to the console. */
function reasonOf(error) {
  return error instanceof Refusal
    ? error.message
    : 'Lamplit could not write the file; the reason is in its console.';
}

const noStory = (id) =>
  `There is no story with id ${id}; get_overview lists every story and its id.`;
const noChapter = (id) =>
  `There is no chapter with id ${id}; get_story lists a story’s chapters and their ids.`;
const noCharacter = (id) =>
  `This story has no character with id ${id}; get_story lists the characters and their ids.`;
const noLore = (id) =>
  `This story has no lore entry with id ${id}; get_lore lists the entries and their ids, and ` +
  'an entry given without an id is added as a new one.';

// -- the readers --------------------------------------------------------------

/** The keys whose value was given; `undefined` is a field the caller left out. */
function defined(fields) {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function record(value) {
  return isRecord(value) ? value : {};
}

function list(value) {
  return Array.isArray(value) ? value : [];
}

function text(value) {
  return typeof value === 'string' ? value : '';
}

function flag(value, otherwise) {
  return typeof value === 'boolean' ? value : otherwise;
}

function count(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
