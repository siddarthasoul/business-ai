import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  identity: {
    credentialId: 'integration-test',
    knowledgeSpaceId: '8ee3271a-9c18-427b-9efc-66f025df67b2',
    knowledgeSpaceSlug: 'inkline' as const,
    credentialName: 'Integration test',
  },
}));

vi.mock('../src/db/pool.js', () => ({
  pool: {
    query: mocks.query,
    on: vi.fn(),
    end: vi.fn(),
  },
}));

vi.mock('../src/db/redis.js', () => ({
  disconnectRedis: vi.fn(),
}));

vi.mock('../src/modules/auth/service-auth.middleware.js', () => ({
  requireServiceAuth: (req: any, _res: any, next: any) => {
    req.serviceIdentity = mocks.identity;
    next();
  },
}));

import { app } from '../src/app.js';

const integrationDescribe =
  process.env.RUN_AI_STREAM_INTEGRATION === '1' ? describe : describe.skip;

integrationDescribe('Express to FastAPI streaming integration', () => {
  afterEach(() => {
    mocks.query.mockReset();
  });

  it(
    'streams a real Qdrant-grounded answer through Express',
    async () => {
      mocks.query.mockResolvedValue({
        rows: [{
          id: '56cd75a2-81fc-4068-bd46-14d9a2fe270c',
        }],
      });

      const response = await request(app)
        .post('/api/v1/service/answer/stream')
        .send({
          query: 'What is a RAG system, and why does it retrieve information before generating an answer?',
        })
        .timeout({ response: 90000, deadline: 120000 });

      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toContain('text/event-stream');
      expect(response.text).toContain('event: sources');
      expect(response.text).toContain('event: metadata');
      expect(response.text).toContain('event: token');
      expect(response.text).toContain('event: done');
      expect(response.text).toContain('Retrieval-Augmented Generation');

      console.log('Integration result:', {
        status: response.status,
        contentType: response.headers['content-type'],
        events: [...response.text.matchAll(/^event: (.+)$/gm)].map(m => m[1]),
        answerContainsGroundedConcept: response.text.includes('Retrieval-Augmented Generation'),
      });
    },
    130000,
  );
});
