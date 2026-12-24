// Aturan nama berkas di dalam zip project. Dipakai webapp (peringatan sebelum unggah) dan alat agen. MURNI.

/** Berkas yang lazim memuat kredensial. Contoh/templat .env tidak termasuk. */
export const isSecretPath = (path: string): boolean =>
  /(^|\/)\.env(\.(?!example|sample|template)[^/]*)?$/i.test(path) ||
  /(^|\/)(id_rsa|id_ed25519|.*\.pem|.*\.p12|.*\.keystore)$/i.test(path);

const GENERATED =
  /^(.*?(?:^|\/)(?:node_modules|\.git|dist|build|\.next|\.nuxt|target|__pycache__|\.venv|venv|\.turbo|\.cache))\//;
/** Folder teratas yang bisa dibuat ulang (dependensi, .git, hasil build); null = berkas biasa. */
export const generatedFolder = (path: string): string | null => GENERATED.exec(path)?.[1] ?? null;
