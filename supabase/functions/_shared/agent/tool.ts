// Bentuk satu alat MCP + galat yang boleh dibaca agen.
import type { z } from 'zod';
import type { Tx } from './database.ts';
import type { LocalDate } from '../local-date.ts';
import type { Scope } from './scopes.ts';
import type { Storage } from './storage.ts';

export type ErrorCode =
  | 'invalid_input'
  | 'not_found'
  | 'ambiguous'
  | 'conflict'
  | 'quota_full'
  | 'not_uploaded'
  | 'rate_limited'
  | 'internal';

/** Galat yang dijelaskan ke agen: pesannya harus memberi tahu cara memperbaikinya. */
export class ToolError extends Error {
  readonly code: ErrorCode;
  readonly extra: Record<string, unknown>;
  constructor(code: ErrorCode, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.extra = extra;
  }
}

export interface ToolContext {
  tx: Tx;
  storage: Storage;
  /** Asal webapp, untuk tautan publik. */
  appOrigin: string;
  userId: string;
  now: Date;
  today: LocalDate;
  tokenId: string;
  scopes: readonly string[];
}

export interface ToolResult {
  data: Record<string, unknown>;
  /** Item yang dibuat/diubah, untuk catatan aktivitas. */
  entityId?: string;
}

export interface Tool {
  name: string;
  title: string;
  description: string;
  /** null = selalu tersedia. */
  scope: Scope | null;
  write: boolean;
  /** Dipanggil ulang dengan argumen sama tidak mengubah apa pun lagi. */
  idempotent: boolean;
  /** Jatah tersendiri; bawaannya mengikuti `write`. */
  bucket?: 'upload';
  entity?:
    | 'task'
    | 'note'
    | 'snippet'
    | 'project'
    | 'version'
    | 'file'
    | 'transaction'
    | 'journal'
    | 'habit';
  input: z.ZodObject;
  output: z.ZodObject;
  run(ctx: ToolContext, args: never): Promise<ToolResult>;
}

/** Menjaga tipe argumen `run` mengikuti skema `input`. */
export const defineTool = <S extends z.ZodObject>(
  tool: Omit<Tool, 'input' | 'run'> & {
    input: S;
    run(ctx: ToolContext, args: z.infer<S>): Promise<ToolResult>;
  },
): Tool => tool as unknown as Tool;
