// Mengelola agen dari webapp/APK. Dipanggil fungsi `agents` SETELAH sesi aal2 diperiksa. Tanpa impor Deno.
import type { AgentDb } from './database.ts';
import { normalizeScopes } from './scopes.ts';
import { hashToken, newToken, tokenHint } from './token.ts';

export const EXPIRY_DAYS = [7, 30, 90, 365] as const;
const DAY_MS = 86_400_000;
const ACTIVITY_PAGE = 30;

export class ManageError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const invalid = (message: string) => new ManageError(400, 'invalid_input', message);
const missing = () => new ManageError(404, 'not_found', 'Agen tidak ditemukan atau sudah dicabut.');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (v: unknown): string => {
  if (typeof v !== 'string' || !UUID.test(v)) throw invalid('Id tidak valid.');
  return v;
};
const name = (v: unknown): string => {
  const text = typeof v === 'string' ? v.trim() : '';
  if (text === '' || Array.from(text).length > 60)
    throw invalid('Nama harus 1 sampai 60 karakter.');
  return text;
};
const scopes = (v: unknown) => {
  const list = normalizeScopes(v);
  if (list.length === 0) throw invalid('Pilih minimal satu izin.');
  return list;
};
/** null = tanpa batas. */
const expiry = (v: unknown, now: Date): string | null => {
  if (v === null) return null;
  if (!(EXPIRY_DAYS as readonly unknown[]).includes(v))
    throw invalid('Masa berlaku tidak dikenal.');
  return new Date(now.getTime() + (v as number) * DAY_MS).toISOString();
};

const JSON_AGENT = `jsonb_build_object('id', id, 'name', name, 'hint', hint, 'scopes', to_jsonb(scopes), 'expires_at', expires_at,
  'last_used_at', last_used_at, 'last_client', last_client, 'created_at', created_at)`;
const SCOPES_PARAM = (n: number) => `array(select jsonb_array_elements_text($${n}::text::jsonb))`;

/** Batas 10 agen aktif dijaga database (AG001). */
const tooMany = (e: unknown) =>
  (e as { code?: unknown }).code === 'AG001'
    ? new ManageError(409, 'too_many', 'Sudah ada 10 agen aktif. Cabut salah satu dulu.')
    : e;

