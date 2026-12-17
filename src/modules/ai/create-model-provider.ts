import { z } from 'zod';
import type { Config } from '../../config/env.js';
import { AppError } from '../../common/errors.js';
import { answerSchema, ollamaProvider, validateVectors, type ModelProvider } from './model.provider.js';

const embeddingResponse = z.object({
  embeddings: z.array(z.object({ values: z.array(z.number()) })),
});
const chatResponse = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
  usage: z.object({ prompt_tokens: z.number(), completion_tokens: z.number() }).optional(),
});

async function postJson(url: string, headers: Record<string, string>, body: object, timeout: number) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
    redirect: 'error',
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Model request failed');
  }
  return response.json() as Promise<unknown>;
}

function geminiEmbeddings(config: Config): ModelProvider['embed'] {
  const key = config.GEMINI_API_KEY;
  if (!key) throw new Error('GEMINI_API_KEY is required when EMBEDDING_PROVIDER=gemini');
  if (config.EMBEDDING_MODEL !== 'gemini-embedding-001') {
    throw new Error('The Gemini text adapter requires EMBEDDING_MODEL=gemini-embedding-001');
  }
  const model = 'models/gemini-embedding-001';
  const url = `https://generativelanguage.googleapis.com/v1beta/${model}:batchEmbedContents`;
  return async (texts, purpose = 'document') => {
    if (!texts.length) return [];
    try {
      const result = embeddingResponse.parse(await postJson(url, { 'x-goog-api-key': key }, {
        requests: texts.map(text => ({
          model,
          content: { parts: [{ text }] },
          taskType: purpose === 'query' ? 'RETRIEVAL_QUERY' : 'RETRIEVAL_DOCUMENT',
          outputDimensionality: config.EMBEDDING_DIMENSIONS,
        })),
      }, config.MODEL_TIMEOUT_MS));
      const vectors = result.embeddings.map(embedding => embedding.values);
      validateVectors(vectors, texts.length, config.EMBEDDING_DIMENSIONS);
      return vectors;
    } catch {
      throw new AppError(503, 'EMBEDDING_UNAVAILABLE', 'Gemini embeddings are currently unavailable.');
    }
  };
}

function groqChat(config: Config): ModelProvider['answer'] {
  const key = config.GROQ_API_KEY;
  if (!key) throw new Error('GROQ_API_KEY is required when CHAT_PROVIDER=groq');
  return async (system, question) => {
    try {
      const result = chatResponse.parse(await postJson('https://api.groq.com/openai/v1/chat/completions',
        { Authorization: `Bearer ${key}` }, {
          model: config.CHAT_MODEL,
          temperature: 0,
          max_completion_tokens: 1200,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: system + '\nReturn a JSON object with an answer string and a citations array of integers.' },
            { role: 'user', content: question },
          ],
        }, config.MODEL_TIMEOUT_MS));
      return {
        ...answerSchema.parse(JSON.parse(result.choices[0].message.content)),
        inputTokens: result.usage?.prompt_tokens,
        outputTokens: result.usage?.completion_tokens,
      };
    } catch {
      throw new AppError(503, 'CHAT_MODEL_UNAVAILABLE', 'Groq answer generation is currently unavailable.');
    }
  };
}

export function createModelProvider(config: Config): ModelProvider {
  const local = ollamaProvider(config);
  return {
    embed: config.EMBEDDING_PROVIDER === 'gemini' ? geminiEmbeddings(config) : local.embed,
    answer: config.CHAT_PROVIDER === 'groq' ? groqChat(config) : local.answer,
  };
}
