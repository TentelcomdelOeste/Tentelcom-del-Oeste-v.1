import React, { useState, useEffect, useContext, useMemo, useCallback, useRef } from 'react';

import { auth, db } from '../firebase';

import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  updatePassword
} from 'firebase/auth';

import {
  doc,
  getDoc,
  getDocFromServer,
  updateDoc,
  collection,
  query,
  where,
  getDocs,
  getDocsFromServer,
  onSnapshot
} from 'firebase/firestore';

import { User } from '../utils/types';
import { Employee } from '../financeTypes';
import {
  UserContext,
  ProfileResolutionStatus,
  LoginResult
} from './UserContextInstance';
import {
  resolveEmployeeProfileFromFirestore,
  buildValidatedUser
} from './authProfileResolver';
import { logger } from '../utils/logger';
import { networkProbe } from '../core/offline/networkProbe';
import { auditService } from '../services/auditService';
import { clearEmployeesCache } from '../hooks/useEmployees';

export const useUserContext = () => useContext(UserContext)!;

const LATEST_USER_SESSION_KEY = 'tentelcom_user_session';

const safeSetCachedUser = (user: User | null) => {
  try {
    if (user) {
      localStorage.setItem(LATEST_USER_SESSION_KEY, JSON.stringify(user));
    } else {
      localStorage.removeItem(LATEST_USER_SESSION_KEY);
    }
  } catch (err) {
    console.warn("[UserContext] Cache storage error:", err);
  }
};

