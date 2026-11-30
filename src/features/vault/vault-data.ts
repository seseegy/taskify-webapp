import { useQuery } from '@powersync/react';
import { eq } from 'drizzle-orm';
import { useMemo } from 'react';
import { toast } from '@/components/ui/toast-store';
import { useDatabase } from '@/db/database-context';
import { softDeleted, touch, withMeta } from '@/db/mutations';
import {
  codeProjects,
  snippetFiles,
  snippets,
  type CodeProject,
  type Snippet,
  type SnippetFile,
} from '@/db/schema';
import { useUser } from '@/features/auth/auth-context';
import { clip, LIMITS } from '@/lib/limits';

// --------------------------------------------------------------------------- snippet
export interface SnippetFilter {
  search?: string;
  language?: string | null;
  favorites?: boolean;
}

export interface SnippetRow extends Snippet {
  file_count: number;
}

export function useSnippets(f: SnippetFilter) {
  const search = f.search?.trim().toLowerCase() ?? '';
  const { data, isLoading } = useQuery<SnippetRow>(
    `SELECT s.*,
            (SELECT COUNT(*) FROM snippet_files f WHERE f.snippet_id = s.id AND f.deleted_at IS NULL) AS file_count
       FROM snippets s
      WHERE s.deleted_at IS NULL
        AND (?1 IS NULL OR s.language = ?1)
        AND (?2 = 0 OR s.is_favorite = 1)
        AND (?3 = '' OR LOWER(s.title || ' ' || COALESCE(s.description, '') || ' ' || s.code) LIKE '%' || ?3 || '%'
             OR EXISTS (SELECT 1 FROM snippet_files f WHERE f.snippet_id = s.id AND f.deleted_at IS NULL
                         AND LOWER(f.name || ' ' || f.code) LIKE '%' || ?3 || '%'))
      ORDER BY s.is_favorite DESC, s.updated_at DESC`,
    [f.language ?? null, f.favorites ? 1 : 0, search],
  );
  return { snippets: data, isLoading };
}

export function useSnippet(id: string | null) {
  const { data } = useQuery<Snippet>('SELECT * FROM snippets WHERE id = ?1', [id ?? '']);
  return data[0];
}

/** Berkas hidup satu snippet, terurut posisi. */
export function useSnippetFiles(id: string | null) {
  const { data, isLoading } = useQuery<SnippetFile>(
    `SELECT * FROM snippet_files
      WHERE snippet_id = ?1 AND deleted_at IS NULL
      ORDER BY position, created_at, id`,
    [id ?? ''],
  );
  return { files: data, isLoading };
}

export function useSnippetLanguages() {
  const { data } = useQuery<{ language: string; n: number }>(
    `SELECT language, COUNT(*) AS n FROM snippets WHERE deleted_at IS NULL GROUP BY language ORDER BY n DESC`,
  );
  return data;
}

// --------------------------------------------------------------------------- project
export interface ProjectRow extends CodeProject {
  versions: number;
  latest_size: number | null;
  latest_label: string | null;
  latest_at: string | null;
  total_size: number;
}

export function useProjects(search: string) {
  const q = search.trim().toLowerCase();
  const { data, isLoading } = useQuery<ProjectRow>(
    `SELECT p.*,
            (SELECT COUNT(*) FROM attachments a WHERE a.entity_type = 'code_project' AND a.entity_id = p.id AND a.deleted_at IS NULL) AS versions,
            (SELECT COALESCE(SUM(size_bytes), 0) FROM attachments a WHERE a.entity_type = 'code_project' AND a.entity_id = p.id AND a.deleted_at IS NULL) AS total_size,
            l.size_bytes AS latest_size, l.version_label AS latest_label, l.created_at AS latest_at
       FROM code_projects p
       LEFT JOIN attachments l ON l.id = (
         SELECT id FROM attachments a WHERE a.entity_type = 'code_project' AND a.entity_id = p.id AND a.deleted_at IS NULL
          ORDER BY a.created_at DESC LIMIT 1)
      WHERE p.deleted_at IS NULL
        AND (?1 = '' OR LOWER(p.name || ' ' || COALESCE(p.description, '')) LIKE '%' || ?1 || '%')
      ORDER BY p.is_favorite DESC, COALESCE(l.created_at, p.updated_at) DESC`,
    [q],
  );
  return { projects: data, isLoading };
}

export function useProject(id: string | null) {
  const { data } = useQuery<CodeProject>('SELECT * FROM code_projects WHERE id = ?1', [id ?? '']);
  return data[0];
}

/** Total pemakaian R2 (lampiran yang belum dihapus). */
export function useStorageUsage() {
  const { data } = useQuery<{ bytes: number; files: number }>(
    `SELECT COALESCE(SUM(size_bytes), 0) AS bytes, COUNT(*) AS files FROM attachments WHERE deleted_at IS NULL`,
  );
  return data[0] ?? { bytes: 0, files: 0 };
}

