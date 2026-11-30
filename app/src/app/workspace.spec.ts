import { WritableSignal, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from './core/defaults';
import { NOTHING_MATCHES, stubMatchMedia } from './core/testing/media-queries';
import { ReadAloud } from './chrome/read-aloud';
import { Dialogs } from './dialogs';
import { ChapterRequests } from './store/chapter-requests';
import { ChapterStore } from './store/chapter-store';
import { Persistence } from './store/persistence';
import { SettingsStore } from './store/settings-store';
import { StoryStore } from './store/story-store';
import { Workspace } from './workspace';

/**
 * When the window catches up with what was written outside it.
 *
 * Only the looking-again is under test, so the page is taken out of the
 * component and every store it talks to is a double handed in through the
 * injector: `Persistence.refresh` is the call that matters, and whether it is
 * made — on which events, how many times, and not under a streaming reply — is
 * the whole of this spec. What `refresh` then does is `persistence.spec.ts`'s.
 */
describe('Workspace, looked at again', () => {
  let refresh: ReturnType<typeof vi.fn>;
  let finishRefresh: () => void;
  let streaming: WritableSignal<boolean>;
  let visibility: DocumentVisibilityState;

  beforeEach(() => {
    stubMatchMedia(NOTHING_MATCHES);
    visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', {
      get: () => visibility,
      configurable: true,
    });
    streaming = signal(false);
    // Held open until the test lets it go, the way a real one is held open by
    // three requests to the server.
    refresh = vi.fn(
      () =>
        new Promise<void>((fulfil) => {
          finishRefresh = fulfil;
        }),
    );

    TestBed.configureTestingModule({
      providers: [
        {
          provide: Persistence,
          useValue: { listen: () => undefined, refresh, changed: signal(0) },
        },
        {
          provide: SettingsStore,
          useValue: {
            ui: signal({ ...DEFAULT_SETTINGS.ui, checkForUpdates: false }),
            theme: signal('light'),
            isConnected: () => true,
            reload: () => undefined,
          },
        },
        {
          provide: ChapterStore,
          useValue: {
            isStreaming: streaming,
            palette: signal(null),
            chapter: signal({ id: 'one', scene: 'A lighthouse.' }),
            isUntouched: () => false,
            reload: () => undefined,
          },
        },
        { provide: StoryStore, useValue: { reload: () => undefined } },
        { provide: ChapterRequests, useValue: {} },
        { provide: Dialogs, useValue: { anyOpen: () => false } },
        { provide: ReadAloud, useValue: {} },
      ],
    });
    TestBed.overrideComponent(Workspace, { set: { imports: [], template: '' } });
    TestBed.createComponent(Workspace).detectChanges();
  });

  afterEach(() => {
    delete (document as { visibilityState?: unknown }).visibilityState;
    delete (window as { matchMedia?: unknown }).matchMedia;
  });

  function focus(): void {
    window.dispatchEvent(new FocusEvent('focus'));
  }

  function shown(): void {
    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
  }

  it('catches up when the window is clicked into, though it never stopped being visible', () => {
    focus();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('still catches up when a tab is brought forward', () => {
    shown();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('does not look while the tab is hidden', () => {
    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(refresh).not.toHaveBeenCalled();
  });

  it('looks once when a restored window fires both at once', async () => {
    shown();
    focus();
    expect(refresh).toHaveBeenCalledTimes(1);

    // And once that look is over, the next time is a new one.
    finishRefresh();
    await Promise.resolve();
    await Promise.resolve();
    focus();
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('never looks under a reply that is still arriving', () => {
    streaming.set(true);
    focus();
    shown();
    expect(refresh).not.toHaveBeenCalled();

    streaming.set(false);
    focus();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('is not set off by focus moving between things inside the page', () => {
    const box = document.createElement('input');
    document.body.append(box);
    try {
      box.focus();
      box.dispatchEvent(new FocusEvent('focus'));
      expect(refresh).not.toHaveBeenCalled();
    } finally {
      box.remove();
    }
  });
});
