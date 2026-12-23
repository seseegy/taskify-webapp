import { Check, Copy, Eye, EyeOff, Loader2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { toast } from '@/components/ui/toast-store';
import { listAgents, mcpUrl } from './agents-api';
import { CLIENTS, setupFor, type ClientKind } from './agent-text';

const POLL_MS = 4000;
const POLL_LIMIT_MS = 10 * 60_000;

/** Token hanya ada di state komponen ini: tidak ditulis ke penyimpanan, alamat, atau log. */
export function TokenReveal({
  agentId,
  token,
  onCopied,
}: {
  agentId: string;
  token: string;
  onCopied: () => void;
}) {
  const [client, setClient] = useState<ClientKind>('claude-code');
  const [visible, setVisible] = useState(false);
  const connection = useConnection(agentId);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  const masked = `tsk_••••••••${token.slice(-4)}`;
  const { steps, code } = setupFor(client, mcpUrl(), token);

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onCopied();
      toast(`${what} disalin`, { tone: 'success' });
    } catch {
      setVisible(true);
      toast('Tidak bisa menyalin otomatis. Pilih teksnya lalu salin sendiri.', { tone: 'danger' });
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h3 ref={heading} tabIndex={-1} className="font-semibold outline-none">
          Salin sekarang
        </h3>
        <p className="text-sm text-muted">
          Token ini tidak bisa dilihat lagi setelah ditutup. Jangan bagikan ke siapa pun.
        </p>
      </div>
      <div className="rounded-xl p-3 glass">
        <code className="block text-sm break-all select-all">{visible ? token : masked}</code>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => void copy(token, 'Token')}>
            <Copy /> Salin token
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setVisible(!visible)}>
            {visible ? <EyeOff /> : <Eye />} {visible ? 'Sembunyikan' : 'Tampilkan'}
          </Button>
        </div>
      </div>
      <div>
        <p className="mb-2 text-sm font-semibold">Hubungkan</p>
        <SegmentedControl
          label="Aplikasi agen"
          value={client}
          options={CLIENTS}
          onChange={setClient}
          className="[&_button]:px-1.5 max-sm:[&_button]:text-xs"
        />
        <ol className="mt-3 space-y-1 text-sm">
          {steps.map((step, i) => (
            <li key={step}>{steps.length > 1 ? `${i + 1}. ${step}` : step}</li>
          ))}
        </ol>
        <pre className="mt-3 max-h-44 overflow-auto rounded-xl p-3 text-xs break-all whitespace-pre-wrap glass">
          {visible ? code : code.replaceAll(token, masked)}
        </pre>
        <Button
          size="sm"
          variant="secondary"
          className="mt-2"
          onClick={() => void copy(code, client === 'claude-code' ? 'Perintah' : 'Pengaturan')}
        >
          <Copy /> Salin {client === 'claude-code' ? 'perintah' : 'pengaturan'}
        </Button>
      </div>
      <p role="status" className="flex items-center gap-2 text-sm font-semibold">
        {connection === 'connected' ? (
          <>
            <Check className="size-4 text-success" /> Terhubung. Agen sudah bisa memakai Taskify.
          </>
        ) : connection === 'stopped' ? (
          'Belum ada koneksi. Kalau sudah dipasang, statusnya tampil di daftar agen setelah dipakai.'
        ) : (
          <>
            <Loader2 className="size-4 text-muted motion-safe:animate-spin" /> Menunggu koneksi
            pertama…
          </>
        )}
      </p>
    </div>
  );
}

/** Pantau sampai agen pertama kali memanggil server, supaya pengguna tahu pengaturannya benar. */
function useConnection(agentId: string): 'waiting' | 'connected' | 'stopped' {
  const [state, setState] = useState<'waiting' | 'connected' | 'stopped'>('waiting');
  useEffect(() => {
    if (state !== 'waiting') return;
    const started = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - started > POLL_LIMIT_MS) return setState('stopped');
      if (document.visibilityState === 'hidden') return;
      listAgents()
        .then((agents) => {
          if (agents.find((a) => a.id === agentId)?.last_used_at) setState('connected');
        })
        .catch(() => undefined); // gangguan sesaat: dicoba lagi pada putaran berikutnya
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [agentId, state]);
  return state;
}
