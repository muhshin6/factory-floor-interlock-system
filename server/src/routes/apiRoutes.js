import express from 'express';
import {
  validateCommandBody,
  validateControllerAckBody,
  validateControllerModeBody,
  validateCreateJunctionBody,
  validateHistoryQuery,
  validateTelemetryBody
} from './validation.js';

export function createApiRouter(junctionService) {
  const router = express.Router();

  router.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      database: 'connected',
      timestamp: new Date().toISOString()
    });
  });

  router.get('/junctions', (_req, res) => {
    const junctions = junctionService.listJunctions();
    res.json({ junctions });
  });

  router.post('/junctions', async (req, res, next) => {
    try {
      const payload = validateCreateJunctionBody(req.body);
      const junction = await junctionService.createJunction(payload);
      res.status(201).json({ junction });
    } catch (err) {
      next(err);
    }
  });

  router.get('/junctions/:id', (req, res, next) => {
    try {
      const junction = junctionService.getJunction(req.params.id);
      res.json({ junction, scoring: junction.scoring });
    } catch (err) {
      next(err);
    }
  });

  router.post('/telemetry/events', async (req, res, next) => {
    try {
      const event = validateTelemetryBody(req.body);
      const result = await junctionService.processTelemetry(event);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/junctions/:id/commands', async (req, res, next) => {
    try {
      const payload = validateCommandBody(req.body);
      const result = await junctionService.processOperatorCommand(req.params.id, payload);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/controller/mode', async (req, res, next) => {
    try {
      const payload = validateControllerModeBody(req.body);
      const junction = await junctionService.setControllerMode(payload.junction_id, payload);
      res.status(200).json({
        junction_id: junction.id,
        controller: junction.controller,
        junction
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/controller/ack', async (req, res, next) => {
    try {
      const payload = validateControllerAckBody(req.body);
      const result = await junctionService.submitControllerAck(payload);
      if (result.scheduled) {
        return res.status(202).json(result);
      }
      if (result.stale) {
        return res.status(409).json({
          applied: false,
          error: 'STALE_OR_UNKNOWN_COMMAND_ID',
          message: 'Command ID does not match active pending command; ignored and audited.',
          junction: result.junction
        });
      }
      return res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/junctions/:id/history', (req, res, next) => {
    try {
      const filters = validateHistoryQuery(req.query);
      const { total, items } = junctionService.getHistory(req.params.id, filters);
      res.json({
        junction_id: req.params.id,
        total,
        limit: filters.limit,
        offset: filters.offset,
        items
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

