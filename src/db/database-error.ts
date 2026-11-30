/**
 * Ringkasan galat pembukaan database lokal untuk layar error.
 *
 * Pesan SQLite saja ("unable to open database file") tidak membedakan
 * penyebabnya. Nama galat dan rantai `cause`-nya yang membedakan:
 * NoModificationAllowedError = file terkunci, QuotaExceededError = kuota
 * penyimpanan habis, NotAllowedError = browser menolak akses.
 */
export function describeDatabaseError(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current != null; depth += 1) {
    if (current instanceof Error) {
      parts.push(
        current.name && current.name !== 'Error'
          ? `${current.name}: ${current.message}`
          : current.message,
      );
      current = current.cause;
    } else {
      parts.push(String(current));
      break;
    }
  }
  return parts.filter(Boolean).join(' ← ') || 'Galat tidak diketahui';
}
