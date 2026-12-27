import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { config } from './config.js';
import authRoutes from './routes/auth.js';
import matchRoutes from './routes/matches.js';
import predictionRoutes from './routes/predictions.js';
import askRoutes from './routes/ask.js';
import { createChatRouter } from './routes/chat.js';
import { createRateLimiter } from './middleware/rateLimit.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDistDir = path.resolve(__dirname, '../../client/dist');

export function createApp({ pubsub = null, rateLimiter = null } = {}) {
  const app = express();
  const limiter =
    rateLimiter ||
    createRateLimiter({
      maxRequests: 5,
      windowMs: 10_000,
      redisClient: pubsub?.redisClient || null,
    });

  app.use(cors({ origin: config.corsOrigin }));
  app.use(express.json({ limit: '100kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/health', (_req, res) => {
    res.status(200).json({
      status: 'OK',
      message: 'Krikbuzz backend is running',
    });
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/matches', matchRoutes);
  app.use('/api/matches', predictionRoutes);
  app.use('/api/matches', createChatRouter({ rateLimiter: limiter, getPubSub: () => pubsub }));
  app.use('/api/matches', askRoutes);

  // Serve built React client in production (single-service deploy on Render).
  if (fs.existsSync(clientDistDir)) {
    app.use(express.static(clientDistDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/ws')) {
        return next();
      }
      return res.sendFile(path.join(clientDistDir, 'index.html'));
    });
  }

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use((err, _req, res, _next) => {
    console.error('Unhandled error:', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
