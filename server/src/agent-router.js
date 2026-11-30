import { Router } from 'express';
import { EXTENSION_FILE } from '../../wire/contract.mjs';
import { HttpError } from './errors.js';
import { computerOnly } from './security.js';

/**
 * Where the agent door is, for Preferences → Advanced to say, and the Claude
 * Desktop extension that reaches it, for the same panel to hand over.
 *
 * Read-only: the door is always open unless the run said otherwise, so there
 * is no switch to flip and nothing to write down. What the reader needs is the
 * address to give an agent, or the sentence saying why there is none — and,
 * for Claude Desktop, which cannot be given an address on this computer, the
 * file that installs the bridge to it.
 *
 * Computer only, paired or not. The door is on this machine's loopback and a
 * phone could not reach it anyway; an address it cannot use is not worth
 * telling it, and the setting is the computer's, like sharing's. The extension
 * the same: it is installed beside Claude Desktop, on the computer.
 *
 * The door is asked at request time rather than when this is mounted:
 * `bootstrap` makes the app before the door is opened — the door goes up
 * after the main listener, so a start that fails never leaves its port held —
 * and a status read at mounting would say "off" for the whole run. The file
 * likewise, so that building it beside a running development server is enough.
 *
 * Mounted at `ROUTES.agent`, and only when something owns a door. Left out —
 * by a test, by anything that only wants the document API — the route is not
 * there and the app shows nothing about agents.
 *
 * @param {object} what
 * @param {{status(): import('../../wire/contract.mjs').AgentState}} what.agent
 * @param {() => string | null} [what.extension]  where the `.mcpb` is, asked per request
 * @returns {import('express').Router}
 */
export function agentRouter({ agent, extension = () => null }) {
  const router = Router();
  router.use(computerOnly);

  router.get('/', (request, response) => {
    /** @type {import('../../wire/contract.mjs').AgentReport} */
    const report = { ...agent.status(), extension: extension() !== null };
    response.json(report);
  });

  router.get('/extension', (request, response, next) => {
    const file = extension();
    if (!file) {
      throw new HttpError(
        404,
        'This copy of Lamplit has no Claude Desktop extension to hand over. ' +
          'Run npm run mcpb in the repository to build one, or use a packaged Lamplit.',
      );
    }
    // Content-Disposition, from `download`, is what makes a browser — and the
    // Electron window, which leaves downloads to Chromium — save it rather than
    // show it, under the name Claude Desktop opens. A `.mcpb` is a zip, and
    // what opens it is the file name, not the type. Dot folders allowed
    // because the path is this computer's own, and an install under a
    // `.local` or a checkout under a `.dev` would otherwise be a 404.
    response.type('application/zip');
    response.download(file, EXTENSION_FILE, { dotfiles: 'allow' }, (error) => {
      if (error && !response.headersSent) next(error);
    });
  });

  return router;
}
