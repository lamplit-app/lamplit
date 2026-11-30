import { activeCharacter } from '../../../wire/cast.mjs';
import { SETTINGS_ID } from '../../../wire/contract.mjs';
import {
  CASTINGS,
  DEFAULT_NARRATOR_PROMPT,
  DEFAULT_ROLEPLAY_PROMPT,
  DEFAULT_SCAN,
  DEFAULT_STYLE,
  DEFAULT_SUMMARY_INSTRUCTION,
  LORE_CATEGORIES,
  MOVABLE_BLOCKS,
  REPLY_LENGTHS,
  STORY_MODES,
} from '../../../wire/documents.mjs';
import { isId } from '../store.js';
import { SEARCH_FIELDS } from './tool-definitions.js';

/**
 * Lamplit's documents as an agent reads them.
 *
 * The store hands back whatever is on disk, and what is on disk was written by
 * every version of the app there has ever been — a story from before casting
 * has no `roleplay`, a chapter from before palettes no `palette`, a message
 * from before directions no `direction`. The app reads all of that through
 * `normaliseStory` and `normaliseChapter`, which live in the app; here every
 * field is read through one of the small readers below instead, so a missing
 * or mistyped field is its default and never a throw. Nothing here writes.
 *
 * Every answer is shaped for a reader with a budget. Claude Code caps a tool
 * result at 25,000 tokens and spills anything over 50,000 characters to a
 * file, so every list is paged and a default page stays under `PAGE_BUDGET`
 * characters, saying `next_offset` when there is more. The keys are snake_case,
 * the way the tools' own inputs are spelt, and an empty optional field is left
 * out rather than sent as nothing.
 *
 * What is never here: `connection.apiKey`. Whatever a tool returns is sent to
 * the model provider the agent runs on, so the overview says whether there is
 * a key and nothing more — and `secret()` is how `tools.js` makes sure the key
 * appears in no answer at all, wherever in the documents it might have ended
 * up.
 */

/** Characters of rows in one default page: under ~30,000 with the envelope. */
export const PAGE_BUDGET = 28_000;

/** Above this many entries, `get_story` lists lore as an index by default. */
export const FULL_LORE_UP_TO = 30;

/** How much text either side of a search hit is quoted. */
export const SNIPPET_REACH = 120;

/**
 * A refusal the agent can act on: one sentence, saying what to do instead.
 * `tools.js` turns it into an `isError` result; anything else thrown is a
 * fault, and is logged rather than repeated.
 */
export class Refusal extends Error {
  constructor(message) {
    super(message);
    this.name = 'Refusal';
  }
}

/** What each block of the system prompt holds, in the words the app uses for it. */
const BLOCKS = {
  mode: 'Narrator mode: the narrator instruction. Role-play: the role-play instruction and the cast.',
  persona: 'Who the writer plays: the persona’s name and description.',
  'story-so-far': 'The story so far: the running summary, rewritten whenever a chapter closes.',
  lore: 'Lore entries marked always on. Entries found by their keys are not here: they go after the latest prompt, as a message of their own.',
  scene: 'The active chapter’s scene.',
  style: 'Reply length, and whether dialogue goes on its own line.',
  author:
    'Only while the chapter carries a direction: how to treat the writer’s directions, which outrank everything above.',
};

/** Fixed at the ends; why, is `prompt-builder.ts`'s to say beside `PINNED_FIRST`. */
const PINNED_FIRST = ['mode'];
const PINNED_LAST = ['style', 'author'];

/**
 * @param {object} options
 * @param {{ read: Function, list: Function }} options.store  the server's DocumentStore
 * @param {string} options.version                            the running app's version
 */
