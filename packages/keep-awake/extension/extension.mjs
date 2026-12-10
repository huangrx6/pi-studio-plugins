import path from 'node:path';
import { createRequire } from 'node:module';
import { createKeepAwakeEngine } from './core/engine.mjs';
import { createMacLidControl } from './core/mac-lid.mjs';
import { createPowerGuard } from './core/power-guard.mjs';
import { createScreenSaverController } from './core/screen-saver.mjs';
import { createJsonFileStore } from './core/store.mjs';

const require = createRequire(import.meta.url);

/**
 * Pi Studio adapter.
 *
 * The host only provides a private data directory; every power decision lives in
 * `core/`, which knows nothing about conversations, agents or the harness.
 */
export function activate({ dataDirectory }) {
  const { powerMonitor, powerSaveBlocker, screen } = require('electron');
  const engine = createKeepAwakeEngine({
    blocker: powerSaveBlocker,
    powerMonitor,
    store: createJsonFileStore(path.join(dataDirectory, 'state.json')),
    powerGuard: createPowerGuard({ powerMonitor, screen }),
    screenSaver: createScreenSaverController({ powerMonitor }),
    lidControl: process.platform === 'darwin' ? createMacLidControl({ powerMonitor }) : undefined,
  });

  function projectSummary(snapshot) {
    return [{ kind: 'text', text: snapshot.chipLabel }];
  }

  function projectControl(snapshot) {
    return { viewData: snapshot };
  }

  function provider(project) {
    return {
      read: () => project(engine.snapshot),
      subscribe(context, publish) {
        const off = engine.subscribe(snapshot => {
          if (!context?.signal?.aborted) publish(project(snapshot));
        });
        context?.signal?.addEventListener('abort', off, { once: true });
        return () => {
          context?.signal?.removeEventListener('abort', off);
          off();
        };
      },
    };
  }

  return {
    dataSources: {
      summary: provider(projectSummary),
      state: {
        ...provider(projectControl),
        invoke(context, method, params = {}) {
          context?.signal?.throwIfAborted();
          return engine.invoke(method, params);
        },
      },
    },
    cleanup() {
      engine.close();
    },
  };
}
