/** Klien MCP kecil + penyimpanan tiruan untuk tes server agen. */
import { expect } from 'vitest';
import type { Storage, StoredObject } from '../functions/_shared/agent/storage.ts';

export type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export type Handler = (req: Request) => Promise<Response>;

export const APP = 'https://taskify.test';

/** Menyimpan apa yang "diunggah": isi `objects` untuk meniru PUT ke R2. */
export function fakeStorage() {
  const objects = new Map<string, StoredObject>();
  /** Isi sungguhan untuk dibaca sepotong-sepotong; `reads` mencatat berapa byte yang diambil. */
  const contents = new Map<string, Uint8Array>();
  const reads: number[] = [];
  const signed: { method: string; key: string; size?: number; ttl: number }[] = [];
  const storage: Storage = {
    signPut: (key, size, ttl) => {
      signed.push({ method: 'PUT', key, size, ttl });
      return Promise.resolve(`https://r2.test/${key}?sig`);
    },
    signGet: (key, _name, ttl) => {
      signed.push({ method: 'GET', key, ttl });
      return Promise.resolve(`https://r2.test/${key}?get`);
    },
    read: (key, start, length) => {
      reads.push(length);
      const bytes = contents.get(key)?.slice(start, start + length);
      return bytes?.length === length
        ? Promise.resolve(bytes)
        : Promise.reject(new Error('potongan tidak ada'));
    },
    head: (key) => Promise.resolve(objects.get(key) ?? null),
  };
  return { storage, objects, contents, reads, signed };
}

export const request = (
  body: unknown,
  token?: string,
  headers: Record<string, string> = {},
  url = 'https://x.test/mcp',
) =>
  new Request(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

export async function parse(res: Response): Promise<Json> {
  const text = await res.text();
  return JSON.parse(text.startsWith('{') ? text : text.slice(text.indexOf('data: ') + 6)) as Json;
}

export function client(handle: () => Handler) {
  const rpc = async (token: string, method: string, params: Json = {}) =>
    parse(
      await handle()(
        request({ jsonrpc: '2.0', id: 1, method, params }, token, {
          'mcp-protocol-version': '2025-11-25',
          'user-agent': 'uji/1.0',
        }),
      ),
    );
  /** Hasil alat, `{ failed, code, … }` untuk galat alat, atau `{ rpc_error }`. */
  const call = async (token: string, name: string, args: Json = {}): Promise<Json> => {
    const { result, error } = await rpc(token, 'tools/call', { name, arguments: args });
    if (error) return { rpc_error: error };
    const text = result.content[0].text as string;
    const body = (text.startsWith('{') ? JSON.parse(text) : { message: text }) as Json;
    if (result.isError) return { failed: true, ...body };
    expect(result.structuredContent).toEqual(body);
    return body;
  };
  return { rpc, call };
}
