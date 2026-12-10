const PI_EXT_PROTOCOL = 'pi-studio:ext-view:v1';

/**
 * Host bridge.
 *
 * Inside Pi Studio the panel talks to the sandboxed view protocol; the same file
 * also understands the preload bridge of a standalone tray shell, so `ui/` never
 * needs a host-specific branch of its own.
 */
export function createTransport({ onTheme, onSnapshot }) {
  if (window.keepAwakeApi) {
    const api = window.keepAwakeApi;
    const off = api.onSnapshot(data => onSnapshot({ invocable: true, error: '', data }));
    api.getSnapshot()
      .then(data => onSnapshot({ invocable: true, error: '', data }))
      .catch(error => onSnapshot({ invocable: false, error: error?.message || '读取状态失败', data: null }));
    return {
      invoke: (method, params) => api.invoke(method, params),
      resize: height => api.resize?.(height),
      close: () => api.close?.(),
      retry: () => api.invoke('retry', {}),
      destroy: () => off?.(),
    };
  }

  let sequence = 0;
  const pending = new Map();
  const post = message => window.parent.postMessage({ protocol: PI_EXT_PROTOCOL, ...message }, '*');

  function onMessage(event) {
    const message = event.data;
    if (event.source !== window.parent || message?.protocol !== PI_EXT_PROTOCOL) return;
    if (message.type === 'host:context') {
      onTheme?.({ theme: message.theme, tokens: message.tokens || {} });
      return;
    }
    if (message.type === 'host:snapshot') {
      onSnapshot({
        invocable: Boolean(message.invocable),
        error: message.error || '',
        data: message.data ?? null,
      });
      return;
    }
    if (message.type === 'host:response') {
      const request = pending.get(message.requestId);
      if (!request) return;
      pending.delete(message.requestId);
      if (message.ok) request.resolve(message.result);
      else request.reject(new Error(message.error || '操作失败'));
    }
  }

  window.addEventListener('message', onMessage);
  post({ type: 'view:ready' });

  return {
    invoke(method, params) {
      const requestId = String(++sequence);
      return new Promise((resolve, reject) => {
        pending.set(requestId, { resolve, reject });
        post({ type: 'view:invoke', requestId, method, params });
      });
    },
    resize: height => post({ type: 'view:resize', height }),
    close: () => post({ type: 'view:close' }),
    retry: () => post({ type: 'view:retry' }),
    destroy() {
      window.removeEventListener('message', onMessage);
      pending.clear();
    },
  };
}
