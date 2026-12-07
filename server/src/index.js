import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SimulatedController } from './controller/simulatedController.js';
import { openDatabase } from './persistence/database.js';
import { JunctionRepository } from './persistence/junctionRepository.js';
import { JunctionService } from './services/junctionService.js';
import { createApp } from './app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'interlock.sqlite');

async function main() {
  const db = openDatabase(DB_PATH);
  const repo = new JunctionRepository(db);
  const controller = new SimulatedController();
  const junctionService = new JunctionService({ db, repo, controller });

  await junctionService.startup();

  const app = createApp(junctionService);
  const server = app.listen(PORT, () => {
    console.log(`Factory Interlock server listening on http://localhost:${PORT}`);
    console.log(`SQLite DB path: ${path.resolve(DB_PATH)}`);
  });

  const shutdown = () => {
    junctionService.close();
    server.close(() => {
      db.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Failed to start Factory Interlock server:', err);
  process.exit(1);
});

