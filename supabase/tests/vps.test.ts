/**
 * Aturan murni VPS di `supabase/functions/_shared/vps.ts` — yang dipakai `vps-hosts`
 * dan bisa diuji tanpa Deno/BigQuery. Yang diuji di sini adalah hal yang paling mahal
 * kalau salah: bentuk token, validasi masukan, dan penyusunan perintah pasang.
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_HOSTS,
  ValidationError,
  buildInstallCommand,
  isPubkey,
  isUuid,
  parseHostInput,
  parseSsh,
  randomToken,
  sha256Hex,
} from '../functions/_shared/vps';

describe('token ingest', () => {
  it('43 karakter base64url tanpa padding, sesuai base64url byte yang sama', () => {
    const bytes = new Uint8Array(32);
    for (let i = 0; i < 32; i++) bytes[i] = i * 7 + 3;
    const token = randomToken(bytes);
    expect(token).toHaveLength(43);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(token).toBe(Buffer.from(bytes).toString('base64url'));
  });

  it('acak: dua pemanggilan tidak sama', () => {
    expect(randomToken()).not.toBe(randomToken());
  });

  it('sha256 hex huruf kecil, 64 karakter (yang dicocokkan kolom token_hash)', async () => {
    expect(await sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(await sha256Hex('')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('batas host sama dengan yang dijanjikan UI', () => {
    expect(MAX_HOSTS).toBe(10);
  });
});

describe('validasi masukan host', () => {
  const base = { name: 'VPS Jakarta' };

  it('create mengisi default: interval 60, ambang 90/90/90/300', () => {
    expect(parseHostInput(base, false)).toEqual({
      name: 'VPS Jakarta',
      intervalS: 60,
      alerts: { cpuPct: 90, memPct: 90, diskPct: 90, offlineS: 300 },
    });
  });

  it('nama dirapikan dan dibatasi 1–60 karakter', () => {
    expect(parseHostInput({ name: '  VPS  ' }, false).name).toBe('VPS');
    expect(() => parseHostInput({ name: '   ' }, false)).toThrow(ValidationError);
    expect(() => parseHostInput({ name: 'x'.repeat(61) }, false)).toThrow(/1–60/);
    expect(() => parseHostInput({}, false)).toThrow(/wajib/);
  });

  it('interval 30–3600 dan harus bilangan bulat', () => {
    expect(parseHostInput({ ...base, intervalS: 30 }, false).intervalS).toBe(30);
    expect(parseHostInput({ ...base, intervalS: 3600 }, false).intervalS).toBe(3600);
    expect(() => parseHostInput({ ...base, intervalS: 29 }, false)).toThrow(/30–3600/);
    expect(() => parseHostInput({ ...base, intervalS: 3601 }, false)).toThrow(/30–3600/);
    expect(() => parseHostInput({ ...base, intervalS: 90.5 }, false)).toThrow(/bulat/);
    expect(() => parseHostInput({ ...base, intervalS: '90' }, false)).toThrow(/bulat/);
  });

  it('ambang 50–100 dan offline 120–86400, semua wajib bila alerts dikirim', () => {
    const alerts = { cpuPct: 95, memPct: 80, diskPct: 85, offlineS: 600 };
    expect(parseHostInput({ ...base, alerts }, false).alerts).toEqual(alerts);
    expect(() => parseHostInput({ ...base, alerts: { ...alerts, cpuPct: 49 } }, false)).toThrow(
      /50–100/,
    );
    expect(() => parseHostInput({ ...base, alerts: { ...alerts, diskPct: 101 } }, false)).toThrow(
      /50–100/,
    );
    expect(() => parseHostInput({ ...base, alerts: { ...alerts, offlineS: 60 } }, false)).toThrow(
      /120–86400/,
    );
    // Satu bidang hilang = ditolak, bukan diam-diam memakai default sebagian.
    expect(() => parseHostInput({ ...base, alerts: { cpuPct: 90, memPct: 90 } }, false)).toThrow(
      ValidationError,
    );
  });

  it('update hanya memvalidasi bidang yang dikirim', () => {
    expect(parseHostInput({}, true)).toEqual({});
    expect(parseHostInput({ intervalS: 300 }, true)).toEqual({ intervalS: 300 });
    expect(() => parseHostInput({ intervalS: 5 }, true)).toThrow(/30–3600/);
  });
});

describe('detail SSH', () => {
  it('menerima host/IP + port default 22', () => {
    expect(parseSsh({ host: 'vps.example.com', user: 'ubuntu' })).toEqual({
      host: 'vps.example.com',
      port: 22,
      user: 'ubuntu',
      hostKey: null,
    });
    expect(parseSsh({ host: '10.0.0.4', user: 'root', port: 2222 })).toEqual({
      host: '10.0.0.4',
      port: 2222,
      user: 'root',
      hostKey: null,
    });
  });

  it('fingerprint host key hanya menerima SHA256 base64 43 karakter', () => {
    const fp = 'x'.repeat(0) + 'A'.repeat(43);
    expect(parseSsh({ host: 'vps', user: 'ubuntu', hostKey: fp })?.hostKey).toBe(fp);
    expect(parseSsh({ host: 'vps', user: 'ubuntu', hostKey: null })?.hostKey).toBeNull();
    expect(() => parseSsh({ host: 'vps', user: 'ubuntu', hostKey: 'sha256:xx' })).toThrow(
      /Fingerprint/,
    );
    expect(() => parseSsh({ host: 'vps', user: 'ubuntu', hostKey: 'A'.repeat(20) })).toThrow(
      /Fingerprint/,
    );
  });

  it('null menghapus detail SSH; bentuk aneh ditolak', () => {
    expect(parseSsh(null)).toBeNull();
    expect(() => parseSsh({ host: 'a b', user: 'ubuntu' })).toThrow(/host/);
    expect(() => parseSsh({ host: 'vps', user: 'u$er' })).toThrow(/pengguna/);
    expect(() => parseSsh({ host: 'vps', user: 'ubuntu', port: 0 })).toThrow(/Port/);
    expect(() => parseSsh({ host: 'vps', user: 'ubuntu', port: 70000 })).toThrow(/Port/);
    expect(() => parseSsh('vps')).toThrow(ValidationError);
  });

  it('uuid dan kunci publik dikenali bentuknya', () => {
    expect(isUuid('3f2504e0-4f89-11d3-9a0c-0305e82c3301')).toBe(true);
    expect(isUuid('bukan-uuid')).toBe(false);
    expect(isPubkey('ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTY= user@laptop')).toBe(true);
    expect(isPubkey('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5')).toBe(true);
    expect(isPubkey('ssh-rsa AAAAB3NzaC1yc2E')).toBe(true);
    expect(isPubkey('kunci-sembarang')).toBe(false);
    expect(isPubkey('ssh-ed25519 ')).toBe(false);
    expect(isPubkey(undefined)).toBe(false);
  });
});

describe('perintah pasang', () => {
  it('null bila PUBLIC_AGENT_BASE_URL belum diset — URL tidak dikarang', () => {
    expect(buildInstallCommand(null, 'https://p.supabase.co/functions/v1/vps-ingest')).toBeNull();
    expect(buildInstallCommand('  ', 'https://p.supabase.co/functions/v1/vps-ingest')).toBeNull();
  });

  it('tiga baris, tanpa token, garis miring di ujung dibuang', () => {
    const cmd = buildInstallCommand(
      'https://cdn.example.com/agent/',
      'https://p.supabase.co/functions/v1/vps-ingest',
    )!;
    expect(cmd.split('\n')).toEqual([
      'curl -fsSLO https://cdn.example.com/agent/taskify-vps.sh',
      'curl -fsSLO https://cdn.example.com/agent/install.sh',
      'sudo bash install.sh --url https://p.supabase.co/functions/v1/vps-ingest',
    ]);
    expect(cmd).not.toMatch(/token/i);
  });

  it('kunci publik menempel di baris ketiga bila ada', () => {
    const cmd = buildInstallCommand(
      'https://x.test',
      'https://i.test/vps-ingest',
      'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5',
    )!;
    expect(cmd.split('\n')[2]).toBe(
      "sudo bash install.sh --url https://i.test/vps-ingest --pubkey 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5'",
    );
  });
});
