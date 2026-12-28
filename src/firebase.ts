import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import {
  DetectedViolation,
  ReviewStatus,
  TrafficFlowLog,
} from './domain/taiwanTrafficLaws';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function signInWithGoogle(): Promise<User | null> {
  try {
    const result = await signInWithPopup(auth, googleProvider);
    return result.user;
  } catch (error) {
    const code = (error as { code?: string } | null)?.code ?? '';
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      return null;
    }
    if (code === 'auth/popup-blocked') {
      throw new Error('瀏覽器封鎖了 Google 登入視窗，請允許彈出視窗後再試一次。');
    }
    if (code === 'auth/unauthorized-domain') {
      throw new Error('目前網域尚未加入 Firebase 授權網域，本機存證與即時辨識仍可正常使用。');
    }
    throw new Error('Google 登入暫時無法完成，請稍後再試。');
  }
}

export async function signOutOperator(): Promise<void> {
  await signOut(auth);
}

const SAFE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
const SAFE_LAW_CODE_PATTERN = /^TW-[0-9-]+$/;

function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120);
  return SAFE_ID_PATTERN.test(cleaned) ? cleaned : `rec-${Date.now()}`;
}

function nonEmpty(value: string | undefined, fallback: string, maxLen: number): string {
  const trimmed = (value ?? '').trim();
  return (trimmed.length > 0 ? trimmed : fallback).slice(0, maxLen);
}

function clampInt(value: number | undefined, min: number, max: number): number {
  const n = Math.round(Number(value) || 0);
  return Math.min(max, Math.max(min, n));
}

