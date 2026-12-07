import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import { DomainError } from './domain/errors.js';
import { createApiRouter } from './routes/apiRoutes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_DIST_DIR = path.resolve(__dirname, '..', '..', 'client', 'dist');

/**
 * Builds the Express application with strict JSON limits, local CORS,
 * API routes, optional built client static serving, and centralized error formatting.
 */
export function createApp(junctionService) {
  const app = express();

  app.use(
    cors({
      origin: [
        "http://localhost:5000",
        "http://127.0.0.1:5000",
        ...(process.env.CLIENT_URL ? [process.env.CLIENT_URL] : []),
      ],
      methods: ["GET", "POST"],
    }),
  );
  app.use(express.json({ limit: '64kb' }));

  app.use('/api', createApiRouter(junctionService));

  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: 'NOT_FOUND',
      message: 'API endpoint not found.'
    });
  });

  if (fs.existsSync(path.join(CLIENT_DIST_DIR, 'index.html'))) {
    app.use(express.static(CLIENT_DIST_DIR));
    app.get('/', (_req, res) => {
      res.sendFile(path.join(CLIENT_DIST_DIR, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => {
      res.json({
        service: 'Factory Floor Traffic & Bay Interlock API',
        status: 'ok',
        dashboard_dev_url: 'http://localhost:5000',
        endpoints: [
          'GET /api/health',
          'GET /api/junctions',
          'POST /api/junctions',
          'GET /api/junctions/:id',
          'POST /api/telemetry/events',
          'POST /api/junctions/:id/commands',
          'POST /api/controller/mode',
          'POST /api/controller/ack',
          'GET /api/junctions/:id/history'
        ]
      });
    });
  }

  app.use((_req, res) => {
    res.status(404).json({
      error: 'NOT_FOUND',
      message: 'Endpoint not found.'
    });
  });

  // Centralized error handler for malformed JSON, DomainError, and unexpected failures
  app.use((err, _req, res, _next) => {
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({
        error: 'MALFORMED_JSON',
        message: 'Invalid JSON request body.'
      });
    }

    if (err?.type === 'entity.too.large') {
      return res.status(413).json({
        error: 'PAYLOAD_TOO_LARGE',
        message: 'Request payload exceeds 64KB limit.'
      });
    }

    if (err instanceof DomainError) {
      return res.status(err.statusCode).json({
        error: err.code,
        message: err.message,
        details: err.details
      });
    }

    console.error('[server error]', err);
    return res.status(500).json({
      error: 'INTERNAL_SERVER_ERROR',
      message: 'Unexpected server error.'
    });
  });

  return app;
}

export default createApp;