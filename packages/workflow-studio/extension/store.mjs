import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  MAX_REJECT_LOOPS,
  computeInitialNodeStates,
  computeRunStatus,
  computeUnlockableNodes,
  getAncestors,
  getDescendants,
  validateGraph,
} from './dag-engine.mjs';
import { evaluateNodeGate, validateArtifact } from './gate-validator.mjs';
import { PRESET_TEMPLATES } from './presets.mjs';

const SCHEMA_VERSION = 1;
export const MAX_TEXT_BYTES = 200 * 1024;
export const MAX_BLOB_BYTES = 5 * 1024 * 1024;
export const MAX_TOTAL_BLOB_BYTES = 200 * 1024 * 1024;
export const MAX_ARTIFACT_VERSIONS = 10;
export const STALE_ATTACHMENT_DAYS = 30;
export const RUN_STATUSES = Object.freeze(['active', 'blocked', 'completed', 'archived']);
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const UUID_RE = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const RUN_CODE_RE = /^WF-\d{3,}$/i;

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cleanText(value, maxLen = 500) {
  return String(value ?? '').trim().slice(0, maxLen);
}

function cleanTags(tags) {
  if (!Array.isArray(tags)) return [];
  return [...new Set(tags.map((t) => cleanText(t, 40)).filter(Boolean))].slice(0, 16);
}

function makeSlug(name, fallbackPrefix = 'workflow') {
  const base = String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return base.length >= 2 ? base : `${fallbackPrefix}-${randomUUID().slice(0, 6)}`;
}

