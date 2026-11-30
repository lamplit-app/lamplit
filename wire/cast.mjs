// @ts-check

import { newId, now } from './documents.mjs';

/**
 * Who is on stage, and the record a chapter keeps when that changes.
 *
 * The app files a cast record when the writer switches a character in or out
 * mid-chapter; anything else that changes the cast of a story with a chapter
 * under way has to file the same record by the same rules, or a reader's
 * chapter says two different things depending on who made the change. So the
 * rules live here, and `store/cast-records.ts` and `core/prompt-builder.ts`
 * re-export them; `cast-records.spec.ts` is still what holds them.
 *
 * The one import is a sibling on the wire, which resolves the same in the
 * browser bundle and in Node and brings nothing with it.
 */

/**
 * The cast at one moment: who the model plays, and who is in the scene. The
 * same pair a cast record stores as `was`, so the two can never say different
 * things.
 *
 * @typedef {object} CastState
 * @property {string} activeCharacterId
 * @property {string[]} enabled
 */

/**
 * @typedef {object} CastMember
 * @property {string} id
 * @property {string} name
 * @property {boolean} enabled
 */

/**
 * What a record of a change looks like in a chapter's list of rows.
 *
 * @typedef {object} CastRecord
 * @property {string} id
 * @property {'cast'} kind
 * @property {'system'} role
 * @property {''} content
 * @property {string} createdAt
 * @property {CastState & { was: CastState }} cast
 */

/**
 * Who the model is playing. Naming nobody, or naming somebody who is not in
 * the scene, falls back to the first character who is — a story is never left
 * with a voice it cannot use.
 *
 * @template {CastMember} C
 * @param {{ characters: readonly C[], roleplay: { activeCharacterId: string } }} story
 * @returns {C | null}
 */
export function activeCharacter(story) {
  const cast = story.characters.filter((c) => c.enabled && c.name.trim());
  const named = cast.find((c) => c.id === story.roleplay.activeCharacterId);
  return named ?? cast[0] ?? null;
}

/**
 * Who is on stage, as a record of a change stores it.
 *
 * @param {{ characters: readonly CastMember[], roleplay: { activeCharacterId: string } }} story
 * @returns {CastState}
 */
export function castState(story) {
  return {
    activeCharacterId: activeCharacter(story)?.id ?? '',
    enabled: story.characters.filter((c) => c.enabled).map((c) => c.id),
  };
}

/**
 * @param {CastState | undefined} a
 * @param {CastState} b
 * @returns {boolean}
 */
export function sameCast(a, b) {
  return (
    !!a &&
    a.activeCharacterId === b.activeCharacterId &&
    a.enabled.length === b.enabled.length &&
    a.enabled.every((id, i) => id === b.enabled[i])
  );
}

/**
 * The chapter's messages with a record of a change to the cast filed at the
 * end of them, or as they were if there is nothing left to tell anyone.
 *
 * The record carries the cast as it now stands *and* as it stood, so it says
 * what changed without being read next to its neighbours — a message deleted
 * or replayed between two of them must not change what either means. Two
 * changes with nothing written between them are one change, and it is the
 * older record that knows what the cast was before both, so the newer one
 * replaces it and takes its `was`.
 *
 * A function over the messages rather than a method on the store: three rules
 * about what a record means, none of which is about where chapters are kept,
 * and all three of them worth a test that does not need a store to run.
 *
 * @template {{ kind?: string, cast?: { was?: CastState } }} M
 * @param {readonly M[]} messages
 * @param {{ characters: readonly CastMember[], roleplay: { activeCharacterId: string } }} story
 * @param {CastState} was
 * @returns {(M | CastRecord)[]}
 */
export function withCastRecord(messages, story, was) {
  /** @type {(M | CastRecord)[]} */
  const kept = [...messages];
  const last = messages[messages.length - 1];
  const from = last?.kind === 'cast' ? (last.cast?.was ?? was) : was;
  if (last?.kind === 'cast') kept.pop();

  const cast = castState(story);
  // Clicked away and back again: there is no change left to tell anyone.
  if (sameCast(from, cast)) return kept;

  kept.push({
    id: newId(),
    kind: 'cast',
    role: 'system',
    content: '',
    createdAt: now(),
    cast: { ...cast, was: from },
  });
  return kept;
}
