// Cloudflare R2 untuk fungsi `mcp`. Kuncinya hanya ada di secret fungsi (lihat ../r2.ts).
import { objectUrl, r2 } from '../r2.ts';
import { attachmentDisposition, normalizeEtag } from '../tempfiles.ts';
import type { Storage } from './storage.ts';

const HEAD_TIMEOUT_MS = 6000;

export const r2Storage: Storage = {
  async signPut(key, size, ttl) {
    const signed = await r2.sign(
      new Request(`${objectUrl(key)}?X-Amz-Expires=${ttl}`, {
        method: 'PUT',
        headers: { 'content-length': String(size), 'if-none-match': '*' },
      }),
      { aws: { signQuery: true, allHeaders: true } },
    );
    return signed.url;
  },
  async signGet(key, fileName, ttl) {
    const url = new URL(objectUrl(key));
    url.searchParams.set('X-Amz-Expires', String(ttl));
    url.searchParams.set('response-content-disposition', attachmentDisposition(fileName));
    url.searchParams.set('response-content-type', 'application/octet-stream');
    return (await r2.sign(new Request(url, { method: 'GET' }), { aws: { signQuery: true } })).url;
  },
  async head(key) {
    // Transaksi database sedang terbuka: jangan menunggu penyimpanan yang macet.
    const res = await r2.fetch(objectUrl(key), {
      method: 'HEAD',
      signal: AbortSignal.timeout(HEAD_TIMEOUT_MS),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`R2 HEAD ${res.status}`);
    return {
      size: Number(res.headers.get('content-length')),
      etag: normalizeEtag(res.headers.get('etag')),
    };
  },
};
