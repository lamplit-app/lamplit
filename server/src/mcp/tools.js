import { defaultLog } from '../log.js';
import { Refusal } from './library.js';
import { TOOL_DEFINITIONS } from './tool-definitions.js';

/**
 * The tool table: each definition from `tool-definitions.js` with the handler
 * that answers it. Nothing else — what a tool says about itself is over there,
 * what it reads is in `library.js`, and what it writes is in `edits.js`.
 *
 * Every answer is one `text` block of compact JSON, which is what every client
 * shows and every model reads. A refusal is `isError` with one sentence saying
 * what to do instead; anything else that goes wrong is this server's fault,
 * written to the log in full and said to the agent in a sentence that names no
 * path on this computer.
 *
 * And every answer, refusal or not, passes through one last check before it
 * leaves: the API key, as the settings hold it now, is cut out of it. The
 * library never puts it in — the overview says `has_api_key` and no more — but
 * a key pasted into a story's notes is a key in a story, and whatever a tool
 * returns goes to the provider the agent runs on.
 */

/** Said when a tool fails for a reason that is ours rather than the agent's. */
const FAULT = 'Lamplit could not read its documents just now; the reason is in its console.';
const WRITE_FAULT =
  'Lamplit could not finish that change; the reason is in its console. Read the story again ' +
  'before trying once more, since part of it may have been saved.';

/** What the key is replaced with, wherever it turns up. */
const REDACTED = '[the API key]';

/**
 * @param {object} options
 * @param {ReturnType<typeof import('./library.js').createLibrary>} options.library
 * @param {ReturnType<typeof import('./edits.js').createEdits>} options.edits
 * @param {import('../log.js').Log} [options.log]
 */
export function createTools({ library, edits, log = defaultLog }) {
  /** @type {Record<string, (args: any) => Promise<unknown>>} */
  const handlers = {
    get_overview: (args) => library.overview(args),
    get_story: (args) => library.story(args),
    get_lore: (args) => library.lore(args),
    get_chapter: (args) => library.chapter(args),
    search: (args) => library.search(args),
    create_story: (args) => edits.createStory(args),
    update_story: (args) => edits.updateStory(args),
    upsert_characters: (args) => edits.upsertCharacters(args),
    remove_characters: (args) => edits.removeCharacters(args),
    upsert_lore: (args) => edits.upsertLore(args),
    remove_lore: (args) => edits.removeLore(args),
    update_chapter: (args) => edits.updateChapter(args),
    close_chapter: (args) => edits.closeChapter(args),
  };
  const named = new Set(TOOL_DEFINITIONS.map((tool) => tool.name));
  for (const name of Object.keys(handlers)) {
    if (!named.has(name)) throw new Error(`a handler for ${name}, which no definition names`);
  }

  return TOOL_DEFINITIONS.map((definition) => {
    const handler = handlers[definition.name];
    if (!handler) throw new Error(`no handler for the tool ${definition.name}`);
    const fault = definition.annotations.readOnlyHint ? FAULT : WRITE_FAULT;
    return { ...definition, handler: answering(definition.name, handler, fault) };
  });

  function answering(name, handler, fault) {
    return async (args) => {
      let said;
      let isError = false;
      try {
        said = JSON.stringify(await handler(args ?? {}));
      } catch (error) {
        isError = true;
        if (error instanceof Refusal) {
          said = error.message;
        } else {
          log(`agent door: ${name} failed: ${error?.stack ?? error}`);
          said = fault;
        }
      }
      return {
        content: [{ type: 'text', text: await withoutTheKey(said) }],
        ...(isError ? { isError: true } : {}),
      };
    };
  }

  async function withoutTheKey(said) {
    let key = '';
    try {
      key = await library.secret();
    } catch (error) {
      // No settings to read is no key to leak; an unreadable file is the same.
      log(`agent door: could not read the settings to check an answer: ${error.message}`);
    }
    // Four characters is not a key, and cutting every "test" out of a story
    // would make the answer wrong for nothing.
    if (key.length < 8) return said;
    // And as JSON spells it, for a key with a quote or a backslash in it.
    return said.replaceAll(key, REDACTED).replaceAll(JSON.stringify(key).slice(1, -1), REDACTED);
  }
}
