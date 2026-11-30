import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { SETTINGS_ID } from '../../../wire/contract.mjs';
import { writeAtomic } from '../fs-atomic.js';
import { defaultLog } from '../log.js';

/**
 * The agent's journal: every document as it stood before the agent changed it.
 *
 * The daily backup is taken when Lamplit starts, so it has never seen what the
 * writer did today — and an agent rewrites exactly the things a writer spent
 * today on: the story so far, the lore, a scene. So before each write through
 * the agent door the document as it stood is copied to
 * `<backups>/agent/<collection>-<id>-<time>.json`, and the newest
 * {@link KEEP} copies of each document are kept. Undoing an agent is then
 * opening one of these and putting it back, which needs no tool.
 *
 * A failure to keep a copy is logged and does not stop the write. The copy is
 * insurance on top of a write that is already conditional and atomic, and on
 * top of the daily archive; a backups folder that has gone read-only, or a
 * disk that is full, would otherwise turn every agent write into a refusal for
 * a reason that has nothing to do with the document — and a refusal the agent
 * can do nothing about. The log line says the copy is missing, so the loss of
 * undo is never silent to whoever reads the console.
 *
 * The API key never reaches the journal: a copy of the settings has it blanked,
 * the way nothing the agent door sends anywhere ever carries it.
 */

/** How many copies of one document are kept. */
export const KEEP = 20;

/**
 * @param {object} options
 * @param {string} [options.backupsDir]  no folder, no journal: a test, or a run without one
 * @param {import('../log.js').Log} [options.log]
 * @param {() => number} [options.clock] milliseconds, for a test that needs time to stand still
 */
export function createJournal({ backupsDir, log = defaultLog, clock = Date.now }) {
  if (!backupsDir) return { dir: '', keep: async () => {} };
  const dir = join(backupsDir, 'agent');
  /** The last stamp handed out per document, so two copies in one millisecond do not share a name. */
  const last = new Map();

  return {
    dir,
    /**
     * Copies the document as it stands now. Never throws.
     *
     * @param {string} collection
     * @param {string} id
     * @param {unknown} document
     */
    async keep(collection, id, document) {
      try {
        await mkdir(dir, { recursive: true });
        const prefix = `${collection}-${id}-`;
        const name = `${prefix}${stampFor(prefix)}.json`;
        await writeAtomic(
          join(dir, name),
          `${JSON.stringify(blanked(collection, document), null, 2)}\n`,
        );
        await prune(dir, collection, id);
      } catch (error) {
        log(
          `agent journal: could not keep a copy of ${collection}/${id} before changing it ` +
            `(${error.message}); the change went ahead without one`,
        );
      }
    },
  };

  /**
   * The time as ISO 8601 with the colons and the dot turned into hyphens, which
   * Windows will put in a file name and which still sorts as the time does.
   */
  function stampFor(prefix) {
    const previous = last.get(prefix) ?? 0;
    const at = Math.max(clock(), previous + 1);
    last.set(prefix, at);
    return new Date(at).toISOString().replace(/[:.]/g, '-');
  }
}

/** Keeps the newest {@link KEEP} copies of one document; the names sort by time. */
async function prune(dir, collection, id) {
  const mine = new RegExp(
    `^${escaped(collection)}-${escaped(id)}-\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-\\d{3}Z\\.json$`,
  );
  const copies = (await readdir(dir)).filter((name) => mine.test(name)).sort();
  for (const name of copies.slice(0, Math.max(0, copies.length - KEEP))) {
    await rm(join(dir, name), { force: true });
  }
}

/** The settings with the key cut out; every other document as it is. */
function blanked(collection, document) {
  if (collection !== SETTINGS_ID || typeof document !== 'object' || document === null) {
    return document;
  }
  const connection = /** @type {Record<string, unknown>} */ (document).connection;
  if (typeof connection !== 'object' || connection === null) return document;
  return { ...document, connection: { ...connection, apiKey: '' } };
}

function escaped(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
