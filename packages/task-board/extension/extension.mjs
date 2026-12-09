import { watch } from 'node:fs';
import {
  ARCHIVE_MODES,
  MAX_BATCH_IDS,
  TASK_DATE_FIELDS,
  TASK_PRIORITIES,
  TASK_STATUSES,
  TASK_TYPES,
  openTaskStore,
} from './store.mjs';

export const LIST_DEFAULT_LIMIT = 20;
export const LIST_MAX_LIMIT = 50;
export const LIST_MAX_LIMIT_WITH_DETAILS_AND_NOTES = 20;
export const LIST_DETAILS_MAX_CHARS = 400;
export const LIST_NOTE_MAX_CHARS = 150;
export const LIST_MAX_NOTES_PER_TASK = 3;
export const LIST_OUTPUT_BUDGET = 24_000;

export const BATCH_GET_MAX_IDS = MAX_BATCH_IDS;
export const BATCH_GET_DETAILS_MAX_CHARS = 2_000;
export const BATCH_GET_ACTIVITY_BODY_MAX_CHARS = 200;
export const BATCH_GET_DEFAULT_ACTIVITY_LIMIT = 20;
export const GET_MAX_ACTIVITY_LIMIT = 100;
export const BATCH_GET_OUTPUT_BUDGET = 40_000;

export const SUMMARY_SECTION_MAX_ITEMS = 50;
export const SUMMARY_DETAILS_MAX_CHARS = 400;
export const SUMMARY_NOTE_MAX_CHARS = 150;
export const SUMMARY_MAX_NOTES_PER_TASK = 5;
export const SUMMARY_OUTPUT_BUDGET = 32_000;

function jsonResult(value) {
  return { output: [{ type: 'text', text: JSON.stringify(value) }] };
}

function truncateText(value, maxChars) {
  if (typeof value !== 'string' || !value) return { text: '', truncated: false };
  const chars = Array.from(value);
  if (chars.length <= maxChars) return { text: value, truncated: false };
  return { text: chars.slice(0, maxChars).join(''), truncated: true };
}

function takeWithinBudget(items, budget, baseOverhead = 512) {
  const kept = [];
  let used = baseOverhead;
  for (let i = 0; i < items.length; i += 1) {
    const itemSize = JSON.stringify(items[i]).length + 1;
    if (i > 0 && used + itemSize > budget) {
      return { kept, budgetTruncated: true };
    }
    kept.push(items[i]);
    used += itemSize;
  }
  return { kept, budgetTruncated: false };
}

function validateNonNegativeInt(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${label}必须为非负整数`);
  return value;
}

function validatePositiveInt(value, label) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${label}必须为大于等于 1 的整数`);
  return value;
}

function formatSummaryItem(item, tracker) {
  const next = { ...item };
  if (typeof item.details === 'string' && item.details) {
    const detailsRes = truncateText(item.details, SUMMARY_DETAILS_MAX_CHARS);
    next.details = detailsRes.text;
    if (detailsRes.truncated) {
      next.detailsTruncated = true;
      tracker.fieldTruncated = true;
    }
  }
  if (typeof item.latestNote === 'string' && item.latestNote) {
    const latestRes = truncateText(item.latestNote, SUMMARY_NOTE_MAX_CHARS);
    next.latestNote = latestRes.text;
    if (latestRes.truncated) {
      next.latestNoteTruncated = true;
      tracker.fieldTruncated = true;
    }
  }
  if (Array.isArray(item.notes)) {
    const hasMoreNotes = item.notes.length > SUMMARY_MAX_NOTES_PER_TASK;
    const sliced = hasMoreNotes ? item.notes.slice(-SUMMARY_MAX_NOTES_PER_TASK) : item.notes;
    next.notes = sliced.map((note) => {
      const bodyRes = truncateText(note.body, SUMMARY_NOTE_MAX_CHARS);
      if (bodyRes.truncated) tracker.fieldTruncated = true;
      return bodyRes.truncated ? { ...note, body: bodyRes.text, truncated: true } : note;
    });
    if (hasMoreNotes) {
      next.hasMoreNotes = true;
      tracker.fieldTruncated = true;
    }
  }
  return next;
}

