import path from 'path';
import express, { Application, Request, Response } from 'express';
import apiV1Routes from './routes';
import { sequelize } from './models';
import { errorMiddleware } from './middlewares/error.middleware';
import { notFoundMiddleware } from './middlewares/not-found.middleware';
import { apiRateLimiter, corsMiddleware, noStore, requestId, securityHeaders } from './middlewares/security.middleware';
import { config } from './config/environment';
import { HTTP_STATUS } from './constants/http-status';

export const createApp = (): Application => {
  const app = express();

  app.disable('x-powered-by');
  // Needed behind a reverse proxy so req.ip (used by rate limiting and logs) is the real client IP.
  app.set('trust proxy', config.security.trustProxy);

  app.use(requestId);
  app.use(securityHeaders);
  app.use(corsMiddleware);
  // Only JSON bodies are parsed here (multipart is handled by multer on the upload routes).
  // `strict` accepts only objects / arrays; flat urlencoded parsing avoids nested-object tricks.
  app.use(express.json({ limit: '1mb', strict: true }));
  app.use(express.urlencoded({ extended: false, limit: '1mb', parameterLimit: 100 }));

  // Public uploads: school logos only. Student Aadhaar copies and photos are private and are
  // never served from here. Moves to S3 later; see services/storage.service.ts.
  app.use(
    '/uploads/logos',
    express.static(path.join(config.upload.dir, 'logos'), {
      index: false,
      dotfiles: 'ignore',
      fallthrough: true,
      setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff'),
    }),
  );

  app.get('/health', async (_req: Request, res: Response) => {
    let database: 'up' | 'down' = 'up';
    try {
      await sequelize.authenticate();
    } catch {
      database = 'down';
    }
    res.setHeader('Cache-Control', 'no-store');
    res.status(database === 'up' ? HTTP_STATUS.OK : HTTP_STATUS.SERVICE_UNAVAILABLE).json({
      success: database === 'up',
      message: database === 'up' ? 'OK' : 'Database unavailable',
      // Environment and uptime help debugging but tell an attacker about the deployment: dev only.
      data: config.isProduction
        ? { timestamp: new Date().toISOString(), database }
        : { environment: config.nodeEnv, uptime: process.uptime(), timestamp: new Date().toISOString(), database },
    });
  });

  app.use('/api/v1', noStore, apiRateLimiter, apiV1Routes);

  app.use(notFoundMiddleware);
  app.use(errorMiddleware);

  return app;
};
