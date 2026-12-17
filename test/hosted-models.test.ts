import { afterEach, describe, expect, it, vi } from 'vitest';
import { readConfig } from '../src/config/env.js';
import { createModelProvider } from '../src/modules/ai/create-model-provider.js';

afterEach(() => vi.unstubAllGlobals());

describe('hosted model providers', () => {
  it('sends the correct retrieval task for a document and a search query', async () => {
    const fetchMock = vi.fn(async (_url: string, _options: RequestInit) =>
      Response.json({ embeddings: [{ values: [0.5, 0.5, 0.5] }] }));
    vi.stubGlobal('fetch', fetchMock);
    const model = createModelProvider(readConfig({
      EMBEDDING_PROVIDER: 'gemini',
      EMBEDDING_MODEL: 'gemini-embedding-001',
      EMBEDDING_DIMENSIONS: 3,
      GEMINI_API_KEY: 'test-key',
    }));
    await expect(model.embed(['Vacation policy'])).resolves.toEqual([[0.5, 0.5, 0.5]]);
    await model.embed(['How much vacation can I take?'], 'query');
    expect(fetchMock.mock.calls.map(([, options]) => JSON.parse(String(options.body)).requests[0].taskType))
      .toEqual(['RETRIEVAL_DOCUMENT', 'RETRIEVAL_QUERY']);
    expect(fetchMock.mock.calls[0][1].headers).toMatchObject({ 'x-goog-api-key': 'test-key' });
  });

  it('rejects a Gemini response with the wrong vector size', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ embeddings: [{ values: [1] }] })));
    const model = createModelProvider(readConfig({
      EMBEDDING_PROVIDER: 'gemini',
      EMBEDDING_MODEL: 'gemini-embedding-001',
      EMBEDDING_DIMENSIONS: 3,
      GEMINI_API_KEY: 'test-key',
    }));
    await expect(model.embed(['Policy'])).rejects.toMatchObject({ code: 'EMBEDDING_UNAVAILABLE' });
  });

  it('rejects Groq output that cannot be trusted as an answer with citations', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      choices: [{ message: { content: JSON.stringify({ answer: 'Policy answer', citations: ['1'] }) } }],
    })));
    const model = createModelProvider(readConfig({
      CHAT_PROVIDER: 'groq',
      CHAT_MODEL: 'llama-3.1-8b-instant',
      GROQ_API_KEY: 'test-key',
    }));
    await expect(model.answer('Use source material', 'Question')).rejects.toMatchObject({
      code: 'CHAT_MODEL_UNAVAILABLE',
    });
  });
});
