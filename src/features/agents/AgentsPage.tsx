import { ArrowLeft, Bot, ChevronRight, Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { ActivityList } from './ActivityList';
import { AgentDetailSheet } from './AgentDetailSheet';
import { ago, describeExpiry, describeScopes, stateOf, type AgentState } from './agent-text';
import { AgentsError, listAgents, type Agent } from './agents-api';
import { useNow } from '@/features/tempfiles/useNow';
import { CreateAgentSheet } from './CreateAgentSheet';

const STATES: Record<AgentState, { label: string; tone: 'success' | 'warning' | 'neutral' }> = {
  active: { label: 'Aktif', tone: 'success' },
  expiring: { label: 'Segera berakhir', tone: 'warning' },
  expired: { label: 'Berakhir', tone: 'neutral' },
};

export function AgentsPage() {
  const [agents, setAgents] = useState<Agent[] | null>(null);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [activityKey, setActivityKey] = useState(0);

  const load = useCallback(async () => {
    try {
      setAgents(await listAgents());
      setError(null);
    } catch (e) {
      setError({
        message: (e as Error).message,
        code: e instanceof AgentsError ? e.code : undefined,
      });
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- memuat data dari server saat dibuka
    void load();
    const again = () => void load();
    window.addEventListener('online', again);
    return () => window.removeEventListener('online', again);
  }, [load]);

  const open = agents?.find((a) => a.id === openId);
  const closeCreate = () => {
    setCreating(false);
    void load(); // "terakhir dipakai" bisa berubah selama token ditampilkan
  };

  return (
    <>
      <Link
        to="/pengaturan"
        className="mb-3 inline-flex items-center gap-1.5 text-sm font-semibold text-muted hover:text-fg"
      >
        <ArrowLeft className="size-4" /> Pengaturan
      </Link>
      <PageHeader
        title="Agen AI"
        subtitle="Hubungkan Claude dan agen lain"
        icon={Bot}
        gradient="bg-gradient-brand"
        actions={
          agents && agents.length > 0 ? (
            <Button onClick={() => setCreating(true)} disabled={error !== null}>
              <Plus /> <span className="max-sm:sr-only">Hubungkan agen</span>
            </Button>
          ) : undefined
        }
      />
      {error && (
        <Card role="alert" className="mb-5">
          <p className="text-sm font-semibold">{error.message}</p>
          {error.code === 'mfa_required' ? (
            <p className="mt-1 text-sm text-muted">
              Aktifkan verifikasi dua langkah di{' '}
              <Link to="/pengaturan" className="font-semibold text-primary">
                Pengaturan
              </Link>
              , lalu masuk lagi.
            </p>
          ) : (
            <Button size="sm" variant="secondary" className="mt-3" onClick={() => void load()}>
              Coba lagi
            </Button>
          )}
        </Card>
      )}
      {agents === null && !error && <p className="text-sm text-muted">Memuat agen…</p>}
      {agents?.length === 0 && (
        <Card>
          <EmptyState
            icon={Bot}
            title="Belum ada agen"
            description={
              <>
                Agen AI bisa membaca dan mengisi Taskify sesuai izin yang kamu berikan. Contohnya:
                “Apa tugasku hari ini?”, “Buat tugas kirim laporan besok jam 9”, atau “Tambahkan ini
                ke catatan rapat”.
              </>
            }
          >
            <Button onClick={() => setCreating(true)} disabled={error !== null}>
              <Plus /> Hubungkan agen
            </Button>
          </EmptyState>
        </Card>
      )}
      {agents && agents.length > 0 && (
        <div className="space-y-5">
          <p className="text-sm text-muted">
            Agen membaca dan mengisi Taskify sesuai izinnya. Yang dibacanya ikut terkirim ke
            penyedia AI-nya.
          </p>
          <ul className="space-y-3">
            {agents.map((a) => (
              <li key={a.id}>
                <AgentRow agent={a} onOpen={() => setOpenId(a.id)} />
              </li>
            ))}
          </ul>
          <Card>
            <h2 className="font-semibold">Aktivitas terbaru</h2>
            {/* Dimuat ulang setelah lembar rincian ditutup: di sana perubahan bisa diurungkan. */}
            <ActivityList key={activityKey} />
          </Card>
        </div>
      )}
      <CreateAgentSheet
        open={creating}
        onClose={closeCreate}
        onCreated={(a) => setAgents((old) => [a, ...(old ?? [])])}
      />
      {open && (
        <AgentDetailSheet
          key={open.id}
          agent={open}
          onClose={() => {
            setOpenId(null);
            setActivityKey((k) => k + 1);
          }}
          onChanged={(a) => setAgents((old) => old?.map((x) => (x.id === a.id ? a : x)) ?? null)}
          onRevoked={(id) => {
            setOpenId(null);
            setAgents((old) => old?.filter((x) => x.id !== id) ?? null);
          }}
        />
      )}
    </>
  );
}

function AgentRow({ agent, onOpen }: { agent: Agent; onOpen: () => void }) {
  const now = useNow(30_000);
  const state = STATES[stateOf(agent, now)];
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full items-center gap-3 rounded-2xl p-4 text-left glass transition hover:bg-surface-strong"
    >
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-semibold break-words">{agent.name}</span>
          <Badge tone={state.tone}>{state.label}</Badge>
        </span>
        <span className="mt-1 block text-sm text-muted">
          {describeScopes(agent.scopes)} · {describeExpiry(agent.expires_at, now)}
        </span>
        <span className="block text-sm text-muted">
          {agent.last_used_at ? `Dipakai ${ago(agent.last_used_at, now)}` : 'Belum pernah dipakai'}
        </span>
      </span>
      <ChevronRight className="size-5 shrink-0 text-muted" />
    </button>
  );
}
