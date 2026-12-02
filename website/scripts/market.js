(() => {
  if ('scrollRestoration' in history) {
    history.scrollRestoration = 'manual';
  }
  if (!window.location.hash || window.location.hash === '#top') {
    const resetTop = () => {
      if (!window.location.hash || window.location.hash === '#top') {
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      }
    };
    resetTop();
    window.addEventListener('pageshow', resetTop);
    window.addEventListener('load', resetTop);
  }
  document.querySelectorAll('a[href="#top"]').forEach((link) => {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      window.scrollTo({ top: 0, left: 0, behavior: 'smooth' });
      if (window.location.hash && history.replaceState) {
        history.replaceState(null, '', window.location.pathname + window.location.search);
      }
    });
  });

  const root = document.documentElement;
  const themeToggle = document.getElementById('themeToggle');
  const THEME_KEY = 'pi-plugins-spark-theme';
  const REGISTRY_URL = 'https://huangrx6.github.io/pi-studio-plugins/registry.json';
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

  // Smart asset resolver: works identically whether opened from `site/index.html`, `website/index.html`, or GitHub Pages!
  const isSourceWebsiteDir = /\/website\/(?:index\.html)?$/i.test(window.location.pathname);

  function resolveAsset(rel) {
    if (!rel) return '';
    if (/^https?:\/\//i.test(rel)) return rel;
    if (isSourceWebsiteDir) {
      if (rel.startsWith('previews/')) return `../${rel}`;
      if (rel.startsWith('icons/') || rel.startsWith('dist/')) return `../site/${rel}`;
    }
    return `./${rel}`;
  }

  let plugins = [];
  let heroPluginId = 'studio.workflow';
  let heroMediaKind = 'preview';
  let activeToolkitIdx = 0;

  function isDark() {
    return root.dataset.theme === 'dark';
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatSize(bytes) {
    if (!bytes) return '';
    return bytes >= 1024 * 1024
      ? `${(bytes / 1024 / 1024).toFixed(2)} MB`
      : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  function mediaUrl(plugin, kind) {
    const m = plugin?.media?.[kind];
    if (!m) return '';
    const rel = isDark() ? (m.dark || m.light) : (m.light || m.dark);
    return resolveAsset(rel);
  }

  function updateHeroStage() {
    const p = plugins.find((item) => item.id === heroPluginId) || plugins[0];
    if (!p) return;
    const img = document.getElementById('heroMainImg');
    const urlEl = document.getElementById('heroStageUrl');
    const modeTag = document.getElementById('heroFloatMode');
    if (img) {
      img.style.opacity = '0.35';
      img.src = mediaUrl(p, heroMediaKind);
      img.alt = p.media?.alt || p.name;
      img.onload = () => { img.style.opacity = '1'; };
    }
    if (urlEl) urlEl.textContent = `pi-ext://view/user/${p.id}/ui/index.html`;
    if (modeTag) modeTag.textContent = heroMediaKind === 'preview' ? '实机界面' : '3D 封面';
    document.querySelectorAll('.hfp-item').forEach((el) => {
      el.classList.toggle('active', el.dataset.pluginId === p.id);
    });
  }

  function updateToolkitStage(idx) {
    activeToolkitIdx = idx;
    const p = plugins[idx];
    if (!p) return;
    const prevImg = document.getElementById('toolkitPreviewImg');
    const coverImg = document.getElementById('toolkitCoverImg');
    const fTitle = document.getElementById('toolkitFloatTitle');
    const fSub = document.getElementById('toolkitFloatSub');
    if (prevImg) prevImg.src = mediaUrl(p, 'preview');
    if (coverImg) coverImg.src = mediaUrl(p, 'cover');
    if (fTitle) fTitle.textContent = `${p.name} · v${p.versions?.[0]?.version || '1.0.0'}`;
    if (fSub) {
      const toolsCount = p.provides?.extensionDetails?.tools?.length || 0;
      fSub.textContent = `${p.id} · ${toolsCount} 模型工具 · ${formatSize(p.versions?.[0]?.size)}`;
    }
    document.querySelectorAll('.tk-tab').forEach((el, i) => {
      el.classList.toggle('active', i === idx);
    });
  }

  function applyTheme(theme) {
    root.dataset.theme = theme;
    const dark = theme === 'dark';
    if (themeToggle) {
      themeToggle.textContent = dark ? '◑' : '◐';
      themeToggle.setAttribute('aria-label', dark ? '切换到浅色模式' : '切换到深色模式');
    }
    if (plugins.length) {
      updateHeroStage();
      updateToolkitStage(activeToolkitIdx);
    }
  }

  try {
    applyTheme(localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light');
  } catch {
    applyTheme('light');
  }
  themeToggle?.addEventListener('click', () => {
    const next = isDark() ? 'light' : 'dark';
    applyTheme(next);
    try { localStorage.setItem(THEME_KEY, next); } catch { /* ignore */ }
  });

  // Copy Registry URL buttons (with file:// execCommand fallback)
  async function copyUrl(labelEl) {
    if (!labelEl) return;
    let copied = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(REGISTRY_URL);
        copied = true;
      }
    } catch { /* fallback below */ }
    if (!copied) {
      try {
        const ta = document.createElement('textarea');
        ta.value = REGISTRY_URL;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none;top:0;left:0';
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch { copied = false; }
    }
    if (copied) {
      const prev = labelEl.textContent;
      labelEl.textContent = '✓ 已复制官方源地址';
      window.setTimeout(() => { labelEl.textContent = prev; }, 2200);
    } else {
      window.prompt('复制官方插件源地址：', REGISTRY_URL);
    }
  }
  document.getElementById('headerCopyBtn')?.addEventListener('click', (e) => copyUrl(e.currentTarget));
  document.getElementById('heroCopyBtn')?.addEventListener('click', () => copyUrl(document.getElementById('heroCopyLabel')));
  document.getElementById('footerCopyBtn')?.addEventListener('click', () => copyUrl(document.getElementById('footerCopyLabel')));

  // Hero Mode Switch (preview vs cover)
  document.getElementById('heroModeTabs')?.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      heroMediaKind = btn.dataset.heroKind || 'preview';
      document.querySelectorAll('#heroModeTabs button').forEach((b) => b.classList.toggle('active', b === btn));
      updateHeroStage();
    });
  });

  document.getElementById('heroOpenDetailBtn')?.addEventListener('click', () => openDrawer(heroPluginId));
  document.getElementById('aiInspectWorkflowBtn')?.addEventListener('click', () => openDrawer('studio.workflow'));

  // AI Live Interactive Prompt Terminal
  const AI_DEMOS = [
    `> workflow_start_run({ templateRef: "new-project-0-1", title: "支付网关重构" })\n✓ 已创建 WF-001（冻结模板 v1 快照）并挂载至当前对话\n> workflow_advance_node({ runRef: "WF-001", nodeKey: "ui_proto" })\n[GATE] AWAITING_HUMAN_APPROVAL · 机器校验全绿，等待用户在面板人工拍板`,
    `> task_board_summary({ from: "2026-11-30", to: "today" })\n✓ 已汇总 14 项已完成、3 项跨天推进、1 项阻塞风险\n✓ 输出结构化周报（含项目归属与下周排期建议）`,
    `> notes_library_search({ query: "沙箱权限与隔离架构", section: "01 Projects" })\n✓ 命中 4 篇本地 PARA 笔记（零云端上传）\n> notes_library_read({ path: "01 Projects/05 Pi Studio/20-规范化开发流.md" })`,
    `> excalidraw_draw({ title: "库存校验架构拓扑", elements: 18 })\n✓ 已自动打开当前会话画布并逐笔绘制节点与分支连线\n✓ 画板已保存至本机 sessions 目录`,
  ];
  const aiTerminal = document.getElementById('aiTerminal');
  let typeTimer = null;
  function playAiDemo(idx) {
    if (!aiTerminal) return;
    if (typeTimer) clearInterval(typeTimer);
    const full = AI_DEMOS[idx] || AI_DEMOS[0];
    if (reduced.matches) {
      aiTerminal.textContent = full;
      return;
    }
    aiTerminal.textContent = '';
    let i = 0;
    typeTimer = window.setInterval(() => {
      i += 4;
      aiTerminal.textContent = full.slice(0, i);
      if (i >= full.length) {
        clearInterval(typeTimer);
        typeTimer = null;
      }
    }, 18);
  }
  document.getElementById('aiChips')?.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#aiChips button').forEach((b) => b.classList.toggle('active', b === btn));
      playAiDemo(Number(btn.dataset.aiIdx || 0));
    });
  });
  playAiDemo(0);

  // FAQ Color-Morphing Accordion
  document.querySelectorAll('.faq-item').forEach((item) => {
    const q = item.querySelector('.faq-q');
    const plus = item.querySelector('.faq-plus');
    q?.addEventListener('click', () => {
      const opening = !item.classList.contains('is-open');
      document.querySelectorAll('.faq-item').forEach((other) => {
        other.classList.remove('is-open');
        other.querySelector('.faq-q')?.setAttribute('aria-expanded', 'false');
        const op = other.querySelector('.faq-plus');
        if (op) op.textContent = '+';
      });
      if (opening) {
        item.classList.add('is-open');
        q.setAttribute('aria-expanded', 'true');
        if (plus) plus.textContent = '−';
      }
    });
  });

  // Slide-Over Plugin Detail Drawer
  const drawerScrim = document.getElementById('drawerScrim');
  const detailDrawer = document.getElementById('detailDrawer');
  const drawerInner = document.getElementById('drawerInner');

  function closeDrawer() {
    detailDrawer?.classList.remove('is-open');
    detailDrawer?.setAttribute('aria-hidden', 'true');
    if (drawerScrim) drawerScrim.hidden = true;
    document.body.style.overflow = '';
  }

  function openDrawer(id) {
    const p = plugins.find((item) => item.id === id) || plugins[0];
    if (!p || !detailDrawer || !drawerInner) return;
    const latest = p.versions?.[0] || {};
    const tools = p.provides?.extensionDetails?.toolDetails || [];
    const skills = p.provides?.skillDetails || [];
    const commands = p.provides?.extensionDetails?.commands || [];

    drawerInner.innerHTML = `
      <div class="drawer-head">
        <div style="display:flex;align-items:center;gap:12px">
          ${p.icon ? `<img style="width:44px;height:44px;border-radius:12px" loading="lazy" decoding="async" src="${escapeHtml(resolveAsset(p.icon))}" alt="" />` : ''}
          <div>
            <h2 id="drawerTitle" style="margin:0;font:700 20px/1.2 var(--display)">${escapeHtml(p.name)}</h2>
            <div style="font:500 12px/1.3 var(--mono);color:var(--muted)">${escapeHtml(p.id)} · v${escapeHtml(latest.version || '1.0.0')} · ${escapeHtml(formatSize(latest.size))}</div>
          </div>
        </div>
        <button type="button" class="drawer-close" id="closeDrawerBtn" aria-label="关闭">✕</button>
      </div>
      <p style="margin:0;font-size:14px;color:var(--muted)">${escapeHtml(p.description || p.summary || '')}</p>
      <div class="drawer-imgs">
        <img loading="lazy" decoding="async" src="${escapeHtml(mediaUrl(p, 'cover'))}" alt="${escapeHtml(p.name)} 3D 封面" />
        <img loading="lazy" decoding="async" src="${escapeHtml(mediaUrl(p, 'preview'))}" alt="${escapeHtml(p.media?.alt || p.name)}" />
      </div>
      ${p.media?.example ? `<div class="drawer-tool"><code>对话唤起示例</code><span>「${escapeHtml(p.media.example)}」</span></div>` : ''}
      ${commands.length ? `<div><div style="font:700 11px/1 var(--mono);color:var(--muted);margin-bottom:8px">SLASH COMMANDS</div><div class="tk-tab-actions">${commands.map((c) => `<span class="tk-chip">/${escapeHtml(c.id)} · ${escapeHtml(c.title)}</span>`).join('')}</div></div>` : ''}
      ${tools.length ? `<div><div style="font:700 11px/1 var(--mono);color:var(--muted);margin-bottom:8px">MODEL TOOLS (${tools.length})</div><div class="drawer-tool-list">${tools.map((t) => `<div class="drawer-tool"><code>${escapeHtml(t.name)}</code><span>${escapeHtml(t.description || '')}</span></div>`).join('')}</div></div>` : ''}
      ${skills.length ? `<div><div style="font:700 11px/1 var(--mono);color:var(--muted);margin-bottom:8px">BUNDLED SKILLS</div><div class="drawer-tool-list">${skills.map((s) => `<div class="drawer-tool"><code>${escapeHtml(s.name)}</code><span>${escapeHtml(s.description || '')}</span></div>`).join('')}</div></div>` : ''}
      <div style="margin-top:auto;padding-top:14px;border-top:1px solid var(--rule);display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
        <span style="font:500 11px/1 var(--mono);color:var(--muted)">SHA-256: ${escapeHtml((latest.sha256 || '').slice(0, 20))}…</span>
        ${latest.download ? `<a class="sp-btn sp-btn-black" href="${escapeHtml(resolveAsset(latest.download))}" download><span class="sp-circle sp-left">↓</span><span class="sp-label">下载 ZIP</span><span class="sp-circle sp-right">↓</span></a>` : ''}
      </div>
    `;
    document.getElementById('closeDrawerBtn')?.addEventListener('click', closeDrawer);
    if (drawerScrim) drawerScrim.hidden = false;
    detailDrawer.classList.add('is-open');
    detailDrawer.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
  }
  drawerScrim?.addEventListener('click', closeDrawer);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });

  function renderAll(registry) {
    const order = ['studio.workflow', 'studio.task-board', 'studio.notes-library', 'studio.excalidraw'];
    plugins = [...(registry.plugins || [])].sort((a, b) => {
      const ia = order.indexOf(a.id);
      const ib = order.indexOf(b.id);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
    if (!plugins.length) return;
    heroPluginId = plugins[0].id;

    // 1. Hero Floating Switcher List
    const heroList = document.getElementById('heroSwitchList');
    if (heroList) {
      heroList.innerHTML = plugins.map((p) => `
        <button type="button" class="hfp-item ${p.id === heroPluginId ? 'active' : ''}" data-plugin-id="${escapeHtml(p.id)}">
          ${p.icon ? `<img decoding="async" src="${escapeHtml(resolveAsset(p.icon))}" alt="" />` : ''}
          <div>
            <strong>${escapeHtml(p.name)}</strong>
            <span>v${escapeHtml(p.versions?.[0]?.version || '1.0.0')} · ${p.provides?.extensionDetails?.tools?.length || 0} 工具</span>
          </div>
          <span class="hfp-check">✓</span>
        </button>
      `).join('');
      heroList.querySelectorAll('.hfp-item').forEach((btn) => {
        btn.addEventListener('click', () => {
          heroPluginId = btn.dataset.pluginId;
          updateHeroStage();
        });
      });
    }
    const statEl = document.getElementById('heroFloatStat');
    if (statEl) statEl.textContent = `${plugins.length} 款官方验证`;
    updateHeroStage();

    // 2. Section 2 Toolkit Accordion Tabs
    const tkTabs = document.getElementById('toolkitTabs');
    if (tkTabs) {
      tkTabs.innerHTML = plugins.map((p, idx) => {
        const latest = p.versions?.[0] || {};
        const cmd = p.provides?.extensionDetails?.commands?.[0]?.id;
        return `
          <div class="tk-tab ${idx === 0 ? 'active' : ''}" data-tk-idx="${idx}">
            <button type="button" class="tk-tab-head" style="width:100%">
              ${p.icon ? `<img class="tk-tab-icon" loading="lazy" decoding="async" src="${escapeHtml(resolveAsset(p.icon))}" alt="" />` : ''}
              <span class="tk-tab-title">${escapeHtml(p.name)}</span>
            </button>
            <div class="tk-tab-body">
              <div>
                <p class="tk-tab-desc">${escapeHtml(p.description || p.summary || '')}</p>
                <div class="tk-tab-actions">
                  ${cmd ? `<span class="tk-chip">/${escapeHtml(cmd)}</span>` : ''}
                  <button type="button" class="tk-chip tk-chip-solid" data-open-plugin="${escapeHtml(p.id)}">查看完整工具 API ↗</button>
                  ${latest.download ? `<a class="tk-chip" href="${escapeHtml(resolveAsset(latest.download))}" download>下载 ZIP (${escapeHtml(formatSize(latest.size))})</a>` : ''}
                </div>
              </div>
            </div>
          </div>
        `;
      }).join('');

      tkTabs.querySelectorAll('.tk-tab').forEach((tab) => {
        tab.querySelector('.tk-tab-head')?.addEventListener('click', () => {
          updateToolkitStage(Number(tab.dataset.tkIdx || 0));
        });
      });
      tkTabs.querySelectorAll('[data-open-plugin]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          openDrawer(btn.dataset.openPlugin);
        });
      });
      updateToolkitStage(0);
    }

    // 3. Infinite Pastel Marquee (duplicated for seamless -50% CSS loop)
    const marqueeTrack = document.getElementById('marqueeTrack');
    if (marqueeTrack) {
      const cards = [
        { cls: 'mq-cyan', quote: '“先用规范化开发流锁死范围边界和 UI 原型，再让 AI 切片编码，再也不怕越做越散。”', who: 'studio.workflow · /workflow' },
        { cls: 'mq-sky', quote: '“周五下午开一个临时对话，一句口语就能把本周跨项目任务看板整理成带进度与风险的周报。”', who: 'studio.task-board · /taskboard' },
        { cls: 'mq-lime', quote: '“所有技术方案、PDF 规范和交互原型全收口在本地 PARA 知识库，AI 随问随查且零上云。”', who: 'studio.notes-library · /notes' },
        { cls: 'mq-gray', quote: '“讨论复杂状态机时，模型直接在右侧 Excalidraw 画布逐笔画出分支拓扑，边聊边改。”', who: 'studio.excalidraw · /excalidraw' },
        { cls: 'mq-cyan', quote: '“模型无权自己通过人工拍板门禁，每个关键阶段都由我在面板亲自审阅放行，真正可控。”', who: 'Privilege Separation · Gatekeeper' },
        { cls: 'mq-sky', quote: '“未挂载流程的普通问答 0 Token 注入，挂载后也严格控制在 180 Tokens 内，快且省钱。”', who: 'Zero-Overhead Section Projector' },
      ];
      const markup = cards.map((c) => `
        <article class="mq-card ${c.cls}">
          <div class="mq-stars">★★★★★</div>
          <p class="mq-quote">${c.quote}</p>
          <div class="mq-foot"><span>${c.who}</span><span>Pi Studio Official</span></div>
        </article>
      `).join('');
      marqueeTrack.innerHTML = markup + markup;
    }
  }

  // Scroll Reveal Observer (with synchronous in-view check + stagger for grids)
  const reveals = [...document.querySelectorAll('[data-reveal]')];
  document.querySelectorAll('.feat-grid .feat-card, .values-grid .val-item').forEach((el, idx) => {
    el.style.setProperty('--reveal-delay', `${(idx % 3) * 65}ms`);
  });

  function revealVisibleNow() {
    const vh = window.innerHeight || 900;
    reveals.forEach((el) => {
      if (el.classList.contains('is-in')) return;
      const r = el.getBoundingClientRect();
      if (r.top < vh * 0.96 && r.bottom > -40) {
        el.classList.add('is-in');
      }
    });
  }

  if ('IntersectionObserver' in window && !reduced.matches) {
    const io = new IntersectionObserver((entries) => {
      entries.forEach((e) => {
        if (e.isIntersecting) {
          e.target.classList.add('is-in');
          io.unobserve(e.target);
        }
      });
    }, { rootMargin: '0px 0px -4% 0px', threshold: 0.01 });
    reveals.forEach((el) => io.observe(el));
    revealVisibleNow();
  } else {
    reveals.forEach((el) => el.classList.add('is-in'));
  }

  // Scroll-Linked Gradient Fill Headline + Hero Subtle Parallax
  const fillLines = [...document.querySelectorAll('.fill-line')];
  const fillHeading = document.querySelector('[data-scroll-fill]');
  const heroStageWrap = document.getElementById('heroStageWrap');
  const heroBrowser = document.querySelector('.hero-browser');

  if (heroStageWrap && heroBrowser && !reduced.matches) {
    heroStageWrap.addEventListener('pointermove', (e) => {
      if (window.innerWidth < 1020) return;
      const r = heroStageWrap.getBoundingClientRect();
      const nx = (e.clientX - r.left) / r.width - 0.5;
      const ny = (e.clientY - r.top) / r.height - 0.5;
      heroBrowser.style.transform = `rotateX(${(-ny * 3.5).toFixed(2)}deg) rotateY(${(nx * 4.5).toFixed(2)}deg)`;
    });
    heroStageWrap.addEventListener('pointerleave', () => {
      heroBrowser.style.transform = 'rotateX(0deg) rotateY(0deg)';
    });
  }

  let ticking = false;
  function onScroll() {
    ticking = false;
    revealVisibleNow();
    if (fillHeading && fillLines.length) {
      const rect = fillHeading.getBoundingClientRect();
      const vh = window.innerHeight;
      const prog = Math.max(0, Math.min(1, (vh * 0.82 - rect.top) / (rect.height + vh * 0.25)));
      fillLines.forEach((line, idx) => {
        const start = idx * 0.24;
        const local = Math.max(0, Math.min(1, (prog - start) / 0.45));
        line.style.setProperty('--fill', `${(local * 100).toFixed(1)}%`);
        if (!reduced.matches) {
          line.style.transform = `translateY(${((1 - local) * 14).toFixed(1)}px)`;
        }
      });
    }
  }
  window.addEventListener('scroll', () => {
    if (!ticking) {
      ticking = true;
      window.requestAnimationFrame(onScroll);
    }
  }, { passive: true });

  // Bootstrap Registry Data (works both online & offline via registry-data.js)
  async function boot() {
    if (window.__PI_PLUGINS_REGISTRY__) {
      renderAll(window.__PI_PLUGINS_REGISTRY__);
      onScroll();
      return;
    }
    try {
      const res = await fetch(isSourceWebsiteDir ? '../site/registry.json' : './registry.json');
      if (res.ok) {
        renderAll(await res.json());
        onScroll();
      }
    } catch { /* ignore */ }
  }
  boot();
})();
