import { lazy, Suspense } from 'react';
import { RouterProvider } from 'react-router/dom';
import { AppErrorBoundary } from '@/components/layout/AppErrorBoundary';
import { SetupRequired } from '@/components/layout/SetupRequired';
import { SplashScreen } from '@/components/layout/SplashScreen';
import { PowerSyncProvider } from '@/db/PowerSyncProvider';
import { useAuth } from '@/features/auth/auth-context';
import { AuthProvider } from '@/features/auth/AuthProvider';
import { LoginPage } from '@/features/auth/LoginPage';
import { MfaScreen } from '@/features/auth/MfaScreen';
import { LockGate } from '@/features/lock/LockGate';
import {
  isPublicDownloadPath,
  isPublicSnippetPath,
  shareKeyFromPath,
  snippetSlugFromPath,
} from '@/features/tempfiles/tempfile-limits';
import { ThemeProvider } from '@/features/theme/ThemeProvider';
import { isEnvReady } from '@/lib/env';
import { router } from './router';

const PublicFilePage = lazy(() =>
  import('@/features/tempfiles/PublicFilePage').then((m) => ({ default: m.PublicFilePage })),
);
const PublicSnippetPage = lazy(() =>
  import('@/features/vault/PublicSnippetPage').then((m) => ({ default: m.PublicSnippetPage })),
);

/**
 * Urutan gerbang:
 *   Tema → (env lengkap?) → [halaman unduh publik] → Auth → (login?) → (verifikasi dua langkah?)
 *   → DB lokal + sync → Kunci PIN → Router
 *
 * Halaman unduh Berkas publik (`/unduh/<token>`) dibuka SIAPA PUN yang memegang tautan, jadi
 * dirender sebelum gerbang login: tanpa sesi, tanpa database lokal, tanpa kunci PIN.
 */
export function App() {
  const path = window.location.pathname;
  return (
    <AppErrorBoundary>
      <ThemeProvider>
        {!isEnvReady ? (
          <SetupRequired />
        ) : isPublicDownloadPath(path) ? (
          <Suspense fallback={<SplashScreen message="Memuat…" />}>
            <PublicFilePage token={shareKeyFromPath(path)} />
          </Suspense>
        ) : isPublicSnippetPath(path) ? (
          <Suspense fallback={<SplashScreen message="Memuat…" />}>
            <PublicSnippetPage slug={snippetSlugFromPath(path)} />
          </Suspense>
        ) : (
          <AuthProvider>
            <AuthGate />
          </AuthProvider>
        )}
      </ThemeProvider>
    </AppErrorBoundary>
  );
}

function AuthGate() {
  const { state } = useAuth();

  if (state.status === 'loading') return <SplashScreen message="Memuat sesi…" />;
  if (state.status === 'signed_out') return <LoginPage />;
  // Sesi aal1 tidak pernah membuka database lokal maupun sync (lihat features/auth/mfa.ts)
  if (state.mfa !== 'ok') return <MfaScreen status={state.mfa} />;

  // key = user: akun berganti tanpa melewati layar login (mis. dari tab lain) tetap memasang ulang
  // provider, sehingga pemeriksaan pemilik database lokal berjalan lagi.
  return (
    <PowerSyncProvider key={state.user.id}>
      <LockGate>
        <RouterProvider router={router} />
      </LockGate>
    </PowerSyncProvider>
  );
}
