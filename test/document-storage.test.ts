import { afterEach, expect, it, vi } from 'vitest';
import { readConfig } from '../src/config/env.js';
import { readDocument, removeDocument, storeDocument } from '../src/modules/documents/document.storage.js';

afterEach(() => vi.unstubAllGlobals());

it('stores and retrieves a document through the private Supabase bucket', async () => {
  const config = readConfig({
    DOCUMENT_STORAGE: 'supabase',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SECRET_KEY: 'sb_secret_test',
  });
  const fetchMock = vi.fn(async (_url: URL, options: RequestInit) =>
    new Response(options.method === 'GET' ? 'Policy text' : null));
  vi.stubGlobal('fetch', fetchMock);
  const name = '9934ab66-165e-449a-9726-bfdd0062db66.txt';
  const key = await storeDocument(config, name, Buffer.from('Policy text'), 'text/plain');
  expect(key).toBe(`supabase/${name}`);
  expect((await readDocument(config, key)).toString()).toBe('Policy text');
  await removeDocument(config, key);

  const [[uploadUrl, upload], [downloadUrl], [deleteUrl, deletion]] = fetchMock.mock.calls;
  expect(uploadUrl.pathname).toBe(`/storage/v1/object/groundwork-documents/${name}`);
  expect(upload.headers).toMatchObject({ apikey: 'sb_secret_test', 'x-upsert': 'false' });
  expect(downloadUrl.pathname).toBe(`/storage/v1/object/authenticated/groundwork-documents/${name}`);
  expect(deleteUrl.pathname).toBe('/storage/v1/object/groundwork-documents');
  expect(JSON.parse(String(deletion.body))).toEqual({ prefixes: [name] });
});
