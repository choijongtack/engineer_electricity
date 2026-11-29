import { getFirebaseServices, isFirebaseConfigured } from "./firebaseClient.js";

const PROGRESS_DOCUMENT = "users/{uid}/progress/app";
const PROGRESS_CHUNK_DOCUMENT = "users/{uid}/progress/chunk_{index}";
const CHUNKED_FORMAT = "chunked-json-v1";
const MAX_CHUNK_UTF8_BYTES = 450000;
const lastKnownChunkCountByUid = new Map();
const utf8Encoder = new TextEncoder();

let currentUser = null;
let authSubscription = null;
let syncTimer = null;
let lastQueuedProgress = null;
let inFlightSync = null;
let flushListenersAttached = false;

/**
 * Flush queued progress writes sequentially so rapid clicks and sign-out never race or lose updates.
 */
async function flushPendingSyncAsync() {
  window.clearTimeout(syncTimer);
  syncTimer = null;

  while (inFlightSync || (lastQueuedProgress && currentUser && isFirebaseConfigured())) {
    if (inFlightSync) {
      try {
        await inFlightSync;
      } catch (error) {
        console.warn("이전 Firebase 동기화 완료 대기 중 오류가 발생했습니다.", error);
      }
    }

    if (!lastQueuedProgress || !currentUser || !isFirebaseConfigured()) {
      break;
    }

    const pending = lastQueuedProgress;
    lastQueuedProgress = null;
    inFlightSync = syncProgress(pending).finally(() => {
      inFlightSync = null;
    });
    await inFlightSync;
  }
}

function flushPendingSync() {
  if (!lastQueuedProgress || !currentUser || !isFirebaseConfigured()) return;
  flushPendingSyncAsync().catch((error) => {
    console.warn("학습 기록을 Firebase에 즉시 저장하지 못했습니다.", error);
  });
}

function ensureFlushListeners() {
  if (flushListenersAttached || typeof window === "undefined") return;
  flushListenersAttached = true;
  window.addEventListener("pagehide", flushPendingSync);
  window.addEventListener("beforeunload", flushPendingSync);
}

function progressDocumentPath(userId) {
  return PROGRESS_DOCUMENT.replace("{uid}", userId);
}

function progressChunkPath(userId, index) {
  return PROGRESS_CHUNK_DOCUMENT.replace("{uid}", userId).replace("{index}", String(index));
}

/**
 * Split serialized JSON into chunks whose UTF-8 byte length stays within maxBytes without breaking surrogate pairs.
 */
