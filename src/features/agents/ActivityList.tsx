import { Undo2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { toast } from '@/components/ui/toast-store';
import { ago, describeCall } from './agent-text';
import { useNow } from '@/features/tempfiles/useNow';
import { listActivity, undoCall, type AgentCall } from './agents-api';

/** Perubahan yang dibuat agen. Tanpa `agentId` = semua agen. */
export function ActivityList({ agentId }: { agentId?: string }) {
  const [calls, setCalls] = useState<AgentCall[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const now = useNow(30_000);

  const load = useCallback(
    async (before?: string) => {
      setError(null);
      try {
        const page = await listActivity(agentId, before);
        setCalls((old) => (before ? [...(old ?? []), ...page.calls] : page.calls));
        setNext(page.next);
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [agentId],
  );
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- memuat data dari server saat dibuka
    void load();
  }, [load]);

  const undo = async (call: AgentCall) => {
    setBusy(call.id);
    try {
      await undoCall(call.id);
      toast('Diurungkan', { tone: 'success' });
      const undone_at = new Date().toISOString();
      setCalls(
        (old) =>
          old?.map((c) => (c.id === call.id ? { ...c, can_undo: false, undone_at } : c)) ?? null,
      );
    } catch (e) {
      toast((e as Error).message, { tone: 'danger' });
    } finally {
      setBusy(null);
    }
  };

  if (error)
    return (
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <p className="text-danger">{error}</p>
        <Button size="sm" variant="secondary" onClick={() => void load()}>
          Coba lagi
        </Button>
      </div>
    );
  if (calls === null) return <p className="text-sm text-muted">Memuat aktivitas…</p>;
  if (calls.length === 0)
    return <p className="text-sm text-muted">Belum ada perubahan yang dibuat agen.</p>;

  return (
    <>
      <ul className="divide-y divide-line">
        {calls.map((c) => (
          <li key={c.id} className="flex items-center gap-3 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm">
                {!agentId && <span className="font-semibold">{c.agent_name} </span>}
                {describeCall(c)}{' '}
                <span className="font-semibold break-words">{c.title ?? '(sudah dihapus)'}</span>
              </p>
              <p className="text-xs text-muted">
                <time dateTime={c.created_at}>{ago(c.created_at, now)}</time>
              </p>
            </div>
            {c.undone_at ? (
              <Badge>Diurungkan</Badge>
            ) : (
              c.can_undo && (
                <Button
                  size="sm"
                  variant="secondary"
                  loading={busy === c.id}
                  disabled={busy !== null}
                  aria-label={`Urungkan: ${describeCall(c)} ${c.title ?? ''}`}
                  onClick={() => void undo(c)}
                >
                  <Undo2 /> Urungkan
                </Button>
              )
            )}
          </li>
        ))}
      </ul>
      {next && (
        <Button
          size="sm"
          variant="ghost"
          className="mt-2"
          loading={loadingMore}
          disabled={loadingMore}
          onClick={() => {
            setLoadingMore(true);
            void load(next).finally(() => setLoadingMore(false));
          }}
        >
          Muat lebih banyak
        </Button>
      )}
      <p className="mt-2 text-xs text-muted">Perubahan bisa diurungkan selama 7 hari.</p>
    </>
  );
}