export function createLibrary({ store, version }) {
  async function settings() {
    return record(await store.read(SETTINGS_ID, SETTINGS_ID));
  }

  async function stories() {
    return (await store.list('stories')).filter(isRecord);
  }

  async function chapters() {
    return (await store.list('chapters')).filter(isRecord);
  }

  async function storyById(id) {
    const found = isId('stories', id) ? await store.read('stories', id) : null;
    if (!isRecord(found)) {
      throw new Refusal(
        `There is no story with id ${id}; get_overview lists every story and its id.`,
      );
    }
    return found;
  }

  async function chapterById(id) {
    const found = isId('chapters', id) ? await store.read('chapters', id) : null;
    if (!isRecord(found)) {
      throw new Refusal(`There is no chapter with id ${id}; get_story lists a story’s chapters.`);
    }
    return found;
  }

  return {
    /** The API key as it stands, for `tools.js` to scrub every answer of. */
    async secret() {
      return text(record((await settings()).connection).apiKey).trim();
    },

    async overview({ offset = 0, limit = 100 } = {}) {
      const saved = await settings();
      const connection = record(saved.connection);
      const all = await stories();
      const byStory = groupByStory(await chapters());
      const lines = all
        .map((story) => {
          const own = byStory.get(text(story.id)) ?? [];
          return {
            id: text(story.id),
            title: text(story.title),
            mode: oneOf(story.mode, STORY_MODES, 'narrator'),
            updated_at: text(story.updatedAt),
            chapters: own.length,
            words: own.reduce((sum, chapter) => sum + chapterCounts(chapter).words, 0),
          };
        })
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      const page = pageOf(lines.length, offset, limit, (at) => lines[at]);
      return {
        app: { name: 'Lamplit', version },
        connection: {
          provider: text(connection.provider),
          base_url: text(connection.baseUrl),
          model: text(connection.model),
          has_api_key: text(connection.apiKey).trim() !== '',
        },
        generation: record(saved.generation),
        ui: record(saved.ui),
        active_story_id: text(saved.activeStoryId) || null,
        default_instructions: {
          narrator: DEFAULT_NARRATOR_PROMPT,
          roleplay: DEFAULT_ROLEPLAY_PROMPT,
          closing_chapter: DEFAULT_SUMMARY_INSTRUCTION,
        },
        prompt_blocks: {
          note: 'The system prompt, top to bottom. Each story may reorder the movable blocks (its prompt_order); empty blocks are left out.',
          order: [...PINNED_FIRST, ...MOVABLE_BLOCKS, ...PINNED_LAST].map((id) => ({
            id,
            movable: MOVABLE_BLOCKS.includes(id),
            holds: BLOCKS[id],
          })),
        },
        story_count: lines.length,
        stories: page.items,
        ...nextOf(page),
      };
    },

    async story({ story_id, lore }) {
      const story = await storyById(story_id);
      const own = groupByStory(await chapters()).get(text(story.id)) ?? [];
      const entries = loreOf(story);
      const shape = projectStory(story, own);
      const mode = lore ?? (entries.length > FULL_LORE_UP_TO ? 'index' : 'full');
      if (mode === 'none') return shape;
      if (mode === 'full') {
        const full = { ...shape, world: { ...shape.world, lore: entries.map(fullEntry) } };
        if (lore === 'full' || size(full) <= PAGE_BUDGET) return full;
      }
      return {
        ...shape,
        world: {
          ...shape.world,
          lore: entries.map(indexEntry),
          ...(mode === 'full'
            ? { lore_note: 'Listed as an index because it is long; get_lore reads it in full.' }
            : {}),
        },
      };
    },

    async lore({ story_id, ids, category, query, offset = 0, limit }) {
      const story = await storyById(story_id);
      const wanted = ids ? new Set(ids) : null;
      const needle = query?.toLowerCase();
      const matching = loreOf(story).filter(
        (entry) =>
          (!wanted || wanted.has(entry.id)) &&
          (!category || entry.category === category) &&
          (!needle ||
            [entry.title, entry.content, ...entry.keys].some((field) =>
              field.toLowerCase().includes(needle),
            )),
      );
      const page = pageOf(matching.length, offset, limit, (at) => fullEntry(matching[at]));
      return {
        story_id: text(story.id),
        total: matching.length,
        entries: page.items,
        ...nextOf(page),
      };
    },

    async chapter({
      chapter_id,
      format = 'messages',
      offset = 0,
      limit,
      include_reasoning = false,
    }) {
      const chapter = await chapterById(chapter_id);
      const storyId = text(chapter.storyId);
      const story = isId('stories', storyId) ? record(await store.read('stories', storyId)) : {};
      const cast = charactersOf(story);
      const messages = list(chapter.messages).map(readMessage);
      const head = {
        id: text(chapter.id),
        story_id: storyId,
        number: count(chapter.number),
        title: text(chapter.title),
        status: oneOf(chapter.status, ['writing', 'closed'], 'writing'),
        scene: text(chapter.scene),
        summary: text(chapter.summary),
        ...(text(chapter.palette) ? { palette: text(chapter.palette) } : {}),
        rows: messages.length,
      };
      // The scene and summary can be long on their own, and they are on every
      // page; the rows get what is left of the budget, and never nothing.
      const budget = Math.max(4_000, PAGE_BUDGET - size(head));
      if (format === 'transcript') {
        const page = pageOf(
          messages.length,
          offset,
          limit,
          (at) => transcriptLine(cast, messages[at]),
          budget,
        );
        return { ...head, format, transcript: page.items.join('\n\n'), ...nextOf(page) };
      }
      const page = pageOf(
        messages.length,
        offset,
        limit,
        (at) => messageRow(cast, messages[at], at, include_reasoning),
        budget,
      );
      return { ...head, format: 'messages', messages: page.items, ...nextOf(page) };
    },

    async search({ query, story_id, in: fields, whole_words = false, limit = 50 }) {
      const where = new Set(fields ?? SEARCH_FIELDS);
      const pattern = matcherFor(query, whole_words);
      const within = story_id ? [await storyById(story_id)] : await stories();
      const byStory = groupByStory(await chapters());
      const hits = [];
      let more = false;
      const found = (hit) => {
        if (hits.length >= limit) {
          more = true;
          return false;
        }
        hits.push(hit);
        return true;
      };
      const ordered = [...within].sort((a, b) =>
        text(b.updatedAt).localeCompare(text(a.updatedAt)),
      );
      for (const story of ordered) {
        if (!searchStory(story, byStory.get(text(story.id)) ?? [], where, pattern, found)) break;
      }
      return {
        query,
        hits,
        ...(more ? { more: 'There are more hits; narrow the search or raise limit.' } : {}),
      };
    },
  };
}