function splitStringByUtf8Bytes(text, maxBytes = MAX_CHUNK_UTF8_BYTES) {
  if (!text) return [""];

  const chunks = [];
  let start = 0;

  while (start < text.length) {
    let low = start + 1;
    let high = Math.min(text.length, start + maxBytes);
    let bestEnd = start + 1;

    while (low <= high) {
      let mid = (low + high) >> 1;
      if (mid < text.length && text.charCodeAt(mid - 1) >= 0xd800 && text.charCodeAt(mid - 1) <= 0xdbff) {
        mid = mid > start + 1 ? mid - 1 : Math.min(text.length, mid + 1);
      }
      const byteLength = utf8Encoder.encode(text.slice(start, mid)).length;
      if (byteLength <= maxBytes) {
        bestEnd = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    if (
      bestEnd < text.length &&
      text.charCodeAt(bestEnd - 1) >= 0xd800 &&
      text.charCodeAt(bestEnd - 1) <= 0xdbff &&
      bestEnd > start + 1
    ) {
      bestEnd -= 1;
    }

    chunks.push(text.slice(start, bestEnd));
    start = bestEnd;
  }

  return chunks;
}

export function getCloudAuthState() {
  return {
    configured: isFirebaseConfigured(),
    user: currentUser
  };
}

export async function initializeCloudSync() {
  const services = await getFirebaseServices();
  if (!services) return null;

  if (authSubscription) return currentUser;

  return new Promise((resolve) => {
    let settled = false;
    authSubscription = services.authModule.onAuthStateChanged(services.auth, (user) => {
      currentUser = user || null;
      if (!settled) {
        settled = true;
        resolve(currentUser);
      }
    });
  });
}

export async function signInWithPassword(email, password) {
  const services = await getFirebaseServices();
  if (!services) throw new Error("Firebase 설정이 없습니다. index.html을 먼저 설정하세요.");

  const credential = await services.authModule.signInWithEmailAndPassword(
    services.auth,
    email,
    password
  );
  currentUser = credential.user;
  return currentUser;
}

export async function signUpWithPassword(email, password) {
  const services = await getFirebaseServices();
  if (!services) throw new Error("Firebase 설정이 없습니다. index.html을 먼저 설정하세요.");

  const credential = await services.authModule.createUserWithEmailAndPassword(
    services.auth,
    email,
    password
  );
  currentUser = credential.user;
  return currentUser;
}

export async function signOutFromCloud() {
  const services = await getFirebaseServices();
  if (!services) return;
  try {
    await flushPendingSyncAsync();
  } catch (error) {
    console.warn("로그아웃 전 학습 기록 저장에 실패했습니다.", error);
  }
  window.clearTimeout(syncTimer);
  syncTimer = null;
  lastQueuedProgress = null;
  await services.authModule.signOut(services.auth);
  currentUser = null;
}

export function queueProgressSync(progress) {
  if (!currentUser || !isFirebaseConfigured()) return;

  ensureFlushListeners();
  lastQueuedProgress = structuredClone(progress);
  window.clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => {
    flushPendingSyncAsync().catch((error) => {
      console.warn("학습 기록을 Firebase에 저장하지 못했습니다.", error);
    });
  }, 500);
}

/**
 * Persist progress across UTF-8-bounded chunk docs so large multi-week history never exceeds Firestore 1 MiB / rules limits.
 */
export async function syncProgress(progress) {
  const services = await getFirebaseServices();
  if (!services || !currentUser) return null;

  const uid = currentUser.uid;
  const serialized = JSON.stringify(progress);
  const chunks = splitStringByUtf8Bytes(serialized);
  const revision = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const serverTimestamp = services.firestoreModule.serverTimestamp();
  const batch = services.firestoreModule.writeBatch(services.db);

  chunks.forEach((chunkData, index) => {
    const chunkRef = services.firestoreModule.doc(
      services.db,
      progressChunkPath(uid, index)
    );
    batch.set(chunkRef, {
      index,
      revision,
      data: chunkData,
      updatedAt: serverTimestamp
    });
  });

  const previousChunkCount = lastKnownChunkCountByUid.get(uid) || 0;
  for (let index = chunks.length; index < previousChunkCount; index += 1) {
    const staleRef = services.firestoreModule.doc(
      services.db,
      progressChunkPath(uid, index)
    );
    batch.delete(staleRef);
  }

  const documentRef = services.firestoreModule.doc(
    services.db,
    progressDocumentPath(uid)
  );
  batch.set(documentRef, {
    format: CHUNKED_FORMAT,
    chunkCount: chunks.length,
    revision,
    lastAccessAt: progress?.lastAccessAt || null,
    updatedAt: serverTimestamp
  });

  await batch.commit();
  lastKnownChunkCountByUid.set(uid, chunks.length);
  return progress;
}

/**
 * Load cloud progress from chunked docs, keeping legacy single-document snapshots readable.
 */
export async function loadCloudProgress() {
  const services = await getFirebaseServices();
  if (!services || !currentUser) return null;

  const uid = currentUser.uid;
  const documentRef = services.firestoreModule.doc(
    services.db,
    progressDocumentPath(uid)
  );
  const snapshot = await services.firestoreModule.getDoc(documentRef);
  if (!snapshot.exists()) return null;

  const data = snapshot.data();
  if (data?.format === CHUNKED_FORMAT && Number.isInteger(data.chunkCount) && data.chunkCount > 0) {
    const chunkSnaps = await Promise.all(
      Array.from({ length: data.chunkCount }, (_, index) =>
        services.firestoreModule.getDoc(
          services.firestoreModule.doc(services.db, progressChunkPath(uid, index))
        )
      )
    );

    const hasInvalidChunk = chunkSnaps.some(
      (chunkSnap) => !chunkSnap.exists() || typeof chunkSnap.data()?.data !== "string"
    );
    if (hasInvalidChunk) {
      console.warn("클라우드 분할 학습 기록 일부를 찾을 수 없습니다.");
      return null;
    }

    try {
      const rawJson = chunkSnaps.map((chunkSnap) => chunkSnap.data().data).join("");
      const parsed = JSON.parse(rawJson);
      lastKnownChunkCountByUid.set(uid, data.chunkCount);
      return {
        ...data,
        progress: parsed
      };
    } catch (error) {
      console.warn("클라우드 분할 학습 기록을 복원하지 못했습니다.", error);
      return null;
    }
  }

  return data;
}

function hasLocalStudyData(progress) {
  if (!progress) return false;
  return (
    (progress.completedLessons?.length || 0) > 0 ||
    Object.keys(progress.solvedQuestions || {}).length > 0 ||
    (progress.mockExamHistory?.length || 0) > 0
  );
}

export async function syncProgressAfterLogin(initialProgress) {
  const remote = await loadCloudProgress();
  if (!remote?.progress) {
    await syncProgress(initialProgress);
    return initialProgress;
  }

  const localTime = Date.parse(initialProgress?.lastAccessAt || "");
  const remoteTime = Date.parse(remote.progress?.lastAccessAt || "");
  if (
    hasLocalStudyData(initialProgress) &&
    Number.isFinite(localTime) &&
    (!Number.isFinite(remoteTime) || localTime > remoteTime)
  ) {
    await syncProgress(initialProgress);
    return initialProgress;
  }

  return remote.progress;
}