function shapeSummaryResult(raw, budget = SUMMARY_OUTPUT_BUDGET) {
  const tracker = { fieldTruncated: false };
  const sectionNames = ['completed', 'progressed', 'blocked', 'planned'];
  const rawSections = {
    completed: raw.completed.slice(0, SUMMARY_SECTION_MAX_ITEMS).map((item) => formatSummaryItem(item, tracker)),
    progressed: raw.progressed.slice(0, SUMMARY_SECTION_MAX_ITEMS).map((item) => formatSummaryItem(item, tracker)),
    blocked: raw.blocked.slice(0, SUMMARY_SECTION_MAX_ITEMS).map((item) => formatSummaryItem(item, tracker)),
    planned: raw.planned.map((item) => formatSummaryItem(item, tracker)),
  };

  const sectionTruncatedByCount = {
    completed: raw.completed.length > rawSections.completed.length,
    progressed: raw.progressed.length > rawSections.progressed.length,
    blocked: raw.blocked.length > rawSections.blocked.length,
    planned: Boolean(raw.stats.plannedTruncated),
  };

  const baseOverhead = JSON.stringify({
    period: raw.period,
    filters: raw.filters,
    stats: raw.stats,
  }).length + 512;

  const keptSections = { completed: [], progressed: [], blocked: [], planned: [] };
  const budgetTrimmedSections = { completed: false, progressed: false, blocked: false, planned: false };
  let used = baseOverhead;
  let budgetTruncated = false;

  for (const name of sectionNames) {
    const items = rawSections[name];
    for (let i = 0; i < items.length; i += 1) {
      const size = JSON.stringify(items[i]).length + 1;
      if ((i > 0 || used > baseOverhead) && used + size > budget) {
        budgetTruncated = true;
        budgetTrimmedSections[name] = true;
        break;
      }
      keptSections[name].push(items[i]);
      used += size;
    }
  }

  const stats = {
    ...raw.stats,
    completedCount: keptSections.completed.length,
    progressedCount: keptSections.progressed.length,
    blockedCount: keptSections.blocked.length,
    plannedCount: keptSections.planned.length,
    plannedTotal: raw.stats.plannedTotal,
    plannedTruncated: raw.stats.plannedTotal > keptSections.planned.length,
  };
  if (sectionTruncatedByCount.completed || budgetTrimmedSections.completed) {
    stats.completedTotal = raw.completed.length;
    stats.completedTruncated = true;
  }
  if (sectionTruncatedByCount.progressed || budgetTrimmedSections.progressed) {
    stats.progressedTotal = raw.progressed.length;
    stats.progressedTruncated = true;
  }
  if (sectionTruncatedByCount.blocked || budgetTrimmedSections.blocked) {
    stats.blockedTotal = raw.blocked.length;
    stats.blockedTruncated = true;
  }

  const anySectionTruncated = Boolean(
    stats.plannedTruncated
    || stats.completedTruncated
    || stats.progressedTruncated
    || stats.blockedTruncated,
  );
  const hasMore = Boolean(anySectionTruncated || budgetTruncated);
  const hints = [];
  if (stats.plannedTruncated) {
    hints.push(
      `Only ${keptSections.planned.length} of ${stats.plannedTotal} planned tasks are shown; call task_board_list({ status: "in_progress" }) or task_board_list({ status: "todo" }) to inspect the rest.`,
    );
  }
  if (stats.completedTruncated || stats.progressedTruncated || stats.blockedTruncated || budgetTruncated) {
    hints.push('Output limit reached; narrow the date range/project filter or use task_board_list to view remaining tasks.');
  }
  if (tracker.fieldTruncated) {
    hints.push('Some task details or notes were truncated; call task_board_get({ ids: [...] }) only for the specific task IDs you need in full.');
  }

  return {
    period: raw.period,
    filters: raw.filters,
    stats,
    completed: keptSections.completed,
    progressed: keptSections.progressed,
    blocked: keptSections.blocked,
    planned: keptSections.planned,
    hasMore,
    ...(budgetTruncated ? { budgetTruncated: true } : {}),
    ...(hints.length ? { hint: hints.join(' ') } : {}),
  };
}

