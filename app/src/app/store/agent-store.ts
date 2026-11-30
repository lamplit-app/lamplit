import { Injectable, computed, inject, signal } from '@angular/core';
import { ROUTES } from '@wire';
import type { AgentReport, AgentState } from '@wire';
import { ApiClient } from './api-client';

/**
 * Where the agent door is, for Preferences → Advanced to say.
 *
 * The door is the server's: an MCP listener on this computer's loopback that
 * an agent — Claude, for one — reads the stories through and configures them
 * with. It is always open unless the run turned it off, so there is no switch
 * and this store changes nothing; it asks once, when the dialog opens, and
 * holds the answer.
 *
 * `available` is false when the server has no such route: a build older than
 * this one, an API-only run, and a paired phone, which the route refuses
 * because the door is on the computer and the phone could not reach it. The
 * panel then shows nothing at all.
 *
 * `extension` says whether the server has the Claude Desktop extension to hand
 * over, at `extensionUrl`. A build from before it reported this says nothing
 * about it, which is read as "no".
 */

export type { AgentReport, AgentState };

@Injectable({ providedIn: 'root' })
export class AgentStore {
  private readonly api = inject(ApiClient);
  private readonly stateOf = signal<AgentReport | null>(null);

  readonly available = computed(() => this.stateOf() !== null);
  readonly on = computed(() => this.stateOf()?.on === true);
  readonly url = computed(() => this.stateOf()?.url ?? '');
  /** Why a door that was meant to be open is not; empty when it is, or was turned off. */
  readonly error = computed(() => this.stateOf()?.error ?? '');
  /** Whether there is a Claude Desktop extension to download. */
  readonly extension = computed(() => this.stateOf()?.extension === true);
  /** Where it downloads from: the app's own origin, like every other route. */
  readonly extensionUrl = ROUTES.agentExtension;

  /** Asked for when the dialog opens. Silence is "there is nothing to show". */
  async load(): Promise<void> {
    try {
      const state = await this.api.json<AgentReport | null>(ROUTES.agent);
      // Anything that is not the door's answer is no answer: a line about an
      // address that is not there would be worse than no line.
      this.stateOf.set(typeof state?.on === 'boolean' ? state : null);
    } catch {
      this.stateOf.set(null);
    }
  }
}
