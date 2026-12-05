import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DECK_STAGES,
  PROTOTYPE_LIST,
  PROTOTYPE_META,
  STYLE_FAMILIES,
  buildDefaultStyle,
  createSampleDeckPayload,
  normalizeStyle,
  validateSlideEntry,
} from './presets.mjs';

const MAX_ASSET_BYTES = 10 * 1024 * 1024;

function writeAtomic(destination, content) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const staging = `${destination}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(staging, content, { encoding: typeof content === 'string' ? 'utf8' : undefined, mode: 0o600 });
    fs.renameSync(staging, destination);
  } finally {
    fs.rmSync(staging, { force: true });
  }
}

function safeJsonParse(raw, fallback) {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function sanitizeSlug(value) {
  return String(value ?? '').trim().replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
}

function normalizeSlideId(raw) {
  const s = String(raw || '').trim();
  return s && /^[a-zA-Z0-9_-]{1,64}$/.test(s) ? s : `s_${randomUUID().slice(0, 8)}`;
}

function normalizeOutlineItem(item, idx) {
  const proto = PROTOTYPE_LIST.includes(item?.prototype) ? item.prototype : 'points';
  return {
    id: normalizeSlideId(item?.id || `o_${idx + 1}`),
    title: String(item?.title || `第 ${idx + 1} 页`).trim().slice(0, 120),
    coreMessage: String(item?.coreMessage || '').trim().slice(0, 400),
    prototype: proto,
    dataNote: String(item?.dataNote || '').trim().slice(0, 200),
  };
}

function hydrateDeckRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    code: row.code,
    title: row.title,
    author: row.author || '',
    stage: row.stage || 'clarify',
    brief: safeJsonParse(row.brief_json, {}),
    outline: safeJsonParse(row.outline_json, []),
    outlineConfirmed: Boolean(row.outline_confirmed),
    styleCandidates: safeJsonParse(row.style_candidates_json, []),
    style: safeJsonParse(row.style_json, null),
    styleLocked: Boolean(row.style_locked),
    slides: safeJsonParse(row.slides_json, []),
    qa: safeJsonParse(row.qa_json, null),
    buildMeta: safeJsonParse(row.build_meta_json, null),
    revision: Number(row.revision) || 1,
    archived: Boolean(row.archived),
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
  };
}

function summarizeDeckRow(row) {
  const slides = safeJsonParse(row.slides_json, []);
  const outline = safeJsonParse(row.outline_json, []);
  const qa = safeJsonParse(row.qa_json, null);
  const style = safeJsonParse(row.style_json, null);
  return {
    id: row.id,
    code: row.code,
    title: row.title,
    author: row.author || '',
    stage: row.stage || 'clarify',
    styleName: style?.name || '',
    styleLocked: Boolean(row.style_locked),
    outlineCount: Array.isArray(outline) ? outline.length : 0,
    slideCount: Array.isArray(slides) ? slides.length : 0,
    measureErrors: qa?.measure?.errorCount ?? null,
    qaPassed: qa ? Boolean(qa.passed) : null,
    revision: Number(row.revision) || 1,
    archived: Boolean(row.archived),
    updatedAt: Number(row.updated_at) || 0,
  };
}

export function openPptStore(dataDirectory) {
  fs.mkdirSync(dataDirectory, { recursive: true });
  const decksRoot = path.join(dataDirectory, 'decks');
  fs.mkdirSync(decksRoot, { recursive: true });
  const dbPath = path.join(dataDirectory, 'ppt-studio.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS decks (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      author TEXT NOT NULL DEFAULT '',
      stage TEXT NOT NULL DEFAULT 'clarify',
      brief_json TEXT NOT NULL DEFAULT '{}',
      outline_json TEXT NOT NULL DEFAULT '[]',
      outline_confirmed INTEGER NOT NULL DEFAULT 0,
      style_candidates_json TEXT NOT NULL DEFAULT '[]',
      style_json TEXT NOT NULL DEFAULT 'null',
      style_locked INTEGER NOT NULL DEFAULT 0,
      slides_json TEXT NOT NULL DEFAULT '[]',
      qa_json TEXT NOT NULL DEFAULT 'null',
      build_meta_json TEXT NOT NULL DEFAULT 'null',
      revision INTEGER NOT NULL DEFAULT 1,
      archived INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS session_bindings (
      conversation_id TEXT PRIMARY KEY,
      deck_id TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);

  function deckDir(deckId) {
    const clean = sanitizeSlug(deckId);
    if (!clean) throw new Error('无效的文稿 ID');
    const dir = path.join(decksRoot, clean);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  function nextDeckCode() {
    const row = db.prepare(`SELECT code FROM decks ORDER BY rowid DESC LIMIT 1`).get();
    let maxNum = 0;
    if (row?.code) {
      const m = /^PPT-(\d+)$/.exec(row.code);
      if (m) maxNum = Number(m[1]) || 0;
    }
    const all = db.prepare(`SELECT code FROM decks`).all();
    for (const item of all) {
      const m = /^PPT-(\d+)$/.exec(item.code || '');
      if (m) maxNum = Math.max(maxNum, Number(m[1]) || 0);
    }
    return `PPT-${String(maxNum + 1).padStart(3, '0')}`;
  }

  function syncDeckFiles(deck) {
    const dir = deckDir(deck.id);
    if (deck.style) {
      writeAtomic(path.join(dir, 'style.json'), `${JSON.stringify(deck.style, null, 2)}\n`);
    }
    const contentDoc = {
      title: deck.title,
      author: deck.author || '',
      slides: (deck.slides || []).map(({ prototype, slots, notes }) => ({
        prototype,
        slots,
        ...(notes ? { notes } : {}),
      })),
    };
    writeAtomic(path.join(dir, 'content.json'), `${JSON.stringify(contentDoc, null, 2)}\n`);
    return dir;
  }

  function getAttachedDeckId(conversationId) {
    if (!conversationId) return null;
    const row = db.prepare(`SELECT deck_id FROM session_bindings WHERE conversation_id = ?`).get(String(conversationId));
    if (!row?.deck_id) return null;
    const exists = db.prepare(`SELECT id FROM decks WHERE id = ? AND archived = 0`).get(row.deck_id);
    return exists ? row.deck_id : null;
  }

  function attachDeck(conversationId, deckRef) {
    if (!conversationId) return null;
    const convKey = String(conversationId);
    if (deckRef === null || deckRef === '') {
      db.prepare(`DELETE FROM session_bindings WHERE conversation_id = ?`).run(convKey);
      return null;
    }
    const deck = getDeck(deckRef);
    if (!deck) throw new Error(`未找到演示文稿：${deckRef}`);
    db.prepare(`
      INSERT INTO session_bindings (conversation_id, deck_id, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(conversation_id) DO UPDATE SET deck_id = excluded.deck_id, updated_at = excluded.updated_at
    `).run(convKey, deck.id, Date.now());
    return deck;
  }

  function getDeck(ref) {
    if (!ref) return null;
    const key = String(ref).trim();
    const row = db.prepare(`SELECT * FROM decks WHERE id = ? OR UPPER(code) = UPPER(?)`).get(key, key);
    return hydrateDeckRow(row);
  }

  function resolveDeck(ref, conversationId) {
    if (ref) {
      const found = getDeck(ref);
      if (!found) throw new Error(`未找到演示文稿：${ref}`);
      return found;
    }
    if (conversationId) {
      const attachedId = getAttachedDeckId(conversationId);
      if (attachedId) {
        const found = getDeck(attachedId);
        if (found) return found;
      }
    }
    return null;
  }

  function listDecks({ includeArchived = false } = {}) {
    const rows = includeArchived
      ? db.prepare(`SELECT * FROM decks ORDER BY updated_at DESC`).all()
      : db.prepare(`SELECT * FROM decks WHERE archived = 0 ORDER BY updated_at DESC`).all();
    return rows.map(summarizeDeckRow);
  }

  function createDeck({
    title = '未命名演示文稿',
    author = '',
    brief = {},
    recommendedFont = 'PingFang SC',
    conversationId = null,
    sample = false,
  } = {}) {
    const now = Date.now();
    const id = `deck_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const code = nextDeckCode();
    if (sample) {
      const payload = createSampleDeckPayload(recommendedFont);
      db.prepare(`
        INSERT INTO decks (
          id, code, title, author, stage, brief_json, outline_json, outline_confirmed,
          style_candidates_json, style_json, style_locked, slides_json, revision, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      `).run(
        id,
        code,
        payload.title,
        payload.author,
        payload.stage,
        JSON.stringify(payload.brief),
        JSON.stringify(payload.outline),
        1,
        JSON.stringify(payload.styleCandidates),
        JSON.stringify(payload.style),
        1,
        JSON.stringify(payload.slides),
        now,
        now,
      );
    } else {
      const cleanTitle = String(title || '未命名演示文稿').trim().slice(0, 120) || '未命名演示文稿';
      const defaultStyle = buildDefaultStyle(recommendedFont, 'business');
      db.prepare(`
        INSERT INTO decks (
          id, code, title, author, stage, brief_json, outline_json, outline_confirmed,
          style_candidates_json, style_json, style_locked, slides_json, revision, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'clarify', ?, '[]', 0, '[]', ?, 0, '[]', 1, ?, ?)
      `).run(
        id,
        code,
        cleanTitle,
        String(author || '').trim().slice(0, 80),
        JSON.stringify(brief || {}),
        JSON.stringify(defaultStyle),
        now,
        now,
      );
    }
    const created = getDeck(id);
    syncDeckFiles(created);
    if (conversationId) attachDeck(conversationId, id);
    return created;
  }

  function renameDeck(deckRef, title, author) {
    const deck = getDeck(deckRef);
    if (!deck) throw new Error(`未找到演示文稿：${deckRef}`);
    const nextTitle = String(title ?? deck.title).trim().slice(0, 120) || deck.title;
    const nextAuthor = author !== undefined ? String(author).trim().slice(0, 80) : deck.author;
    const now = Date.now();
    db.prepare(`UPDATE decks SET title = ?, author = ?, revision = revision + 1, updated_at = ? WHERE id = ?`)
      .run(nextTitle, nextAuthor, now, deck.id);
    const updated = getDeck(deck.id);
    syncDeckFiles(updated);
    return updated;
  }

  function deleteDeck(deckRef) {
    const deck = getDeck(deckRef);
    if (!deck) throw new Error(`未找到演示文稿：${deckRef}`);
    db.prepare(`DELETE FROM session_bindings WHERE deck_id = ?`).run(deck.id);
    db.prepare(`DELETE FROM decks WHERE id = ?`).run(deck.id);
    fs.rmSync(path.join(decksRoot, sanitizeSlug(deck.id)), { recursive: true, force: true });
    return { deletedId: deck.id, code: deck.code };
  }

  function setOutline(deckRef, { title, author, brief, outline, confirmed }, conversationId) {
    const deck = resolveDeck(deckRef, conversationId);
    if (!deck) throw new Error('当前会话尚未关联演示文稿，请先调用 ppt_create_or_attach 创建或挂载文稿');
    const nextBrief = brief ? { ...(deck.brief || {}), ...brief } : deck.brief;
    const nextOutline = Array.isArray(outline)
      ? outline.map((item, idx) => normalizeOutlineItem(item, idx))
      : deck.outline;
    const nextConfirmed = confirmed !== undefined ? Boolean(confirmed) : deck.outlineConfirmed;
    const nextTitle = title ? String(title).trim().slice(0, 120) : deck.title;
    const nextAuthor = author !== undefined ? String(author).trim().slice(0, 80) : deck.author;
    let nextStage = deck.stage;
    if (nextStage === 'clarify' && nextOutline.length > 0) nextStage = 'outline';
    if (nextConfirmed && nextStage === 'outline') nextStage = deck.styleLocked ? 'trial' : 'style';

    const now = Date.now();
    db.prepare(`
      UPDATE decks
      SET title = ?, author = ?, brief_json = ?, outline_json = ?, outline_confirmed = ?,
          stage = ?, revision = revision + 1, updated_at = ?
      WHERE id = ?
    `).run(
      nextTitle,
      nextAuthor,
      JSON.stringify(nextBrief),
      JSON.stringify(nextOutline),
      nextConfirmed ? 1 : 0,
      nextStage,
      now,
      deck.id,
    );
    const updated = getDeck(deck.id);
    syncDeckFiles(updated);
    return updated;
  }

  function setStyle(deckRef, { candidates, style, lock, unlock, recommendedFont = 'PingFang SC' }, conversationId) {
    const deck = resolveDeck(deckRef, conversationId);
    if (!deck) throw new Error('当前会话尚未关联演示文稿，请先调用 ppt_create_or_attach 创建或挂载文稿');

    let nextCandidates = deck.styleCandidates;
    if (Array.isArray(candidates)) {
      if (candidates.length > 3) {
        throw new Error('风格候选每次最多提供 3 套方案（禁止 3×3 堆砌）');
      }
      nextCandidates = candidates.map((cand, idx) => {
        const normalized = normalizeStyle(cand?.style || cand, recommendedFont);
        return {
          id: sanitizeSlug(cand?.id || `cand_${idx + 1}`),
          label: String(cand?.label || normalized.name || `方案 ${idx + 1}`).trim().slice(0, 80),
          tagline: String(cand?.tagline || '').trim().slice(0, 140),
          style: normalized,
        };
      });
    }

    let nextStyle = deck.style;
    let nextLocked = deck.styleLocked;
    if (unlock) {
      nextLocked = false;
    }
    if (style && typeof style === 'object') {
      if (deck.styleLocked && !unlock && lock !== true) {
        throw new Error('style.json 已锁定，修改风格必须说明影响并显式解锁确认');
      }
      nextStyle = normalizeStyle(style, recommendedFont);
    } else if (!nextStyle && nextCandidates.length > 0) {
      nextStyle = nextCandidates[0].style;
    }

    if (lock === true) {
      if (!nextStyle) nextStyle = buildDefaultStyle(recommendedFont);
      nextLocked = true;
    }

    let nextStage = deck.stage;
    if (nextLocked) {
      if (nextStage === 'clarify' || nextStage === 'outline' || nextStage === 'style') {
        nextStage = deck.slides.length > 0 ? (deck.slides.length >= Math.max(4, deck.outline.length) ? 'full' : 'trial') : 'trial';
      }
    } else if (nextCandidates.length > 0 && (nextStage === 'clarify' || nextStage === 'outline')) {
      nextStage = 'style';
    }

    const now = Date.now();
    db.prepare(`
      UPDATE decks
      SET style_candidates_json = ?, style_json = ?, style_locked = ?, stage = ?,
          qa_json = CASE WHEN ? = 1 THEN 'null' ELSE qa_json END,
          revision = revision + 1, updated_at = ?
      WHERE id = ?
    `).run(
      JSON.stringify(nextCandidates),
      JSON.stringify(nextStyle),
      nextLocked ? 1 : 0,
      nextStage,
      style ? 1 : 0,
      now,
      deck.id,
    );
    const updated = getDeck(deck.id);
    syncDeckFiles(updated);
    return updated;
  }

  function upsertSlides(deckRef, { mode = 'replace', slides = [], slideIndex, slide, order, stageHint }, conversationId) {
    const deck = resolveDeck(deckRef, conversationId);
    if (!deck) throw new Error('当前会话尚未关联演示文稿，请先调用 ppt_create_or_attach 创建或挂载文稿');

    const current = Array.isArray(deck.slides) ? [...deck.slides] : [];
    let nextSlides = current;

    if (mode === 'replace') {
      if (!Array.isArray(slides) || slides.length === 0) {
        throw new Error('replace 模式必须提供至少 1 页幻灯片');
      }
      nextSlides = slides.map((s) => ({
        id: normalizeSlideId(s.id),
        prototype: s.prototype,
        slots: s.slots && typeof s.slots === 'object' ? s.slots : {},
        ...(s.notes ? { notes: String(s.notes) } : {}),
      }));
    } else if (mode === 'append') {
      const additions = (Array.isArray(slides) ? slides : slide ? [slide] : []).map((s) => ({
        id: normalizeSlideId(s.id),
        prototype: s.prototype,
        slots: s.slots && typeof s.slots === 'object' ? s.slots : {},
        ...(s.notes ? { notes: String(s.notes) } : {}),
      }));
      if (additions.length === 0) throw new Error('append 模式至少需要 1 页幻灯片');
      nextSlides = [...current, ...additions];
    } else if (mode === 'patch') {
      const patches = Array.isArray(slides) && slides.length > 0
        ? slides
        : slide
        ? [{ ...slide, slideIndex }]
        : [];
      if (patches.length === 0) throw new Error('patch 模式需要提供要修改的页面');
      nextSlides = [...current];
      for (const patch of patches) {
        let idx = -1;
        if (Number.isInteger(patch.slideIndex) && patch.slideIndex >= 1 && patch.slideIndex <= nextSlides.length) {
          idx = patch.slideIndex - 1;
        } else if (patch.id) {
          idx = nextSlides.findIndex((item) => item.id === patch.id);
        }
        if (idx === -1) {
          throw new Error(`找不到要更新的幻灯片（slideIndex=${patch.slideIndex ?? ''}, id=${patch.id ?? ''}）`);
        }
        const prev = nextSlides[idx];
        const nextProto = patch.prototype || prev.prototype;
        const protoChanged = nextProto !== prev.prototype;
        const baseSlots = protoChanged
          ? structuredClone(PROTOTYPE_META[nextProto]?.defaultSlots || {})
          : { ...(prev.slots || {}) };
        const mergedSlots = patch.replaceSlots
          ? (patch.slots || {})
          : { ...baseSlots, ...(patch.slots || {}) };
        nextSlides[idx] = {
          id: prev.id,
          prototype: nextProto,
          slots: mergedSlots,
          ...(patch.notes !== undefined
            ? (patch.notes ? { notes: String(patch.notes) } : {})
            : (prev.notes ? { notes: prev.notes } : {})),
        };
      }
    } else if (mode === 'delete') {
      const targetIdx = Number.isInteger(slideIndex) ? slideIndex - 1 : -1;
      if (targetIdx < 0 || targetIdx >= current.length) {
        throw new Error(`无效的删除页码：${slideIndex}`);
      }
      nextSlides = current.filter((_, i) => i !== targetIdx);
    } else if (mode === 'reorder') {
      if (!Array.isArray(order) || order.length !== current.length) {
        throw new Error('reorder 模式需要提供完整的页面 ID 顺序');
      }
      const byId = new Map(current.map((s) => [s.id, s]));
      const reordered = order.map((id) => byId.get(id)).filter(Boolean);
      if (reordered.length !== current.length) {
        throw new Error('reorder 列表包含未知或重复的页面 ID');
      }
      nextSlides = reordered;
    } else {
      throw new Error(`不支持的页面操作模式：${mode}`);
    }

    // Strict validation against ppt-authoring limits
    const allErrors = [];
    nextSlides.forEach((entry, idx) => {
      allErrors.push(...validateSlideEntry(entry, idx + 1));
    });
    if (allErrors.length > 0) {
      throw new Error(`幻灯片校验未通过：\n- ${allErrors.join('\n- ')}`);
    }

    let nextStage = deck.stage;
    if (stageHint && DECK_STAGES.includes(stageHint)) {
      nextStage = stageHint;
    } else if (nextSlides.length > 0) {
      const expected = deck.outline.length;
      nextStage = expected > 0 && nextSlides.length >= expected ? 'full' : (nextSlides.length >= 4 ? 'trial' : 'trial');
    }

    const now = Date.now();
    db.prepare(`
      UPDATE decks
      SET slides_json = ?, stage = ?, revision = revision + 1, updated_at = ?
      WHERE id = ?
    `).run(JSON.stringify(nextSlides), nextStage, now, deck.id);
    const updated = getDeck(deck.id);
    syncDeckFiles(updated);
    return updated;
  }

  function saveBuildAndQa(deckRef, { qa, buildMeta, markReady = false }) {
    const deck = getDeck(deckRef);
    if (!deck) throw new Error(`未找到演示文稿：${deckRef}`);
    const nextStage = markReady && qa?.passed ? 'ready' : deck.stage;
    const now = Date.now();
    db.prepare(`
      UPDATE decks
      SET qa_json = ?, build_meta_json = ?, stage = ?, revision = revision + 1, updated_at = ?
      WHERE id = ?
    `).run(
      JSON.stringify(qa || null),
      JSON.stringify(buildMeta || null),
      nextStage,
      now,
      deck.id,
    );
    return getDeck(deck.id);
  }

  function saveAsset(deckRef, { filename, dataUrl }) {
    const deck = getDeck(deckRef);
    if (!deck) throw new Error(`未找到演示文稿：${deckRef}`);
    const match = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
    if (!match) throw new Error('仅支持 PNG / JPG / WebP / GIF 图片上传');
    const ext = match[1].includes('jpeg') || match[1].includes('jpg') ? '.jpg'
      : match[1].includes('webp') ? '.webp'
      : match[1].includes('gif') ? '.gif' : '.png';
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length > MAX_ASSET_BYTES) {
      throw new Error('图片超过 10 MB 大小上限');
    }
    const baseName = sanitizeSlug(path.basename(filename || 'image', path.extname(filename || ''))) || 'image';
    const relPath = `assets/${baseName}_${randomUUID().slice(0, 6)}${ext}`;
    const fullPath = path.join(deckDir(deck.id), relPath);
    writeAtomic(fullPath, buffer);
    return { relPath, fullPath, bytes: buffer.length };
  }

  function readAssetDataUrl(deckId, assetRef) {
    if (!assetRef) return null;
    const dir = deckDir(deckId);
    const resolved = path.isAbsolute(assetRef) ? assetRef : path.resolve(dir, assetRef);
    if (!fs.existsSync(resolved)) return null;
    const stat = fs.statSync(resolved);
    if (!stat.isFile() || stat.size > MAX_ASSET_BYTES) return null;
    const ext = path.extname(resolved).toLowerCase();
    const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg'
      : ext === '.webp' ? 'image/webp'
      : ext === '.gif' ? 'image/gif'
      : 'image/png';
    return `data:${mime};base64,${fs.readFileSync(resolved).toString('base64')}`;
  }

  function close() {
    db.close();
  }

  return {
    dataDirectory,
    decksRoot,
    deckDir,
    listDecks,
    getDeck,
    getAttachedDeckId,
    attachDeck,
    resolveDeck,
    createDeck,
    renameDeck,
    deleteDeck,
    setOutline,
    setStyle,
    upsertSlides,
    saveBuildAndQa,
    saveAsset,
    readAssetDataUrl,
    syncDeckFiles,
    styleFamilies: STYLE_FAMILIES,
    prototypeMeta: PROTOTYPE_META,
    close,
  };
}
