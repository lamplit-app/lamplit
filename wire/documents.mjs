// @ts-check

/**
 * What a new story, chapter, character and lore entry look like, said once.
 *
 * The client owns every document shape (`app/src/app/core/models.ts`) and the
 * server owns nothing but the bytes — until something on the server has to
 * *make* a document rather than file one. That something writes the same
 * shapes the app writes, from the same defaults, or the two drift and the app
 * opens a story its own factory would not have made. So the factories and the
 * defaults they fill in live here, and the app's `newStory`, `newChapter` and
 * `core/defaults.ts` are re-exports of them.
 *
 * Only the shapes and the defaults: reading a document an older version wrote
 * (`normaliseStory`, `normaliseChapter`) stays in the app, which is the side
 * that knows what an older version wrote. A spec there checks that a document
 * made here comes back from that reading unchanged.
 *
 * Plain JavaScript with JSDoc types, for the reason `contract.mjs` gives. The
 * typedefs below are the structural minimum the factories promise; the app
 * holds them to its own models by assigning one to the other, so a field that
 * drifts here fails the app's type check rather than a reader's story.
 */

// -- the enumerations ---------------------------------------------------------
//
// Every value a stored field of a closed set may hold. The app's model types
// say the same thing as unions; its spec checks the two say it identically.

/** @type {readonly ['narrator', 'roleplay']} */
export const STORY_MODES = ['narrator', 'roleplay'];

/** @type {readonly ['ensemble', 'one-at-a-time']} */
export const CASTINGS = ['ensemble', 'one-at-a-time'];

/** @type {readonly ['short', 'medium', 'long']} */
export const REPLY_LENGTHS = ['short', 'medium', 'long'];

/** @type {readonly ['fact', 'person', 'place', 'other']} */
export const LORE_CATEGORIES = ['fact', 'person', 'place', 'other'];

/**
 * The blocks of the system prompt a writer may reorder, in the shipped order.
 * Why these four and not the other three is `prompt-builder.ts`'s to say,
 * beside `PINNED_FIRST` and `PINNED_LAST`.
 *
 * @type {readonly ['persona', 'story-so-far', 'lore', 'scene']}
 */
export const MOVABLE_BLOCKS = ['persona', 'story-so-far', 'lore', 'scene'];

/** @typedef {(typeof STORY_MODES)[number]} StoryMode */
/** @typedef {(typeof CASTINGS)[number]} RoleplayCasting */
/** @typedef {(typeof REPLY_LENGTHS)[number]} ReplyLength */
/** @typedef {(typeof LORE_CATEGORIES)[number]} LoreCategory */
/** @typedef {(typeof MOVABLE_BLOCKS)[number] | 'mode' | 'style' | 'author'} BlockId */

// -- the shapes ---------------------------------------------------------------

/**
 * @typedef {object} Instruction
 * @property {boolean} useDefault
 * @property {string} prompt
 */

/**
 * @typedef {object} ScanSettings
 * @property {number} depth
 * @property {boolean} caseSensitive
 * @property {boolean} matchWholeWords
 */

/**
 * @typedef {object} StoryStyle
 * @property {boolean} dialogueOnOwnLine
 * @property {ReplyLength} replyLength
 */

/**
 * @typedef {object} RoleplaySettings
 * @property {RoleplayCasting} casting
 * @property {string} activeCharacterId
 * @property {Instruction} instruction
 */

/**
 * `colour` is the app's to give: `normaliseStory` assigns one from the
 * character's place in the cast on load, so a character made here has none.
 *
 * @typedef {object} Character
 * @property {string} id
 * @property {string} name
 * @property {string} description
 * @property {boolean} enabled
 * @property {string} [colour]
 * @property {string} [colourOverride]
 */

/**
 * @typedef {object} LoreEntry
 * @property {string} id
 * @property {string} title
 * @property {LoreCategory} category
 * @property {string[]} keys
 * @property {string} content
 * @property {boolean} enabled
 * @property {boolean} alwaysOn
 * @property {boolean} [caseSensitive]
 * @property {boolean} [matchWholeWords]
 */

/**
 * @typedef {object} StoryWorld
 * @property {string} storySoFar
 * @property {Instruction} summary
 * @property {LoreEntry[]} entries
 * @property {ScanSettings} scan
 * @property {boolean} extractLore
 */

/**
 * @typedef {object} StoryDocument
 * @property {string} id
 * @property {string} title
 * @property {string} createdAt
 * @property {string} updatedAt
 * @property {StoryMode} mode
 * @property {Instruction} narrator
 * @property {Character[]} characters
 * @property {RoleplaySettings} roleplay
 * @property {{ name: string, description: string }} persona
 * @property {StoryStyle} style
 * @property {StoryWorld} world
 * @property {string} activeChapterId
 * @property {number} chapterCounter
 * @property {BlockId[]} [promptOrder]
 * @property {boolean} autoTheme
 */