function taskFieldProperties(titleRequired = false) {
  return {
    title: { type: 'string', maxLength: 160, description: titleRequired ? 'Task title (required).' : 'Updated task title.' },
    details: { type: 'string', maxLength: 4000 },
    status: { type: 'string', enum: [...TASK_STATUSES] },
    priority: { type: 'string', enum: [...TASK_PRIORITIES] },
    type: { type: 'string', enum: [...TASK_TYPES] },
    projects: {
      type: 'array',
      maxItems: 16,
      items: { type: 'string', maxLength: 80 },
      description: 'Linked project names (multi-project allowed).',
    },
    plannedStartAt: { type: ['string', 'null'], description: 'ISO-8601 date-time with timezone (or null to clear).' },
    plannedEndAt: { type: ['string', 'null'], description: 'ISO-8601 date-time with timezone (or null to clear).' },
    actualStartAt: { type: ['string', 'null'], description: 'ISO-8601 date-time with timezone (or null to clear).' },
    actualEndAt: { type: ['string', 'null'], description: 'ISO-8601 date-time with timezone (or null to clear).' },
    note: { type: 'string', maxLength: 1000, description: 'Optional progress note added atomically to the timeline.' },
  };
}

function taskTools(store, onMutated) {
  const day = { type: 'string', description: 'Local calendar date: YYYY-MM-DD or today.' };
  const singleCreateProps = taskFieldProperties(true);
  return [
    {
      name: 'task_board_list',
      description: 'Query the global Task Board by status, type (feature, bug, improvement, chore), linked project name, archive state (active, archived, all), search keyword, and inclusive local calendar dates. Set dateField to createdAt (default), updatedAt, archivedAt, plannedStartAt, plannedEndAt, actualStartAt or actualEndAt. Default returns lightweight summaries with hasDetails, activityCount, and truncated latestNote. Set includeDetails=true (capped at 400 chars/task) and/or includeNotes=true (up to 3 recent notes, 150 chars each) to inspect details in one call instead of looping task_board_get. Max limit is 50 (20 when both includeDetails and includeNotes are true). For full details/activity logs of specific tasks, call task_board_get({ ids: [...] }) in batch.',
      replay: 'safe',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: [...TASK_STATUSES] },
          priority: { type: 'string', enum: [...TASK_PRIORITIES] },
          type: { type: 'string', enum: [...TASK_TYPES] },
          project: { type: 'string', maxLength: 80, description: 'Filter tasks linked to a specific project or integration target.' },
          archived: { type: 'string', enum: [...ARCHIVE_MODES] },
          search: { type: 'string', maxLength: 120 },
          dateField: { type: 'string', enum: [...TASK_DATE_FIELDS] },
          from: day,
          to: day,
          limit: { type: 'integer', minimum: 1, maximum: LIST_MAX_LIMIT, default: LIST_DEFAULT_LIMIT },
          offset: { type: 'integer', minimum: 0 },
          includeDetails: { type: 'boolean', default: false, description: 'Include task details truncated to 400 chars per task.' },
          includeNotes: { type: 'boolean', default: false, description: 'Include up to 3 most recent progress notes (150 chars each) per task.' },
        },
      },
      async execute(args = {}) {
        const {
          includeDetails = false,
          includeNotes = false,
          limit: rawLimit,
          ...queryArgs
        } = args || {};
        const withDetails = Boolean(includeDetails);
        const withNotes = Boolean(includeNotes);
        const requestedLimit = rawLimit === undefined
          ? LIST_DEFAULT_LIMIT
          : validatePositiveInt(rawLimit, 'limit');
        const maxLimit = withDetails && withNotes
          ? LIST_MAX_LIMIT_WITH_DETAILS_AND_NOTES
          : LIST_MAX_LIMIT;
        const limitClamped = requestedLimit > maxLimit;
        const effectiveLimit = limitClamped ? maxLimit : requestedLimit;

        const page = store.query({ ...queryArgs, limit: effectiveLimit });
        const notesByTask = withNotes && page.tasks.length
          ? store.getNotesByTaskIds(page.tasks.map((task) => task.id), LIST_MAX_NOTES_PER_TASK)
          : null;

        const formattedTasks = page.tasks.map(({ details, revision, activityCount, latestNote, ...task }) => {
          const item = {
            ...task,
            hasDetails: Boolean(details),
            activityCount: Number(activityCount || 0),
          };
          if (latestNote) {
            const latestRes = truncateText(latestNote, LIST_NOTE_MAX_CHARS);
            item.latestNote = latestRes.text;
            if (latestRes.truncated) item.latestNoteTruncated = true;
          }
          if (withDetails) {
            const detailsRes = truncateText(details || '', LIST_DETAILS_MAX_CHARS);
            item.details = detailsRes.text;
            if (detailsRes.truncated) item.detailsTruncated = true;
          }
          if (withNotes) {
            const noteEntry = notesByTask?.get(task.id) || { notes: [], hasMoreNotes: false };
            item.notes = noteEntry.notes.map((note) => {
              const bodyRes = truncateText(note.body, LIST_NOTE_MAX_CHARS);
              return bodyRes.truncated ? { ...note, body: bodyRes.text, truncated: true } : note;
            });
            if (noteEntry.hasMoreNotes) item.hasMoreNotes = true;
          }
          return item;
        });

        const baseOverhead = JSON.stringify({
          total: page.total,
          allProjects: page.allProjects,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }).length + 512;
        const { kept, budgetTruncated } = takeWithinBudget(formattedTasks, LIST_OUTPUT_BUDGET, baseOverhead);

        const anyFieldTruncated = kept.some((item) => (
          item.detailsTruncated
          || item.latestNoteTruncated
          || item.hasMoreNotes
          || (Array.isArray(item.notes) && item.notes.some((note) => note.truncated))
        ));

        const offset = queryArgs.offset ?? 0;
        const end = offset + kept.length;
        const nextOffset = end < page.total ? end : null;
        const hasMore = nextOffset !== null;

        const hints = [];
        if (limitClamped) {
          hints.push(
            `limit was clamped from ${requestedLimit} to ${effectiveLimit}${withDetails && withNotes ? ' (max 20 when both includeDetails and includeNotes are true)' : ''}.`,
          );
        }
        if (anyFieldTruncated) {
          hints.push('Some details or notes were truncated. Call task_board_get({ ids: [...] }) only for the specific task IDs you need in full.');
        }
        if (budgetTruncated) {
          hints.push(`Output budget reached; pass offset=${nextOffset} to fetch remaining tasks.`);
        }

        return jsonResult({
          tasks: kept,
          total: page.total,
          nextOffset,
          hasMore,
          limitApplied: effectiveLimit,
          ...(limitClamped ? { limitClamped: true } : {}),
          ...(budgetTruncated ? { budgetTruncated: true } : {}),
          allProjects: page.allProjects,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          ...(hints.length ? { hint: hints.join(' ') } : {}),
        });
      },
    },
    {
      name: 'task_board_get',
      description: 'Read task details, linked projects, planned/actual timestamps, and progress notes/activity logs. Pass id for one full task (complete details and up to 500 activities), or pass ids (up to 25 UUIDs) to batch-fetch multiple tasks in a single call instead of looping. In batch mode, details are capped at 2000 chars and activities default to 20 per task (max 100, body capped at 200 chars; pass activityLimit=0 to skip activities).',
      replay: 'safe',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', format: 'uuid', description: 'Single task ID (mutually exclusive with ids).' },
          ids: {
            type: 'array',
            minItems: 1,
            maxItems: BATCH_GET_MAX_IDS,
            items: { type: 'string', format: 'uuid' },
            description: 'Batch-fetch up to 25 task IDs in one call (mutually exclusive with id).',
          },
          activityLimit: {
            type: 'integer',
            minimum: 0,
            maximum: GET_MAX_ACTIVITY_LIMIT,
            description: 'Max recent activities per task (batch default 20, max 100; pass 0 to omit activities).',
          },
        },
      },
      async execute(args = {}) {
        const { id, ids, activityLimit } = args || {};
        const hasId = id !== undefined;
        const hasIds = ids !== undefined;
        if (hasId && hasIds) throw new Error('不能同时传入 id 和 ids，请二选一');
        if (!hasId && !hasIds) throw new Error('请提供 id 或 ids');

        if (hasId) {
          if (activityLimit === undefined) {
            return jsonResult(store.getDetail(id));
          }
          const requestedLimit = validateNonNegativeInt(activityLimit, 'activityLimit');
          const activityLimitClamped = requestedLimit > GET_MAX_ACTIVITY_LIMIT;
          const effectiveActivityLimit = activityLimitClamped ? GET_MAX_ACTIVITY_LIMIT : requestedLimit;
          const detail = store.getDetail(id, { activityLimit: effectiveActivityLimit });
          const hints = [];
          if (activityLimitClamped) {
            hints.push(`activityLimit was clamped from ${requestedLimit} to ${effectiveActivityLimit}.`);
          }
          if (detail.hasMoreActivities) {
            hints.push('More activities exist; omit activityLimit on single-id task_board_get to fetch up to 500 activities.');
          }
          return jsonResult({
            ...detail,
            activityLimitApplied: effectiveActivityLimit,
            ...(activityLimitClamped ? { activityLimitClamped: true } : {}),
            ...(hints.length ? { hint: hints.join(' ') } : {}),
          });
        }

        const requestedLimit = activityLimit === undefined
          ? BATCH_GET_DEFAULT_ACTIVITY_LIMIT
          : validateNonNegativeInt(activityLimit, 'activityLimit');
        const activityLimitClamped = requestedLimit > GET_MAX_ACTIVITY_LIMIT;
        const effectiveActivityLimit = activityLimitClamped ? GET_MAX_ACTIVITY_LIMIT : requestedLimit;

        const { items: rawItems, missingIds } = store.getDetails(ids, { activityLimit: effectiveActivityLimit });

        const formattedItems = rawItems.map(({ task, activities, hasMoreActivities }) => {
          const detailsRes = truncateText(task.details || '', BATCH_GET_DETAILS_MAX_CHARS);
          const nextTask = detailsRes.truncated ? { ...task, details: detailsRes.text } : task;
          const nextActivities = activities.map((act) => {
            const bodyRes = truncateText(act.body || '', BATCH_GET_ACTIVITY_BODY_MAX_CHARS);
            return bodyRes.truncated ? { ...act, body: bodyRes.text, bodyTruncated: true } : act;
          });
          return {
            task: nextTask,
            activities: nextActivities,
            hasMoreActivities,
            ...(detailsRes.truncated ? { detailsTruncated: true } : {}),
          };
        });

        const baseOverhead = JSON.stringify({ missingIds }).length + 512;
        const { kept, budgetTruncated } = takeWithinBudget(formattedItems, BATCH_GET_OUTPUT_BUDGET, baseOverhead);
        const remainingIds = budgetTruncated ? formattedItems.slice(kept.length).map((item) => item.task.id) : [];
        const hasMore = budgetTruncated;
        const anyDetailsOrActivityTruncated = kept.some((item) => (
          item.detailsTruncated
          || item.hasMoreActivities
          || item.activities.some((act) => act.bodyTruncated)
        ));

        const hints = [];
        if (activityLimitClamped) {
          hints.push(`activityLimit was clamped from ${requestedLimit} to ${effectiveActivityLimit}.`);
        }
        if (budgetTruncated) {
          hints.push('Output budget reached; call task_board_get({ ids: remainingIds }) to fetch the remaining tasks.');
        }
        if (anyDetailsOrActivityTruncated) {
          hints.push('Some details or activity logs were truncated in batch mode. Call task_board_get({ id }) for a single task to read its full content.');
        }

        return jsonResult({
          items: kept,
          missingIds,
          hasMore,
          activityLimitApplied: effectiveActivityLimit,
          ...(activityLimitClamped ? { activityLimitClamped: true } : {}),
          ...(remainingIds.length ? { remainingIds } : {}),
          ...(budgetTruncated ? { budgetTruncated: true } : {}),
          ...(hints.length ? { hint: hints.join(' ') } : {}),
        });
      },
    },
    {
      name: 'task_board_summary',
      description: 'Aggregate Task Board achievements, multi-day progress notes, blockers, next plans, and project/type statistics for any inclusive local date range (YYYY-MM-DD or today). Ideal for generating daily reports, weekly reports, or cross-project status summaries. Archiving a task later never shifts its completion date. Planned list returns top 12 tasks with stats.plannedTotal and stats.plannedTruncated indicating whether more exist.',
      replay: 'safe',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          from: day,
          to: day,
          project: { type: 'string', maxLength: 80, description: 'Optional linked project name filter.' },
          type: { type: 'string', enum: [...TASK_TYPES], description: 'Optional task type filter.' },
        },
      },
      async execute(args = {}) {
        return jsonResult(shapeSummaryResult(store.summarizePeriod(args)));
      },
    },
    {
      name: 'task_board_create',
      description: 'Create one task (passing title and optional fields) or up to 25 tasks in one batch (passing tasks array) on the global Task Board. Live board views refresh automatically.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...singleCreateProps,
          tasks: {
            type: 'array',
            minItems: 1,
            maxItems: 25,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: singleCreateProps,
              required: ['title'],
            },
          },
        },
      },
      async execute(args = {}) {
        if (Array.isArray(args.tasks)) {
          const created = store.createTasks(args.tasks);
          onMutated();
          return jsonResult({ createdCount: created.length, tasks: created });
        }
        const task = store.createTask(args);
        onMutated();
        return jsonResult({ createdCount: 1, task, tasks: [task] });
      },
    },
    {
      name: 'task_board_update',
      description: 'Update task fields (title, details, status, priority, type, projects, planned/actual schedule) and/or attach a progress note. Setting status to in_progress or done fills missing actual timestamps automatically.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', format: 'uuid' },
          revision: { type: 'integer', minimum: 1 },
          ...taskFieldProperties(false),
        },
        required: ['id'],
      },
      async execute({ id, revision, ...fields }) {
        const task = store.updateTask({ id, revision, fields });
        onMutated();
        return jsonResult({ task });
      },
    },
    {
      name: 'task_board_add_note',
      description: 'Append a timestamped progress note to a task activity timeline.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          taskId: { type: 'string', format: 'uuid' },
          body: { type: 'string', minLength: 1, maxLength: 1000 },
        },
        required: ['taskId', 'body'],
      },
      async execute({ taskId, body }) {
        const result = store.addNote(taskId, body);
        onMutated();
        return jsonResult(result);
      },
    },
    {
      name: 'task_board_archive',
      description: 'Archive a done task, batch-archive all active done tasks, restore an archived task back to done, or reopen an archived task.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['archive', 'archive_done', 'restore', 'reopen'], default: 'archive' },
          id: { type: 'string', format: 'uuid' },
          revision: { type: 'integer', minimum: 1 },
          status: { type: 'string', enum: ['todo', 'in_progress'], description: 'Target status when action is reopen.' },
        },
      },
      async execute({ action = 'archive', id, revision, status } = {}) {
        let result;
        if (action === 'archive_done') {
          result = store.archiveDone();
        } else {
          if (!id) throw new Error('请提供任务 ID');
          const rev = revision ?? store.get(id)?.revision;
          if (!rev) throw new Error('任务不存在');
          if (action === 'archive') result = store.archiveTask(id, rev);
          else if (action === 'restore') result = store.restoreTask(id, rev);
          else if (action === 'reopen') result = store.reopenTask(id, rev, status);
          else throw new Error('不支持的归档操作');
        }
        onMutated();
        return jsonResult(result);
      },
    },
  ];
}

