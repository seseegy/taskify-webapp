import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { askConfirm } from '@/components/ui/confirm-store';
import { FieldError } from '@/components/ui/FieldError';
import { Input, Label } from '@/components/ui/Input';
import { Sheet } from '@/components/ui/Sheet';
import { toast } from '@/components/ui/toast-store';
import { ActivityList } from './ActivityList';
import { ago, describeExpiry } from './agent-text';
import {
  extendAgent,
  revokeAgent,
  rotateAgent,
  updateAgent,
  type Agent,
  type ExpiryDays,
} from './agents-api';
import { ExpiryPicker } from './ExpiryPicker';
import { useNow } from '@/features/tempfiles/useNow';
import { ScopeEditor } from './ScopeEditor';
import { TokenReveal } from './TokenReveal';

type Job = 'save' | 'extend' | 'rotate' | 'revoke';

export function AgentDetailSheet({
  agent,
  onClose,
  onChanged,
  onRevoked,
}: {
  agent: Agent;
  onClose: () => void;
  onChanged: (agent: Agent) => void;
  onRevoked: (id: string) => void;
}) {
  const [name, setName] = useState(agent.name);
  const [scopes, setScopes] = useState(agent.scopes);
  const [expiry, setExpiry] = useState<ExpiryDays>(90);
  const [token, setToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState<string | null>(null);

  const now = useNow(30_000);
  const changed = name.trim() !== agent.name || scopes.join() !== agent.scopes.join();

  const run = async (kind: Job, work: () => Promise<void>) => {
    setJob(kind);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setJob(null);
    }
  };

  const save = () =>
    run('save', async () => {
      onChanged(await updateAgent(agent.id, name.trim(), scopes));
      toast('Izin disimpan', { tone: 'success' });
    });
  const extend = () =>
    run('extend', async () => {
      onChanged(await extendAgent(agent.id, expiry));
      toast('Masa berlaku diperbarui', { tone: 'success' });
    });
  const rotate = async () => {
    const ok = await askConfirm({
      title: 'Ganti token?',
      description: 'Token lama langsung mati. Agen perlu diatur ulang dengan token baru.',
      confirmLabel: 'Ganti token',
    });
    if (ok)
      await run('rotate', async () => {
        const result = await rotateAgent(agent.id);
        onChanged(result.agent);
        setCopied(false);
        setToken(result.token);
      });
  };
  const revoke = async () => {
    const ok = await askConfirm({
      title: `Cabut akses ${agent.name}?`,
      description: 'Agen langsung tidak bisa masuk. Data yang sudah dibuatnya tetap ada.',
      confirmLabel: 'Cabut akses',
    });
    if (ok)
      await run('revoke', async () => {
        await revokeAgent(agent.id);
        toast('Akses dicabut', { tone: 'success' });
        onRevoked(agent.id);
      });
  };

  const close = async () => {
    if (job) return;
    if (token && !copied) {
      const leave = await askConfirm({
        title: 'Token belum disalin',
        description: 'Token ini tidak bisa dilihat lagi setelah ditutup.',
        confirmLabel: 'Tutup saja',
        cancelLabel: 'Kembali',
      });
      if (!leave) return;
    }
    onClose();
  };

  return (
    <Sheet open onClose={() => void close()} title={agent.name}>
      {token ? (
        <TokenReveal agentId={agent.id} token={token} onCopied={() => setCopied(true)} />
      ) : (
        <div className="space-y-7">
          <p className="text-sm text-muted">
            Token …{agent.hint} · {describeExpiry(agent.expires_at, now)}
            <br />
            {agent.last_used_at
              ? `Dipakai ${ago(agent.last_used_at, now)}${agent.last_client ? ` oleh ${agent.last_client}` : ''}`
              : 'Belum pernah dipakai'}
          </p>
          <section className="space-y-4">
            <div>
              <Label htmlFor="agent-detail-name">Nama agen</Label>
              <Input
                id="agent-detail-name"
                value={name}
                maxLength={60}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <ScopeEditor value={scopes} onChange={setScopes} />
            <Button
              className="w-full"
              disabled={!changed || name.trim() === '' || scopes.length === 0 || job !== null}
              loading={job === 'save'}
              onClick={() => void save()}
            >
              Simpan
            </Button>
          </section>
          <section className="space-y-3">
            <h3 className="text-sm font-semibold">Masa berlaku mulai hari ini</h3>
            <ExpiryPicker value={expiry} onChange={setExpiry} />
            <Button
              size="sm"
              variant="secondary"
              disabled={job !== null}
              loading={job === 'extend'}
              onClick={() => void extend()}
            >
              Terapkan
            </Button>
          </section>
          <section>
            <h3 className="text-sm font-semibold">Aktivitas</h3>
            <ActivityList agentId={agent.id} />
          </section>
          <section className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              disabled={job !== null}
              loading={job === 'rotate'}
              onClick={() => void rotate()}
            >
              Ganti token
            </Button>
            <Button
              variant="danger"
              disabled={job !== null}
              loading={job === 'revoke'}
              onClick={() => void revoke()}
            >
              Cabut akses
            </Button>
          </section>
        </div>
      )}
      <FieldError id="agent-error">{error}</FieldError>
    </Sheet>
  );
}