// -- one story, read defensively ----------------------------------------------

function projectStory(story, chapters) {
  const roleplay = record(story.roleplay);
  const persona = record(story.persona);
  const style = record(story.style);
  const world = record(story.world);
  const scan = record(world.scan);
  const cast = charactersOf(story);
  const casting = oneOf(roleplay.casting, CASTINGS, 'ensemble');
  const plays = activeCharacter({
    characters: cast,
    roleplay: { activeCharacterId: text(roleplay.activeCharacterId) },
  });
  return {
    id: text(story.id),
    title: text(story.title),
    mode: oneOf(story.mode, STORY_MODES, 'narrator'),
    created_at: text(story.createdAt),
    updated_at: text(story.updatedAt),
    narrator: effective(story.narrator, DEFAULT_NARRATOR_PROMPT),
    roleplay: {
      casting,
      active_character_id: text(roleplay.activeCharacterId),
      // Who it actually plays, which is not always who is named: see
      // `activeCharacter` in wire/cast.mjs.
      ...(casting === 'one-at-a-time' && plays
        ? { plays: { id: plays.id, name: plays.name } }
        : {}),
      instruction: effective(roleplay.instruction, DEFAULT_ROLEPLAY_PROMPT),
    },
    persona: { name: text(persona.name), description: text(persona.description) },
    style: {
      reply_length: oneOf(style.replyLength, REPLY_LENGTHS, DEFAULT_STYLE.replyLength),
      dialogue_on_own_line: flag(style.dialogueOnOwnLine, DEFAULT_STYLE.dialogueOnOwnLine),
    },
    characters: cast.map((c) => ({
      id: c.id,
      name: c.name,
      description: c.description,
      enabled: c.enabled,
    })),
    world: {
      story_so_far: text(world.storySoFar),
      closing_instruction: effective(world.summary, DEFAULT_SUMMARY_INSTRUCTION),
      scan: {
        depth: count(scan.depth, DEFAULT_SCAN.depth),
        case_sensitive: flag(scan.caseSensitive, DEFAULT_SCAN.caseSensitive),
        match_whole_words: flag(scan.matchWholeWords, DEFAULT_SCAN.matchWholeWords),
      },
      extract_lore: flag(world.extractLore, false),
      lore_count: list(world.entries).filter(isRecord).length,
    },
    prompt_order: movableOrder(story.promptOrder),
    auto_theme: flag(story.autoTheme, false),
    active_chapter_id: text(story.activeChapterId),
    chapter_counter: count(story.chapterCounter),
    chapters: [...chapters]
      .sort((a, b) => count(a.number) - count(b.number))
      .map((chapter) => ({
        id: text(chapter.id),
        number: count(chapter.number),
        title: text(chapter.title),
        status: oneOf(chapter.status, ['writing', 'closed'], 'writing'),
        scene_first_line: firstLine(text(chapter.scene)),
        ...chapterCounts(chapter),
      })),
  };
}

