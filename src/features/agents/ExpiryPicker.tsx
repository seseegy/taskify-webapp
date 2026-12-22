import { SegmentedControl } from '@/components/ui/SegmentedControl';
import type { ExpiryDays } from './agents-api';

const OPTIONS = [
  { value: '7', label: '7 hr' },
  { value: '30', label: '30 hr' },
  { value: '90', label: '90 hr' },
  { value: '365', label: '1 thn' },
  { value: 'never', label: 'Selalu' },
];

export function ExpiryPicker({
  value,
  onChange,
}: {
  value: ExpiryDays;
  onChange: (value: ExpiryDays) => void;
}) {
  return (
    <div>
      <SegmentedControl
        label="Masa berlaku"
        value={String(value ?? 'never')}
        options={OPTIONS}
        onChange={(v) => onChange(v === 'never' ? null : (Number(v) as ExpiryDays))}
        className="[&_button]:px-1.5"
      />
      <p className="mt-2 text-xs text-muted">
        {value === null
          ? 'Token tanpa batas waktu tetap berlaku sampai kamu mencabutnya. Pilih ini hanya bila perlu.'
          : 'Setelah itu agen tidak bisa masuk sampai kamu memperpanjangnya.'}
      </p>
    </div>
  );
}
