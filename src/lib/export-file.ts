/**
 * export-file.ts — one export path for backup JSON / CSV / PNG
 * (Batch 2b, AND-8/REL-4).
 *
 * Web/PWA: blob URL + a.download (unchanged behavior).
 * Native: Android WebView has no download handling — blob downloads
 * silently do nothing there, which previously produced a false
 * "backup saved" toast. Native writes the file to the app cache via
 * @capacitor/filesystem and opens the system share sheet via
 * @capacitor/share, so the user chooses where it goes (Drive, Files,
 * WhatsApp…). Success is reported only after the share completes;
 * cancelling the sheet is reported as cancelled, never success.
 */

import { Capacitor } from '@capacitor/core';

export type ExportResult =
  | { ok: true; via: 'web-download' | 'native-share' }
  | { ok: false; cancelled: boolean; error?: string };

export interface ExportFileInput {
  filename: string;
  /** File contents. Strings are treated as UTF-8 text. */
  data: Blob | string;
  mimeType: string;
}

/** Injectable seams for tests; production uses the real plugins. */
export interface ExportDeps {
  isNative: () => boolean;
  writeCacheFile: (filename: string, base64: string) => Promise<string>; // returns file URI
  shareFile: (uri: string, filename: string) => Promise<void>;
  webDownload: (filename: string, blob: Blob) => void;
}

async function defaultWriteCacheFile(filename: string, base64: string): Promise<string> {
  const { Filesystem, Directory } = await import('@capacitor/filesystem');
  // AND-20: exports live in their own cache subdir — the only path
  // the FileProvider exposes (res/xml/file_paths.xml).
  const res = await Filesystem.writeFile({
    path: `exports/${filename}`,
    data: base64,
    directory: Directory.Cache,
    recursive: true,
  });
  return res.uri;
}

async function defaultShareFile(uri: string, filename: string): Promise<void> {
  const { Share } = await import('@capacitor/share');
  await Share.share({ title: filename, files: [uri] });
}

function defaultWebDownload(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

const defaultDeps: ExportDeps = {
  isNative: () => Capacitor.isNativePlatform(),
  writeCacheFile: defaultWriteCacheFile,
  shareFile: defaultShareFile,
  webDownload: defaultWebDownload,
};

export async function blobToBase64(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < buf.length; i += CHUNK) {
    binary += String.fromCharCode(...buf.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

function isShareCancelled(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /cancel/i.test(msg);
}

export async function exportFile(
  input: ExportFileInput,
  deps: ExportDeps = defaultDeps,
): Promise<ExportResult> {
  const blob =
    typeof input.data === 'string'
      ? new Blob([input.data], { type: input.mimeType })
      : input.data;
  try {
    if (!deps.isNative()) {
      deps.webDownload(input.filename, blob);
      return { ok: true, via: 'web-download' };
    }
    const base64 = await blobToBase64(blob);
    const uri = await deps.writeCacheFile(input.filename, base64);
    await deps.shareFile(uri, input.filename);
    return { ok: true, via: 'native-share' };
  } catch (err) {
    if (isShareCancelled(err)) return { ok: false, cancelled: true };
    return {
      ok: false,
      cancelled: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
