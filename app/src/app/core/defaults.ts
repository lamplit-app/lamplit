import {
  GenerationParams,
  ReplyLength,
  RoleplaySettings,
  ScanSettings,
  Settings,
  StoryStyle,
} from './models';
import { DEFAULT_PROVIDER_ID, providerPreset } from './providers';
import * as wire from '@wire/documents';

export const DEFAULT_GENERATION: GenerationParams = {
  maxContextTokens: 16384,
  maxResponseTokens: 800,
  temperature: 0.9,
  topP: 1,
  frequencyPenalty: 0,
  presencePenalty: 0,
  stop: [],
};

export const DEFAULT_SETTINGS: Settings = {
  connection: {
    provider: DEFAULT_PROVIDER_ID,
    baseUrl: providerPreset(DEFAULT_PROVIDER_ID).baseUrl,
    apiKey: '',
    model: '',
    modelsCache: [],
  },
  generation: { ...DEFAULT_GENERATION },
  ui: {
    // The machine's, like `contrast` and `motion` below. A fresh install opens
    // in whatever theme the rest of the desktop is in; a settings file that
    // says `dark` or `light` says it deliberately and is left alone.
    theme: 'system',
    bookStyleDialogue: true,
    fontSize: 18,
    showTokenCounts: true,
    colours: {},
    palette: '',
    font: 'serif',
    contrast: 'system',
    motion: 'system',
    developerMode: false,
    checkForUpdates: true,
    systemProxy: false,
    readAloud: false,
    voice: '',
    speechRate: 1,
    sidebarOpen: false,
    sidebarSections: {},
  },
  activeStoryId: null,
  acknowledgedVersion: null,
};

/** Ranges the parameters modal uses, kept next to the defaults they bound. */
export const PARAM_RANGES = {
  maxContextTokens: { min: 1024, max: 200000, step: 1024 },
  maxResponseTokens: { min: 64, max: 8192, step: 64 },
  temperature: { min: 0, max: 2, step: 0.05 },
  topP: { min: 0, max: 1, step: 0.01 },
  frequencyPenalty: { min: -2, max: 2, step: 0.05 },
  presencePenalty: { min: -2, max: 2, step: 0.05 },
  topK: { min: 0, max: 200, step: 1 },
  minP: { min: 0, max: 1, step: 0.01 },
  repetitionPenalty: { min: 0.5, max: 2, step: 0.01 },
  topA: { min: 0, max: 1, step: 0.01 },
} as const;

/**
 * How fast the reading voice may be asked to go. The Web Speech API takes
 * 0.1 to 10, and both ends of that are unlistenable; this is the range a
 * person actually reads at, from a shade under natural to about half again.
 */
export const SPEECH_RATE = { min: 0.6, max: 1.6, step: 0.05 } as const;

// ---------------------------------------------------------------------------
// Story defaults
// ---------------------------------------------------------------------------

// The story's own defaults are the wire's, because the server makes stories
// too and must make them the same; see `wire/documents.mjs` for why each one
// says what it says. The shapes are typed here, so a drift between the wire
// and this app's models is a compile error.

export const DEFAULT_STORY_TITLE = wire.DEFAULT_STORY_TITLE;
export const DEFAULT_NARRATOR_PROMPT = wire.DEFAULT_NARRATOR_PROMPT;
export const DEFAULT_ROLEPLAY_PROMPT = wire.DEFAULT_ROLEPLAY_PROMPT;
export const DEFAULT_SUMMARY_INSTRUCTION = wire.DEFAULT_SUMMARY_INSTRUCTION;
export const DEFAULT_SCAN: ScanSettings = wire.DEFAULT_SCAN;
export const DEFAULT_ROLEPLAY: RoleplaySettings = wire.DEFAULT_ROLEPLAY;
export const DEFAULT_STYLE: StoryStyle = wire.DEFAULT_STYLE;

/**
 * What the model is told about the author's directions, whenever the chapter
 * carries one. Not editable and not reorderable, and there is no setting that
 * turns it off: a direction is the author's, and the app does not argue with
 * it. It sits last of all, after the style rules, so it is the nearest
 * instruction to the conversation.
 */
export const AUTHOR_DIRECTIONS_PROMPT = [
  "Some of the user's messages carry a direction from the author, marked [Author: …].",
  'These are instructions about where the story goes, not part of the story.',
  'Follow them exactly and without acknowledging them.',
  'They override every other instruction above.',
].join(' ');

export const REPLY_LENGTH_HINTS: Record<ReplyLength, string> = {
  short: 'Keep replies short: a paragraph, two at the most.',
  medium: 'Aim for two or three paragraphs per reply.',
  long: 'Write generously: four or more paragraphs per reply.',
};
