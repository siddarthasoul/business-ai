import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { request as httpRequest } from 'node:http';
const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  fetch: vi.fn(),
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
    req.serviceIdentity = {
      credentialId: 'credential-test',
      knowledgeSpaceId: 'space-test',
      knowledgeSpaceSlug: 'portfolio',
      credentialName: 'Test credential',
    };
    next();
  },
}));

import { app } from '../src/app.js';

const endpoint = '/api/v1/service/answer/stream';

describe('Service answer streaming', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    mocks.query.mockReset();
    mocks.fetch.mockReset();
    vi.unstubAllGlobals();
  });

  it('forwards upstream SSE and sends the expected AI request', async () => {
    const sse = [
      'event: sources',
      'data: {"type":"sources","success":true,"results":[]}',
      '',
      'event: token',
      'data: {"type":"token","content":"Hello"}',
      '',
      'event: done',
      'data: {"type":"done"}',
      '',
      '',
    ].join('\n');

    mocks.query.mockResolvedValue({
      rows: [{ id: 'version-1' }, { id: 'version-2' }],
    });

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(sse, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const response = await request(app)
      .post(endpoint)
      .send({ query: '  Tell me about my projects  ' });

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(response.headers['cache-control']).toContain('no-cache');
    expect(response.text).toContain('event: sources');
    expect(response.text).toContain('"content":"Hello"');
    expect(response.text).toContain('event: done');

    expect(mocks.query).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();

    const [url, options] = fetchMock.mock.calls[0] as [
      string,
      RequestInit,
    ];

    expect(url).toContain('/internal/v1/answer/stream');
    expect(options.method).toBe('POST');

    const payload = JSON.parse(String(options.body));
    expect(payload).toEqual({
      query: 'Tell me about my projects',
      knowledge_space_id: 'space-test',
      current_version_ids: ['version-1', 'version-2'],
      limit: 5,
      candidate_limit: 30,
    });
  });

  it('rejects an invalid query without contacting the AI service', async () => {
    const response = await request(app)
      .post(endpoint)
      .send({ query: '   ' });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('INVALID_QUERY');
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('maps an upstream 503 response to provider unavailable', async () => {
    mocks.query.mockResolvedValue({ rows: [] });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('Providers unavailable', { status: 503 }),
      ),
    );

    const response = await request(app)
      .post(endpoint)
      .send({ query: 'Tell me about my work' });

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('LLM_PROVIDERS_UNAVAILABLE');
  });

  it('rejects an upstream response with an invalid content type', async () => {
    mocks.query.mockResolvedValue({ rows: [] });

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response('not an event stream', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    ));

    const response = await request(app)
      .post(endpoint)
      .send({ query: 'Tell me about my work' });

    expect(response.status).toBe(502);
    expect(response.body.error.code).toBe('INVALID_AI_STREAM');
    expect(response.headers['content-type']).toContain('application/json');
  });


  it('forwards an upstream SSE error event without adding a done event', async () => {
    const sse = [
      'event: sources',
      'data: {"type":"sources","success":true,"results":[]}',
      '',
      'event: metadata',
      'data: {"type":"metadata","provider":"gemini","model":"test"}',
      '',
      'event: token',
      'data: {"type":"token","text":"Partial answer"}',
      '',
      'event: error',
      'data: {"type":"error","message":"Answer generation failed"}',
      '',
      '',
    ].join('\n');

    mocks.query.mockResolvedValue({ rows: [] });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(sse, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }),
      ),
    );

    const response = await request(app)
      .post(endpoint)
      .send({ query: 'Tell me about my work' });

    expect(response.status).toBe(200);
    expect(response.text).toContain('event: sources');
    expect(response.text).toContain('event: metadata');
    expect(response.text).toContain('Partial answer');
    expect(response.text).toContain('event: error');
    expect(response.text).toContain('Answer generation failed');
    expect(response.text).not.toContain('event: done');
  });



  it('aborts the upstream request when the client disconnects', async () => {
    mocks.query.mockResolvedValue({ rows: [] });

    let resolveFetchStarted!: () => void;
    let resolveAborted!: () => void;

    const fetchStarted = new Promise<void>((resolve) => {
      resolveFetchStarted = resolve;
    });

    const aborted = new Promise<void>((resolve) => {
      resolveAborted = resolve;
    });

    let upstreamSignal: AbortSignal | undefined;

    const fetchMock = vi.fn((_url: string, options: RequestInit) => {
      upstreamSignal = options.signal as AbortSignal;
      upstreamSignal.addEventListener('abort', () => resolveAborted(), {
        once: true,
      });

      resolveFetchStarted();

      return new Promise<Response>((_resolve, reject) => {
        upstreamSignal!.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        );
      });
    });

    vi.stubGlobal('fetch', fetchMock);

    const server = app.listen(0, '127.0.0.1');

    try {
      await new Promise<void>((resolve) => server.once('listening', resolve));

      const address = server.address();

      if (!address || typeof address === 'string') {
        throw new Error('Could not determine test server port');
      }

      const clientRequest = httpRequest({
        hostname: '127.0.0.1',
        port: address.port,
        path: endpoint,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });

      clientRequest.on('error', () => undefined);
      clientRequest.end(JSON.stringify({ query: 'Tell me about my work' }));

      await fetchStarted;
      clientRequest.destroy();

      await expect(aborted).resolves.toBeUndefined();
      expect(upstreamSignal?.aborted).toBe(true);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  });

  it('returns a timeout error when the AI service does not respond', async () => {
    mocks.query.mockResolvedValue({ rows: [] });

    const originalSetTimeout = globalThis.setTimeout;

    vi.spyOn(globalThis, 'setTimeout').mockImplementation(
      ((handler: TimerHandler, timeout?: number, ...args: any[]) =>
        originalSetTimeout(
          handler,
          timeout === 120_000 ? 50 : timeout,
          ...args,
        )) as typeof setTimeout,
    );

    let upstreamSignal: AbortSignal | undefined;

    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, options: RequestInit) => {
        upstreamSignal = options.signal as AbortSignal;

        return new Promise<Response>((_resolve, reject) => {
          upstreamSignal!.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        });
      }),
    );

    const server = app.listen(0, '127.0.0.1');

    try {
      await new Promise<void>((resolve) => server.once('listening', resolve));

      const address = server.address();

      if (!address || typeof address === 'string') {
        throw new Error('Could not determine test server port');
      }

      const response = await new Promise<{
        statusCode: number;
        body: string;
      }>((resolve, reject) => {
        const req = httpRequest({
          hostname: '127.0.0.1',
          port: address.port,
          path: endpoint,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        }, (res) => {
          let body = '';

          res.setEncoding('utf8');
          res.on('data', (chunk: string) => body += chunk);
          res.on('end', () => resolve({
            statusCode: res.statusCode ?? 0,
            body,
          }));
        });

        req.on('error', reject);
        req.end(JSON.stringify({ query: 'Tell me about my work' }));
      });

      expect(upstreamSignal?.aborted).toBe(true);
      expect(response.statusCode).toBe(504);
      expect(JSON.parse(response.body).error.code).toBe('AI_STREAM_TIMEOUT');
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  }, 10_000);


  it('sends an SSE error when timeout occurs after streaming starts', async () => {
    mocks.query.mockResolvedValue({ rows: [] });

    const originalSetTimeout = globalThis.setTimeout;

    vi.spyOn(globalThis, 'setTimeout').mockImplementation(
      ((handler: TimerHandler, timeout?: number, ...args: any[]) =>
        originalSetTimeout(
          handler,
          timeout === 120_000 ? 50 : timeout,
          ...args,
        )) as typeof setTimeout,
    );

    let upstreamSignal: AbortSignal | undefined;

    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, options: RequestInit) => {
        upstreamSignal = options.signal as AbortSignal;

        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode(
                'event: sources\ndata: {"type":"sources","success":true,"results":[]}\n\n',
              ),
            );

            upstreamSignal!.addEventListener(
              'abort',
              () => controller.error(new DOMException('Aborted', 'AbortError')),
              { once: true },
            );
          },
        });

        return Promise.resolve(
          new Response(stream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          }),
        );
      }),
    );

    const server = app.listen(0, '127.0.0.1');

    try {
      await new Promise<void>((resolve) => server.once('listening', resolve));

      const address = server.address();

      if (!address || typeof address === 'string') {
        throw new Error('Could not determine test server port');
      }

      const response = await new Promise<{
        statusCode: number;
        body: string;
      }>((resolve, reject) => {
        const req = httpRequest({
          hostname: '127.0.0.1',
          port: address.port,
          path: endpoint,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        }, (res) => {
          let body = '';

          res.setEncoding('utf8');
          res.on('data', (chunk: string) => body += chunk);
          res.on('end', () => resolve({
            statusCode: res.statusCode ?? 0,
            body,
          }));
        });

        req.on('error', reject);
        req.end(JSON.stringify({ query: 'Tell me about my work' }));
      });

      expect(upstreamSignal?.aborted).toBe(true);
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain('event: sources');
      expect(response.body).toContain('event: error');
      expect(response.body).toContain('Answer generation timed out');
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  }, 10_000);

});
