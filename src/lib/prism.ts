/**
 * Syntax highlight: prism-react-renderer (bawaan: js/ts/jsx/tsx/python/go/rust/sql/json/yaml/…)
 * + bahasa tambahan dari prismjs yang dimuat sekali secara lazy.
 */
import { Prism } from 'prism-react-renderer';
import { LANGUAGES, languageFromPath } from '../../supabase/functions/_shared/languages.ts';

export { LANGUAGES, languageFromPath };

export const languageLabel = (v: string) => LANGUAGES.find((l) => l.value === v)?.label ?? v;

let loading: Promise<void> | null = null;

/** Muat bahasa tambahan (bash, php, java, …). Aman dipanggil berkali-kali. */
export function loadExtraLanguages(): Promise<void> {
  loading ??= (async () => {
    (globalThis as unknown as { Prism: typeof Prism }).Prism = Prism;
    await import('prismjs/components/prism-markup-templating');
    await Promise.all([
      import('prismjs/components/prism-bash'),
      import('prismjs/components/prism-java'),
      import('prismjs/components/prism-ruby'),
      import('prismjs/components/prism-csharp'),
      import('prismjs/components/prism-dart'),
      import('prismjs/components/prism-toml'),
      import('prismjs/components/prism-ini'),
      import('prismjs/components/prism-scss'),
      import('prismjs/components/prism-docker'),
      import('prismjs/components/prism-nginx'),
      import('prismjs/components/prism-powershell'),
    ]);
    await import('prismjs/components/prism-php');
  })().catch((e: unknown) => console.warn('[prism] gagal memuat bahasa tambahan', e));
  return loading;
}

export const prismLanguage = (v: string) =>
  v === 'plaintext' || !Prism.languages[v] ? 'plain' : v;