export async function manage(
  db: AgentDb,
  userId: string,
  body: Record<string, unknown>,
  now: Date = new Date(),
): Promise<unknown> {
  /** UPDATE satu token aktif milik pengguna; galat bila tidak ada. */
  const change = async (set: string, params: (string | null)[]) => {
    const [agent] = await db.asService((tx) =>
      tx.json(
        `update public.agent_tokens set ${set}
          where id = $1::text::uuid and user_id = $2::text::uuid and revoked_at is null returning ${JSON_AGENT} as r`,
        [uuid(body.id), userId, ...params],
      ),
    );
    if (!agent) throw missing();
    return { agent };
  };

  switch (body.action) {
    case 'list':
      return {
        agents: await db.asService((tx) =>
          tx.json(
            `select ${JSON_AGENT} as r from public.agent_tokens
              where user_id = $1::text::uuid and revoked_at is null order by created_at desc, id`,
            [userId],
          ),
        ),
      };

    case 'create': {
      const token = newToken();
      const id = crypto.randomUUID() as string;
      const params = [
        userId,
        id,
        name(body.name),
        await hashToken(token),
        tokenHint(token),
        JSON.stringify(scopes(body.scopes)),
        expiry(body.expiresInDays, now),
      ];
      try {
        const [agent] = await db.asService(async (tx) => {
          await tx.json(
            `select to_jsonb(true) as r from public.agent_token_create($1::text::uuid, $2::text::uuid, $3::text, $4::text, $5::text,
               ${SCOPES_PARAM(6)}, $7::text::timestamptz)`,
            params,
          );
          return tx.json(
            `select ${JSON_AGENT} as r from public.agent_tokens where id = $1::text::uuid`,
            [id],
          );
        });
        return { agent, token };
      } catch (e) {
        throw tooMany(e);
      }
    }

    case 'update':
      return change(`name = $3::text, scopes = ${SCOPES_PARAM(4)}`, [
        name(body.name),
        JSON.stringify(scopes(body.scopes)),
      ]);

    case 'extend':
      try {
        return await change('expires_at = $3::text::timestamptz', [
          expiry(body.expiresInDays, now),
        ]);
      } catch (e) {
        throw tooMany(e);
      }

    case 'rotate': {
      const token = newToken();
      const result = await change(
        'token_hash = $3::text, hint = $4::text, last_used_at = null, last_client = null',
        [await hashToken(token), tokenHint(token)],
      );
      return { ...result, token };
    }

    case 'revoke':
      await change('revoked_at = now()', []);
      return { ok: true };

    case 'activity': {
      const before = body.before === undefined ? null : String(body.before);
      if (before !== null && Number.isNaN(Date.parse(before)))
        throw invalid('Penanda halaman tidak valid.');
      const rows = await db.asService((tx) =>
        tx.json<{ created_at: string }>(
          `select jsonb_build_object('id', c.id, 'agent_id', c.token_id, 'agent_name', a.name, 'tool', c.tool,
                    'entity_type', c.entity_type, 'entity_id', c.entity_id,
                    'title', case c.entity_type
                      when 'task' then (select x.title from public.tasks x where x.id = c.entity_id and x.user_id = c.user_id)
                      when 'note' then (select coalesce(nullif(x.title, ''), 'Catatan tanpa judul') from public.notes x where x.id = c.entity_id and x.user_id = c.user_id)
                      when 'snippet' then (select x.title from public.snippets x where x.id = c.entity_id and x.user_id = c.user_id)
                      when 'project' then (select x.name from public.code_projects x where x.id = c.entity_id and x.user_id = c.user_id)
                      when 'version' then (select x.file_name from public.attachments x where x.id = c.entity_id and x.user_id = c.user_id)
                      when 'file' then (select x.file_name from public.temp_files x where x.id = c.entity_id and x.user_id = c.user_id)
                      when 'transaction' then (select coalesce(nullif(x.title, ''), 'Transaksi') || ' Rp' || replace(to_char(x.amount, 'FM999,999,999,999,999'), ',', '.') from public.transactions x where x.id = c.entity_id and x.user_id = c.user_id)
                      when 'journal' then (select 'Jurnal ' || to_char(x.entry_date, 'DD-MM-YYYY') from public.journal_entries x where x.id = c.entity_id and x.user_id = c.user_id)
                      when 'habit' then (select x.name from public.habits x where x.id = c.entity_id and x.user_id = c.user_id) end,
                    'error_code', c.error_code, 'undone_at', c.undone_at, 'created_at', c.created_at,
                    'can_undo', c.undone_at is null and exists (select 1 from public.agent_changes x where x.call_id = c.id)) as r
             from public.agent_calls c
             join public.agent_tokens a on a.id = c.token_id
            where c.user_id = $1::text::uuid and ($2::text is null or c.token_id = $2::text::uuid)
              and ($3::text is null or c.created_at < $3::text::timestamptz)
              and ($4::text::boolean or (c.is_write and c.error_code is null))
            order by c.created_at desc, c.id limit ${ACTIVITY_PAGE + 1}`,
          [userId, body.id === undefined ? null : uuid(body.id), before, String(body.all === true)],
        ),
      );
      const calls = rows.slice(0, ACTIVITY_PAGE);
      return { calls, next: rows.length > ACTIVITY_PAGE ? calls.at(-1)!.created_at : null };
    }

    case 'undo': {
      const [result] = await db.asService((tx) =>
        tx.json<string>(`select to_jsonb(public.agent_undo($1::text::uuid, $2::text::uuid)) as r`, [
          userId,
          uuid(body.callId),
        ]),
      );
      if (result === 'ok') return { ok: true };
      if (result === 'conflict')
        throw new ManageError(
          409,
          'conflict',
          'Item ini sudah diubah lagi setelahnya, jadi tidak bisa diurungkan otomatis.',
        );
      throw new ManageError(
        404,
        'not_found',
        'Perubahan ini sudah diurungkan atau lebih dari 7 hari.',
      );
    }

    default:
      throw invalid('Aksi tidak dikenal.');
  }
}
