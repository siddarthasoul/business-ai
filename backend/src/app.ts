import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { healthRouter } from './modules/health/health.routes.js';
import { serviceRouter } from './modules/service/service.routes.js';
import { notFoundHandler } from './middleware/not-found.js';
import { errorHandler } from './middleware/error-handler.js';
import { corsMiddleware, generalRateLimit } from './middleware/security.js';

export const app = express();

app.disable('x-powered-by');

app.use(helmet());
app.use(corsMiddleware);
app.use(generalRateLimit);
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));
app.use(pinoHttp({ logger }));

app.use(`${env.API_PREFIX}/health`, healthRouter);
app.use(`${env.API_PREFIX}/service`, serviceRouter);

app.use(notFoundHandler);
app.use(errorHandler);