/**
 * The rows themselves are the app's business and pass through here untouched;
 * a new chapter has none.
 *
 * @typedef {object} ChapterDocument
 * @property {string} id
 * @property {string} storyId
 * @property {number} number
 * @property {string} title
 * @property {string} scene
 * @property {'writing' | 'closed'} status
 * @property {string} summary
 * @property {string} createdAt
 * @property {string} updatedAt
 * @property {any[]} messages
 * @property {string} [palette]
 * @property {number} [paletteTokens]
 */

/**
 * What a caller may say about a story it is making: any top-level field, and
 * any part of the nested ones — the rest is filled in from the defaults below.
 *
 * @typedef {Partial<Omit<StoryDocument, 'narrator' | 'roleplay' | 'persona' | 'style' | 'world' | 'characters'>> & {
 *   narrator?: Partial<Instruction>,
 *   roleplay?: Partial<Omit<RoleplaySettings, 'instruction'>> & { instruction?: Partial<Instruction> },
 *   persona?: Partial<StoryDocument['persona']>,
 *   style?: Partial<StoryStyle>,
 *   world?: Partial<Omit<StoryWorld, 'summary' | 'scan' | 'entries'>> & {
 *     summary?: Partial<Instruction>,
 *     scan?: Partial<ScanSettings>,
 *     entries?: Partial<LoreEntry>[],
 *   },
 *   characters?: Partial<Character>[],
 * }} StoryFields
 */

// -- the defaults -------------------------------------------------------------

export const DEFAULT_STORY_TITLE = 'Untitled story';

/** Shown read-only in the Story modal until the writer switches on Override. */
export const DEFAULT_NARRATOR_PROMPT = [
  'You are the narrator of an ongoing story, writing it as it happens.',
  'Write in third person, past tense, in clear literary prose. Follow the story',
  'wherever the user takes it: describe what happens, what is said, and what the',
  'world does in return. Advance the scene with every reply and end on something',
  'the user can answer. Never summarise the story back to the user, never break',
  'the frame to comment or ask what they would like, and never write for them.',
].join(' ');

/**
 * And the same for role-play, which until now was told who to be and never how
 * to behave: the cast list was the whole of its preamble.
 *
 * It says nothing about who it must not write for — the style block says that
 * by name, pinned last, where it sticks — nothing about tense, since role-play
 * reads well in either and a model takes its frame from the prose it is given,
 * and nothing about who it plays, which is the casting lines' job and the
 * reason this is one default under both castings.
 */
export const DEFAULT_ROLEPLAY_PROMPT = [
  'You are taking part in a role-play with the user, as the character or',
  'characters described below. Speak and act as them in the first person, in',
  'their own words and their own manner, and stay in character from the first',
  'line to the last. Each of them knows only what they would know, wants what',
  'they want, and is not there to please: let them disagree, refuse, lie, change',
  'the subject or say nothing when that is who they are, rather than agreeing',
  'with the user or waiting to be led. Show what they feel through what they say',
  'and do rather than by naming it. Every reply should move the scene, with',
  'something said, done, noticed or decided that was not there before, and',
  'should leave the user something to answer, though not every turn need end on',
  'a question. Keep to what the scene, the story so far and the conversation',
  'have established, and do not contradict it. Make it clear from the prose who',
  'is speaking rather than putting a name before the line. Write only the',
  "characters' speech, actions and what they perceive: no notes to the user, no",
  'summary of what has happened, no asking what they would like, and never a',
  'step outside the fiction to comment on it.',
].join(' ');

/**
 * The story so far is rewritten, not appended to, so this asks for the whole
 * thing back: the existing summary folded together with the chapter just
 * finished. Modelled on SillyTavern's memory extension default, which does the
 * same ("if a summary already exists, use that as a base and expand it").
 */
export const DEFAULT_SUMMARY_INSTRUCTION = [
  'Rewrite the story so far so that it covers this chapter as well.',
  'Start from the summary as it stands, fold in what happened in this chapter,',
  'and drop the detail that no longer matters. Keep names, places, promises,',
  'injuries and anything else it would be strange for the story to forget.',
  'Write continuous past-tense prose, at most 300 words, and respond with',
  'nothing but the new summary.',
].join(' ');

/** @type {ScanSettings} */
export const DEFAULT_SCAN = {
  depth: 4,
  caseSensitive: false,
  matchWholeWords: false,
};

/**
 * Ensemble, with nobody singled out — the behaviour every story had before
 * casting was a choice, and so what a story that says nothing still gets. The
 * instruction is ours until the writer takes it over, on the same terms as the
 * narrator's.
 *
 * @type {RoleplaySettings}
 */
export const DEFAULT_ROLEPLAY = {
  casting: 'ensemble',
  activeCharacterId: '',
  instruction: { useDefault: true, prompt: '' },
};

/** @type {StoryStyle} */
export const DEFAULT_STYLE = {
  dialogueOnOwnLine: true,
  replyLength: 'medium',
};

// -- ids and times --------------------------------------------------------------