/**
 * The instruction as it is actually sent, by the rule `isDefaultInstruction`
 * in `prompt-builder.ts` decides it: an override with an empty box is ours. A
 * document that says nothing about it is ours too, which is what the app's
 * factory would have written. When ours is in force over text the writer once
 * wrote, that text is kept, and said, because switching back would bring it.
 */
function effective(instruction, ours) {
  const it = record(instruction);
  const stored = text(it.prompt);
  const usesDefault = it.useDefault !== false || !stored.trim();
  return {
    uses_default: usesDefault,
    text: usesDefault ? ours : stored.trim(),
    ...(usesDefault && stored.trim() ? { stored_text: stored } : {}),
  };
}

/**
 * The story's own order of the movable blocks, or the shipped one. Ported from
 * `movableOrder` in `app/src/app/core/prompt-builder.ts`: a stored list is used
 * only when it names every movable block exactly once.
 */
function movableOrder(stored) {
  if (!Array.isArray(stored) || stored.length !== MOVABLE_BLOCKS.length) return [...MOVABLE_BLOCKS];
  const named = new Set(stored);
  if (named.size !== stored.length) return [...MOVABLE_BLOCKS];
  if (!MOVABLE_BLOCKS.every((id) => named.has(id))) return [...MOVABLE_BLOCKS];
  return [...stored];
}

function charactersOf(story) {
  return list(record(story).characters)
    .filter(isRecord)
    .map((c) => ({
      id: text(c.id),
      name: text(c.name),
      description: text(c.description),
      enabled: flag(c.enabled, true),
    }));
}

function loreOf(story) {
  return list(record(story.world).entries)
    .filter(isRecord)
    .map((entry) => ({
      id: text(entry.id),
      title: text(entry.title),
      category: oneOf(entry.category, LORE_CATEGORIES, 'fact'),
      keys: list(entry.keys).filter((key) => typeof key === 'string'),
      content: text(entry.content),
      enabled: flag(entry.enabled, true),
      alwaysOn: flag(entry.alwaysOn, false),
      caseSensitive: typeof entry.caseSensitive === 'boolean' ? entry.caseSensitive : undefined,
      matchWholeWords:
        typeof entry.matchWholeWords === 'boolean' ? entry.matchWholeWords : undefined,
    }));
}

function fullEntry(entry) {
  return {
    id: entry.id,
    title: entry.title,
    category: entry.category,
    keys: entry.keys,
    content: entry.content,
    enabled: entry.enabled,
    always_on: entry.alwaysOn,
    // Absent means "the story's scan setting", and saying nothing says that.
    ...(entry.caseSensitive === undefined ? {} : { case_sensitive: entry.caseSensitive }),
    ...(entry.matchWholeWords === undefined ? {} : { match_whole_words: entry.matchWholeWords }),
  };
}

function indexEntry(entry) {
  return {
    id: entry.id,
    title: entry.title,
    category: entry.category,
    keys: entry.keys,
    enabled: entry.enabled,
    always_on: entry.alwaysOn,
    characters: entry.content.length,
  };
}

// -- one chapter's rows -------------------------------------------------------

/** One row, with nothing assumed about which version wrote it. */
function readMessage(raw) {
  const m = record(raw);
  const meta = record(m.meta);
  const cast = record(m.cast);
  const was = record(cast.was);
  return {
    id: text(m.id),
    kind: text(m.kind),
    role: text(m.role),
    content: text(m.content),
    reasoning: text(m.reasoning),
    direction: text(m.direction),
    createdAt: text(m.createdAt),
    editedAt: text(m.editedAt),
    speakerId: text(m.speakerId),
    speakerName: text(m.speakerName),
    meta,
    cast: {
      activeCharacterId: text(cast.activeCharacterId),
      enabled: list(cast.enabled).filter((id) => typeof id === 'string'),
      was: isRecord(cast.was)
        ? {
            activeCharacterId: text(was.activeCharacterId),
            enabled: list(was.enabled).filter((id) => typeof id === 'string'),
          }
        : null,
    },
  };
}

