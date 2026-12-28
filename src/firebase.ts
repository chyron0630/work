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
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  orderBy,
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

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
testConnection();

export async function signInWithGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  return result.user;
}

export async function signOutOperator(): Promise<void> {
  await signOut(auth);
}

const SAFE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120);
  return SAFE_ID_PATTERN.test(cleaned) ? cleaned : `rec-${Date.now()}`;
}

export async function saveViolationToCloud(
  user: User,
  violation: DetectedViolation
): Promise<void> {
  const docId = sanitizeId(violation.id);
  const path = `violations/${docId}`;
  try {
    const payload: Record<string, unknown> = {
      ownerId: user.uid.slice(0, 128),
      cameraId: violation.cameraId.slice(0, 32),
      cameraName: violation.cameraName.slice(0, 120),
      capturedAtText: violation.timestamp.slice(0, 40),
      lawCode: violation.lawCode.slice(0, 24),
      article: violation.article.slice(0, 120),
      violationTitle: violation.violationTitle.slice(0, 160),
      reason: violation.reason.slice(0, 600),
      targetType: violation.targetType,
      severity: violation.severity,
      fineRange: violation.fineRange.slice(0, 64),
      penaltyPoints: Math.min(12, Math.max(0, Math.round(violation.penaltyPoints))),
      confidence: Math.min(1, Math.max(0, Number(violation.confidence))),
      status: 'pending',
      screenshotUrl: violation.screenshotUrl.slice(0, 300),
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
    await updateDoc(doc(db, 'violations', docId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteViolationFromCloud(violationId: string): Promise<void> {
  const docId = sanitizeId(violationId);
  const path = `violations/${docId}`;
  try {
    await deleteDoc(doc(db, 'violations', docId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function loadViolationsFromCloud(user: User): Promise<DetectedViolation[]> {
  const path = 'violations';
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', user.uid),
      orderBy('createdAt', 'desc'),
      limit(60)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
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
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveFlowLogToCloud(user: User, log: TrafficFlowLog): Promise<void> {
  const docId = sanitizeId(log.id);
  const path = `trafficFlowLogs/${docId}`;
  try {
    await setDoc(doc(db, 'trafficFlowLogs', docId), {
      ownerId: user.uid.slice(0, 128),
      cameraId: log.cameraId.slice(0, 32),
      hourLabel: log.hourLabel.slice(0, 16),
      cars: Math.max(0, Math.round(log.cars)),
      motorcycles: Math.max(0, Math.round(log.motorcycles)),
      heavyVehicles: Math.max(0, Math.round(log.heavyVehicles)),
      pedestrians: Math.max(0, Math.round(log.pedestrians)),
      totalVolume: Math.max(0, Math.round(log.totalVolume)),
      violationCount: Math.max(0, Math.round(log.violationCount)),
      congestionLevel: log.congestionLevel,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}