// --------------------------------------------------------------------------- aksi
export function useVaultActions() {
  const { db } = useDatabase();
  const userId = useUser().id;

  return useMemo(() => {
    const restoreSnippet = async (id: string) => {
      await db
        .update(snippets)
        .set(touch({ deleted_at: null }))
        .where(eq(snippets.id, id));
    };
    const restoreProject = async (id: string) => {
      await db
        .update(codeProjects)
        .set(touch({ deleted_at: null }))
        .where(eq(codeProjects.id, id));
    };
    return {
      /**
       * Simpan snippet beserta berkasnya dalam satu transaksi: berkas yang tidak lagi
       * ada di daftar di-soft-delete, sisanya di-upsert dengan posisi sesuai urutan.
       * Kolom lama language/code dicerminkan dari berkas pertama (trigger server juga
       * menjaganya, cermin lokal membuat daftar langsung benar sebelum sinkron).
       */
      async saveSnippet(v: {
        id?: string;
        title: string;
        description: string | null;
        files: { id?: string; name: string; language: string; code: string }[];
      }) {
        const files = v.files.slice(0, 20).map((f, i) => ({
          id: f.id,
          name: clip(f.name.trim() || `berkas-${i + 1}.txt`, 120),
          language: f.language || 'plaintext',
          code: f.code.slice(0, 262144),
          position: i,
        }));
        const first = files[0] ?? { language: 'plaintext', code: '' };
        const values = {
          title: clip(v.title.trim(), LIMITS.snippetTitle),
          language: first.language,
          code: first.code,
          description: v.description?.trim() || null,
        };
        return db.transaction(async (tx) => {
          let snippetId = v.id;
          if (snippetId) {
            await tx.update(snippets).set(touch(values)).where(eq(snippets.id, snippetId));
          } else {
            const row = withMeta(userId, { ...values, is_favorite: 0, deleted_at: null });
            await tx.insert(snippets).values(row);
            snippetId = row.id;
          }
          const keep = new Set(files.map((f) => f.id).filter(Boolean));
          const existing = await tx
            .select({ id: snippetFiles.id })
            .from(snippetFiles)
            .where(eq(snippetFiles.snippet_id, snippetId));
          for (const old of existing) {
            if (!keep.has(old.id))
              await tx.update(snippetFiles).set(softDeleted()).where(eq(snippetFiles.id, old.id));
          }
          for (const f of files) {
            if (f.id) {
              await tx
                .update(snippetFiles)
                .set(
                  touch({
                    name: f.name,
                    language: f.language,
                    code: f.code,
                    position: f.position,
                    deleted_at: null,
                  }),
                )
                .where(eq(snippetFiles.id, f.id));
            } else {
              await tx.insert(snippetFiles).values(
                withMeta(userId, {
                  snippet_id: snippetId,
                  name: f.name,
                  language: f.language,
                  code: f.code,
                  position: f.position,
                  deleted_at: null,
                }),
              );
            }
          }
          return snippetId;
        });
      },
      async toggleSnippetFavorite(s: Snippet) {
        await db
          .update(snippets)
          .set(touch({ is_favorite: s.is_favorite ? 0 : 1 }))
          .where(eq(snippets.id, s.id));
      },
      async removeSnippet(id: string) {
        await db.update(snippets).set(softDeleted()).where(eq(snippets.id, id));
        toast('Snippet dipindahkan ke Sampah', {
          action: { label: 'Urungkan', onClick: () => restoreSnippet(id) },
        });
      },
      async saveProject(v: {
        id?: string;
        name: string;
        description: string | null;
        repo_url: string | null;
      }) {
        const values = {
          name: clip(v.name.trim(), LIMITS.projectName),
          description: v.description?.trim() || null,
          repo_url: v.repo_url?.trim() || null,
        };
        if (v.id) {
          await db.update(codeProjects).set(touch(values)).where(eq(codeProjects.id, v.id));
          return v.id;
        }
        const row = withMeta(userId, { ...values, is_favorite: 0, position: Date.now() });
        await db.insert(codeProjects).values(row);
        return row.id;
      },
      async toggleProjectFavorite(p: CodeProject) {
        await db
          .update(codeProjects)
          .set(touch({ is_favorite: p.is_favorite ? 0 : 1 }))
          .where(eq(codeProjects.id, p.id));
      },
      async removeProject(id: string) {
        await db.update(codeProjects).set(softDeleted()).where(eq(codeProjects.id, id));
        toast('Project dipindahkan ke Sampah', {
          action: { label: 'Urungkan', onClick: () => restoreProject(id) },
        });
      },
    };
  }, [db, userId]);
}

/** Variabel template {{nama}} unik dalam urutan kemunculan. */
export function templateVariables(code: string): string[] {
  return [...new Set([...code.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)].map((m) => m[1]!))];
}

export function fillTemplate(code: string, values: Record<string, string>): string {
  return code.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (all, name: string) => values[name] ?? all);
}