/** `prompt` and `response`, the words the brief uses for the writer's turn and the model's. */
function roleOf(message) {
  if (message.role === 'user') return 'prompt';
  if (message.role === 'assistant') return 'response';
  return message.role || 'unknown';
}

function messageRow(cast, message, index, withReasoning) {
  if (message.kind === 'cast') {
    const named = (state) => ({
      ...(state.activeCharacterId ? { plays: nameOf(cast, state.activeCharacterId) } : {}),
      on_stage: state.enabled.map((id) => nameOf(cast, id)),
    });
    return {
      index,
      id: message.id,
      kind: 'cast',
      ...named(message.cast),
      ...(message.cast.was ? { was: named(message.cast.was) } : {}),
    };
  }
  const meta = message.meta;
  const speaker =
    message.role === 'assistant'
      ? message.speakerName || (message.speakerId ? nameOf(cast, message.speakerId) : '')
      : '';
  const tokens = {
    ...(Number.isFinite(meta.promptTokens) ? { prompt: meta.promptTokens } : {}),
    ...(Number.isFinite(meta.completionTokens) ? { completion: meta.completionTokens } : {}),
    ...(Number.isFinite(meta.cachedTokens) ? { cached: meta.cachedTokens } : {}),
  };
  return {
    index,
    id: message.id,
    role: roleOf(message),
    ...(speaker ? { speaker } : {}),
    content: message.content,
    ...(message.direction ? { direction: message.direction } : {}),
    ...(message.createdAt ? { created_at: message.createdAt } : {}),
    ...(message.editedAt ? { edited_at: message.editedAt } : {}),
    ...(text(meta.model) ? { model: text(meta.model) } : {}),
    ...(Object.keys(tokens).length ? { tokens } : {}),
    ...(text(meta.finishReason) ? { finish_reason: text(meta.finishReason) } : {}),
    ...(text(meta.error) ? { error: text(meta.error) } : {}),
    ...(text(meta.interrupted) ? { interrupted: text(meta.interrupted) } : {}),
    ...(meta.aborted === true ? { aborted: true } : {}),
    ...(withReasoning && message.reasoning ? { reasoning: message.reasoning } : {}),
  };
}

/**
 * One line of the chapter as prose, or null for a row that is not part of it.
 * Ported from `chapterTranscript` and `speakerLabel` in
 * `app/src/app/core/prompt-builder.ts`, which is what the app reads a chapter
 * back through when it closes one: a cast record has nothing to read, a
 * direction shaped what happened rather than being part of it, and a turn that
 * failed never happened.
 */
function transcriptLine(cast, message) {
  if (message.kind === 'cast' || !message.content.trim() || text(message.meta.error)) return null;
  return `${speakerLabel(cast, message)}: ${message.content.trim()}`;
}

function speakerLabel(cast, message) {
  if (message.role === 'user') return 'Reader';
  const speaker = cast.find((c) => c.id === message.speakerId);
  return speaker?.name.trim() || 'Story';
}

function nameOf(cast, id) {
  return cast.find((c) => c.id === id)?.name.trim() || id;
}

/** What was written: prompts and responses, not the records of the cast changing. */
function chapterCounts(chapter) {
  let prompts = 0;
  let responses = 0;
  let words = 0;
  for (const raw of list(chapter.messages)) {
    const message = record(raw);
    if (message.kind === 'cast') continue;
    if (message.role === 'user') prompts += 1;
    else if (message.role === 'assistant') responses += 1;
    else continue;
    words += wordsIn(text(message.content));
  }
  return { prompts, responses, words };
}

// -- search -------------------------------------------------------------------

/** Escaped, so the query is text and never a pattern; Unicode-aware word edges. */
function matcherFor(query, wholeWords) {
  const escaped = query.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const source = wholeWords ? `(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])` : escaped;
  return new RegExp(source, 'iu');
}