export async function saveViolationToCloud(
  user: User,
  violation: DetectedViolation
): Promise<void> {
  const docId = sanitizeId(violation.id);
  const path = `violations/${docId}`;
  const validLawCode = SAFE_LAW_CODE_PATTERN.test(violation.lawCode)
    ? violation.lawCode.slice(0, 24)
    : 'TW-53-1';
  try {
    const payload: Record<string, unknown> = {
      ownerId: user.uid.slice(0, 128),
      cameraId: nonEmpty(violation.cameraId, 'NWT0582', 32),
      cameraName: nonEmpty(violation.cameraName, '中山路1段、新站路', 120),
      capturedAtText: nonEmpty(violation.timestamp, new Date().toISOString(), 40),
      lawCode: validLawCode,
      article: nonEmpty(violation.article, '道路交通管理處罰條例', 120),
      violationTitle: nonEmpty(violation.violationTitle, '交通違規紀錄', 160),
      reason: nonEmpty(violation.reason, '即時偵測違規行為', 600),
      targetType: violation.targetType,
      severity: violation.severity,
      fineRange: nonEmpty(violation.fineRange, 'NT$600 – NT$1,800', 64),
      penaltyPoints: clampInt(violation.penaltyPoints, 0, 12),
      confidence: Math.min(1, Math.max(0, Number(violation.confidence) || 0.85)),
      status: 'pending',
      screenshotUrl: nonEmpty(violation.screenshotUrl, '/api/cam/snapshot', 300),
      sourceMode: violation.sourceMode,
      acknowledged: Boolean(violation.acknowledged),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (violation.notes && violation.notes.trim().length > 0) {
      payload.notes = violation.notes.trim().slice(0, 500);
    }
    await setDoc(doc(db, 'violations', docId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateViolationInCloud(
  violationId: string,
  updates: { status?: ReviewStatus; acknowledged?: boolean; notes?: string }
): Promise<void> {
  const docId = sanitizeId(violationId);
  const path = `violations/${docId}`;
  try {
    const ref = doc(db, 'violations', docId);
    const existing = await getDoc(ref);
    // Baseline local-only records do not exist in Firestore; skip cloud update cleanly
    if (!existing.exists()) return;

    const payload: Record<string, unknown> = {
      updatedAt: serverTimestamp(),
    };
    if (updates.status) payload.status = updates.status;
    if (typeof updates.acknowledged === 'boolean') {
      payload.acknowledged = updates.acknowledged;
    }
    if (typeof updates.notes === 'string') {
      payload.notes = updates.notes.slice(0, 500);
    }
    await updateDoc(ref, payload);
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === 'not-found' || code === 'permission-denied') return;
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteViolationFromCloud(violationId: string): Promise<void> {
  const docId = sanitizeId(violationId);
  const path = `violations/${docId}`;
  try {
    const ref = doc(db, 'violations', docId);
    const existing = await getDoc(ref);
    if (!existing.exists()) return;
    await deleteDoc(ref);
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === 'not-found' || code === 'permission-denied') return;
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function loadViolationsFromCloud(user: User): Promise<DetectedViolation[]> {
  const path = 'violations';
  try {
    // Query using single-field ownerId index and sort descending client-side so no manual composite index is required
    const q = query(
      collection(db, path),
      where('ownerId', '==', user.uid),
      limit(100)
    );
    const snap = await getDocs(q);
    const docsWithOrder = snap.docs.map((d) => {
      const data = d.data();
      const createdAtMs =
        typeof data.createdAt?.toMillis === 'function' ? data.createdAt.toMillis() : 0;
      return {
        createdAtMs,
        record: {
          id: d.id,
          cameraId: String(data.cameraId || 'NWT0582'),
          cameraName: String(data.cameraName || '中山路1段、新站路'),
          timestamp: String(data.capturedAtText || ''),
          lawCode: String(data.lawCode || 'TW-53-1'),
          article: String(data.article || ''),
          violationTitle: String(data.violationTitle || ''),
          reason: String(data.reason || ''),
          targetType: (data.targetType as DetectedViolation['targetType']) || 'vehicle',
          severity: (data.severity as DetectedViolation['severity']) || 'high',
          fineRange: String(data.fineRange || ''),
          penaltyPoints: Number(data.penaltyPoints || 0),
          confidence: Number(data.confidence || 0.85),
          status: (data.status as ReviewStatus) || 'pending',
          screenshotUrl: String(data.screenshotUrl || '/api/cam/snapshot'),
          boxes: [],
          countsAtCapture: { cars: 0, motorcycles: 0, heavyVehicles: 0, pedestrians: 0 },
          sourceMode: (data.sourceMode as DetectedViolation['sourceMode']) || 'live-nwt0582',
          acknowledged: Boolean(data.acknowledged),
          notes: typeof data.notes === 'string' ? data.notes : undefined,
        } satisfies DetectedViolation,
      };
    });
    docsWithOrder.sort((a, b) => b.createdAtMs - a.createdAtMs);
    return docsWithOrder.slice(0, 60).map((entry) => entry.record);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveFlowLogToCloud(user: User, log: TrafficFlowLog): Promise<void> {
  // trafficFlowLogs are append-only in firestore.rules (allow update: if false),
  // so every telemetry snapshot writes a unique document ID with schema-safe bounds.
  const hourSlug = log.hourLabel.replace(/[^0-9]/g, '').slice(0, 6) || '0000';
  const uniqueSuffix = Math.random().toString(36).slice(2, 6);
  const docId = sanitizeId(`flow-${hourSlug}-${Date.now()}-${uniqueSuffix}`);
  const path = `trafficFlowLogs/${docId}`;
  const cars = clampInt(log.cars, 0, 10000);
  const motorcycles = clampInt(log.motorcycles, 0, 10000);
  const heavyVehicles = clampInt(log.heavyVehicles, 0, 10000);
  const pedestrians = clampInt(log.pedestrians, 0, 10000);
  const totalVolume = clampInt(cars + motorcycles + heavyVehicles + pedestrians, 0, 40000);
  const congestionLevel =
    log.congestionLevel === 'smooth' ||
    log.congestionLevel === 'moderate' ||
    log.congestionLevel === 'congested'
      ? log.congestionLevel
      : 'smooth';
  try {
    await setDoc(doc(db, 'trafficFlowLogs', docId), {
      ownerId: user.uid.slice(0, 128),
      cameraId: nonEmpty(log.cameraId, 'NWT0582', 32),
      hourLabel: nonEmpty(log.hourLabel, '00:00', 16),
      cars,
      motorcycles,
      heavyVehicles,
      pedestrians,
      totalVolume,
      violationCount: clampInt(log.violationCount, 0, 1000),
      congestionLevel,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}
