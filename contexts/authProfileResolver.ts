import { User } from '../utils/types';
import { Employee } from '../financeTypes';
import { isAdmin } from '../utils/permissions';

export interface DocSnapshotLike {
  id: string;
  exists: () => boolean;
  data: () => any;
  metadata?: {
    fromCache?: boolean;
  };
}

export interface QuerySnapshotLike {
  empty: boolean;
  docs: DocSnapshotLike[];
}

export interface FirestoreProfileDeps {
  db: any;
  doc: (db: any, path: string, ...segments: string[]) => any;
  collection: (db: any, path: string) => any;
  query: (col: any, ...constraints: any[]) => any;
  where: (field: string, op: any, value: any) => any;
  getDoc: (ref: any) => Promise<DocSnapshotLike>;
  getDocFromServer: (ref: any) => Promise<DocSnapshotLike>;
  getDocs: (q: any) => Promise<QuerySnapshotLike>;
  getDocsFromServer: (q: any) => Promise<QuerySnapshotLike>;
  updateDoc: (ref: any, data: any) => Promise<any>;
  isOnline: () => boolean;
  timeoutMs?: number;
}

export interface FirebaseAuthUserLike {
  uid: string;
  email?: string | null;
  displayName?: string | null;
}

export type ResolveProfileOutcome =
  | {
      outcome: 'validated_active';
      docRef: any;
      docId: string;
      user: User;
      permissions: any;
      forcePasswordChange: boolean;
      fromCache: boolean;
    }
  | {
      outcome: 'disabled';
      docRef: any;
      docId: string;
      fromCache: boolean;
      error: string;
    }
  | {
      outcome: 'not_found';
      error: string;
    }
  | {
      outcome: 'transient_error';
      error: string;
      cause?: any;
    };

const TRANSIENT_ERROR_CODES = new Set([
  'unavailable',
  'deadline-exceeded',
  'aborted',
  'cancelled',
  'resource-exhausted',
  'internal',
  'unknown',
  'network-request-failed',
  'failed-precondition'
]);

export const isTransientProfileError = (err: any): boolean => {
  if (!err) return false;
  const code = String(err.code || '').toLowerCase();
  if (TRANSIENT_ERROR_CODES.has(code)) return true;

  const message = String(err.message || '').toLowerCase();
  if (!message) return false;

  return (
    message.includes('offline') ||
    message.includes('network') ||
    message.includes('timeout') ||
    message.includes('timed out') ||
    message.includes('failed to get document') ||
    message.includes('fetch') ||
    message.includes('indexeddb') ||
    message.includes('target id') ||
    message.includes('client is offline')
  );
};

export const pickBestEmployeeDoc = (docs: DocSnapshotLike[]): DocSnapshotLike | null => {
  if (!docs || docs.length === 0) return null;

  const activeDoc = docs.find((d) => {
    const data = d.data();
    const isActive = data?.status === 'activo' || data?.isActive === true;
    const isArchived = data?.status === 'archivado' || data?.isArchived === true;
    return isActive && !isArchived;
  });
  if (activeDoc) return activeDoc;

  const nonArchivedDoc = docs.find((d) => {
    const data = d.data();
    return data?.status !== 'archivado' && !data?.isArchived;
  });
  if (nonArchivedDoc) return nonArchivedDoc;

  return docs[0] ?? null;
};

export const buildValidatedUser = (
  docId: string,
  firebaseUid: string,
  firebaseEmail: string | null | undefined,
  firebaseDisplayName: string | null | undefined,
  userData: Partial<Employee> & Record<string, any>
): {
  user: User;
  isActiveUser: boolean;
  permissions: any;
  forcePasswordChange: boolean;
} => {
  const isActiveUser = userData.status === 'activo' || userData.isActive === true;
  const permissions = userData.permissions || {};

  const user: User = {
    id: docId,
    uid: firebaseUid,
    email: userData.email || firebaseEmail || '',
    name: userData.name || firebaseDisplayName || '',
    role: (userData.role as User['role']) || 'empleado',
    active: isActiveUser,
    forcePasswordChange: Boolean(userData.forcePasswordChange),
    canUseOperationalLog: isAdmin(userData.role) || Boolean(userData.canUseOperationalLog),
    permissions
  };

  return {
    user,
    isActiveUser,
    permissions,
    forcePasswordChange: Boolean(userData.forcePasswordChange) && !isAdmin(userData.role)
  };
};

const withTimeout = <T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err: any = new Error(`Timeout (${timeoutMs}ms) during ${label}`);
      err.code = 'deadline-exceeded';
      reject(err);
    }, timeoutMs);
  });

  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
};

