import { request, type AttachmentData, type SaveAttachmentResult } from '../bridge';
import type { PaperTone } from '../viewState';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',');
  const raw = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const binary = atob(raw);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export async function saveAttachmentBytes({
  path,
  bytes,
  revision,
  library,
}: {
  path: string;
  bytes: Uint8Array;
  revision: string;
  library: string;
}): Promise<SaveAttachmentResult> {
  return request<SaveAttachmentResult>('saveAttachment', {
    path,
    dataBase64: uint8ArrayToBase64(bytes),
    revision,
    library,
  });
}

export async function saveAttachmentText({
  path,
  text,
  revision,
  library,
}: {
  path: string;
  text: string;
  revision: string;
  library: string;
}): Promise<SaveAttachmentResult> {
  return request<SaveAttachmentResult>('saveAttachment', {
    path,
    text,
    revision,
    library,
  });
}

export type EditorWorkspaceProps = {
  attachment: AttachmentData;
  library: string;
  scheme: 'light' | 'dark';
  paper?: PaperTone;
  presentRequest?: { from: 'start' | 'current'; seq: number } | null;
  onSaved: (nextRevision: string, nextSize: number, nextBytes?: Uint8Array, nextText?: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  onNotice?: (message: string) => void;
  saveSignal: number;
};
