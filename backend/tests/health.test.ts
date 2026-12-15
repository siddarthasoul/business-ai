
import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { disconnectRedis } from '../src/db/redis.js';

describe('Health endpoints', () => {
  afterAll(async () => {
    await Promise.allSettled([
      pool.end(),
      disconnectRedis(),
    ]);
  });

  it('reports that the API is alive', async () => {
    const response = await request(app).get('/api/v1/health/live');

    expect(response.status).toBe(200);
    expect(response.body.data.status).toBe('alive');
  });

  it('reports PostgreSQL and Redis readiness', async () => {
    const response = await request(app).get('/api/v1/health/ready');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      success: true,
      data: {
        status: 'ready',
        database: 'connected',
        redis: 'connected',
      },
    });
  });

  it('returns a consistent 404 response', async () => {
    const response = await request(app).get('/api/v1/not-found');

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('ROUTE_NOT_FOUND');
  });
});
