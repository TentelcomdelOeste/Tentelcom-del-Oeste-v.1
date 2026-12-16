// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

// --- Mocked Firebase Auth & Firestore state ---
const mockState = vi.hoisted(() => {
  let authListeners: Array<(user: any) => void> = [];
  let currentAuthUser: any = null;
  let online = true;
  let docsByPath = new Map<string, any>();
  let serverError: any = null;
  let serverDelayMs = 0;
  let signInBehavior: (email: string, pass: string) => Promise<any> = async () => ({});
  let snapshotCallbacks: Array<{ cb: (snap: any) => void; errCb: (err: any) => void }> = [];

  return {
    get authListeners() {
      return authListeners;
    },
    get currentAuthUser() {
      return currentAuthUser;
    },
    set currentAuthUser(val: any) {
      currentAuthUser = val;
    },
    get online() {
      return online;
    },
    set online(val: boolean) {
      online = val;
    },
    get docsByPath() {
      return docsByPath;
    },
    get serverError() {
      return serverError;
    },
    set serverError(val: any) {
      serverError = val;
    },
    get serverDelayMs() {
      return serverDelayMs;
    },
    set serverDelayMs(val: number) {
      serverDelayMs = val;
    },
    get signInBehavior() {
      return signInBehavior;
    },
    set signInBehavior(fn: (email: string, pass: string) => Promise<any>) {
      signInBehavior = fn;
    },
    get snapshotCallbacks() {
      return snapshotCallbacks;
    },
    reset() {
      authListeners = [];
      currentAuthUser = null;
      online = true;
      docsByPath = new Map<string, any>();
      serverError = null;
      serverDelayMs = 0;
      snapshotCallbacks = [];
      signInBehavior = async (email: string) => {
        const user = {
          uid: `uid_${email}`,
          email,
          displayName: email.split('@')[0],
          getIdTokenResult: vi.fn().mockResolvedValue({ claims: {} })
        };
        currentAuthUser = user;
        setTimeout(() => {
          authListeners.forEach((cb) => cb(user));
        }, 0);
        return { user };
      };
    },
    emitAuth(user: any) {
      currentAuthUser = user;
      authListeners.forEach((cb) => cb(user));
    }
  };
});

const signOutSpy = vi.fn(async () => {
  mockState.currentAuthUser = null;
  setTimeout(() => {
    mockState.authListeners.forEach((cb) => cb(null));
  }, 0);
});

const signInSpy = vi.fn(async (authObj: any, email: string, password: string) => {
  return mockState.signInBehavior(email, password);
});

vi.mock('../firebase', () => ({
  auth: {
    get currentUser() {
      return mockState.currentAuthUser;
    },
    authStateReady: vi.fn().mockResolvedValue(undefined)
  },
  db: { __isMockDb: true }
}));

vi.mock('firebase/auth', () => ({
  onAuthStateChanged: vi.fn((_auth: any, cb: (user: any) => void) => {
    mockState.authListeners.push(cb);
    setTimeout(() => cb(mockState.currentAuthUser), 0);
    return () => {
      const idx = mockState.authListeners.indexOf(cb);
      if (idx >= 0) mockState.authListeners.splice(idx, 1);
    };
  }),
  signInWithEmailAndPassword: (...args: [any, string, string]) => signInSpy(...args),
  signOut: (..._args: any[]) => signOutSpy(),
  updatePassword: vi.fn().mockResolvedValue(undefined)
}));

const makeDocSnap = (id: string, data: any | undefined, fromCache = false) => ({
  id,
  exists: () => data !== undefined,
  data: () => data,
  metadata: { fromCache }
});

const runServerDelay = async () => {
  if (mockState.serverDelayMs > 0) {
    await new Promise((r) => setTimeout(r, mockState.serverDelayMs));
  }
  if (mockState.serverError) {
    throw mockState.serverError;
  }
};

