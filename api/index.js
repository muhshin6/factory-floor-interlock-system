import { SimulatedController } from '../server/src/controller/simulatedController.js';
import { openDatabase } from '../server/src/persistence/database.js';
import { JunctionRepository } from '../server/src/persistence/junctionRepository.js';
import { JunctionService } from '../server/src/services/junctionService.js';
import { createApp } from '../server/src/app.js';

/**
 * Vercel serverless entry point. Builds the full single-process stack lazily on
 * the first request per instance and hands requests to the Express app, which is
 * itself a plain (req, res) function. Never call listen() here.
 *
 * The deployment filesystem is read-only, so the SQLite file lives in /tmp
 * (override with DB_PATH). State survives only while this instance stays warm.
 */
let appPromise;

function getApp() {
  if (!appPromise) {
    appPromise = (async () => {
      const db = openDatabase(process.env.DB_PATH || '/tmp/interlock.sqlite');
      const repo = new JunctionRepository(db);
      const controller = new SimulatedController();
      const service = new JunctionService({ db, repo, controller });
      await service.startup();
      console.log('[api] interlock stack ready');
      return createApp(service);
    })();
    // Allow the next invocation to retry if initialization failed.
    appPromise.catch(() => {
      appPromise = undefined;
    });
  }
  return appPromise;
}

export default async function handler(req, res) {
  const app = await getApp();
  // Vercel may mount the function with the /api prefix stripped from req.url;
  // Express mounts its router at /api, so restore the full path first.
  if (!req.url.startsWith('/api')) {
    req.url = req.url.startsWith('/') ? `/api${req.url}` : `/api/${req.url}`;
  }
  return app(req, res);
}