/**
 * A v4 UUID: `crypto.randomUUID` where the runtime offers it, sixteen bytes of
 * `getRandomValues` with the version and variant bits set where it does not.
 *
 * It does not on a phone. `randomUUID` is one of the APIs a browser withholds
 * from a page that did not arrive over HTTPS, and a phone reaches Lamplit at
 * `http://192.168.x.x` — plain HTTP by design, see share.js, and #21 for why a
 * certificate is not a thing this can simply add. The desktop never notices,
 * because `127.0.0.1` and `localhost` count as secure. So the first store to
 * need an id on the phone threw at construction, before anything was on
 * screen, and a paired phone got the boot screen and then a blank page.
 *
 * The global `crypto` rather than `node:crypto`, because the wire imports
 * nothing: Node has had the same global since 19, and it has `randomUUID`.
 *
 * @returns {string}
 */
export function newId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const hex = Array.from(bytes, (byte, at) => stamped(byte, at).toString(16).padStart(2, '0'));
  return [hex.slice(0, 4), hex.slice(4, 6), hex.slice(6, 8), hex.slice(8, 10), hex.slice(10)]
    .map((group) => group.join(''))
    .join('-');
}

/**
 * The seventh byte carries the version, the ninth the variant; the rest are random.
 *
 * @param {number} byte
 * @param {number} at
 * @returns {number}
 */
function stamped(byte, at) {
  if (at === 6) return (byte & 0x0f) | 0x40;
  if (at === 8) return (byte & 0x3f) | 0x80;
  return byte;
}

/** @returns {string} */
export function now() {
  return new Date().toISOString();
}

// -- the factories ------------------------------------------------------------

/**
 * The fields a caller actually gave. A key spelled out with `undefined` in it
 * is a field the caller did not give, and must not overwrite a default with
 * nothing.
 *
 * @template {object} T
 * @param {T | undefined} fields
 * @returns {Partial<T>}
 */
function given(fields) {
  /** @type {Partial<T>} */
  const out = {};
  for (const [key, value] of Object.entries(fields ?? {})) {
    if (value !== undefined) /** @type {Record<string, unknown>} */ (out)[key] = value;
  }
  return out;
}

/**
 * One member of the cast, enabled, with no colour (see the typedef).
 *
 * @param {Partial<Character>} [fields]
 * @returns {Character}
 */
export function character(fields) {
  return { id: newId(), name: '', description: '', enabled: true, ...given(fields) };
}

/**
 * One lore entry, enabled and found by its keys rather than always on. The two
 * scan overrides are left out, which is what "use the story's" means.
 *
 * @param {Partial<LoreEntry>} [fields]
 * @returns {LoreEntry}
 */
export function loreEntry(fields) {
  return {
    id: newId(),
    title: '',
    category: 'fact',
    keys: [],
    content: '',
    enabled: true,
    alwaysOn: false,
    ...given(fields),
  };
}

/**
 * A story with no chapters, in narrator mode, with every instruction ours.
 *
 * The nested fields are merged a level deep, the instructions a level deeper —
 * the same depths `normaliseStory` reads an older document at, so a story made
 * from part of a shape and one read from part of a shape come out alike. Keys
 * keep the order a fresh story writes them in whatever the caller gave.
 *
 * @param {StoryFields} [fields]
 * @returns {StoryDocument}
 */
export function storyDocument(fields = {}) {
  const { narrator, roleplay, persona, style, world, characters, ...rest } = fields;
  return {
    id: newId(),
    title: DEFAULT_STORY_TITLE,
    createdAt: now(),
    updatedAt: now(),
    mode: 'narrator',
    narrator: { useDefault: true, prompt: '', ...given(narrator) },
    characters: (characters ?? []).map(character),
    roleplay: {
      ...DEFAULT_ROLEPLAY,
      ...given(roleplay),
      instruction: { useDefault: true, prompt: '', ...given(roleplay?.instruction) },
    },
    persona: { name: '', description: '', ...given(persona) },
    style: { ...DEFAULT_STYLE, ...given(style) },
    world: {
      storySoFar: world?.storySoFar ?? '',
      summary: { useDefault: true, prompt: '', ...given(world?.summary) },
      entries: (world?.entries ?? []).map(loreEntry),
      scan: { ...DEFAULT_SCAN, ...given(world?.scan) },
      extractLore: world?.extractLore ?? false,
    },
    activeChapterId: '',
    chapterCounter: 0,
    autoTheme: false,
    ...given(rest),
  };
}

/**
 * A chapter being written, with nothing in it yet.
 *
 * @param {string} storyId
 * @param {number} number
 * @param {string} [scene]
 * @param {string} [title]
 * @returns {ChapterDocument}
 */
export function chapterDocument(storyId, number, scene = '', title = '') {
  return {
    id: newId(),
    storyId,
    number,
    title,
    scene,
    status: 'writing',
    summary: '',
    createdAt: now(),
    updatedAt: now(),
    messages: [],
  };
}