const queryDocsFromStore = (qObj: any, fromCache = false) => {
  const allEntries = Array.from(mockState.docsByPath.entries())
    .filter(([path]) => path.startsWith('employees/'))
    .map(([path, data]) => ({ id: path.replace('employees/', ''), data }));

  let matched = allEntries;
  if (qObj?.constraints?.length) {
    matched = allEntries.filter(({ data }) =>
      qObj.constraints.every((c: any) => data?.[c.field] === c.value)
    );
  }
  return {
    empty: matched.length === 0,
    docs: matched.map((m) => makeDocSnap(m.id, m.data, fromCache))
  };
};

vi.mock('firebase/firestore', () => ({
  doc: vi.fn((_db: any, col: string, id: string) => ({ path: `${col}/${id}`, id })),
  collection: vi.fn((_db: any, col: string) => ({ col, constraints: [] })),
  query: vi.fn((colObj: any, ...constraints: any[]) => ({ ...colObj, constraints })),
  where: vi.fn((field: string, op: string, value: any) => ({ field, op, value })),
  getDoc: vi.fn(async (ref: any) => {
    const data = mockState.docsByPath.get(ref.path);
    return makeDocSnap(ref.id, data, !mockState.online);
  }),
  getDocFromServer: vi.fn(async (ref: any) => {
    await runServerDelay();
    const data = mockState.docsByPath.get(ref.path);
    return makeDocSnap(ref.id, data, false);
  }),
  getDocs: vi.fn(async (qObj: any) => {
    return queryDocsFromStore(qObj, !mockState.online);
  }),
  getDocsFromServer: vi.fn(async (qObj: any) => {
    await runServerDelay();
    return queryDocsFromStore(qObj, false);
  }),
  updateDoc: vi.fn(async (ref: any, patch: any) => {
    const existing = mockState.docsByPath.get(ref.path) || {};
    mockState.docsByPath.set(ref.path, { ...existing, ...patch });
  }),
  onSnapshot: vi.fn((ref: any, _opts: any, cb: (snap: any) => void, errCb: (err: any) => void) => {
    mockState.snapshotCallbacks.push({ cb, errCb });
    setTimeout(() => {
      const data = mockState.docsByPath.get(ref.path);
      cb(makeDocSnap(ref.id, data, false));
    }, 0);
    return () => {};
  })
}));

vi.mock('../core/offline/networkProbe', () => ({
  networkProbe: {
    isOnline: () => mockState.online,
    subscribe: (cb: (status: boolean) => void) => {
      cb(mockState.online);
      return () => {};
    }
  }
}));

vi.mock('../services/auditService', () => ({
  auditService: {
    logEvent: vi.fn().mockResolvedValue(undefined)
  }
}));

vi.mock('../hooks/useEmployees', () => ({
  clearEmployeesCache: vi.fn()
}));

import { UserProvider, useUserContext } from '../contexts/UserContext';
import { AuthGuard } from '../auth/AuthGuard';
import { resolveEmployeeProfileFromFirestore } from '../contexts/authProfileResolver';
import * as firestoreMod from 'firebase/firestore';

const TestHarness = () => {
  const ctx = useUserContext();
  return (
    <div>
      <div data-testid="profile-status">{ctx.profileStatus}</div>
      <div data-testid="is-logged-in">{String(ctx.isLoggedIn)}</div>
      <div data-testid="auth-ready">{String(ctx.authReady)}</div>
      <div data-testid="is-auth-loading">{String(ctx.isAuthLoading)}</div>
      <div data-testid="is-auth-resolving">{String(ctx.isAuthResolving)}</div>
      <div data-testid="login-error">{ctx.loginError || ''}</div>
      <div data-testid="profile-error">{ctx.profileError || ''}</div>
      <div data-testid="current-user-id">{ctx.currentUser?.id || ''}</div>
      <div data-testid="permissions-json">{JSON.stringify(ctx.userPermisos)}</div>
      <button data-testid="retry-btn" onClick={() => ctx.retryProfileSync()}>
        Retry
      </button>
      <button data-testid="logout-btn" onClick={() => ctx.logout()}>
        Logout
      </button>
      <AuthGuard>
        <div data-testid="protected-area">PROTECTED_CONTENT</div>
      </AuthGuard>
    </div>
  );
};

