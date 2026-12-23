/** Panggilan ke Edge Function `agents`. Data agen hanya ada di server, tidak ikut sinkron. */
import { env } from '@/lib/env';
import { supabase } from '@/lib/supabase';
import type { Scope } from '../../../supabase/functions/_shared/agent/scopes.ts';

export interface Agent {
  id: string;
  name: string;
  /** 4 karakter terakhir token, untuk mengenali. */
  hint: string;
  scopes: Scope[];
  expires_at: string | null;
  last_used_at: string | null;
  last_client: string | null;
  created_at: string;
}

export interface AgentCall {
  id: string;
  agent_id: string;
  agent_name: string;
  tool: string;
  entity_type: 'task' | 'note' | 'snippet' | 'project' | 'version' | 'file' | null;
  entity_id: string | null;
  /** null = itemnya sudah dihapus permanen. */
  title: string | null;
  undone_at: string | null;
  can_undo: boolean;
  created_at: string;
}

export type ExpiryDays = 7 | 30 | 90 | 365 | null;

export class AgentsError extends Error {
  readonly code: string | undefined;
  constructor(message: string, code?: string) {
    super(message);
    this.name = 'AgentsError';
    this.code = code;
  }
}

async function call<T>(body: Record<string, unknown>): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false)
    throw new AgentsError('Perlu internet untuk mengelola agen.', 'offline');
  const { data, error } = await supabase.functions.invoke<T>('agents', { body });
  if (error) {
    const response = (error as { context?: unknown }).context;
    const detail = (
      response instanceof Response ? await response.json().catch(() => null) : null
    ) as { error?: string; code?: string } | null;
    throw new AgentsError(detail?.error ?? 'Server tidak bisa dihubungi. Coba lagi.', detail?.code);
  }
  return data as T;
}

export const listAgents = async () => (await call<{ agents: Agent[] }>({ action: 'list' })).agents;

export const createAgent = (name: string, scopes: Scope[], expiresInDays: ExpiryDays) =>
  call<{ agent: Agent; token: string }>({ action: 'create', name, scopes, expiresInDays });

export const updateAgent = async (id: string, name: string, scopes: Scope[]) =>
  (await call<{ agent: Agent }>({ action: 'update', id, name, scopes })).agent;

export const extendAgent = async (id: string, expiresInDays: ExpiryDays) =>
  (await call<{ agent: Agent }>({ action: 'extend', id, expiresInDays })).agent;

export const rotateAgent = (id: string) =>
  call<{ agent: Agent; token: string }>({ action: 'rotate', id });

export const revokeAgent = (id: string) => call<{ ok: true }>({ action: 'revoke', id });

export const listActivity = (id?: string, before?: string) =>
  call<{ calls: AgentCall[]; next: string | null }>({
    action: 'activity',
    ...(id ? { id } : {}),
    ...(before ? { before } : {}),
  });

export const undoCall = (callId: string) => call<{ ok: true }>({ action: 'undo', callId });

/**
 * Wilayah database. Tanpa ini fungsi berjalan di dekat pemanggil (Claude memanggil dari Amerika) dan setiap
 * kueri menyeberang samudra: sekitar 1 detik per perintah, bukan 0,2. Diukur di docs/mcptaskify.md tahap 0.
 */
const DATABASE_REGION = 'ap-northeast-2';

export const mcpUrl = () =>
  `${env.supabaseUrl}/functions/v1/mcp?forceFunctionRegion=${DATABASE_REGION}`;
