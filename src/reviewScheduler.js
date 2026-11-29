const DAY_MS = 24 * 60 * 60 * 1000;

const REVIEW_INTERVALS = {
  question: {
    correct: [1, 7],
    wrong: [0, 1, 3, 7]
  }
};

function normalizeDate(value) {
  const date = value ? new Date(value) : new Date();
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function startOfDayIso(value = new Date()) {
  const date = normalizeDate(value);
  date.setHours(0, 0, 0, 0);
  return date.toISOString();
}

function addDays(baseDate, days) {
  return new Date(normalizeDate(baseDate).getTime() + days * DAY_MS).toISOString();
}

function buildReviewKey({ itemType, itemId, sourceType = "general", sourceId = "general" }) {
  return `${itemType}:${itemId}:${sourceType}:${sourceId}`;
}

function parseReviewKey(queueId) {
  if (typeof queueId !== "string") {
    return null;
  }
  const parts = queueId.split(":");
  if (parts.length !== 4 || parts.some((part) => !part)) {
    return null;
  }
  return {
    itemType: parts[0],
    itemId: parts[1],
    sourceType: parts[2],
    sourceId: parts[3]
  };
}

function canDeriveFieldsFromQueueId(queueId, { itemType, itemId, sourceType, sourceId }) {
  if (typeof queueId !== "string") {
    return false;
  }
  if ([itemType, itemId, sourceType, sourceId].some((part) => !part || String(part).includes(":"))) {
    return false;
  }
  return queueId === buildReviewKey({ itemType, itemId, sourceType, sourceId });
}

function getIntervals(itemType, isCorrect) {
  const config = REVIEW_INTERVALS.question;
  return isCorrect ? config.correct : config.wrong;
}

function buildPriority(isCorrect, dueInDays) {
  if (!isCorrect) {
    return dueInDays === 0 ? 100 : 90;
  }
  return dueInDays <= 1 ? 50 : 30;
}

function upsertQueueItem(progress, entry) {
  const index = progress.reviewQueue.findIndex((item) => item.queueId === entry.queueId);
  if (index >= 0) {
    progress.reviewQueue[index] = {
      ...progress.reviewQueue[index],
      ...entry
    };
    return progress.reviewQueue[index];
  }

  progress.reviewQueue.push(entry);
  return entry;
}

export function ensureReviewShape(progress) {
  progress.reviewQueue ||= [];
  progress.itemReviewState ||= {};

  progress.reviewQueue = progress.reviewQueue
    .map((item) => {
      const parsed = parseReviewKey(item.queueId);
      const itemType = item.itemType || parsed?.itemType || "question";
      const itemId = item.itemId || item.questionId || parsed?.itemId;
      const sourceType = item.sourceType || parsed?.sourceType || "general";
      const sourceId = item.sourceId || parsed?.sourceId || item.subjectId || "general";
      const subjectId = item.subjectId || (parsed ? sourceId : "unknown-subject");
      const solved = itemId ? (progress.solvedQuestions?.[itemId] || null) : null;
      const solvedDefaultResult = solved ? (solved.isCorrect ? "correct" : "wrong") : null;
      const solvedDefaultAt = solved?.lastSolvedAt ?? null;

      return {
        queueId: item.queueId || buildReviewKey({ itemType, itemId, sourceType, sourceId }),
        itemType,
        itemId,
        subjectId,
        lessonId: item.lessonId !== undefined ? item.lessonId : (solved?.lessonId ?? null),
        sourceType,
        sourceId,
        reason: item.reason || "spaced",
        dueAt: item.dueAt !== undefined ? item.dueAt : (item.nextDueAt ?? null),
        priority: typeof item.priority === "number" ? item.priority : 30,
        status: item.status || "pending",
        lastResult: item.lastResult !== undefined ? item.lastResult : solvedDefaultResult,
        scheduledAt: item.scheduledAt !== undefined ? item.scheduledAt : (item.updatedAt ?? solvedDefaultAt)
      };
    })
    .filter((item) => item.itemType === "question");

  const queueById = new Map(progress.reviewQueue.map((entry) => [entry.queueId, entry]));
  for (const [queueId, rawState] of Object.entries(progress.itemReviewState)) {
    if (!rawState || typeof rawState !== "object") {
      continue;
    }
    const parsed = parseReviewKey(queueId);
    const qItem = queueById.get(queueId) || null;
    const itemType = rawState.itemType || parsed?.itemType || qItem?.itemType || "question";
    const itemId = rawState.itemId || parsed?.itemId || qItem?.itemId || null;
    const sourceType = rawState.sourceType || parsed?.sourceType || qItem?.sourceType || "general";
    const sourceId = rawState.sourceId || parsed?.sourceId || qItem?.sourceId || "general";
    const subjectId = rawState.subjectId || qItem?.subjectId || (parsed ? sourceId : "unknown-subject");
    const solved = itemId ? (progress.solvedQuestions?.[itemId] || null) : null;
    const solvedDefaultResult = solved ? (solved.isCorrect ? "correct" : "wrong") : null;
    const solvedDefaultAt = solved?.lastSolvedAt ?? null;

    progress.itemReviewState[queueId] = {
      itemType,
      itemId,
      subjectId,
      lessonId: rawState.lessonId !== undefined ? rawState.lessonId : (qItem?.lessonId ?? solved?.lessonId ?? null),
      sourceType,
      sourceId,
      streak: typeof rawState.streak === "number" ? rawState.streak : 0,
      lapseCount: typeof rawState.lapseCount === "number" ? rawState.lapseCount : 0,
      reviewStep: typeof rawState.reviewStep === "number" ? rawState.reviewStep : 0,
      lastResult: rawState.lastResult !== undefined ? rawState.lastResult : (qItem?.lastResult ?? solvedDefaultResult),
      lastReviewedAt: rawState.lastReviewedAt !== undefined ? rawState.lastReviewedAt : (qItem?.scheduledAt ?? solvedDefaultAt),
      lastReviewMode: rawState.lastReviewMode ?? null,
      nextDueAt: rawState.nextDueAt !== undefined ? rawState.nextDueAt : (qItem?.dueAt ?? null),
      completedAt: rawState.completedAt ?? null
    };
  }

  return progress;
}

/**
 * Strip reconstructible defaults/duplicates from reviewQueue and itemReviewState for compact storage.
 */
export function compactReviewStateForStorage(progress) {
  const reviewQueue = (progress.reviewQueue || []).map((item) => {
    const compact = { queueId: item.queueId, itemId: item.itemId };
    const canParse = canDeriveFieldsFromQueueId(item.queueId, item);
    if (!canParse) {
      compact.itemType = item.itemType;
      compact.sourceType = item.sourceType;
      compact.sourceId = item.sourceId;
    }
    if (!canParse || item.subjectId !== item.sourceId) {
      compact.subjectId = item.subjectId;
    }
    const solved = item.itemId ? (progress.solvedQuestions?.[item.itemId] || null) : null;
    const solvedDefaultResult = solved ? (solved.isCorrect ? "correct" : "wrong") : null;
    const solvedDefaultAt = solved?.lastSolvedAt ?? null;
    const defaultLessonId = solved?.lessonId ?? null;

    if (item.lessonId !== defaultLessonId) compact.lessonId = item.lessonId;
    if (item.reason !== "spaced") compact.reason = item.reason;
    if (item.dueAt !== null) compact.dueAt = item.dueAt;
    if (item.priority !== 30) compact.priority = item.priority;
    if (item.status !== "pending") compact.status = item.status;
    if (item.lastResult !== solvedDefaultResult) compact.lastResult = item.lastResult;
    if (item.scheduledAt !== solvedDefaultAt) compact.scheduledAt = item.scheduledAt;

    return compact;
  });

  const queueById = new Map((progress.reviewQueue || []).map((entry) => [entry.queueId, entry]));
  const itemReviewState = {};
  for (const [queueId, state] of Object.entries(progress.itemReviewState || {})) {
    if (!state || typeof state !== "object") {
      continue;
    }
    const compact = {};
    const qItem = queueById.get(queueId) || null;
    const canParse = canDeriveFieldsFromQueueId(queueId, state);
    if (!canParse) {
      compact.itemType = state.itemType;
      compact.itemId = state.itemId;
      compact.sourceType = state.sourceType;
      compact.sourceId = state.sourceId;
    }
    const defaultSubjectId = qItem?.subjectId || (canParse ? state.sourceId : "unknown-subject");
    if (state.subjectId !== defaultSubjectId) {
      compact.subjectId = state.subjectId;
    }
    const solved = state.itemId ? (progress.solvedQuestions?.[state.itemId] || null) : null;
    const solvedDefaultResult = solved ? (solved.isCorrect ? "correct" : "wrong") : null;
    const solvedDefaultAt = solved?.lastSolvedAt ?? null;
    const defaultLessonId = qItem?.lessonId ?? solved?.lessonId ?? null;

    if (state.lessonId !== defaultLessonId) compact.lessonId = state.lessonId;
    if (state.streak !== 0) compact.streak = state.streak;
    if (state.lapseCount !== 0) compact.lapseCount = state.lapseCount;
    if (state.reviewStep !== 0) compact.reviewStep = state.reviewStep;
    if (state.lastResult !== (qItem?.lastResult ?? solvedDefaultResult)) compact.lastResult = state.lastResult;
    if (state.lastReviewedAt !== (qItem?.scheduledAt ?? solvedDefaultAt)) compact.lastReviewedAt = state.lastReviewedAt;
    if (state.lastReviewMode !== null) compact.lastReviewMode = state.lastReviewMode;
    if (state.nextDueAt !== (qItem?.dueAt ?? null)) compact.nextDueAt = state.nextDueAt;
    if (state.completedAt !== null) compact.completedAt = state.completedAt;

    itemReviewState[queueId] = compact;
  }

  return { reviewQueue, itemReviewState };
}

export function scheduleReview(progress, metadata) {
  ensureReviewShape(progress);
  const {
    itemType,
    itemId,
    subjectId,
    lessonId = null,
    sourceType = "general",
    sourceId = "general",
    isCorrect,
    reviewedAt = new Date().toISOString(),
    reviewMode = null
  } = metadata;

  const queueId = buildReviewKey({ itemType, itemId, sourceType, sourceId });
  const state = progress.itemReviewState[queueId] || {
    itemType,
    itemId,
    subjectId,
    lessonId,
    sourceType,
    sourceId,
    streak: 0,
    lapseCount: 0,
    reviewStep: -1,
    lastResult: null,
    lastReviewedAt: null,
    lastReviewMode: null,
    nextDueAt: null,
    completedAt: null
  };

  const intervals = getIntervals(itemType, isCorrect);
  const previousStep = typeof state.reviewStep === "number" ? state.reviewStep : -1;

  if (isCorrect) {
    state.streak += 1;
    state.reviewStep = Math.min(previousStep + 1, intervals.length - 1);
  } else {
    state.streak = 0;
    state.lapseCount += 1;
    state.reviewStep = 0;
    state.completedAt = null;
  }

  state.itemType = itemType;
  state.itemId = itemId;
  state.subjectId = subjectId;
  state.lessonId = lessonId;
  state.sourceType = sourceType;
  state.sourceId = sourceId;
  state.lastResult = isCorrect ? "correct" : "wrong";
  state.lastReviewedAt = reviewedAt;
  state.lastReviewMode = reviewMode;

  const dueInDays = intervals[state.reviewStep] ?? null;

  if (isCorrect && previousStep >= intervals.length - 1) {
    state.nextDueAt = null;
    state.completedAt = reviewedAt;
    upsertQueueItem(progress, {
      queueId,
      itemType,
      itemId,
      subjectId,
      lessonId,
      sourceType,
      sourceId,
      reason: "completed",
      dueAt: null,
      priority: 0,
      status: "completed",
      lastResult: state.lastResult,
      scheduledAt: reviewedAt
    });
  } else {
    const dueAt = startOfDayIso(dueInDays === 0 ? reviewedAt : addDays(reviewedAt, dueInDays));
    state.nextDueAt = dueAt;
    upsertQueueItem(progress, {
      queueId,
      itemType,
      itemId,
      subjectId,
      lessonId,
      sourceType,
      sourceId,
      reason: isCorrect ? "spaced" : "wrong",
      dueAt,
      priority: buildPriority(isCorrect, dueInDays),
      status: "pending",
      lastResult: state.lastResult,
      scheduledAt: reviewedAt
    });
  }

  progress.itemReviewState[queueId] = state;
  return state;
}

export function getReviewQueueItems(progress, filters = {}) {
  ensureReviewShape(progress);
  const {
    dueOnly = false,
    itemType = null,
    subjectId = null,
    sourceType = null
  } = filters;
  const today = startOfDayIso();

  return progress.reviewQueue
    .filter((item) => {
      if (item.status !== "pending") {
        return false;
      }
      if (itemType && item.itemType !== itemType) {
        return false;
      }
      if (subjectId && item.subjectId !== subjectId) {
        return false;
      }
      if (sourceType && item.sourceType !== sourceType) {
        return false;
      }
      if (dueOnly && (!item.dueAt || item.dueAt > today)) {
        return false;
      }
      return true;
    })
    .sort((a, b) => {
      const dueCompare = String(a.dueAt || "").localeCompare(String(b.dueAt || ""));
      if (dueCompare !== 0) {
        return dueCompare;
      }
      return (b.priority || 0) - (a.priority || 0);
    });
}

export function getTodayDueReviewCount(progress, filters = {}) {
  return getReviewQueueItems(progress, { ...filters, dueOnly: true }).length;
}

export function getOverdueReviewCount(progress, filters = {}) {
  ensureReviewShape(progress);
  const today = startOfDayIso();
  return getReviewQueueItems(progress, filters).filter((item) => item.dueAt && item.dueAt < today).length;
}

export function getNextDueReviewItem(progress, filters = {}) {
  return getReviewQueueItems(progress, { ...filters, dueOnly: true })[0] || null;
}

export function getReviewSummary(progress) {
  const dueItems = getReviewQueueItems(progress, { dueOnly: true, itemType: "question" });
  return {
    totalDueCount: dueItems.length,
    dueQuestionCount: dueItems.filter((item) => item.itemType === "question").length,
    overdueCount: getOverdueReviewCount(progress)
  };
}
