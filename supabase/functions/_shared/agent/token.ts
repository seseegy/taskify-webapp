// Token agen: `tsk_` + 32 byte acak. Hanya SHA-256-nya yang disimpan. MURNI.
// Hash cepat cukup: tokennya 256 bit acak, bukan sandi buatan manusia yang bisa ditebak.

export const TOKEN_RE = /^tsk_[A-Za-z0-9_-]{43}$/;

export function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const b64 = btoa(String.fromCharCode(...bytes));
  return `tsk_${b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const tokenHint = (token: string) => token.slice(-4);
