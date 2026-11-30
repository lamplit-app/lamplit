import * as wire from '@wire/cast';
import { CastChange, ChapterMessage, Story } from '../core/models';

/**
 * The cast at one moment: who the model plays, and who is in the scene. Named
 * off the record that stores it, so the two can never say different things.
 */
export type CastState = NonNullable<CastChange['was']>;

/*
 * The rules about a record of the cast changing are the wire's, in
 * `wire/cast.mjs`, so that the server files the same record the app does by
 * the same rules; the reasoning behind each is there. Typed here against the
 * app's models, so a drift between the two is a compile error.
 */

/** Who is on stage, as a record of a change stores it. */
export const castState: (story: Story) => CastState = wire.castState;

export const sameCast: (a: CastState | undefined, b: CastState) => boolean = wire.sameCast;

/**
 * The chapter's messages with a record of a change to the cast filed at the
 * end of them, or as they were if there is nothing left to tell anyone. See
 * `wire/cast.mjs` for the three rules.
 */
export const withCastRecord: (
  messages: readonly ChapterMessage[],
  story: Story,
  was: CastState,
) => ChapterMessage[] = wire.withCastRecord;
