import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { SCOPE_AREAS, type Scope } from '../../../supabase/functions/_shared/agent/scopes.ts';
import { accessOf, withAccess, type Access } from './agent-text';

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
        </div>
      ))}
    </div>
  );
}