export const UserProvider = ({ children }: { children: React.ReactNode }) => {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [firebaseAuthUser, setFirebaseAuthUser] = useState<any>(null);
  const [isAuthLoading, setIsAuthLoading] = useState(true);
  const [isAuthResolving, setIsAuthResolving] = useState(false);
  const [profileStatus, setProfileStatus] = useState<ProfileResolutionStatus>('unauthenticated');
  const [profileError, setProfileError] = useState<string | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authCycle, setAuthCycle] = useState(0);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [showForcePasswordChangeModal, setShowForcePasswordChangeModal] = useState(false);
  const [userPermisos, setUserPermisos] = useState<any>(null);

  const authReadyRef = useRef(false);
  const currentUserRef = useRef<User | null>(null);
  const activeFirebaseUidRef = useRef<string | null>(null);
  const profileStatusRef = useRef<ProfileResolutionStatus>('unauthenticated');
  const rejectionReasonRef = useRef<{ status: 'disabled' | 'not_found'; error: string } | null>(null);
  const pendingLoginWaiterRef = useRef<{
    resolve: (result: LoginResult) => void;
    timeoutId: ReturnType<typeof setTimeout>;
  } | null>(null);

  useEffect(() => {
    currentUserRef.current = currentUser;
  }, [currentUser]);

  const resolvePendingLoginWaiter = useCallback((result: LoginResult) => {
    const waiter = pendingLoginWaiterRef.current;
    if (!waiter) return;
    clearTimeout(waiter.timeoutId);
    pendingLoginWaiterRef.current = null;
    waiter.resolve(result);
  }, []);

  const finalizeRejectedSession = useCallback(
    async (status: 'disabled' | 'not_found', message: string, shouldSignOut = true) => {
      rejectionReasonRef.current = { status, error: message };
      activeFirebaseUidRef.current = null;
      profileStatusRef.current = status;
      authReadyRef.current = true;

      safeSetCachedUser(null);
      clearEmployeesCache();

      setProfileStatus(status);
      setProfileError(null);
      setIsLoggedIn(false);
      setCurrentUser(null);
      setUserPermisos(null);
      setShowForcePasswordChangeModal(false);
      setIsAuthResolving(false);
      setIsAuthLoading(false);
      setAuthReady(true);
      setLoginError(message);

      resolvePendingLoginWaiter({
        success: false,
        error: message,
        code: status === 'disabled' ? 'profile_disabled' : 'profile_not_found'
      });

      if (shouldSignOut) {
        try {
          await signOut(auth);
        } catch (err) {
          logger.error('[Auth] Error signing out rejected session:', err);
        }
        setFirebaseAuthUser(null);
      }
    },
    [resolvePendingLoginWaiter]
  );

  const logout = useCallback(async () => {
    try {
      logger.log("🚪 [UserContext] Logout initiated...");
      const activeUser = currentUserRef.current;
      if (activeUser) {
        auditService
          .logEvent({
            userId: activeUser.id,
            userName: activeUser.name,
            email: activeUser.email,
            role: activeUser.role,
            action: 'logout',
            module: 'Session',
            route: '/logout'
          })
          .catch(() => {});
      }

      rejectionReasonRef.current = null;
      resolvePendingLoginWaiter({
        success: false,
        error: 'Sesión cerrada',
        code: 'logged_out'
      });

      await signOut(auth);

      activeFirebaseUidRef.current = null;
      profileStatusRef.current = 'unauthenticated';
      authReadyRef.current = true;

      safeSetCachedUser(null);
      clearEmployeesCache();

      setFirebaseAuthUser(null);
      setProfileStatus('unauthenticated');
      setProfileError(null);
      setIsLoggedIn(false);
      setCurrentUser(null);
      setUserPermisos(null);
      setShowForcePasswordChangeModal(false);
      setIsAuthResolving(false);
      setIsAuthLoading(false);
      setAuthReady(true);
    } catch (error) {
      console.error("Error al cerrar sesión:", error);
    }
  }, [resolvePendingLoginWaiter]);

  const retryProfileSync = useCallback(() => {
    if (!firebaseAuthUser) return;
    logger.log("🔄 [UserContext] Manual profile recovery retry triggered.");
    rejectionReasonRef.current = null;
    profileStatusRef.current = 'resolving';
    authReadyRef.current = false;

    setProfileError(null);
    setLoginError(null);
    setProfileStatus('resolving');
    setIsAuthResolving(true);
    setIsLoggedIn(false);
    setCurrentUser(null);
    setUserPermisos(null);
    setAuthReady(false);
    setAuthCycle((c) => c + 1);
  }, [firebaseAuthUser]);

  const login = useCallback(
    async (emailOrUsername: string, password: string): Promise<LoginResult> => {
      setLoginError(null);
      setProfileError(null);
      rejectionReasonRef.current = null;

      const rawIdentifier = emailOrUsername.trim();
      const identifier = rawIdentifier.toLowerCase();

      const existingWaiter = pendingLoginWaiterRef.current;
      if (existingWaiter) {
        clearTimeout(existingWaiter.timeoutId);
        existingWaiter.resolve({
          success: false,
          error: 'Inicio de sesión reemplazado',
          code: 'superseded'
        });
        pendingLoginWaiterRef.current = null;
      }

      try {
        let email = identifier;
        if (!identifier.includes('@')) {
          const usersRef = collection(db, "employees");
          const timeoutPromise = new Promise((_, reject) =>
            setTimeout(() => reject(new Error('timeout')), 5000)
          );
          try {
            let querySnapshot = (await Promise.race([
              getDocs(query(usersRef, where("username", "==", identifier))),
              timeoutPromise
            ])) as any;

            if (querySnapshot.empty && rawIdentifier !== identifier) {
              querySnapshot = (await Promise.race([
                getDocs(query(usersRef, where("username", "==", rawIdentifier))),
                timeoutPromise
              ])) as any;
            }

            if (querySnapshot.empty) {
              const allSnap = (await Promise.race([getDocs(usersRef), timeoutPromise])) as any;
              const matched = allSnap.docs.filter((d: any) => {
                const uname = (d.data()?.username || '').trim().toLowerCase();
                return uname === identifier;
              });
              if (matched.length === 0) throw { code: 'auth/invalid-credential', message: 'Credenciales inválidas' };
              const activeMatch =
                matched.find((d: any) => d.data()?.status !== 'archivado' && !d.data()?.isArchived) || matched[0];
              email = (activeMatch.data().email || '').trim();
            } else {
              const activeMatch =
                querySnapshot.docs.find((d: any) => d.data()?.status !== 'archivado' && !d.data()?.isArchived) ||
                querySnapshot.docs[0];
              email = (activeMatch.data().email || '').trim();
            }

            if (!email) throw { code: 'auth/invalid-credential', message: 'Credenciales inválidas' };
          } catch (qError: any) {
            if (qError.code === 'permission-denied') {
              throw new Error(
                "El inicio de sesión por nombre de usuario requiere permisos previos. Por favor use su correo electrónico."
              );
            }
            throw qError;
          }
        }

        // Limpiar cualquier sesión residual y resetear referencias para forzar validación limpia
        safeSetCachedUser(null);
        activeFirebaseUidRef.current = null;
        profileStatusRef.current = 'resolving';
        authReadyRef.current = false;

        const waiterPromise = new Promise<LoginResult>((resolve) => {
          const timeoutId = setTimeout(() => {
            if (pendingLoginWaiterRef.current?.timeoutId === timeoutId) {
              pendingLoginWaiterRef.current = null;
            }
            resolve({
              success: false,
              error: 'Tiempo de espera agotado al verificar el perfil del usuario',
              code: 'profile_recovery_timeout'
            });
          }, 22000);
          pendingLoginWaiterRef.current = { resolve, timeoutId };
        });

        await signInWithEmailAndPassword(auth, email, password);

        // Esperar confirmación real del perfil en Firestore (activo / deshabilitado / inexistente / error temporal)
        return await waiterPromise;
      } catch (error: any) {
        if (pendingLoginWaiterRef.current) {
          clearTimeout(pendingLoginWaiterRef.current.timeoutId);
          pendingLoginWaiterRef.current = null;
        }

        if (
          error.code !== 'auth/invalid-credential' &&
          error.code !== 'auth/user-not-found' &&
          error.code !== 'auth/wrong-password'
        ) {
          logger.error("❌ AUTH ERROR FULL:", error);
        }

        let message = "Error al iniciar sesión";
        if (error.message === 'timeout') message = "Tiempo de espera agotado al buscar usuario";
        else if (['auth/user-not-found', 'auth/wrong-password', 'auth/invalid-credential'].includes(error.code)) {
          message = "CREDENCIALES INVÁLIDAS";
        } else if (error.code === 'auth/invalid-email') message = "Correo electrónico inválido";
        else if (error.code === 'auth/too-many-requests') message = "Demasiados intentos. Inténtelo más tarde.";
        else if (error.code === 'auth/network-request-failed') {
          message = `Error de red: ${error.message}. Verifique su conexión.`;
        } else if (error.code === 'auth/unauthorized-domain') {
          message = "Dominio no autorizado para esta aplicación.";
        } else message = error.message || `Error Firebase: ${error.code}`;

        setLoginError(message);
        return {
          success: false,
          error: message,
          code: error.code || 'auth_error'
        };
      }
    },
    []
  );

  const updatePasswordSecurely = useCallback(
    async (newPassword: string): Promise<{ success: boolean; message?: string }> => {
      const user = auth.currentUser;
      if (!user) return { success: false, message: "No autenticado." };
      try {
        await updatePassword(user, newPassword);
        const targetDocId = currentUserRef.current?.id || user.uid;
        await updateDoc(doc(db, "employees", targetDocId), { forcePasswordChange: false });
        setShowForcePasswordChangeModal(false);
        return { success: true };
      } catch (error: any) {
        return { success: false, message: error.message };
      }
    },
    []
  );

  // --- AUTH EFFECT ---
  useEffect(() => {
    logger.log("⚡ [UserProvider] Auth system mounting.");

    let isMounted = true;
    let unsubscribeAuth: (() => void) | null = null;

    const configureAuth = async () => {
      logger.log("✅ [UserProvider] Auth system configured via Firebase Init");
      if (!isMounted) return;

      unsubscribeAuth = onAuthStateChanged(auth, async (firebaseUser) => {
        if (!isMounted) return;

        logger.log("🔐 [UserProvider] Firebase auth state changed:", firebaseUser ? "In" : "Out");

        if (firebaseUser) {
          rejectionReasonRef.current = null;
          const isSameValidatedUser =
            profileStatusRef.current === 'validated_active' &&
            authReadyRef.current &&
            activeFirebaseUidRef.current === firebaseUser.uid;

          activeFirebaseUidRef.current = firebaseUser.uid;
          setFirebaseAuthUser(firebaseUser);
          setIsAuthLoading(false);

          if (!isSameValidatedUser) {
            logger.log("🔎 [UserProvider] Auth confirmed, resolving employee profile for:", firebaseUser.uid);
            // SEPARACIÓN CRÍTICA: Firebase Auth completó, pero NO admitimos ni otorgamos permisos hasta validar perfil.
            authReadyRef.current = false;
            profileStatusRef.current = 'resolving';
            setAuthReady(false);
            setProfileStatus('resolving');
            setProfileError(null);
            setIsAuthResolving(true);
            setIsLoggedIn(false);
            setCurrentUser(null);
            setUserPermisos(null);
            setAuthCycle((c) => c + 1);
          }
        } else {
          // Esperar a que Firebase Auth termine de leer persistencia local (IndexedDB) antes de confirmar ausencia de sesión
          try {
            if (typeof (auth as any).authStateReady === 'function') {
              await (auth as any).authStateReady();
            }
          } catch {
            // Ignorar error de authStateReady y evaluar estado actual
          }
          if (!isMounted) return;

          if (auth.currentUser) {
            return;
          }

          activeFirebaseUidRef.current = null;
          setFirebaseAuthUser(null);
          safeSetCachedUser(null);
          setIsLoggedIn(false);
          setCurrentUser(null);
          setUserPermisos(null);
          setShowForcePasswordChangeModal(false);
          setIsAuthLoading(false);
          setIsAuthResolving(false);
          authReadyRef.current = true;
          setAuthReady(true);

          const rejection = rejectionReasonRef.current;
          if (rejection) {
            profileStatusRef.current = rejection.status;
            setProfileStatus(rejection.status);
            setProfileError(null);
            setLoginError(rejection.error);
          } else {
            profileStatusRef.current = 'unauthenticated';
            setProfileStatus('unauthenticated');
            setProfileError(null);
          }
        }
      });
    };

    configureAuth();

    return () => {
      isMounted = false;
      if (unsubscribeAuth) unsubscribeAuth();
    };
  }, []);

  // --- HYDRATION & PROFILE SYNC ---
  useEffect(() => {
    if (!firebaseAuthUser) {
      return;
    }

    logger.log("🔄 [UserProvider] Hydration effect triggered for:", firebaseAuthUser.uid);

    const firebaseUser = firebaseAuthUser;

    // Obtener claims en paralelo sin bloquear recuperación
    const claimsPromise = firebaseUser.getIdTokenResult(false).catch((err: any) => {
      logger.error("🔥 [UserProvider] Custom claims load failed, silenced:", err);
      return null;
    });

    let unsubProfile: (() => void) | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let isCancelled = false;

    const syncProfile = async (attempt: number = 0) => {
      if (isCancelled) return;

      profileStatusRef.current = 'resolving';
      setProfileStatus('resolving');
      setIsAuthResolving(true);

      const resolution = await resolveEmployeeProfileFromFirestore(
        {
          db,
          doc,
          collection,
          query,
          where,
          getDoc,
          getDocFromServer,
          getDocs,
          getDocsFromServer,
          updateDoc,
          isOnline: () => navigator.onLine && networkProbe.isOnline(),
          timeoutMs: 8000
        },
        firebaseUser
      );

      if (isCancelled) return;

      if (resolution.outcome === 'transient_error') {
        if (attempt < 2) {
          const delayMs = 700 * (attempt + 1);
          logger.warn(`⏳ [UserProvider] Transient error resolving profile (attempt ${attempt + 1}). Retrying in ${delayMs}ms...`);
          retryTimer = setTimeout(() => {
            if (!isCancelled) syncProfile(attempt + 1);
          }, delayMs);
          return;
        }

        // Error temporal tras reintentos: NO hacer logout ni otorgar acceso ni permisos provisionales.
        logger.warn("⚠️ [UserProvider] Profile recovery paused due to transient error. Keeping Auth session alive.");
        profileStatusRef.current = 'transient_error';
        authReadyRef.current = false;

        setProfileStatus('transient_error');
        setProfileError(resolution.error);
        setIsLoggedIn(false);
        setCurrentUser(null);
        setUserPermisos(null);
        setIsAuthResolving(false);
        setIsAuthLoading(false);
        setAuthReady(false);

        resolvePendingLoginWaiter({
          success: false,
          error: resolution.error,
          code: 'profile_recovery_error'
        });
        return;
      }

      if (resolution.outcome === 'not_found') {
        logger.warn("🚫 [UserProvider] Employee document confirmed missing on server.");
        await finalizeRejectedSession('not_found', resolution.error, true);
        return;
      }

      if (resolution.outcome === 'disabled') {
        logger.warn("🚫 [UserProvider] Employee account disabled.");
        await finalizeRejectedSession('disabled', resolution.error, true);
        return;
      }

      // Perfil recuperado y validado como activo
      safeSetCachedUser(resolution.user);
      setCurrentUser(resolution.user);
      setUserPermisos(resolution.permissions);
      setShowForcePasswordChangeModal(resolution.forcePasswordChange);
      setLoginError(null);
      setProfileError(null);

      profileStatusRef.current = 'validated_active';
      authReadyRef.current = true;
      setProfileStatus('validated_active');
      setIsLoggedIn(true);
      setIsAuthResolving(false);
      setIsAuthLoading(false);
      setAuthReady(true);

      resolvePendingLoginWaiter({ success: true });

      claimsPromise.then(() => {
        auditService
          .logEvent({
            userId: resolution.user.id,
            userName: resolution.user.name,
            email: resolution.user.email,
            role: resolution.user.role,
            action: 'login',
            module: 'Auth',
            route: typeof window !== 'undefined' ? window.location.pathname : '/'
          })
          .catch(() => {});
      });

      // Listener en tiempo real sobre el documento validado (sin expulsiones por caché/errores temporales)
      unsubProfile = onSnapshot(
        resolution.docRef,
        { includeMetadataChanges: true },
        async (docSnap: any) => {
          if (isCancelled) return;

          if (docSnap.exists()) {
            const userData = docSnap.data() as Employee;
            const built = buildValidatedUser(
              docSnap.id,
              firebaseUser.uid,
              firebaseUser.email,
              firebaseUser.displayName,
              userData
            );

            if (!built.isActiveUser && !docSnap.metadata.fromCache && navigator.onLine && networkProbe.isOnline()) {
              logger.warn("⚠️ [UserProvider] Active user was disabled on server, closing session.");
              await finalizeRejectedSession('disabled', "Usuario sin acceso", true);
              return;
            }

            if (built.isActiveUser) {
              setCurrentUser((prev) => {
                if (prev && JSON.stringify(prev) === JSON.stringify(built.user)) return prev;
                safeSetCachedUser(built.user);
                return built.user;
              });

              setUserPermisos((prev: any) => {
                if (prev && JSON.stringify(prev) === JSON.stringify(built.permissions)) return prev;
                return built.permissions;
              });

              setShowForcePasswordChangeModal(built.forcePasswordChange);
            }
          } else {
            // Confirmar con servidor antes de expulsar a un usuario ya validado
            if (!docSnap.metadata.fromCache && navigator.onLine && networkProbe.isOnline()) {
              try {
                const serverCheck = await getDocFromServer(resolution.docRef);
                if (!isCancelled && !serverCheck.exists()) {
                  logger.warn("⚠️ [UserProvider] Validated user doc deleted on server.");
                  await finalizeRejectedSession('not_found', "Usuario no encontrado", true);
                }
              } catch (checkErr) {
                logger.warn("⚠️ [UserProvider] Could not verify doc deletion on server (keeping active session):", checkErr);
              }
            }
          }
        },
        (error) => {
          // Si el usuario ya está validado, NO expulsarlo por un error temporal del listener
          logger.warn("🔥 [UserProvider] Profile listener warning (session kept):", error);
        }
      );
    };

    syncProfile(0);

    return () => {
      isCancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (unsubProfile) unsubProfile();
    };
  }, [firebaseAuthUser, authCycle, finalizeRejectedSession, resolvePendingLoginWaiter]);

  const contextValue = useMemo(() => {
    return {
      currentUser,
      isLoggedIn,
      isAuthLoading,
      isAuthResolving,
      profileStatus,
      profileError,
      loginError,
      showForcePasswordChangeModal,
      userPermisos,
      login,
      logout,
      retryProfileSync,
      updatePasswordSecurely,
      setLoginError,
      authReady,
      isAuthResolved: authReady,
      sessionHydrated: authReady
    };
  }, [
    currentUser,
    isLoggedIn,
    isAuthLoading,
    isAuthResolving,
    profileStatus,
    profileError,
    loginError,
    showForcePasswordChangeModal,
    userPermisos,
    login,
    logout,
    retryProfileSync,
    updatePasswordSecurely,
    authReady
  ]);

  return <UserContext.Provider value={contextValue}>{children}</UserContext.Provider>;
};