/** Returns false once the hit list is full, so the caller can stop looking. */
function searchStory(story, chapters, where, pattern, found) {
  const base = { story_id: text(story.id), story_title: text(story.title) };
  const look = (field, value, locator) => {
    const at = value.search(pattern);
    if (at < 0) return true;
    const length = value.match(pattern)?.[0].length ?? 0;
    return found({ ...base, ...locator, field, snippet: snippetOf(value, at, length) });
  };
  const world = record(story.world);
  const persona = record(story.persona);

  if (where.has('story_so_far') && !look('story_so_far', text(world.storySoFar), {})) return false;
  if (where.has('persona')) {
    if (!look('persona.name', text(persona.name), {})) return false;
    if (!look('persona.description', text(persona.description), {})) return false;
  }
  if (where.has('characters')) {
    for (const c of charactersOf(story)) {
      if (!look('character.name', c.name, { character_id: c.id })) return false;
      if (!look('character.description', c.description, { character_id: c.id })) return false;
    }
  }
  if (where.has('lore')) {
    for (const entry of loreOf(story)) {
      const at = { entry_id: entry.id };
      if (!look('lore.title', entry.title, at)) return false;
      if (!look('lore.keys', entry.keys.join(', '), at)) return false;
      if (!look('lore.content', entry.content, at)) return false;
    }
  }
  const ordered = [...chapters].sort((a, b) => count(a.number) - count(b.number));
  for (const chapter of ordered) {
    const at = { chapter_id: text(chapter.id), chapter_number: count(chapter.number) };
    if (where.has('scenes') && !look('scene', text(chapter.scene), at)) return false;
    if (where.has('summaries') && !look('summary', text(chapter.summary), at)) return false;
    const messages = list(chapter.messages).map(readMessage);
    for (const [index, message] of messages.entries()) {
      if (message.kind === 'cast') continue;
      const row = { ...at, message_index: index, message_id: message.id };
      const field =
        message.role === 'user' ? 'prompts' : message.role === 'assistant' ? 'responses' : '';
      if (field && where.has(field) && !look(roleOf(message), message.content, row)) return false;
      if (where.has('directions') && !look('direction', message.direction, row)) return false;
    }
  }
  return true;
}

function snippetOf(value, at, length) {
  const from = Math.max(0, at - SNIPPET_REACH);
  const to = Math.min(value.length, at + length + SNIPPET_REACH);
  return `${from > 0 ? '…' : ''}${value.slice(from, to)}${to < value.length ? '…' : ''}`;
}

// -- paging -------------------------------------------------------------------

/**
 * The rows from `start` that fit in the budget, up to `limit` of them, and
 * where the next page starts. `render` may answer null for a position that has
 * nothing to show — a cast record in a transcript — and the offset stays a
 * position in the underlying list, so a locator from search and a page offset
 * mean the same thing. A first row larger than the budget is still returned:
 * a page that could never move forward would be worse than a long one.
 */
function pageOf(total, start, limit, render, budget = PAGE_BUDGET) {
  const items = [];
  let used = 0;
  let at = Math.max(0, start);
  for (; at < total; at++) {
    if (limit !== undefined && items.length >= limit) break;
    const item = render(at);
    if (item === null) continue;
    const cost = size(item) + 1;
    if (items.length > 0 && used + cost > budget) break;
    items.push(item);
    used += cost;
  }
  while (at < total && render(at) === null) at++;
  return { items, next: at < total ? at : null };
}

function nextOf(page) {
  return page.next === null ? {} : { next_offset: page.next };
}

// -- the readers --------------------------------------------------------------

function groupByStory(chapters) {
  const grouped = new Map();
  for (const chapter of chapters) {
    const id = text(chapter.storyId);
    if (!grouped.has(id)) grouped.set(id, []);
    grouped.get(id).push(chapter);
  }
  return grouped;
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

function count(value, otherwise = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : otherwise;
}

function oneOf(value, allowed, otherwise) {
  return allowed.includes(value) ? value : otherwise;
}

function firstLine(value) {
  const line = value.split('\n').find((l) => l.trim()) ?? '';
  return line.trim().slice(0, 200);
}

function wordsIn(value) {
  const trimmed = value.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

function size(value) {
  return JSON.stringify(value).length;
}
