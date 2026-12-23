import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { askConfirm } from '@/components/ui/confirm-store';
import { FieldError } from '@/components/ui/FieldError';
import { Input, Label } from '@/components/ui/Input';
import { Sheet } from '@/components/ui/Sheet';
import { cn } from '@/lib/utils';
import type { Scope } from '../../../supabase/functions/_shared/agent/scopes.ts';
import { PRESETS } from './agent-text';
import { createAgent, type Agent, type ExpiryDays } from './agents-api';
import { ExpiryPicker } from './ExpiryPicker';
import { ScopeEditor } from './ScopeEditor';
import { TokenReveal } from './TokenReveal';

type Step = 'permissions' | 'expiry' | 'token';
const TITLES: Record<Step, string> = {
  permissions: 'Hubungkan agen · 1 dari 3',
  expiry: 'Hubungkan agen · 2 dari 3',
  token: 'Hubungkan agen · 3 dari 3',
};

/** Isi di-mount ulang setiap dibuka, jadi token dan isian lama tidak pernah tersisa. */
export function CreateAgentSheet(props: {
  open: boolean;
  onClose: () => void;
  onCreated: (agent: Agent) => void;
}) {
  return props.open ? <OpenSheet {...props} /> : null;
}

function OpenSheet({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (agent: Agent) => void;
}) {
  const [step, setStep] = useState<Step>('permissions');
  const [name, setName] = useState('');
  const [preset, setPreset] = useState<string>(PRESETS[0]!.key);
  const [scopes, setScopes] = useState<Scope[]>(PRESETS[0]!.scopes);
  const [expiry, setExpiry] = useState<ExpiryDays>(90);
  const [made, setMade] = useState<{ agent: Agent; token: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = async () => {
    if (busy) return;
    if (
      made &&
      !copied &&
      !(await askConfirm({
        title: 'Token belum disalin',
        description:
          'Token ini tidak bisa dilihat lagi. Kamu perlu menggantinya nanti di rincian agen.',
        confirmLabel: 'Tutup saja',
        cancelLabel: 'Kembali',
      }))
    )
      return;
    onClose();
  };

  const next = () => {
    if (name.trim() === '') return setError('Beri nama dulu, misalnya "Claude Code laptop".');
    if (scopes.length === 0) return setError('Pilih minimal satu izin.');
    setError(null);
    setStep('expiry');
  };
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await createAgent(name.trim(), scopes, expiry);
      setMade(result);
      setStep('token');
      onCreated(result.agent);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onClose={() => void close()}
      title={TITLES[step]}
      footer={
        step === 'token' ? (
          <Button className="w-full" onClick={() => void close()}>
            Selesai
          </Button>
        ) : (
          <div className="flex gap-2">
            {step === 'expiry' && (
              <Button variant="secondary" disabled={busy} onClick={() => setStep('permissions')}>
                Kembali
              </Button>
            )}
            <Button
              className="flex-1"
              loading={busy}
              onClick={step === 'permissions' ? next : () => void create()}
            >
              {step === 'permissions' ? 'Lanjut' : 'Buat token'}
            </Button>
          </div>
        )
      }
    >
      {step === 'permissions' && (
        <div className="space-y-5">
          <div>
            <Label htmlFor="agent-name">Nama agen</Label>
            <Input
              id="agent-name"
              value={name}
              maxLength={60}
              autoComplete="off"
              placeholder="Claude Code laptop"
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && next()}
            />
          </div>
          <fieldset>
            <legend className="mb-2 text-sm font-semibold">Izin</legend>
            <div className="space-y-2">
              {[
                ...PRESETS,
                { key: 'custom', label: 'Atur sendiri', detail: 'Pilih per bagian' },
              ].map((p) => (
                <label
                  key={p.key}
                  className={cn(
                    'flex cursor-pointer items-start gap-3 rounded-xl p-3 glass has-focus-visible:ring-2 has-focus-visible:ring-primary',
                    preset === p.key && 'ring-2 ring-primary',
                  )}
                >
                  <input
                    type="radio"
                    name="agent-preset"
                    className="mt-1 accent-primary"
                    checked={preset === p.key}
                    onChange={() => {
                      setPreset(p.key);
                      if ('scopes' in p) setScopes(p.scopes);
                    }}
                  />
                  <span>
                    <span className="block text-sm font-semibold">{p.label}</span>
                    <span className="block text-xs text-muted">{p.detail}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          {preset === 'custom' && <ScopeEditor value={scopes} onChange={setScopes} />}
          <p className="text-xs text-muted">
            Yang dibaca agen ikut terkirim ke penyedia AI-nya. Catatan yang dikunci dan Sandi tidak
            pernah bisa dibuka agen.
          </p>
        </div>
      )}
      {step === 'expiry' && (
        <StepHeading text="Berapa lama token berlaku?">
          <ExpiryPicker value={expiry} onChange={setExpiry} />
        </StepHeading>
      )}
      {step === 'token' && made && (
        <TokenReveal agentId={made.agent.id} token={made.token} onCopied={() => setCopied(true)} />
      )}
      <FieldError id="agent-error">{error}</FieldError>
    </Sheet>
  );
}

/** Fokus pindah ke judul langkah, supaya pembaca layar tahu isinya berganti. */
function StepHeading({ text, children }: { text: string; children: React.ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div className="space-y-4">
      <h3 ref={ref} tabIndex={-1} className="font-semibold outline-none">
        {text}
      </h3>
      {children}
    </div>
  );
}
