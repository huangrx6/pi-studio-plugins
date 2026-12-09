import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { parse as parseYaml } from 'yaml';
import { htmlPreview } from './html-preview';
import { previewColor, type Scheme } from './appearance';
import { message, type Entry } from './bridge';
import type { PaperTone } from './viewState';

const DocumentViewer = lazy(() => import('./DocumentViewer'));

export type Heading = { id: string; text: string; level: number; index?: number };

export function fields(text: string) {
  const match = text.match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!match || match[1].length > 16_000) return { body: text, properties: [] as Array<[string, string]>, tags: [] as string[] };
  try {
    const value = parseYaml(match[1], { maxAliasCount: 0 });
    const properties: Array<[string, string]> = [];
    const tags: string[] = [];
    for (const [key, label] of [['title', '标题'], ['created', '创建'], ['updated', '更新'], ['tags', '标签'], ['status', '状态']]) {
      const item = value?.[key];
      if (typeof item === 'string' || typeof item === 'number') {
        properties.push([label, String(item)]);
        if (key === 'tags') tags.push(String(item));
      } else if (Array.isArray(item) && item.every(tag => typeof tag === 'string') && item.length) {
        properties.push([label, item.join(' · ')]);
        if (key === 'tags') tags.push(...item);
      }
    }
    return { body: text.slice(match[0].length), properties, tags };
  } catch {
    return { body: text, properties: [] as Array<[string, string]>, tags: [] as string[] };
  }
}

export function readingStats(body: string) {
  const plain = body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`[\]()|!-]/g, ' ')
    .trim();
  const cjk = (plain.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) ?? []).length;
  const words = (plain.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu, ' ').match(/[A-Za-z0-9_]+/g) ?? []).length;
  const total = cjk + words;
  const minutes = Math.max(1, Math.round(total / 260));
  return { total, minutes };
}

const SANDBOX_PREVIEW_URL = 'pi-ext://sandbox/preview.html';

export function HtmlReader({ text, from, library, scheme, themeKey, interactive = true }: {
  text: string;
  from: string;
  library: string;
  scheme: Scheme;
  themeKey: string;
  interactive?: boolean;
}) {
  const [rendered, setRendered] = useState<{ html: string; seq: number; interactive: boolean } | null>(null);
  const [error, setError] = useState('');
  const frameRef = useRef<HTMLIFrameElement>(null);
  const seqRef = useRef(0);
  const renderInteractive = rendered ? rendered.interactive : interactive;
  const useSandboxFrame = renderInteractive && typeof window !== 'undefined' && window.location.protocol === 'pi-ext:';

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      const colors = previewColor(document.querySelector('.knowledge-app') ?? document.documentElement, scheme);
      void htmlPreview(text, from, library, colors, { interactive }).then(result => {
        if (!active) return;
        seqRef.current += 1;
        setRendered({ html: result.html, seq: seqRef.current, interactive });
        setError('');
      }).catch(reason => { if (active) setError(message(reason)); });
    }, 120);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [text, from, library, scheme, themeKey, interactive]);

  useEffect(() => {
    if (!useSandboxFrame || !rendered) return;
    const postHtml = () => {
      frameRef.current?.contentWindow?.postMessage({ type: 'pi-sandbox:render', html: rendered.html }, '*');
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow) return;
      if (event.data && typeof event.data === 'object' && event.data.type === 'pi-sandbox:ready') {
        postHtml();
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [useSandboxFrame, rendered]);

  if (error) return <div className="error-strip" role="alert">{error}</div>;
  if (!rendered) return <div className="note-rendering">正在排版 HTML…</div>;

  if (useSandboxFrame) {
    return (
      <iframe
        key={`sandbox-${rendered.seq}`}
        ref={frameRef}
        className="html-note"
        title="HTML 交互预览"
        sandbox="allow-scripts allow-downloads"
        src={SANDBOX_PREVIEW_URL}
        referrerPolicy="no-referrer"
        onLoad={() => {
          frameRef.current?.contentWindow?.postMessage({ type: 'pi-sandbox:render', html: rendered.html }, '*');
        }}
      />
    );
  }

  return (
    <iframe
      key={`static-${rendered.seq}`}
      className="html-note"
      title={renderInteractive ? 'HTML 交互预览' : 'HTML 静态预览'}
      sandbox={renderInteractive ? 'allow-scripts allow-downloads' : ''}
      srcDoc={rendered.html}
      referrerPolicy="no-referrer"
    />
  );
}

export function AttachmentReader({
  entry,
  library,
  scheme,
  paper = 'white',
  onPaperChange,
  open,
  reveal,
  onNotice,
}: {
  entry: Entry;
  library: string;
  scheme: Scheme;
  paper?: PaperTone;
  onPaperChange?: (paper: PaperTone) => void;
  open: () => void;
  reveal?: () => void;
  onNotice?: (message: string) => void;
}) {
  return (
    <Suspense fallback={<div className="note-rendering">正在加载文档编辑器…</div>}>
      <DocumentViewer entry={entry} library={library} scheme={scheme} paper={paper} onPaperChange={onPaperChange} open={open} reveal={reveal} onNotice={onNotice} />
    </Suspense>
  );
}