describe('FASE 2 — Auth & Profile Recovery Scenarios (Tentelcom)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mockState.reset();
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      get: () => mockState.online
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('Escenario 1: Usuario activo con caché borrada (doc.id !== uid, resuelve por servidor sin expulsión)', async () => {
    // Empleado existe con ID heredado 'emp_legacy_01', mientras su Auth UID es 'uid_active@tentelcom.com'
    mockState.docsByPath.set('employees/emp_legacy_01', {
      name: 'Carlos Activo',
      email: 'active@tentelcom.com',
      uid: 'uid_active@tentelcom.com',
      role: 'supervisor',
      status: 'activo',
      isActive: true,
      permissions: { trabajos: true, inventario: { general: true } }
    });

    // Simular usuario autenticado tras recarga con caché limpia (localStorage vacío)
    mockState.currentAuthUser = {
      uid: 'uid_active@tentelcom.com',
      email: 'active@tentelcom.com',
      displayName: 'Carlos Activo',
      getIdTokenResult: vi.fn().mockResolvedValue({ claims: {} })
    };

    render(
      <UserProvider>
        <TestHarness />
      </UserProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('profile-status')).toHaveTextContent('validated_active');
    });

    expect(screen.getByTestId('is-logged-in')).toHaveTextContent('true');
    expect(screen.getByTestId('auth-ready')).toHaveTextContent('true');
    expect(screen.getByTestId('current-user-id')).toHaveTextContent('emp_legacy_01');
    expect(screen.getByTestId('protected-area')).toHaveTextContent('PROTECTED_CONTENT');
    expect(signOutSpy).not.toHaveBeenCalled();
  });

  it('Escenario 2: Usuario activo en navegador limpio (login con credenciales válidas)', async () => {
    mockState.docsByPath.set('employees/emp_clean_01', {
      name: 'Ana Limpia',
      email: 'ana@tentelcom.com',
      role: 'empleado',
      status: 'activo',
      isActive: true,
      permissions: { cotizaciones: true }
    });

    let capturedCtx: ReturnType<typeof useUserContext> | null = null;
    const Probe = () => {
      capturedCtx = useUserContext();
      return <TestHarness />;
    };

    render(
      <UserProvider>
        <Probe />
      </UserProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('profile-status')).toHaveTextContent('unauthenticated');
    });

    const loginRes = await capturedCtx!.login('ana@tentelcom.com', 'Secret123!');

    expect(loginRes).toEqual({ success: true });
    await waitFor(() => {
      expect(screen.getByTestId('profile-status')).toHaveTextContent('validated_active');
    });
    expect(screen.getByTestId('protected-area')).toHaveTextContent('PROTECTED_CONTENT');
    expect(screen.getByTestId('login-error')).toHaveTextContent('');
  });

  it('Escenario 3: Usuario activo con conexión lenta (permanece en estado de carga sin expulsión y luego valida)', async () => {
    mockState.serverDelayMs = 250;
    mockState.docsByPath.set('employees/uid_slow', {
      name: 'Luis Lento',
      email: 'slow@tentelcom.com',
      uid: 'uid_slow',
      role: 'empleado',
      status: 'activo',
      isActive: true,
      permissions: { trabajos: true }
    });

    mockState.currentAuthUser = {
      uid: 'uid_slow',
      email: 'slow@tentelcom.com',
      displayName: 'Luis Lento',
      getIdTokenResult: vi.fn().mockResolvedValue({ claims: {} })
    };

    render(
      <UserProvider>
        <TestHarness />
      </UserProvider>
    );

    // Durante la consulta lenta NO debe otorgar acceso ni expulsar
    await waitFor(() => {
      expect(screen.getByTestId('profile-status')).toHaveTextContent('resolving');
    });
    expect(screen.getByTestId('is-logged-in')).toHaveTextContent('false');
    expect(screen.getByTestId('auth-ready')).toHaveTextContent('false');
    expect(screen.getByTestId('permissions-json')).toHaveTextContent('null');
    expect(screen.queryByTestId('protected-area')).not.toBeInTheDocument();

    // Luego de completar la consulta lenta debe admitir correctamente
    await waitFor(() => {
      expect(screen.getByTestId('profile-status')).toHaveTextContent('validated_active');
    });
    expect(screen.getByTestId('protected-area')).toHaveTextContent('PROTECTED_CONTENT');
    expect(signOutSpy).not.toHaveBeenCalled();
  });

  it('Escenario 4: Usuario deshabilitado sigue completamente bloqueado y no recibe permisos', async () => {
    mockState.docsByPath.set('employees/emp_disabled', {
      name: 'Usuario Bloqueado',
      email: 'disabled@tentelcom.com',
      uid: 'uid_disabled@tentelcom.com',
      role: 'empleado',
      status: 'inactivo',
      isActive: false,
      permissions: { trabajos: true, finanzas: { empleados: true } }
    });

    let capturedCtx: ReturnType<typeof useUserContext> | null = null;
    const Probe = () => {
      capturedCtx = useUserContext();
      return <TestHarness />;
    };

    render(
      <UserProvider>
        <Probe />
      </UserProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('is-auth-loading')).toHaveTextContent('false');
    });

    const loginRes = await capturedCtx!.login('disabled@tentelcom.com', 'Pass123!');

    expect(loginRes.success).toBe(false);
    expect(loginRes.code).toBe('profile_disabled');
    expect(loginRes.error).toBe('Usuario sin acceso');
    expect(signOutSpy).toHaveBeenCalled();

    await waitFor(() => {
      expect(screen.getByTestId('profile-status')).toHaveTextContent('disabled');
    });
    expect(screen.getByTestId('is-logged-in')).toHaveTextContent('false');
    expect(screen.getByTestId('permissions-json')).toHaveTextContent('null');
    expect(screen.getByTestId('login-error')).toHaveTextContent('Usuario sin acceso');
    expect(screen.queryByTestId('protected-area')).not.toBeInTheDocument();
  });

  it('Escenario 5: Usuario inexistente confirmado por servidor es rechazado limpiamente', async () => {
    let capturedCtx: ReturnType<typeof useUserContext> | null = null;
    const Probe = () => {
      capturedCtx = useUserContext();
      return <TestHarness />;
    };

    render(
      <UserProvider>
        <Probe />
      </UserProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('is-auth-loading')).toHaveTextContent('false');
    });

    const loginRes = await capturedCtx!.login('ghost@tentelcom.com', 'Pass123!');

    expect(loginRes.success).toBe(false);
    expect(loginRes.code).toBe('profile_not_found');
    expect(loginRes.error).toBe('Usuario no encontrado');
    expect(signOutSpy).toHaveBeenCalled();

    await waitFor(() => {
      expect(screen.getByTestId('profile-status')).toHaveTextContent('not_found');
    });
    expect(screen.getByTestId('is-logged-in')).toHaveTextContent('false');
    expect(screen.getByTestId('permissions-json')).toHaveTextContent('null');
    expect(screen.queryByTestId('protected-area')).not.toBeInTheDocument();
  });

  it('Escenario 6: Usuario autenticado con recuperación de perfil pendiente no recibe permisos provisionales ni monta AuthGuard', async () => {
    mockState.serverDelayMs = 400;
    mockState.docsByPath.set('employees/uid_pending', {
      name: 'Pendiente',
      email: 'pending@tentelcom.com',
      uid: 'uid_pending',
      role: 'admin',
      status: 'activo',
      isActive: true,
      permissions: { all: true }
    });

    mockState.currentAuthUser = {
      uid: 'uid_pending',
      email: 'pending@tentelcom.com',
      getIdTokenResult: vi.fn().mockResolvedValue({ claims: {} })
    };

    render(
      <UserProvider>
        <TestHarness />
      </UserProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('profile-status')).toHaveTextContent('resolving');
    });

    expect(screen.getByTestId('is-logged-in')).toHaveTextContent('false');
    expect(screen.getByTestId('auth-ready')).toHaveTextContent('false');
    expect(screen.getByTestId('current-user-id')).toHaveTextContent('');
    expect(screen.getByTestId('permissions-json')).toHaveTextContent('null');
    expect(screen.getByText('Verificando perfil...')).toBeInTheDocument();
    expect(screen.queryByTestId('protected-area')).not.toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByTestId('profile-status')).toHaveTextContent('validated_active');
    });
  });

  it('Escenario 7: Error temporal de Firestore mantiene sesión Auth viva y permite reintentar sin pedir credenciales', async () => {
    mockState.serverError = { code: 'unavailable', message: 'Service temporarily unavailable' };
    mockState.docsByPath.set('employees/uid_retry', {
      name: 'Recuperable',
      email: 'retry@tentelcom.com',
      uid: 'uid_retry',
      role: 'empleado',
      status: 'activo',
      isActive: true,
      permissions: { trabajos: true }
    });

    mockState.currentAuthUser = {
      uid: 'uid_retry',
      email: 'retry@tentelcom.com',
      getIdTokenResult: vi.fn().mockResolvedValue({ claims: {} })
    };

    render(
      <UserProvider>
        <TestHarness />
      </UserProvider>
    );

    await waitFor(
      () => {
        expect(screen.getByTestId('profile-status')).toHaveTextContent('transient_error');
      },
      { timeout: 6000 }
    );

    // NO debe expulsar ni cerrar Firebase Auth ni clasificarlo como "Usuario no encontrado"
    expect(signOutSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('is-logged-in')).toHaveTextContent('false');
    expect(screen.getByTestId('auth-ready')).toHaveTextContent('false');
    expect(screen.getByTestId('permissions-json')).toHaveTextContent('null');
    expect(screen.getByTestId('login-error')).toHaveTextContent('');
    expect(screen.queryByTestId('protected-area')).not.toBeInTheDocument();

    // Restaurar conectividad y reintentar verificación manualmente sin reingresar contraseña
    mockState.serverError = null;
    act(() => {
      screen.getByTestId('retry-btn').click();
    });

    await waitFor(() => {
      expect(screen.getByTestId('profile-status')).toHaveTextContent('validated_active');
    });
    expect(screen.getByTestId('protected-area')).toHaveTextContent('PROTECTED_CONTENT');
  });

  it('Escenario 8: Login y logout consecutivos y diferenciación de errores de credenciales vs perfil', async () => {
    mockState.docsByPath.set('employees/emp_user1', {
      name: 'Usuario Uno',
      email: 'u1@tentelcom.com',
      uid: 'uid_u1@tentelcom.com',
      role: 'empleado',
      status: 'activo',
      isActive: true,
      permissions: { trabajos: true }
    });

    let capturedCtx: ReturnType<typeof useUserContext> | null = null;
    const Probe = () => {
      capturedCtx = useUserContext();
      return <TestHarness />;
    };

    render(
      <UserProvider>
        <Probe />
      </UserProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('is-auth-loading')).toHaveTextContent('false');
    });

    // Intento con credenciales inválidas -> error de credenciales (no error de perfil)
    const origSignIn = mockState.signInBehavior;
    mockState.signInBehavior = async () => {
      throw { code: 'auth/invalid-credential', message: 'Bad password' };
    };
    const badCredRes = await capturedCtx!.login('u1@tentelcom.com', 'WrongPass');
    expect(badCredRes.success).toBe(false);
    expect(badCredRes.code).toBe('auth/invalid-credential');
    expect(badCredRes.error).toBe('CREDENCIALES INVÁLIDAS');

    // Restaurar signIn y hacer Login -> Logout -> Login consecutivo
    mockState.signInBehavior = origSignIn;
    const firstRes = await capturedCtx!.login('u1@tentelcom.com', 'GoodPass');
    expect(firstRes).toEqual({ success: true });
    await waitFor(() => {
      expect(screen.getByTestId('profile-status')).toHaveTextContent('validated_active');
    });

    await capturedCtx!.logout();
    await waitFor(() => {
      expect(screen.getByTestId('profile-status')).toHaveTextContent('unauthenticated');
    });
    expect(screen.queryByTestId('protected-area')).not.toBeInTheDocument();

    const secondRes = await capturedCtx!.login('u1@tentelcom.com', 'GoodPass');
    expect(secondRes).toEqual({ success: true });
    await waitFor(() => {
      expect(screen.getByTestId('profile-status')).toHaveTextContent('validated_active');
    });
    expect(screen.getByTestId('protected-area')).toHaveTextContent('PROTECTED_CONTENT');
  });

  it('Escenario 9: Recarga durante inicialización limpia sesiones no verificadas y recupera correctamente al remontar', async () => {
    // Simular caché residual manipulada o vieja en localStorage antes de validar
    localStorage.setItem(
      'tentelcom_user_session',
      JSON.stringify({ id: 'stale_id', email: 'stale@tentelcom.com', role: 'admin', active: true })
    );

    mockState.serverDelayMs = 200;
    mockState.docsByPath.set('employees/emp_fresh', {
      name: 'Usuario Recargado',
      email: 'reload@tentelcom.com',
      uid: 'uid_reload',
      role: 'empleado',
      status: 'activo',
      isActive: true,
      permissions: { cotizaciones: true }
    });
    mockState.currentAuthUser = {
      uid: 'uid_reload',
      email: 'reload@tentelcom.com',
      getIdTokenResult: vi.fn().mockResolvedValue({ claims: {} })
    };

    const firstRender = render(
      <UserProvider>
        <TestHarness />
      </UserProvider>
    );

    // No debe confiar en localStorage durante la inicialización previa a la validación
    await waitFor(() => {
      expect(screen.getByTestId('profile-status')).toHaveTextContent('resolving');
    });
    expect(screen.getByTestId('current-user-id')).toHaveTextContent('');
    expect(screen.queryByTestId('protected-area')).not.toBeInTheDocument();

    // Simular recarga abortando montaje antes de terminar Firestore
    firstRender.unmount();

    // Nuevo montaje tras recarga completa la resolución normalmente
    mockState.serverDelayMs = 20;
    render(
      <UserProvider>
        <TestHarness />
      </UserProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('profile-status')).toHaveTextContent('validated_active');
    });
    expect(screen.getByTestId('current-user-id')).toHaveTextContent('emp_fresh');
    expect(screen.getByTestId('protected-area')).toHaveTextContent('PROTECTED_CONTENT');
  });

  it('Resolver unitario: nunca reporta not_found cuando está offline y cache vacía', async () => {
    const res = await resolveEmployeeProfileFromFirestore(
      {
        db: { __isMockDb: true },
        doc: firestoreMod.doc as any,
        collection: firestoreMod.collection as any,
        query: firestoreMod.query as any,
        where: firestoreMod.where as any,
        getDoc: firestoreMod.getDoc as any,
        getDocFromServer: firestoreMod.getDocFromServer as any,
        getDocs: firestoreMod.getDocs as any,
        getDocsFromServer: firestoreMod.getDocsFromServer as any,
        updateDoc: firestoreMod.updateDoc as any,
        isOnline: () => false
      },
      { uid: 'uid_offline', email: 'offline@tentelcom.com' }
    );

    expect(res.outcome).toBe('transient_error');
  });
});
