import { useEffect, useState } from 'react';
import { applyStudioTheme } from '../shared/view-theme.mjs';
import type { WorkflowSnapshot } from './types';

const PROTOCOL = 'pi-studio:ext-view:v1';
let nextRequest = 0;
const pending = new Map<string, (ok: boolean, value: unknown) => void>();

function post(type: string, fields?: Record<string, unknown>) {
  window.parent.postMessage({ protocol: PROTOCOL, type, ...fields }, '*');
}

export function invoke<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const requestId = `wf-${++nextRequest}`;
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(requestId);
      reject(new Error('流程操作超时，请重试。'));
    }, 30_000);
    pending.set(requestId, (ok, value) => {
      window.clearTimeout(timer);
      if (ok) resolve(value as T);
      else reject(new Error(typeof value === 'string' ? value : '流程操作失败。'));
    });
    post('view:invoke', { requestId, method, params });
  });
}

export function queryView(params: Record<string, unknown>) {
  post('view:query', { params });
}

export function notifyHost(message: string, tone: 'info' | 'success' | 'warning' | 'error' = 'info') {
  post('view:notify', { message, tone });
}

export function sendPromptToChat(text: string, submit = false) {
  post('view:sendPrompt', { text, submit });
}

export function openTemporaryChatForRun(runCode: string, title: string, nodeTitle?: string) {
  const prompt = nodeTitle
    ? `$[plugin:studio.workflow|规范化开发流] 请挂载流程 ${runCode}（「${title}」），先调用 workflow_get_state 查看当前节点「${nodeTitle}」的输入输出要求与门禁规则，协助我推进。`
    : `$[plugin:studio.workflow|规范化开发流] 请挂载流程 ${runCode}（「${title}」），调用 workflow_get_overview 帮我梳理项目蓝图、功能边界与当前进度。`;
  post('view:openTemporaryChat', { prompt, title: `${runCode} 流程协作` });
}

export function useWorkflowBridge() {
  const [snapshot, setSnapshot] = useState<WorkflowSnapshot | null>(null);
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
        if (data.data) setSnapshot(data.data as WorkflowSnapshot);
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