export const resolveEmployeeProfileFromFirestore = async (
  deps: FirestoreProfileDeps,
  firebaseUser: FirebaseAuthUserLike
): Promise<ResolveProfileOutcome> => {
  const timeoutMs = deps.timeoutMs ?? 8000;
  const online = deps.isOnline();

  const readDoc = (ref: any): Promise<DocSnapshotLike> => {
    const fn = online ? deps.getDocFromServer : deps.getDoc;
    return withTimeout(fn(ref), timeoutMs, 'getDoc');
  };

  const readDocs = (q: any): Promise<QuerySnapshotLike> => {
    const fn = online ? deps.getDocsFromServer : deps.getDocs;
    return withTimeout(fn(q), timeoutMs, 'getDocs');
  };

  try {
    let matchedDoc: DocSnapshotLike | null = null;
    let matchedRef: any = null;

    // 1. Búsqueda directa por ID de documento === Firebase Auth UID
    const directRef = deps.doc(deps.db, 'employees', firebaseUser.uid);
    const directSnap = await readDoc(directRef);
    if (directSnap.exists()) {
      matchedDoc = directSnap;
      matchedRef = directRef;
    }

    // 2. Búsqueda por campo 'uid'
    if (!matchedDoc) {
      const uidSnap = await readDocs(
        deps.query(deps.collection(deps.db, 'employees'), deps.where('uid', '==', firebaseUser.uid))
      );
      if (!uidSnap.empty) {
        matchedDoc = pickBestEmployeeDoc(uidSnap.docs);
        if (matchedDoc) {
          matchedRef = deps.doc(deps.db, 'employees', matchedDoc.id);
        }
      }
    }

    // 3. Búsqueda por correo electrónico (minúsculas, formato original y escaneo tolerante)
    const rawEmail = (firebaseUser.email || '').trim();
    const lowerEmail = rawEmail.toLowerCase();

    if (!matchedDoc && lowerEmail) {
      let emailSnap = await readDocs(
        deps.query(deps.collection(deps.db, 'employees'), deps.where('email', '==', lowerEmail))
      );

      if (emailSnap.empty && rawEmail && rawEmail !== lowerEmail) {
        emailSnap = await readDocs(
          deps.query(deps.collection(deps.db, 'employees'), deps.where('email', '==', rawEmail))
        );
      }

      if (!emailSnap.empty) {
        matchedDoc = pickBestEmployeeDoc(emailSnap.docs);
      }

      if (!matchedDoc) {
        const allEmployeesSnap = await readDocs(deps.collection(deps.db, 'employees'));
        const candidates = allEmployeesSnap.docs.filter((d) => {
          const data = d.data();
          const docEmail = (data?.email || '').trim().toLowerCase();
          return data?.uid === firebaseUser.uid || (docEmail && docEmail === lowerEmail);
        });
        matchedDoc = pickBestEmployeeDoc(candidates);
      }

      if (matchedDoc) {
        matchedRef = deps.doc(deps.db, 'employees', matchedDoc.id);
      }
    }

    if (!matchedDoc || !matchedRef) {
      // NUNCA declarar "Usuario no encontrado" sin confirmación real del servidor en línea.
      if (!online) {
        return {
          outcome: 'transient_error',
          error: 'Sin conexión a internet para verificar el perfil del empleado.'
        };
      }
      return {
        outcome: 'not_found',
        error: 'Usuario no encontrado'
      };
    }

    const matchedData = matchedDoc.data() || {};
    const fromCache = Boolean(matchedDoc.metadata?.fromCache);

    // Si estamos offline y el documento recuperado no tiene respaldo del servidor aún,
    // todavía evaluamos su estado guardado localmente, pero si está online ya vino de getDocFromServer/getDocsFromServer.
    if (matchedData.uid !== firebaseUser.uid && online) {
      deps.updateDoc(matchedRef, { uid: firebaseUser.uid }).catch(() => {
        // Auto-asociación opcional de UID no bloqueante
      });
    }

    const built = buildValidatedUser(
      matchedDoc.id,
      firebaseUser.uid,
      firebaseUser.email,
      firebaseUser.displayName,
      matchedData
    );

    if (!built.isActiveUser) {
      return {
        outcome: 'disabled',
        docRef: matchedRef,
        docId: matchedDoc.id,
        fromCache,
        error: 'Usuario sin acceso'
      };
    }

    return {
      outcome: 'validated_active',
      docRef: matchedRef,
      docId: matchedDoc.id,
      user: built.user,
      permissions: built.permissions,
      forcePasswordChange: built.forcePasswordChange,
      fromCache
    };
  } catch (err: any) {
    if (isTransientProfileError(err) || !online) {
      return {
        outcome: 'transient_error',
        error: 'No se pudo verificar el perfil por un problema temporal de conexión.',
        cause: err
      };
    }
    return {
      outcome: 'transient_error',
      error: err?.message || 'Error temporal al recuperar el perfil del empleado.',
      cause: err
    };
  }
};
