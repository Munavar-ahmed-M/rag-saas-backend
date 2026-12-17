import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Config } from '../../config/env.js';
import { AppError } from '../../common/errors.js';

const remotePrefix = 'supabase/';

function assertObjectName(name: string) {
  if (!/^[a-f0-9-]{36}\.(txt|pdf)$/.test(name)) throw new Error('Invalid internal storage key');
}

export function filePath(config: Config, key: string) {
  assertObjectName(key);
  return path.join(config.DATA_DIR, 'uploads', key);
}

async function storageRequest(config: Config, route: string, options: RequestInit) {
  const { SUPABASE_URL: url, SUPABASE_SECRET_KEY: key } = config;
  if (!url || !/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(url) || !key?.startsWith('sb_secret_')) {
    throw new AppError(503, 'DOCUMENT_STORAGE_UNAVAILABLE', 'Supabase document storage is not configured.');
  }
  try {
    const response = await fetch(new URL('/storage/v1/object/' + route, url), {
      ...options,
      headers: { ...options.headers, apikey: key },
      signal: AbortSignal.timeout(30000),
      redirect: 'error',
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Storage request failed');
    }
    return response;
  } catch {
    throw new AppError(503, 'DOCUMENT_STORAGE_UNAVAILABLE', 'Supabase document storage is currently unavailable.');
  }
}

export async function storeDocument(config: Config, name: string, data: Buffer, mime: string) {
  assertObjectName(name);
  if (config.DOCUMENT_STORAGE === 'local') {
    await mkdir(path.join(config.DATA_DIR, 'uploads'), { recursive: true });
    await writeFile(filePath(config, name), data, { flag: 'wx' });
    return name;
  }
  const response = await storageRequest(config, `${config.SUPABASE_DOCUMENT_BUCKET}/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': mime, 'x-upsert': 'false' },
    body: new Uint8Array(data),
  });
  await response.body?.cancel();
  return remotePrefix + name;
}

export async function readDocument(config: Config, key: string) {
  if (!key.startsWith(remotePrefix)) return readFile(filePath(config, key));
  const name = key.slice(remotePrefix.length);
  assertObjectName(name);
  const response = await storageRequest(config, `authenticated/${config.SUPABASE_DOCUMENT_BUCKET}/${name}`, {
    method: 'GET',
  });
  return Buffer.from(await response.arrayBuffer());
}

export async function removeDocument(config: Config, key: string) {
  if (!key.startsWith(remotePrefix)) return rm(filePath(config, key), { force: true });
  const name = key.slice(remotePrefix.length);
  assertObjectName(name);
  const response = await storageRequest(config, config.SUPABASE_DOCUMENT_BUCKET, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefixes: [name] }),
  });
  await response.body?.cancel();
}
