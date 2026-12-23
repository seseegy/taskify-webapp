import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Switch } from '@/components/ui/Switch';
import { SCOPE_AREAS, type Scope } from '../../../supabase/functions/_shared/agent/scopes.ts';
import { accessOf, canShare, withAccess, withShare, type Access } from './agent-text';

const OPTIONS: { value: Access; label: string }[] = [
  { value: 'none', label: 'Mati' },
  { value: 'read', label: 'Baca' },
  { value: 'write', label: 'Baca & tulis' },
];

export function ScopeEditor({
  value,
  onChange,
}: {
  value: Scope[];
  onChange: (scopes: Scope[]) => void;
}) {
  return (
    <div className="space-y-4">
      {SCOPE_AREAS.map((area) => (
        <div key={area.key}>
          <p className="text-sm font-semibold">{area.label}</p>
          <p className="mb-2 text-xs text-muted">{area.detail}</p>
          <SegmentedControl
            label={`Izin ${area.label}`}
            value={accessOf(value, area.key)}
            options={OPTIONS}
            onChange={(access) => onChange(withAccess(value, area.key, access))}
          />
          {area.personal && accessOf(value, area.key) !== 'none' && (
            <p className="mt-2 text-xs text-muted">
              Data pribadi. Yang dibaca agen ikut terkirim ke penyedia AI-nya.
            </p>
          )}
          {area.canShare && accessOf(value, area.key) === 'write' && (
            <Switch
              className="mt-3"
              label="Boleh membagikan ke publik"
              hint="Agen bisa membuka berkas untuk siapa pun yang punya tautannya. Biarkan mati kecuali perlu: agen yang terkecoh bisa membagikan isi yang salah."
              checked={canShare(value, area.key)}
              onChange={(share) => onChange(withShare(value, area.key, share))}
            />
          )}
        </div>
      ))}
    </div>
  );
}