function safeJsonParse(raw, fallback) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function openWorkflowStore(dataDirectory, nowFn = () => new Date()) {
  if (!dataDirectory) throw new Error('dataDirectory 不能为空');
  mkdirSync(dataDirectory, { recursive: true });
  const blobsDir = path.join(dataDirectory, 'blobs');
  mkdirSync(blobsDir, { recursive: true });
  const dbPath = path.join(dataDirectory, 'workflow.sqlite');
  if (existsSync(dbPath) && lstatSync(dbPath).isSymbolicLink()) {
    throw new Error('拒绝打开符号链接数据库文件');
  }

  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);

  const currentVersion = Number(db.prepare('PRAGMA user_version').get()?.user_version || 0);
  if (currentVersion < SCHEMA_VERSION) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS workflow_templates (
        id                TEXT PRIMARY KEY,
        slug              TEXT NOT NULL UNIQUE,
        name              TEXT NOT NULL,
        category          TEXT NOT NULL DEFAULT 'general',
        description       TEXT NOT NULL DEFAULT '',
        version           INTEGER NOT NULL DEFAULT 1,
        graph_json        TEXT NOT NULL,
        is_builtin        INTEGER NOT NULL DEFAULT 0,
        archived_at       TEXT,
        revision          INTEGER NOT NULL DEFAULT 1,
        created_at        TEXT NOT NULL,
        updated_at        TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workflow_runs (
        id                  TEXT PRIMARY KEY,
        run_code            TEXT NOT NULL UNIQUE,
        title               TEXT NOT NULL,
        summary             TEXT NOT NULL DEFAULT '',
        template_id         TEXT NOT NULL,
        template_name       TEXT NOT NULL,
        template_version    INTEGER NOT NULL,
        graph_snapshot_json TEXT NOT NULL,
        status              TEXT NOT NULL CHECK (status IN ('active','blocked','completed','archived')),
        tags_json           TEXT NOT NULL DEFAULT '[]',
        workspace_hint      TEXT,
        revision            INTEGER NOT NULL DEFAULT 1,
        created_at          TEXT NOT NULL,
        updated_at          TEXT NOT NULL,
        completed_at        TEXT,
        archived_at         TEXT
      );

      CREATE TABLE IF NOT EXISTS run_node_states (
        run_id             TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
        node_key           TEXT NOT NULL,
        status             TEXT NOT NULL CHECK (status IN ('locked','active','awaiting_approval','passed','rejected','skipped')),
        gate_summary_json  TEXT NOT NULL DEFAULT '{}',
        reject_count       INTEGER NOT NULL DEFAULT 0,
        entered_at         TEXT,
        passed_at          TEXT,
        updated_at         TEXT NOT NULL,
        PRIMARY KEY (run_id, node_key)
      );

      CREATE TABLE IF NOT EXISTS node_artifacts (
        id                 TEXT PRIMARY KEY,
        run_id             TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
        node_key           TEXT NOT NULL,
        direction          TEXT NOT NULL CHECK (direction IN ('input','output')),
        slot_key           TEXT NOT NULL,
        kind               TEXT NOT NULL,
        version            INTEGER NOT NULL DEFAULT 1,
        is_latest          INTEGER NOT NULL DEFAULT 1,
        content_text       TEXT,
        file_ref           TEXT,
        blob_sha256        TEXT,
        byte_size          INTEGER NOT NULL DEFAULT 0,
        submitted_by       TEXT NOT NULL CHECK (submitted_by IN ('user','agent')),
        validation_json    TEXT NOT NULL DEFAULT '{}',
        created_at         TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS node_decisions (
        id                 TEXT PRIMARY KEY,
        run_id             TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
        node_key           TEXT NOT NULL,
        decision           TEXT NOT NULL CHECK (decision IN ('approve','reject','skip','reopen')),
        target_node_key    TEXT,
        comment            TEXT NOT NULL DEFAULT '',
        created_at         TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS session_attachments (
        conversation_id    TEXT PRIMARY KEY,
        run_id             TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
        attached_at        TEXT NOT NULL,
        last_seen_at       TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_events (
        id                 TEXT PRIMARY KEY,
        run_id             TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
        node_key           TEXT,
        actor              TEXT NOT NULL CHECK (actor IN ('user','agent','system')),
        action             TEXT NOT NULL,
        status             TEXT NOT NULL,
        detail_json        TEXT NOT NULL DEFAULT '{}',
        created_at         TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_runs_status_updated ON workflow_runs(status, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_artifacts_latest ON node_artifacts(run_id, node_key, direction, slot_key) WHERE is_latest = 1;
      CREATE INDEX IF NOT EXISTS idx_decisions_run_node ON node_decisions(run_id, node_key, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_attachments_run ON session_attachments(run_id);
      CREATE INDEX IF NOT EXISTS idx_audit_run_created ON audit_events(run_id, created_at DESC);
      PRAGMA user_version = ${SCHEMA_VERSION};
    `);
  }

  let mutationSeq = 0;
  let lastDataVersion = Number(db.prepare('PRAGMA data_version').get()?.data_version || 0);

  const nowIso = () => {
    const value = nowFn();
    return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
  };

  const bumpMutation = () => {
    mutationSeq += 1;
    lastDataVersion = Number(db.prepare('PRAGMA data_version').get()?.data_version || 0);
  };

  function inTransaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      bumpMutation();
      return result;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw error;
    }
  }

  function recordAudit(runId, nodeKey, actor, action, status, detail = {}) {
    db.prepare(`
      INSERT INTO audit_events (id, run_id, node_key, actor, action, status, detail_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(randomUUID(), runId, nodeKey || null, actor, action, status, JSON.stringify(detail), nowIso());
  }

  function seedPresets() {
    const existing = Number(db.prepare('SELECT COUNT(*) AS cnt FROM workflow_templates').get()?.cnt || 0);
    if (existing > 0) return;
    inTransaction(() => {
      const ts = nowIso();
      const stmt = db.prepare(`
        INSERT OR IGNORE INTO workflow_templates
          (id, slug, name, category, description, version, graph_json, is_builtin, revision, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 1, ?, 1, 1, ?, ?)
      `);
      for (const preset of PRESET_TEMPLATES) {
        const checked = validateGraph(preset.graph);
        if (!checked.valid) throw new Error(`内置模板 ${preset.slug} 无效: ${checked.errors.join('; ')}`);
        stmt.run(
          randomUUID(),
          preset.slug,
          preset.name,
          preset.category,
          preset.description,
          JSON.stringify(checked.normalized),
          ts,
          ts,
        );
      }
    });
  }

  seedPresets();

  function formatTemplateRow(row, includeGraph = true) {
    if (!row) return null;
    const graph = safeJsonParse(row.graph_json, { nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
    const base = {
      id: row.id,
      slug: row.slug,
      name: row.name,
      category: row.category,
      description: row.description,
      version: row.version,
      isBuiltin: Boolean(row.is_builtin),
      archivedAt: row.archived_at,
      revision: row.revision,
      nodeCount: (graph.nodes || []).length,
      humanGateCount: (graph.nodes || []).filter((n) => n.gate?.humanApproval === 'required').length,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
    if (includeGraph) base.graph = graph;
    else {
      base.nodesSummary = (graph.nodes || []).map((n) => ({
        nodeKey: n.nodeKey,
        title: n.title,
        phase: n.phase,
        humanApproval: n.gate?.humanApproval || 'auto',
      }));
    }
    return base;
  }

  function resolveTemplateRow(ref) {
    const needle = cleanText(ref, 120);
    if (!needle) return null;
    if (UUID_RE.test(needle)) {
      return db.prepare('SELECT * FROM workflow_templates WHERE id = ?').get(needle) || null;
    }
    return db.prepare('SELECT * FROM workflow_templates WHERE slug = ? OR name = ? COLLATE NOCASE LIMIT 1').get(needle, needle) || null;
  }

  function listTemplates({ includeArchived = false, includeGraph = false } = {}) {
    const sql = includeArchived
      ? 'SELECT * FROM workflow_templates ORDER BY is_builtin DESC, updated_at DESC'
      : 'SELECT * FROM workflow_templates WHERE archived_at IS NULL ORDER BY is_builtin DESC, updated_at DESC';
    return db.prepare(sql).all().map((row) => formatTemplateRow(row, includeGraph));
  }

  function getTemplate(ref) {
    const row = resolveTemplateRow(ref);
    if (!row) throw new Error(`流程模板不存在：${ref}`);
    return formatTemplateRow(row, true);
  }

  function createTemplate({ name, slug, category = 'general', description = '', graph }) {
    const cleanName = cleanText(name, 120);
    if (!cleanName) throw new Error('模板名称不能为空');
    const checked = validateGraph(graph);
    if (!checked.valid) throw new Error(`DAG 校验失败：${checked.errors.join('；')}`);
    let finalSlug = cleanText(slug, 64).toLowerCase() || makeSlug(cleanName);
    if (!SLUG_RE.test(finalSlug)) finalSlug = makeSlug(cleanName);
    while (db.prepare('SELECT 1 FROM workflow_templates WHERE slug = ?').get(finalSlug)) {
      finalSlug = `${finalSlug.slice(0, 54)}-${randomUUID().slice(0, 6)}`;
    }
    const id = randomUUID();
    const ts = nowIso();
    inTransaction(() => {
      db.prepare(`
        INSERT INTO workflow_templates
          (id, slug, name, category, description, version, graph_json, is_builtin, revision, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 1, ?, 0, 1, ?, ?)
      `).run(id, finalSlug, cleanName, cleanText(category, 40) || 'general', cleanText(description, 600), JSON.stringify(checked.normalized), ts, ts);
    });
    return getTemplate(id);
  }

  function duplicateTemplate(ref, newName) {
    const src = getTemplate(ref);
    return createTemplate({
      name: cleanText(newName, 120) || `${src.name} (副本)`,
      category: src.category,
      description: src.description,
      graph: src.graph,
    });
  }

  function saveTemplate({ id, revision, name, category, description, graph, bumpVersion = false }) {
    const existing = resolveTemplateRow(id);
    if (!existing) throw new Error(`流程模板不存在：${id}`);
    if (revision !== undefined && Number(revision) !== existing.revision) {
      const err = new Error('CONFLICT_STALE_REVISION: 模板已被其他操作更新，请刷新后重试');
      err.code = 'CONFLICT_STALE_REVISION';
      throw err;
    }
    const nextGraph = graph ? validateGraph(graph) : validateGraph(safeJsonParse(existing.graph_json, {}));
    if (!nextGraph.valid) throw new Error(`DAG 校验失败：${nextGraph.errors.join('；')}`);

    const nextName = name !== undefined ? cleanText(name, 120) : existing.name;
    if (!nextName) throw new Error('模板名称不能为空');
    const nextCategory = category !== undefined ? cleanText(category, 40) || 'general' : existing.category;
    const nextDesc = description !== undefined ? cleanText(description, 600) : existing.description;
    const nextVersion = bumpVersion ? existing.version + 1 : existing.version;
    const ts = nowIso();

    inTransaction(() => {
      const res = db.prepare(`
        UPDATE workflow_templates
        SET name = ?, category = ?, description = ?, version = ?, graph_json = ?,
            revision = revision + 1, updated_at = ?
        WHERE id = ? AND revision = ?
      `).run(nextName, nextCategory, nextDesc, nextVersion, JSON.stringify(nextGraph.normalized), ts, existing.id, existing.revision);
      if (res.changes !== 1) {
        const err = new Error('CONFLICT_STALE_REVISION: 模板并发冲突');
        err.code = 'CONFLICT_STALE_REVISION';
        throw err;
      }
    });
    return {
      template: getTemplate(existing.id),
      validation: {
        valid: nextGraph.valid,
        warnings: nextGraph.warnings,
        topologicalOrder: nextGraph.topologicalOrder,
      },
    };
  }

  function archiveTemplate(ref, archived = true) {
    const existing = resolveTemplateRow(ref);
    if (!existing) throw new Error(`流程模板不存在：${ref}`);
    const ts = nowIso();
    inTransaction(() => {
      db.prepare('UPDATE workflow_templates SET archived_at = ?, revision = revision + 1, updated_at = ? WHERE id = ?')
        .run(archived ? ts : null, ts, existing.id);
    });
    return getTemplate(existing.id);
  }

  function nextRunCode() {
    const rows = db.prepare('SELECT run_code FROM workflow_runs').all();
    let maxNum = 0;
    for (const r of rows) {
      const match = /^WF-(\d+)$/i.exec(r.run_code || '');
      if (match) maxNum = Math.max(maxNum, Number(match[1]));
    }
    return `WF-${String(maxNum + 1).padStart(3, '0')}`;
  }

  function resolveRunRow(runRef, conversationId = null) {
    const ref = cleanText(runRef, 120);
    if (!ref && conversationId) {
      const attached = db.prepare('SELECT run_id FROM session_attachments WHERE conversation_id = ?').get(String(conversationId));
      if (attached?.run_id) {
        return db.prepare('SELECT * FROM workflow_runs WHERE id = ?').get(attached.run_id) || null;
      }
      return null;
    }
    if (!ref) return null;
    if (UUID_RE.test(ref)) {
      return db.prepare('SELECT * FROM workflow_runs WHERE id = ?').get(ref) || null;
    }
    if (RUN_CODE_RE.test(ref)) {
      return db.prepare('SELECT * FROM workflow_runs WHERE UPPER(run_code) = UPPER(?)').get(ref) || null;
    }
    return db.prepare('SELECT * FROM workflow_runs WHERE title = ? COLLATE NOCASE ORDER BY updated_at DESC LIMIT 1').get(ref) || null;
  }

  function loadLatestArtifactsMap(runId) {
    const rows = db.prepare(`
      SELECT * FROM node_artifacts WHERE run_id = ? AND is_latest = 1
    `).all(runId);
    const byNode = new Map();
    for (const r of rows) {
      if (!byNode.has(r.node_key)) byNode.set(r.node_key, new Map());
      byNode.get(r.node_key).set(`${r.direction}:${r.slot_key}`, {
        id: r.id,
        runId: r.run_id,
        nodeKey: r.node_key,
        direction: r.direction,
        slotKey: r.slot_key,
        kind: r.kind,
        version: r.version,
        contentText: r.content_text ?? '',
        fileRef: r.file_ref ?? '',
        blobSha256: r.blob_sha256 ?? '',
        byteSize: r.byte_size,
        submittedBy: r.submitted_by,
        validation: safeJsonParse(r.validation_json, { valid: true, failures: [] }),
        createdAt: r.created_at,
      });
    }
    return byNode;
  }

  function loadNodeStatesMap(runId) {
    const rows = db.prepare('SELECT * FROM run_node_states WHERE run_id = ?').all(runId);
    const map = new Map();
    for (const r of rows) {
      map.set(r.node_key, {
        runId: r.run_id,
        nodeKey: r.node_key,
        status: r.status,
        gateSummary: safeJsonParse(r.gate_summary_json, {}),
        rejectCount: r.reject_count,
        enteredAt: r.entered_at,
        passedAt: r.passed_at,
        updatedAt: r.updated_at,
      });
    }
    return map;
  }

  function evaluateRunNode(graph, nodeKey, statesMap, artifactsByNode) {
    const nodeDef = (graph.nodes || []).find((n) => n.nodeKey === nodeKey);
    if (!nodeDef) throw new Error(`节点 "${nodeKey}" 不存在于当前流程快照中`);
    const nodeState = statesMap.get(nodeKey) || { status: 'locked', rejectCount: 0 };
    const latestForNode = artifactsByNode.get(nodeKey) || new Map();
    const upstreamLookup = (fromNodeKey, fromSlotKey) => {
      const fromMap = artifactsByNode.get(fromNodeKey);
      if (!fromMap) return null;
      if (fromSlotKey) return fromMap.get(`output:${fromSlotKey}`) || null;
      for (const [k, v] of fromMap.entries()) {
        if (k.startsWith('output:')) return v;
      }
      return null;
    };
    return evaluateNodeGate(nodeDef, latestForNode, upstreamLookup, nodeState);
  }

  function startRun({ templateRef, title, summary = '', tags = [], workspaceHint = null, conversationId = null, attach = true }) {
    const tpl = getTemplate(templateRef);
    const cleanTitle = cleanText(title, 160);
    if (!cleanTitle) throw new Error('流程实例标题不能为空');
    const graph = tpl.graph;
    const initStates = computeInitialNodeStates(graph);
    const runId = randomUUID();
    const runCode = nextRunCode();
    const ts = nowIso();

    inTransaction(() => {
      db.prepare(`
        INSERT INTO workflow_runs
          (id, run_code, title, summary, template_id, template_name, template_version, graph_snapshot_json,
           status, tags_json, workspace_hint, revision, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, 1, ?, ?)
      `).run(
        runId,
        runCode,
        cleanTitle,
        cleanText(summary, 1000),
        tpl.id,
        tpl.name,
        tpl.version,
        JSON.stringify(graph),
        JSON.stringify(cleanTags(tags)),
        workspaceHint ? cleanText(workspaceHint, 260) : null,
        ts,
        ts,
      );

      const nodeStmt = db.prepare(`
        INSERT INTO run_node_states
          (run_id, node_key, status, gate_summary_json, reject_count, entered_at, passed_at, updated_at)
        VALUES (?, ?, ?, '{}', 0, ?, NULL, ?)
      `);
      for (const node of graph.nodes) {
        const st = initStates.get(node.nodeKey) || 'locked';
        nodeStmt.run(runId, node.nodeKey, st, st === 'active' ? ts : null, ts);
      }

      if (attach && conversationId) {
        db.prepare(`
          INSERT INTO session_attachments (conversation_id, run_id, attached_at, last_seen_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(conversation_id) DO UPDATE SET run_id = excluded.run_id, last_seen_at = excluded.last_seen_at
        `).run(String(conversationId), runId, ts, ts);
      }

      recordAudit(runId, null, conversationId ? 'agent' : 'user', 'start_run', 'ok', {
        runCode,
        templateSlug: tpl.slug,
        templateVersion: tpl.version,
      });
    });

    return getRunDetail(runId);
  }

  function listRuns({ status = 'all', search = '', tag = '', limit = 30, offset = 0 } = {}) {
    const clauses = [];
    const params = [];
    if (status && status !== 'all') {
      if (!RUN_STATUSES.includes(status)) throw new Error(`无效状态过滤：${status}`);
      clauses.push('status = ?');
      params.push(status);
    } else {
      clauses.push("status != 'archived'");
    }
    const q = cleanText(search, 120);
    if (q) {
      clauses.push('(run_code LIKE ? OR title LIKE ? OR template_name LIKE ? OR tags_json LIKE ?)');
      const pat = `%${q}%`;
      params.push(pat, pat, pat, pat);
    }
    const cleanTag = cleanText(tag, 40);
    if (cleanTag) {
      clauses.push('tags_json LIKE ?');
      params.push(`%"${cleanTag}"%`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const clampedLimit = Math.min(100, Math.max(1, Number(limit) || 30));
    const clampedOffset = Math.max(0, Number(offset) || 0);
    const total = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM workflow_runs ${where}`).get(...params)?.cnt || 0);
    const rows = db.prepare(`
      SELECT * FROM workflow_runs ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?
    `).all(...params, clampedLimit, clampedOffset);

    const runs = rows.map((row) => {
      const graph = safeJsonParse(row.graph_snapshot_json, { nodes: [], edges: [] });
      const states = loadNodeStatesMap(row.id);
      const totalNodes = (graph.nodes || []).length;
      const passedNodes = (graph.nodes || []).filter((n) => {
        const st = states.get(n.nodeKey)?.status;
        return st === 'passed' || st === 'skipped';
      }).length;
      const activeNodes = (graph.nodes || [])
        .filter((n) => ['active', 'awaiting_approval', 'rejected'].includes(states.get(n.nodeKey)?.status))
        .map((n) => ({ nodeKey: n.nodeKey, title: n.title, status: states.get(n.nodeKey)?.status }));
      return {
        id: row.id,
        runCode: row.run_code,
        title: row.title,
        summary: row.summary,
        templateId: row.template_id,
        templateName: row.template_name,
        templateVersion: row.template_version,
        status: row.status,
        tags: safeJsonParse(row.tags_json, []),
        workspaceHint: row.workspace_hint,
        revision: row.revision,
        progress: { passed: passedNodes, total: totalNodes, percent: totalNodes ? Math.round((passedNodes / totalNodes) * 100) : 0 },
        activeNodes,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        completedAt: row.completed_at,
        archivedAt: row.archived_at,
      };
    });

    return {
      runs,
      total,
      nextOffset: clampedOffset + runs.length < total ? clampedOffset + runs.length : null,
    };
  }

  function getRunDetail(runRef, { conversationId = null, previewChars = 4000 } = {}) {
    const row = resolveRunRow(runRef, conversationId);
    if (!row) throw new Error(runRef ? `流程实例不存在：${runRef}` : '当前对话尚未挂载任何流程实例');
    const graph = safeJsonParse(row.graph_snapshot_json, { nodes: [], edges: [] });
    const statesMap = loadNodeStatesMap(row.id);
    const artifactsByNode = loadLatestArtifactsMap(row.id);
    const decisions = db.prepare(`
      SELECT id, node_key AS nodeKey, decision, target_node_key AS targetNodeKey, comment, created_at AS createdAt
      FROM node_decisions WHERE run_id = ? ORDER BY created_at DESC LIMIT 50
    `).all(row.id);
    const audits = db.prepare(`
      SELECT id, node_key AS nodeKey, actor, action, status, detail_json AS detailJson, created_at AS createdAt
      FROM audit_events WHERE run_id = ? ORDER BY created_at DESC LIMIT 30
    `).all(row.id).map((a) => ({
      id: a.id,
      nodeKey: a.nodeKey,
      actor: a.actor,
      action: a.action,
      status: a.status,
      detail: safeJsonParse(a.detailJson, {}),
      createdAt: a.createdAt,
    }));

    const nodes = (graph.nodes || []).map((nodeDef) => {
      const st = statesMap.get(nodeDef.nodeKey) || { status: 'locked', rejectCount: 0 };
      const gate = evaluateRunNode(graph, nodeDef.nodeKey, statesMap, artifactsByNode);
      const latestMap = artifactsByNode.get(nodeDef.nodeKey) || new Map();
      const artifacts = [...latestMap.values()].map((a) => ({
        ...a,
        contentPreview: a.contentText.slice(0, previewChars),
        truncated: a.contentText.length > previewChars,
      }));
      const nodeDecisions = decisions.filter((d) => d.nodeKey === nodeDef.nodeKey);
      return {
        ...nodeDef,
        state: st,
        gateEvaluation: gate,
        artifacts,
        decisions: nodeDecisions,
      };
    });

    const passedCount = nodes.filter((n) => n.state.status === 'passed' || n.state.status === 'skipped').length;
    const activeNodes = nodes
      .filter((n) => ['active', 'awaiting_approval', 'rejected'].includes(n.state.status))
      .map((n) => ({ nodeKey: n.nodeKey, title: n.title, status: n.state.status }));

    return {
      id: row.id,
      runCode: row.run_code,
      title: row.title,
      summary: row.summary,
      templateId: row.template_id,
      templateName: row.template_name,
      templateVersion: row.template_version,
      status: row.status,
      tags: safeJsonParse(row.tags_json, []),
      workspaceHint: row.workspace_hint,
      revision: row.revision,
      progress: {
        passed: passedCount,
        total: nodes.length,
        percent: nodes.length ? Math.round((passedCount / nodes.length) * 100) : 0,
      },
      activeNodes,
      graph,
      nodes,
      decisions,
      auditEvents: audits,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      completedAt: row.completed_at,
      archivedAt: row.archived_at,
    };
  }

  function storeBlobFromBase64(base64Data) {
    const buf = Buffer.from(String(base64Data ?? ''), 'base64');
    if (buf.length === 0) throw new Error('附件内容为空');
    if (buf.length > MAX_BLOB_BYTES) {
      throw new Error(`单附件超过上限（${Math.round(buf.length / 1024 / 1024 * 10) / 10}MB > 5MB）`);
    }
    let totalBytes = 0;
    for (const file of readdirSync(blobsDir)) {
      try {
        totalBytes += statSync(path.join(blobsDir, file)).size;
      } catch { /* ignore */ }
    }
    const sha256 = createHash('sha256').update(buf).digest('hex');
    const target = path.join(blobsDir, sha256);
    if (!existsSync(target)) {
      if (totalBytes + buf.length > MAX_TOTAL_BLOB_BYTES) {
        throw new Error('插件附件空间已达到 200MB 配额上限，请先清理已归档流程的附件');
      }
      writeFileSync(target, buf, { mode: 0o600 });
    }
    return { sha256, byteSize: buf.length };
  }

  function readBlobBase64(sha256) {
    if (!/^[a-f0-9]{64}$/.test(String(sha256 ?? ''))) throw new Error('无效附件哈希');
    const target = path.join(blobsDir, sha256);
    if (!existsSync(target)) throw new Error('附件不存在');
    return readFileSync(target).toString('base64');
  }

  function submitArtifact({
    runRef,
    conversationId = null,
    nodeKey,
    direction = 'output',
    slotKey,
    contentText = '',
    fileRef = '',
    blobBase64 = '',
    submittedBy = 'agent',
    revision,
  }) {
    const row = resolveRunRow(runRef, conversationId);
    if (!row) throw new Error(runRef ? `流程实例不存在：${runRef}` : '当前对话未挂载流程实例，请提供 runRef 或先挂载');
    if (revision !== undefined && Number(revision) !== row.revision) {
      const err = new Error('CONFLICT_STALE_REVISION: 流程实例版本已变更，请先调用 workflow_get_state 刷新');
      err.code = 'CONFLICT_STALE_REVISION';
      throw err;
    }

    const graph = safeJsonParse(row.graph_snapshot_json, { nodes: [], edges: [] });
    const statesMap = loadNodeStatesMap(row.id);

    // Default nodeKey to first active node when omitted
    const targetNodeKey = cleanText(nodeKey, 64)
      || (graph.nodes || []).find((n) => ['active', 'awaiting_approval', 'rejected'].includes(statesMap.get(n.nodeKey)?.status))?.nodeKey;
    if (!targetNodeKey) throw new Error('当前流程没有处于活跃状态的节点');

    const nodeDef = (graph.nodes || []).find((n) => n.nodeKey === targetNodeKey);
    if (!nodeDef) throw new Error(`节点 "${targetNodeKey}" 不存在`);

    const nodeState = statesMap.get(targetNodeKey);
    if (!nodeState || nodeState.status === 'locked') {
      throw new Error(`节点 "${targetNodeKey}" 尚未解锁，请先完成前置节点`);
    }
    if (nodeState.status === 'passed' && submittedBy === 'agent') {
      throw new Error(`节点 "${targetNodeKey}" 已通过验收，模型无法覆盖已封存产物`);
    }

    const dir = direction === 'input' ? 'input' : 'output';
    const slots = dir === 'input' ? nodeDef.inputs : nodeDef.outputs;
    const slotDef = slots.find((s) => s.key === slotKey);
    if (!slotDef) {
      throw new Error(`节点 "${targetNodeKey}" 不存在 ${dir} 契约槽位 "${slotKey}"（可用：${slots.map((s) => s.key).join(', ') || '无'}）`);
    }

    const text = String(contentText ?? '');
    const textBytes = Buffer.byteLength(text, 'utf8');
    if (textBytes > MAX_TEXT_BYTES) {
      throw new Error(`单条产物正文超过 200KB 上限（当前 ${Math.round(textBytes / 1024)}KB）`);
    }
    const cleanFileRef = cleanText(fileRef, 600);
    let blobSha256 = '';
    let blobBytes = 0;
    if (blobBase64) {
      const stored = storeBlobFromBase64(blobBase64);
      blobSha256 = stored.sha256;
      blobBytes = stored.byteSize;
    }

    const validation = validateArtifact(slotDef, { contentText: text, fileRef: cleanFileRef, blobSha256 });
    const ts = nowIso();

    let version = 1;
    let artifactId = randomUUID();
    let gateAfter = null;

    inTransaction(() => {
      const prev = db.prepare(`
        SELECT MAX(version) AS maxVer FROM node_artifacts
        WHERE run_id = ? AND node_key = ? AND direction = ? AND slot_key = ?
      `).get(row.id, targetNodeKey, dir, slotKey);
      version = Number(prev?.maxVer || 0) + 1;

      db.prepare(`
        UPDATE node_artifacts SET is_latest = 0
        WHERE run_id = ? AND node_key = ? AND direction = ? AND slot_key = ? AND is_latest = 1
      `).run(row.id, targetNodeKey, dir, slotKey);

      db.prepare(`
        INSERT INTO node_artifacts
          (id, run_id, node_key, direction, slot_key, kind, version, is_latest,
           content_text, file_ref, blob_sha256, byte_size, submitted_by, validation_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        artifactId,
        row.id,
        targetNodeKey,
        dir,
        slotKey,
        slotDef.kind,
        version,
        text || null,
        cleanFileRef || null,
        blobSha256 || null,
        textBytes + blobBytes,
        submittedBy === 'user' ? 'user' : 'agent',
        JSON.stringify(validation),
        ts,
      );

      // Retain at most MAX_ARTIFACT_VERSIONS per slot
      db.prepare(`
        DELETE FROM node_artifacts
        WHERE id IN (
          SELECT id FROM node_artifacts
          WHERE run_id = ? AND node_key = ? AND direction = ? AND slot_key = ?
          ORDER BY version DESC
          LIMIT -1 OFFSET ?
        )
      `).run(row.id, targetNodeKey, dir, slotKey, MAX_ARTIFACT_VERSIONS);

      const updatedArtifacts = loadLatestArtifactsMap(row.id);
      const updatedStates = loadNodeStatesMap(row.id);
      gateAfter = evaluateRunNode(graph, targetNodeKey, updatedStates, updatedArtifacts);

      // Move rejected node back to active on fresh submission; move active -> awaiting_approval if all rules pass and human gate required
      let nextNodeStatus = nodeState.status;
      if (nextNodeStatus === 'rejected') nextNodeStatus = 'active';
      if (nextNodeStatus === 'active' && gateAfter.allRulesPassed && gateAfter.requiresHumanApproval) {
        nextNodeStatus = 'awaiting_approval';
      }

      db.prepare(`
        UPDATE run_node_states
        SET status = ?, gate_summary_json = ?, updated_at = ?
        WHERE run_id = ? AND node_key = ?
      `).run(nextNodeStatus, JSON.stringify(gateAfter), ts, row.id, targetNodeKey);

      db.prepare('UPDATE workflow_runs SET revision = revision + 1, updated_at = ? WHERE id = ?').run(ts, row.id);

      recordAudit(row.id, targetNodeKey, submittedBy === 'user' ? 'user' : 'agent', 'submit_artifact', validation.valid ? 'ok' : 'rule_failed', {
        direction: dir,
        slotKey,
        version,
        valid: validation.valid,
        allRulesPassed: gateAfter.allRulesPassed,
      });
    });

    const updatedRun = db.prepare('SELECT revision FROM workflow_runs WHERE id = ?').get(row.id);
    const updatedNodeState = db.prepare('SELECT status FROM run_node_states WHERE run_id = ? AND node_key = ?').get(row.id, targetNodeKey);

    return {
      accepted: true,
      artifactId,
      runId: row.id,
      runCode: row.run_code,
      runRevision: updatedRun.revision,
      nodeKey: targetNodeKey,
      nodeStatus: updatedNodeState.status,
      direction: dir,
      slotKey,
      version,
      slotValidation: validation,
      gateEvaluation: gateAfter,
    };
  }

  /**
   * Model-callable advance gate.
   * PRIVILEGE SEPARATION: NEVER bypasses humanApproval === 'required'.
   */
  function advanceNodeByAgent({ runRef, conversationId = null, nodeKey, revision }) {
    const row = resolveRunRow(runRef, conversationId);
    if (!row) throw new Error(runRef ? `流程实例不存在：${runRef}` : '当前对话未挂载流程实例，请提供 runRef 或先挂载');
    if (revision !== undefined && Number(revision) !== row.revision) {
      const err = new Error('CONFLICT_STALE_REVISION: 流程实例版本已变更，请先刷新状态');
      err.code = 'CONFLICT_STALE_REVISION';
      throw err;
    }

    const graph = safeJsonParse(row.graph_snapshot_json, { nodes: [], edges: [] });
    const statesMap = loadNodeStatesMap(row.id);
    const artifactsByNode = loadLatestArtifactsMap(row.id);

    const targetNodeKey = cleanText(nodeKey, 64)
      || (graph.nodes || []).find((n) => ['active', 'awaiting_approval', 'rejected'].includes(statesMap.get(n.nodeKey)?.status))?.nodeKey;
    if (!targetNodeKey) {
      return { status: 'COMPLETED', runCode: row.run_code, message: '该流程实例所有节点均已完成。' };
    }

    const nodeState = statesMap.get(targetNodeKey);
    if (!nodeState) throw new Error(`节点 "${targetNodeKey}" 不存在`);
    if (nodeState.status === 'locked') {
      return {
        status: 'BLOCKED',
        reason: 'NODE_LOCKED',
        runCode: row.run_code,
        nodeKey: targetNodeKey,
        nextActionHint: '该节点前置阶段尚未完成，请先推进当前活跃的上游节点。',
      };
    }
    if (nodeState.status === 'passed' || nodeState.status === 'skipped') {
      return {
        status: 'ALREADY_PASSED',
        runCode: row.run_code,
        nodeKey: targetNodeKey,
        nextActionHint: '该节点已通过，请调用 workflow_get_state 查看下一个活跃节点。',
      };
    }

    const gate = evaluateRunNode(graph, targetNodeKey, statesMap, artifactsByNode);
    const ts = nowIso();

    if (!gate.allRulesPassed) {
      inTransaction(() => {
        db.prepare('UPDATE run_node_states SET gate_summary_json = ?, updated_at = ? WHERE run_id = ? AND node_key = ?')
          .run(JSON.stringify(gate), ts, row.id, targetNodeKey);
        recordAudit(row.id, targetNodeKey, 'agent', 'advance_node', 'blocked', {
          reason: 'GATE_RULES_FAILED',
          missingInputs: gate.missingInputs.map((i) => i.slotKey),
          missingOutputs: gate.missingOutputs.map((o) => o.slotKey),
          failedRulesCount: gate.failedRules.length,
        });
      });
      return {
        status: 'BLOCKED',
        reason: 'GATE_RULES_FAILED',
        runCode: row.run_code,
        nodeKey: targetNodeKey,
        missingInputs: gate.missingInputs,
        missingOutputs: gate.missingOutputs,
        failedRules: gate.failedRules,
        nextActionHint: gate.nextActionHint,
      };
    }

    // HARD PRIVILEGE SEPARATION: Models cannot approve human gates!
    if (gate.requiresHumanApproval) {
      inTransaction(() => {
        db.prepare(`
          UPDATE run_node_states SET status = 'awaiting_approval', gate_summary_json = ?, updated_at = ?
          WHERE run_id = ? AND node_key = ?
        `).run(JSON.stringify(gate), ts, row.id, targetNodeKey);
        db.prepare('UPDATE workflow_runs SET revision = revision + 1, updated_at = ? WHERE id = ?').run(ts, row.id);
        recordAudit(row.id, targetNodeKey, 'agent', 'advance_node', 'awaiting_human_approval', {
          reason: 'HUMAN_APPROVAL_REQUIRED',
        });
      });
      return {
        status: 'AWAITING_HUMAN_APPROVAL',
        runCode: row.run_code,
        nodeKey: targetNodeKey,
        allRulesPassed: true,
        nextActionHint: gate.nextActionHint,
      };
    }

    // Auto-advance when gate allows auto approval
    let unlocked = [];
    let nextRunStatus = 'active';
    inTransaction(() => {
      db.prepare(`
        UPDATE run_node_states
        SET status = 'passed', gate_summary_json = ?, passed_at = ?, updated_at = ?
        WHERE run_id = ? AND node_key = ?
      `).run(JSON.stringify(gate), ts, ts, row.id, targetNodeKey);

      const statusByNode = new Map([...statesMap.entries()].map(([k, v]) => [k, v.status]));
      statusByNode.set(targetNodeKey, 'passed');
      unlocked = computeUnlockableNodes(graph, statusByNode);
      for (const nextKey of unlocked) {
        statusByNode.set(nextKey, 'active');
        db.prepare(`
          UPDATE run_node_states SET status = 'active', entered_at = COALESCE(entered_at, ?), updated_at = ?
          WHERE run_id = ? AND node_key = ?
        `).run(ts, ts, row.id, nextKey);
      }

      nextRunStatus = computeRunStatus(graph, statusByNode);
      db.prepare(`
        UPDATE workflow_runs
        SET status = ?, completed_at = CASE WHEN ? = 'completed' THEN ? ELSE completed_at END,
            revision = revision + 1, updated_at = ?
        WHERE id = ?
      `).run(nextRunStatus, nextRunStatus, ts, ts, row.id);

      recordAudit(row.id, targetNodeKey, 'agent', 'advance_node', 'advanced', { unlocked, runStatus: nextRunStatus });
    });

    return {
      status: 'ADVANCED',
      runCode: row.run_code,
      passedNodeKey: targetNodeKey,
      unlockedNodes: unlocked,
      runStatus: nextRunStatus,
      nextActionHint: unlocked.length > 0
        ? `已自动放行！已解锁下游节点：${unlocked.join(', ')}。请调用 workflow_get_state 查看下一阶段要求。`
        : nextRunStatus === 'completed'
        ? '恭喜！该流程所有节点均已完成，可调用 workflow_get_overview 生成 1-2-3 汇报总结。'
        : '当前节点已通过，等待并行分支汇合解锁后续节点。',
    };
  }

  /**
   * UI-ONLY privileged human decision channel (approve / reject / skip / reopen).
   * NEVER registered as an LLM tool.
   */
  function decideNode({ runId, nodeKey, decision, targetNodeKey = null, comment = '', forceApprove = false }) {
    const row = resolveRunRow(runId);
    if (!row) throw new Error(`流程实例不存在：${runId}`);
    if (!['approve', 'reject', 'skip', 'reopen'].includes(decision)) {
      throw new Error(`不支持的决策类型：${decision}`);
    }
    const graph = safeJsonParse(row.graph_snapshot_json, { nodes: [], edges: [] });
    const nodeDef = (graph.nodes || []).find((n) => n.nodeKey === nodeKey);
    if (!nodeDef) throw new Error(`节点 "${nodeKey}" 不存在`);

    const statesMap = loadNodeStatesMap(row.id);
    const artifactsByNode = loadLatestArtifactsMap(row.id);
    const nodeState = statesMap.get(nodeKey);
    if (!nodeState) throw new Error(`节点状态不存在：${nodeKey}`);

    const ts = nowIso();
    const cleanComment = cleanText(comment, 1000);
    let unlocked = [];
    let loopWarning = null;

    if (decision === 'approve') {
      if (nodeState.status === 'locked') throw new Error('未解锁节点不能拍板通过');
      const gate = evaluateRunNode(graph, nodeKey, statesMap, artifactsByNode);
      if (!gate.allRulesPassed && !forceApprove) {
        throw new Error(`尚有未满足的门禁规则：${gate.nextActionHint}`);
      }
      inTransaction(() => {
        db.prepare(`
          INSERT INTO node_decisions (id, run_id, node_key, decision, target_node_key, comment, created_at)
          VALUES (?, ?, ?, 'approve', NULL, ?, ?)
        `).run(randomUUID(), row.id, nodeKey, cleanComment || '人工审阅通过并拍板放行', ts);

        db.prepare(`
          UPDATE run_node_states
          SET status = 'passed', gate_summary_json = ?, passed_at = ?, updated_at = ?
          WHERE run_id = ? AND node_key = ?
        `).run(JSON.stringify(gate), ts, ts, row.id, nodeKey);

        const statusByNode = new Map([...statesMap.entries()].map(([k, v]) => [k, v.status]));
        statusByNode.set(nodeKey, 'passed');
        unlocked = computeUnlockableNodes(graph, statusByNode);
        for (const nextKey of unlocked) {
          statusByNode.set(nextKey, 'active');
          db.prepare(`
            UPDATE run_node_states SET status = 'active', entered_at = COALESCE(entered_at, ?), updated_at = ?
            WHERE run_id = ? AND node_key = ?
          `).run(ts, ts, row.id, nextKey);
        }

        const nextRunStatus = computeRunStatus(graph, statusByNode);
        db.prepare(`
          UPDATE workflow_runs
          SET status = ?, completed_at = CASE WHEN ? = 'completed' THEN ? ELSE completed_at END,
              revision = revision + 1, updated_at = ?
          WHERE id = ?
        `).run(nextRunStatus, nextRunStatus, ts, ts, row.id);

        recordAudit(row.id, nodeKey, 'user', 'human_approve', 'passed', { comment: cleanComment, unlocked });
      });
    } else if (decision === 'reject') {
      const ancestors = getAncestors(graph, nodeKey);
      const rejectTarget = cleanText(targetNodeKey, 64)
        || (nodeDef.gate?.allowRejectTo || []).find((k) => ancestors.includes(k))
        || ancestors[0]
        || nodeKey;
      const nextRejectCount = (nodeState.rejectCount || 0) + 1;
      if (nextRejectCount >= MAX_REJECT_LOOPS) {
        loopWarning = `节点 "${nodeKey}" 已累计驳回 ${nextRejectCount} 次（达到熔断阈值 ${MAX_REJECT_LOOPS}），建议复盘需求边界。`;
      }

      inTransaction(() => {
        db.prepare(`
          INSERT INTO node_decisions (id, run_id, node_key, decision, target_node_key, comment, created_at)
          VALUES (?, ?, ?, 'reject', ?, ?, ?)
        `).run(randomUUID(), row.id, nodeKey, rejectTarget, cleanComment || '评审不通过，退回修订', ts);

        if (rejectTarget === nodeKey) {
          db.prepare(`
            UPDATE run_node_states SET status = 'rejected', reject_count = ?, updated_at = ?
            WHERE run_id = ? AND node_key = ?
          `).run(nextRejectCount, ts, row.id, nodeKey);
        } else {
          db.prepare(`
            UPDATE run_node_states SET status = 'locked', reject_count = ?, updated_at = ?
            WHERE run_id = ? AND node_key = ?
          `).run(nextRejectCount, ts, row.id, nodeKey);
          // Re-lock descendants of target so pipeline re-validates cleanly
          for (const desc of getDescendants(graph, rejectTarget)) {
            if (desc !== nodeKey) {
              db.prepare("UPDATE run_node_states SET status = 'locked', updated_at = ? WHERE run_id = ? AND node_key = ?")
                .run(ts, row.id, desc);
            }
          }
          db.prepare("UPDATE run_node_states SET status = 'rejected', updated_at = ? WHERE run_id = ? AND node_key = ?")
            .run(ts, row.id, rejectTarget);
        }

        db.prepare("UPDATE workflow_runs SET status = 'blocked', completed_at = NULL, revision = revision + 1, updated_at = ? WHERE id = ?")
          .run(ts, row.id);

        recordAudit(row.id, nodeKey, 'user', 'human_reject', 'rejected', {
          targetNodeKey: rejectTarget,
          rejectCount: nextRejectCount,
          comment: cleanComment,
        });
      });
    } else if (decision === 'skip') {
      if (!nodeDef.gate?.allowSkip) throw new Error(`节点 "${nodeDef.title}" 未开启允许跳过`);
      inTransaction(() => {
        db.prepare(`
          INSERT INTO node_decisions (id, run_id, node_key, decision, target_node_key, comment, created_at)
          VALUES (?, ?, ?, 'skip', NULL, ?, ?)
        `).run(randomUUID(), row.id, nodeKey, cleanComment || '人工确认跳过该阶段', ts);

        db.prepare("UPDATE run_node_states SET status = 'skipped', passed_at = ?, updated_at = ? WHERE run_id = ? AND node_key = ?")
          .run(ts, ts, row.id, nodeKey);

        const statusByNode = new Map([...statesMap.entries()].map(([k, v]) => [k, v.status]));
        statusByNode.set(nodeKey, 'skipped');
        unlocked = computeUnlockableNodes(graph, statusByNode);
        for (const nextKey of unlocked) {
          statusByNode.set(nextKey, 'active');
          db.prepare("UPDATE run_node_states SET status = 'active', entered_at = COALESCE(entered_at, ?), updated_at = ? WHERE run_id = ? AND node_key = ?")
            .run(ts, ts, row.id, nextKey);
        }
        const nextRunStatus = computeRunStatus(graph, statusByNode);
        db.prepare('UPDATE workflow_runs SET status = ?, revision = revision + 1, updated_at = ? WHERE id = ?')
          .run(nextRunStatus, ts, row.id);
        recordAudit(row.id, nodeKey, 'user', 'human_skip', 'skipped', { comment: cleanComment, unlocked });
      });
    } else if (decision === 'reopen') {
      inTransaction(() => {
        db.prepare(`
          INSERT INTO node_decisions (id, run_id, node_key, decision, target_node_key, comment, created_at)
          VALUES (?, ?, ?, 'reopen', NULL, ?, ?)
        `).run(randomUUID(), row.id, nodeKey, cleanComment || '重新打开节点', ts);
        db.prepare("UPDATE run_node_states SET status = 'active', passed_at = NULL, updated_at = ? WHERE run_id = ? AND node_key = ?")
          .run(ts, row.id, nodeKey);
        db.prepare("UPDATE workflow_runs SET status = 'active', completed_at = NULL, revision = revision + 1, updated_at = ? WHERE id = ?")
          .run(ts, row.id);
        recordAudit(row.id, nodeKey, 'user', 'human_reopen', 'reopened', { comment: cleanComment });
      });
    }

    return {
      run: getRunDetail(row.id),
      unlockedNodes: unlocked,
      loopWarning,
    };
  }

  function archiveRun(runRef, archived = true) {
    const row = resolveRunRow(runRef);
    if (!row) throw new Error(`流程实例不存在：${runRef}`);
    const ts = nowIso();
    inTransaction(() => {
      const nextStatus = archived ? 'archived' : 'active';
      db.prepare('UPDATE workflow_runs SET status = ?, archived_at = ?, revision = revision + 1, updated_at = ? WHERE id = ?')
        .run(nextStatus, archived ? ts : null, ts, row.id);
      if (archived) {
        db.prepare('DELETE FROM session_attachments WHERE run_id = ?').run(row.id);
      }
      recordAudit(row.id, null, 'user', archived ? 'archive_run' : 'restore_run', 'ok', {});
    });
    return getRunDetail(row.id);
  }

  function attachSession(conversationId, runRef) {
    const convKey = cleanText(conversationId, 120);
    if (!convKey) throw new Error('conversationId 不能为空');
    if (runRef === null || runRef === undefined || runRef === '') {
      inTransaction(() => {
        db.prepare('DELETE FROM session_attachments WHERE conversation_id = ?').run(convKey);
      });
      return { attached: false, conversationId: convKey, run: null };
    }
    const row = resolveRunRow(runRef);
    if (!row) throw new Error(`流程实例不存在：${runRef}`);
    const ts = nowIso();
    inTransaction(() => {
      db.prepare(`
        INSERT INTO session_attachments (conversation_id, run_id, attached_at, last_seen_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(conversation_id) DO UPDATE SET run_id = excluded.run_id, last_seen_at = excluded.last_seen_at
      `).run(convKey, row.id, ts, ts);
    });
    return { attached: true, conversationId: convKey, runId: row.id, runCode: row.run_code, title: row.title };
  }

  function getAttachedRunId(conversationId) {
    const convKey = cleanText(conversationId, 120);
    if (!convKey) return null;
    const row = db.prepare('SELECT run_id FROM session_attachments WHERE conversation_id = ?').get(convKey);
    return row?.run_id || null;
  }

  function touchSessionAttachment(conversationId) {
    const convKey = cleanText(conversationId, 120);
    if (!convKey) return;
    db.prepare('UPDATE session_attachments SET last_seen_at = ? WHERE conversation_id = ?').run(nowIso(), convKey);
  }

  function pruneStaleAttachments(maxAgeDays = STALE_ATTACHMENT_DAYS) {
    const cutoff = new Date(new Date(nowIso()).getTime() - maxAgeDays * 86_400_000).toISOString();
    const res = db.prepare('DELETE FROM session_attachments WHERE last_seen_at < ?').run(cutoff);
    return Number(res.changes || 0);
  }

  function getRunOverview(runRef, { conversationId = null, previewChars = 1200 } = {}) {
    const detail = getRunDetail(runRef, { conversationId, previewChars });
    const sections = { blueprint: [], features: [], progress: [] };
    for (const node of detail.nodes) {
      const bucket = sections[node.showcaseSection] || sections.progress;
      bucket.push({
        nodeKey: node.nodeKey,
        title: node.title,
        status: node.state.status,
        passedAt: node.state.passedAt,
        latestDecision: node.decisions[0] || null,
        outputs: node.artifacts
          .filter((a) => a.direction === 'output')
          .map((a) => ({
            slotKey: a.slotKey,
            kind: a.kind,
            version: a.version,
            fileRef: a.fileRef,
            contentPreview: a.contentPreview,
            truncated: a.truncated,
            byteSize: a.byteSize,
          })),
      });
    }
    const humanApprovalCount = detail.decisions.filter((d) => d.decision === 'approve').length;
    const artifactCount = detail.nodes.reduce((acc, n) => acc + n.artifacts.length, 0);
    return {
      runId: detail.id,
      runCode: detail.runCode,
      title: detail.title,
      summary: detail.summary,
      templateName: detail.templateName,
      templateVersion: detail.templateVersion,
      status: detail.status,
      tags: detail.tags,
      progress: detail.progress,
      activeNodes: detail.activeNodes,
      metrics: {
        completionPercent: detail.progress.percent,
        passedNodes: detail.progress.passed,
        totalNodes: detail.progress.total,
        artifactCount,
        humanApprovalCount,
      },
      showcase: sections,
    };
  }

  function getArtifactFull(runRef, nodeKey, direction, slotKey, conversationId = null) {
    const row = resolveRunRow(runRef, conversationId);
    if (!row) throw new Error(`流程实例不存在：${runRef}`);
    const art = db.prepare(`
      SELECT * FROM node_artifacts
      WHERE run_id = ? AND node_key = ? AND direction = ? AND slot_key = ? AND is_latest = 1
    `).get(row.id, nodeKey, direction, slotKey);
    if (!art) throw new Error('产物不存在');
    return {
      id: art.id,
      runId: art.run_id,
      nodeKey: art.node_key,
      direction: art.direction,
      slotKey: art.slot_key,
      kind: art.kind,
      version: art.version,
      contentText: art.content_text ?? '',
      fileRef: art.file_ref ?? '',
      blobSha256: art.blob_sha256 ?? '',
      blobBase64: art.blob_sha256 ? readBlobBase64(art.blob_sha256) : '',
      byteSize: art.byte_size,
      submittedBy: art.submitted_by,
      validation: safeJsonParse(art.validation_json, {}),
      createdAt: art.created_at,
    };
  }

  function getVersionStamp() {
    const dv = Number(db.prepare('PRAGMA data_version').get()?.data_version || 0);
    return `${mutationSeq}:${dv}`;
  }

  function hasExternalChange() {
    const current = Number(db.prepare('PRAGMA data_version').get()?.data_version || 0);
    if (current !== lastDataVersion) {
      lastDataVersion = current;
      return true;
    }
    return false;
  }

  function close() {
    try { db.close(); } catch { /* ignore */ }
  }

  // Opportunistic light GC on startup
  try { pruneStaleAttachments(); } catch { /* ignore */ }

  return {
    dbPath,
    blobsDir,
    listTemplates,
    getTemplate,
    createTemplate,
    duplicateTemplate,
    saveTemplate,
    archiveTemplate,
    validateGraph,
    startRun,
    listRuns,
    getRunDetail,
    submitArtifact,
    advanceNodeByAgent,
    decideNode,
    archiveRun,
    attachSession,
    getAttachedRunId,
    touchSessionAttachment,
    pruneStaleAttachments,
    getRunOverview,
    getArtifactFull,
    readBlobBase64,
    getVersionStamp,
    hasExternalChange,
    close,
  };
}