export function activate({ dataDirectory, now }) {
  const store = openTaskStore(dataDirectory, now);
  const subscribers = new Set();
  let watcher = null;
  let watchTimer = null;

  const notifySubscribers = () => {
    for (const refresh of subscribers) {
      try { refresh(); }
      catch { /* A failed refresh does not undo a committed task. */ }
    }
  };

  const stopWatcher = () => {
    if (watchTimer) {
      clearTimeout(watchTimer);
      watchTimer = null;
    }
    if (watcher) {
      try { watcher.close(); } catch { /* ignore */ }
      watcher = null;
    }
  };

  const ensureWatcher = () => {
    if (watcher || subscribers.size === 0) return;
    try {
      watcher = watch(dataDirectory, (_eventType, filename) => {
        if (filename && !String(filename).startsWith('tasks.sqlite')) return;
        if (watchTimer) clearTimeout(watchTimer);
        watchTimer = setTimeout(() => {
          watchTimer = null;
          try {
            if (store.hasExternalChange()) notifySubscribers();
          } catch { /* ignore transient file lock */ }
        }, 180);
      });
      watcher.on('error', () => stopWatcher());
    } catch {
      stopWatcher();
    }
  };

  const snapshot = ({ viewParams }) => ({ viewData: store.query(viewParams || {}) });

  return {
    durableExtension: { name: 'studio.task-board', tools: taskTools(store, notifySubscribers) },
    dataSources: {
      'board-data': {
        read: snapshot,
        subscribe(context, publish) {
          const refresh = () => { if (!context.signal?.aborted) publish(snapshot(context)); };
          refresh();
          subscribers.add(refresh);
          ensureWatcher();
          return () => {
            subscribers.delete(refresh);
            if (subscribers.size === 0) stopWatcher();
          };
        },
        invoke(context, method, params = {}) {
          context.signal?.throwIfAborted();
          let result;
          let shouldNotify = true;
          switch (method) {
            case 'createTask':
              result = store.createTask(params);
              break;
            case 'updateTask':
              result = store.updateTask(params);
              break;
            case 'deleteTask':
              result = store.deleteTask(params?.id, params?.revision);
              break;
            case 'getTaskDetail':
              shouldNotify = false;
              result = store.getDetail(params?.id);
              break;
            case 'addNote':
              result = store.addNote(params?.taskId, params?.body);
              break;
            case 'deleteNote':
              result = store.deleteNote(params?.taskId, params?.activityId);
              break;
            case 'archiveTask':
              result = store.archiveTask(params?.id, params?.revision);
              break;
            case 'archiveDone':
              result = store.archiveDone();
              break;
            case 'restoreTask':
              result = store.restoreTask(params?.id, params?.revision);
              break;
            case 'reopenTask':
              result = store.reopenTask(params?.id, params?.revision, params?.status);
              break;
            case 'summarizePeriod':
              shouldNotify = false;
              result = store.summarizePeriod(params);
              break;
            default:
              throw new Error(`未知任务看板方法：${method}`);
          }
          if (shouldNotify) notifySubscribers();
          return result;
        },
      },
    },
    cleanup() {
      subscribers.clear();
      stopWatcher();
      store.close();
    },
  };
}
