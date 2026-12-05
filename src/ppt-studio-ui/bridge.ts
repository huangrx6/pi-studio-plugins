import { useEffect, useState } from 'react';
import { applyStudioTheme } from '../shared/view-theme.mjs';
import type { PptSnapshot } from './types';

const PROTOCOL = 'pi-studio:ext-view:v1';
let nextRequest = 0;
const pending = new Map<string, (ok: boolean, value: unknown) => void>();

function post(type: string, fields?: Record<string, unknown>) {
  window.parent.postMessage({ protocol: PROTOCOL, type, ...fields }, '*');
}

export function invoke<T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = 130_000): Promise<T> {
  const requestId = `ppt-${++nextRequest}`;
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(requestId);
      reject(new Error('PPT 操作超时，请重试。'));
    }, timeoutMs);
    pending.set(requestId, (ok, value) => {
      window.clearTimeout(timer);
      if (ok) resolve(value as T);
      else reject(new Error(typeof value === 'string' ? value : 'PPT 操作失败。'));
    });
    post('view:invoke', { requestId, method, params });
  });
}

export function retryBridge() {
  post('view:retry');
}

export function notifyHost(message: string, tone: 'info' | 'success' | 'warning' | 'error' = 'info') {
  post('view:notify', { message, tone });
}

export function sendPromptToChat(text: string, submit = true) {
  post('view:sendPrompt', { text, submit });
}

export function openTemporaryChat(prompt: string, title = 'PPT 工坊协作') {
  post('view:openTemporaryChat', {
    prompt: prompt.includes('$[plugin:studio.ppt-studio')
      ? prompt
      : `$[plugin:studio.ppt-studio|PPT 工坊] ${prompt}`,
    title,
  });
}

/**
 * Smart chat dispatcher: sends directly into the active conversation when bound,
 * or opens a temporary chat preloaded with the plugin mention when standalone.
 */
export function dispatchToAi(
  conversationId: string | null,
  prompt: string,
  { submit = true, tempTitle = 'PPT 工坊协作', forceTemp = false } = {},
) {
  if (forceTemp || !conversationId) {
    openTemporaryChat(prompt, tempTitle);
  } else {
    sendPromptToChat(prompt, submit);
  }
}

export function downloadBase64File(filename: string, mime: string, base64: string) {
  const raw = atob(base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_500);
}

export function usePptBridge() {
  const [snapshot, setSnapshot] = useState<PptSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [scheme, setScheme] = useState<'light' | 'dark'>('light');

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const data = event.data;
      if (event.source !== window.parent || data?.protocol !== PROTOCOL) return;
      if (data.type === 'host:context') {
        const applied = applyStudioTheme(data);
        setScheme(applied === 'dark' ? 'dark' : 'light');
      } else if (data.type === 'host:snapshot') {
        setLoading(Boolean(data.loading));
        setError(String(data.error ?? ''));
        if (data.data && typeof data.data === 'object') {
          setSnapshot(data.data as PptSnapshot);
        }
      } else if (data.type === 'host:response') {
        const cb = pending.get(data.requestId);
        pending.delete(data.requestId);
        cb?.(data.ok === true, data.ok ? data.result : data.error);
      }
    }
    window.addEventListener('message', onMessage);
    post('view:ready');
    return () => window.removeEventListener('message', onMessage);
  }, []);

  return { snapshot, loading, error, scheme };
}
