import React, { useState, useEffect, useContext, useMemo, useCallback } from 'react';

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
  updateDoc, 
  collection, 
  query, 
  where, 
  getDocs,
  onSnapshot
} from 'firebase/firestore';

import { User } from '../utils/types';
import { Employee } from '../financeTypes';
import { isAdmin } from '../utils/permissions';
import { UserContext } from './UserContextInstance';
import { logger } from '../utils/logger';
import { networkProbe } from '../core/offline/networkProbe';
import { auditService } from '../services/auditService';

export const useUserContext = () => useContext(UserContext)!;

const LATEST_USER_SESSION_KEY = 'tentelcom_user_session';

const safeGetCachedUser = (): User | null => {
  try {
    const raw = localStorage.getItem(LATEST_USER_SESSION_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (data && typeof data === 'object' && (data.id || data.uid)) {
      return {
        ...data,
        uid: data.uid || data.id,
        id: data.id || data.uid
      } as User;
    }
  } catch (err) {
    console.warn("[UserContext] Hydration error:", err);
  }
  return null;
};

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
  const [currentUser, setCurrentUser] = useState<User | null>(() => {
    logger.log("🧊 [UserProvider] Initializing from cache...");
    return safeGetCachedUser();
  });

  const [isLoggedIn, setIsLoggedIn] = useState(!!currentUser);
  const [firebaseAuthUser, setFirebaseAuthUser] = useState<any>(null);
  const [isAuthLoading, setIsAuthLoading] = useState(!currentUser);
  const [isAuthResolving, setIsAuthResolving] = useState(true);
  const [authReady, setAuthReady] = useState(false);
  const [authCycle, setAuthCycle] = useState(0);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [showForcePasswordChangeModal, setShowForcePasswordChangeModal] = useState(false);
  const [userPermisos, setUserPermisos] = useState<any>(currentUser?.permissions || null);
  const authReadyRef = React.useRef(false);
  const currentUserRef = React.useRef<User | null>(currentUser);
  const activeFirebaseUidRef = React.useRef<string | null>(null);

  useEffect(() => {
    currentUserRef.current = currentUser;
  }, [currentUser]);

  const logout = useCallback(async () => {
    try {
      logger.log("🚪 [UserContext] Logout initiated...");
      const activeUser = currentUserRef.current;
      if (activeUser) {
        await auditService.logEvent({
          userId: activeUser.id,
          userName: activeUser.name,
          email: activeUser.email,
          role: activeUser.role,
          action: 'logout',
          module: 'Session',
          route: '/logout'
        });
      }
      await signOut(auth);
      activeFirebaseUidRef.current = null;
      setFirebaseAuthUser(null);
      setIsLoggedIn(false);
      setCurrentUser(null);
      safeSetCachedUser(null);
      setUserPermisos(null);
      setShowForcePasswordChangeModal(false);
      setIsAuthResolving(false);
      setIsAuthLoading(false);
      authReadyRef.current = true;
      setAuthReady(true);
    } catch (error) {
      console.error("Error al cerrar sesión:", error);
    }
  }, []);

  const login = useCallback(async (emailOrUsername: string, password: string) => {
    setLoginError(null);
    const rawIdentifier = emailOrUsername.trim();
    const identifier = rawIdentifier.toLowerCase();
    try {
      let email = identifier;
      if (!identifier.includes('@')) {
        const usersRef = collection(db, "employees");
        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error('timeout')), 5000)
        );
        try {
          let querySnapshot = await Promise.race([
            getDocs(query(usersRef, where("username", "==", identifier))),
            timeoutPromise
          ]) as any;

          if (querySnapshot.empty && rawIdentifier !== identifier) {
            querySnapshot = await Promise.race([
              getDocs(query(usersRef, where("username", "==", rawIdentifier))),
              timeoutPromise
            ]) as any;
          }

          if (querySnapshot.empty) {
            const allSnap = await Promise.race([getDocs(usersRef), timeoutPromise]) as any;
            const matched = allSnap.docs.filter((d: any) => {
              const uname = (d.data()?.username || '').trim().toLowerCase();
              return uname === identifier;
            });
            if (matched.length === 0) throw new Error("Credenciales inválidas");
            const activeMatch = matched.find((d: any) => d.data()?.status !== 'archivado' && !d.data()?.isArchived) || matched[0];
            email = (activeMatch.data().email || '').trim();
          } else {
            const activeMatch = querySnapshot.docs.find((d: any) => d.data()?.status !== 'archivado' && !d.data()?.isArchived) || querySnapshot.docs[0];
            email = (activeMatch.data().email || '').trim();
          }

          if (!email) throw new Error("Credenciales inválidas");
        } catch (qError: any) {
          if (qError.code === 'permission-denied') {
            throw new Error("El inicio de sesión por nombre de usuario requiere permisos previos. Por favor use su correo electrónico.");
          }
          throw qError;
        }
      }
      // Limpiar cualquier sesión residual en caché antes de autenticar explícitamente
      safeSetCachedUser(null);
      await signInWithEmailAndPassword(auth, email, password);
    } catch (error: any) {
      if (
        error.code !== 'auth/invalid-credential' &&
        error.code !== 'auth/user-not-found' &&
        error.code !== 'auth/wrong-password'
      ) {
        logger.error("❌ AUTH ERROR FULL:", error);
      }
      let message = "Error al iniciar sesión";
      if (error.message === 'timeout') message = "Tiempo de espera agotado al buscar usuario";
      else if (['auth/user-not-found', 'auth/wrong-password', 'auth/invalid-credential'].includes(error.code)) message = "CREDENCIALES INVÁLIDAS";
      else if (error.code === 'auth/invalid-email') message = "Correo electrónico inválido";
      else if (error.code === 'auth/too-many-requests') message = "Demasiados intentos. Inténtelo más tarde.";
      else if (error.code === 'auth/network-request-failed') message = `Error de red: ${error.message}. Verifique su conexión.`;
      else if (error.code === 'auth/unauthorized-domain') message = `Dominio no autorizado para esta aplicación.`;
      else message = error.message || `Error Firebase: ${error.code}`;
      setLoginError(message);
    }
  }, []);

  const updatePasswordSecurely = useCallback(async (newPassword: string): Promise<{ success: boolean; message?: string }> => {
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
  }, []);

  // --- AUTH EFFECT ---
  useEffect(() => {
    logger.log("⚡ [UserProvider] Auth system mounting.");

    let isMounted = true;
    let fallbackTimeout: ReturnType<typeof setTimeout> | null = null;
    let unsubscribeAuth: (() => void) | null = null;

    const clearPendingTimeout = () => {
      if (fallbackTimeout) {
        clearTimeout(fallbackTimeout);
        fallbackTimeout = null;
      }
    };

    const configureAuth = async () => {
      logger.log("✅ [UserProvider] Auth system configured via Firebase Init");

      if (!isMounted) return;

      unsubscribeAuth = onAuthStateChanged(auth, async (firebaseUser) => {
        if (!isMounted) return;

        logger.log("🔐 [UserProvider] Firebase auth state changed:", firebaseUser ? "In" : "Out");

        if (firebaseUser) {
          clearPendingTimeout();
          const isSameAlreadyReadyUser =
            authReadyRef.current &&
            activeFirebaseUidRef.current === firebaseUser.uid;

          activeFirebaseUidRef.current = firebaseUser.uid;
          logger.log("✅ [UserProvider] onAuthStateChanged: Got user:", firebaseUser.uid);

          if (!isSameAlreadyReadyUser) {
            authReadyRef.current = false;
            setAuthReady(false);
            setAuthCycle(c => c + 1);
          }

          setFirebaseAuthUser(firebaseUser);
          setIsLoggedIn(true);
          setIsAuthLoading(false);
          setIsAuthResolving(false);
        } else {
          const cachedUser = safeGetCachedUser();
          const hasCache = !!cachedUser;
          logger.log("❌ [UserProvider] onAuthStateChanged: Got null. Has cache:", hasCache);

          if (hasCache) {
            // Esperar a que Firebase Auth termine de leer su persistencia local (IndexedDB/localStorage)
            try {
              if (typeof (auth as any).authStateReady === 'function') {
                await (auth as any).authStateReady();
              }
            } catch {
              // Ignorar error de authStateReady y continuar evaluación
            }
            if (!isMounted) return;

            if (auth.currentUser) {
              // Se restauró la sesión durante authStateReady
              return;
            }

            if (navigator.onLine) {
              // Con conexión activa y auth.currentUser === null, la sesión en caché está huérfana/expirada.
              // No debemos dejar authReady=true sin Firebase Auth, porque todos los módulos quedarían vacíos por permission-denied.
              logger.warn("[Auth] Sesión local sin token válido de Firebase Auth. Limpiando caché huérfana para reautenticación.");
              activeFirebaseUidRef.current = null;
              setFirebaseAuthUser(null);
              setIsLoggedIn(false);
              setCurrentUser(null);
              safeSetCachedUser(null);
              setUserPermisos(null);
              setIsAuthLoading(false);
              setIsAuthResolving(false);
              authReadyRef.current = true;
              setAuthReady(true);
              return;
            }

            // Sin conexión (modo offline real): sostener sesión de caché con periodo de gracia breve
            logger.log("🏃 [UserProvider] Offline with cache: sustaining cached session");
            setIsAuthResolving(true);
            authReadyRef.current = false;
            setAuthReady(false);
            clearPendingTimeout();

            fallbackTimeout = setTimeout(() => {
              if (!isMounted) return;
              const fUser = auth.currentUser;
              if (fUser) {
                setIsAuthResolving(false);
                setIsAuthLoading(false);
              } else if (!navigator.onLine) {
                setIsAuthResolving(false);
                setIsAuthLoading(false);
                authReadyRef.current = true;
                setAuthReady(true);
              } else {
                activeFirebaseUidRef.current = null;
                setFirebaseAuthUser(null);
                setIsLoggedIn(false);
                setCurrentUser(null);
                safeSetCachedUser(null);
                setIsAuthResolving(false);
                setIsAuthLoading(false);
                authReadyRef.current = true;
                setAuthReady(true);
              }
            }, 2500);
          } else {
            logger.log("🚪 [UserProvider] No cache available, confirming logout");
            clearPendingTimeout();
            activeFirebaseUidRef.current = null;
            setFirebaseAuthUser(null);
            setIsLoggedIn(false);
            setCurrentUser(null);
            safeSetCachedUser(null);
            setIsAuthLoading(false);
            setIsAuthResolving(false);
            authReadyRef.current = true;
            setAuthReady(true); // Auth resolvió como "no hay sesión" → mostrar login
          }
        }
      });
    };

    configureAuth();

    return () => {
      isMounted = false;
      clearPendingTimeout();
      if (unsubscribeAuth) unsubscribeAuth();
    };
  }, []);

  // --- HYDRATION & PROFILE SYNC ---
  useEffect(() => {
    if (!firebaseAuthUser) {
      if (isLoggedIn && currentUserRef.current) {
        setIsAuthLoading(false);
      }
      return;
    }

    logger.log("🔄 [UserProvider] Hydration effect triggered for:", firebaseAuthUser.uid);

    const firebaseUser = firebaseAuthUser;

    // Iniciar obtención de claims en paralelo (sin bloquear si el token offline es válido)
    const claimsPromise = firebaseUser.getIdTokenResult(false).catch((err: any) => {
      logger.error("🔥 [UserProvider] Custom claims load failed, silenced:", err);
      return null;
    });

    const cachedOrCurrent = currentUserRef.current;
    if (!cachedOrCurrent || cachedOrCurrent.uid !== firebaseUser.uid) {
      const fallbackUser: User = {
        id: firebaseUser.uid,
        uid: firebaseUser.uid,
        email: firebaseUser.email || '',
        name: firebaseUser.displayName || '',
        role: 'empleado',
        active: true,
        permissions: { home: true }
      };
      setCurrentUser(fallbackUser);
    }

    logger.log("📡 [UserProvider] Attaching profile listener");

    let unsubProfile: (() => void) | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let isCancelled = false;

    const pickBestEmployeeDoc = (docs: any[]) => {
      if (!docs || docs.length === 0) return null;
      return (
        docs.find((d) => {
          const data = d.data();
          return data?.status !== 'archivado' && !data?.isArchived;
        }) || docs[0]
      );
    };

    const resolveEmployeeDocRef = async (): Promise<{
      ref: ReturnType<typeof doc>;
      resolved: boolean;
      transientError: boolean;
    }> => {
      let targetDocId = firebaseUser.uid;
      let userDocRef = doc(db, "employees", targetDocId);

      try {
        const directSnap = await getDoc(userDocRef);
        if (directSnap.exists()) {
          return { ref: userDocRef, resolved: true, transientError: false };
        }

        // 1. Búsqueda por campo 'uid'
        const uidSnap = await getDocs(
          query(collection(db, "employees"), where("uid", "==", firebaseUser.uid))
        );
        if (!uidSnap.empty) {
          const matchedDoc = pickBestEmployeeDoc(uidSnap.docs);
          if (matchedDoc) {
            return {
              ref: doc(db, "employees", matchedDoc.id),
              resolved: true,
              transientError: false
            };
          }
        }

        // 2. Búsqueda por correo electrónico (minúsculas y formato original)
        const rawEmail = (firebaseUser.email || '').trim();
        const userEmail = rawEmail.toLowerCase();

        if (userEmail) {
          let emailSnap = await getDocs(
            query(collection(db, "employees"), where("email", "==", userEmail))
          );

          if (emailSnap.empty && rawEmail && rawEmail !== userEmail) {
            emailSnap = await getDocs(
              query(collection(db, "employees"), where("email", "==", rawEmail))
            );
          }

          let matchedDoc = !emailSnap.empty ? pickBestEmployeeDoc(emailSnap.docs) : null;

          // 3. Fallback insensible a mayúsculas/espacios sobre colección employees
          if (!matchedDoc) {
            const allEmployeesSnap = await getDocs(collection(db, "employees"));
            const candidates = allEmployeesSnap.docs.filter((d) => {
              const data = d.data();
              const docEmail = (data?.email || '').trim().toLowerCase();
              return data?.uid === firebaseUser.uid || (docEmail && docEmail === userEmail);
            });
            matchedDoc = pickBestEmployeeDoc(candidates);
          }

          if (matchedDoc) {
            targetDocId = matchedDoc.id;
            userDocRef = doc(db, "employees", targetDocId);

            // Asociar el UID de Firebase Authentication si aún no está asignado
            const matchedData = matchedDoc.data();
            if (matchedData?.uid !== firebaseUser.uid) {
              try {
                await updateDoc(userDocRef, { uid: firebaseUser.uid });
                logger.log(`✅ Associated Auth UID ${firebaseUser.uid} with employee doc ${targetDocId}`);
              } catch (updErr) {
                logger.error("Error updating employee with uid:", updErr);
              }
            }

            return { ref: userDocRef, resolved: true, transientError: false };
          }
        }

        return { ref: userDocRef, resolved: false, transientError: false };
      } catch (resErr) {
        logger.error("Error resolving employee document ID:", resErr);
        return { ref: userDocRef, resolved: false, transientError: true };
      }
    };

    const syncProfile = async (attempt: number = 0) => {
      const resolution = await resolveEmployeeDocRef();
      if (isCancelled) return;

      // Si hubo un error transitorio de red/IndexedDB al resolver, reintentar antes de asumir "no encontrado"
      if (resolution.transientError && attempt < 2) {
        retryTimer = setTimeout(() => {
          if (!isCancelled) syncProfile(attempt + 1);
        }, 800 * (attempt + 1));
        return;
      }

      const userDocRef = resolution.ref;

      unsubProfile = onSnapshot(
        userDocRef,
        { includeMetadataChanges: true },
        (docSnap) => {
          if (isCancelled) return;

          if (docSnap.exists()) {
            const userData = docSnap.data() as Employee;
            const isActiveUser = userData.status === "activo" || userData.isActive === true;

            const fullUser: User = {
              id: docSnap.id,
              uid: firebaseUser.uid,
              email: userData.email || firebaseUser.email || '',
              name: userData.name || firebaseUser.displayName || '',
              role: userData.role || 'empleado',
              active: isActiveUser,
              forcePasswordChange: userData.forcePasswordChange || false,
              canUseOperationalLog: isAdmin(userData.role) || userData.canUseOperationalLog || false,
              permissions: userData.permissions,
            };

            setCurrentUser(prev => {
              if (prev && JSON.stringify(prev) === JSON.stringify(fullUser)) return prev;
              safeSetCachedUser(fullUser);
              return fullUser;
            });

            setUserPermisos(prev => {
              const newPerms = userData.permissions || {};
              if (prev && JSON.stringify(prev) === JSON.stringify(newPerms)) return prev;
              return newPerms;
            });

            if (!isActiveUser && !docSnap.metadata.fromCache && networkProbe.isOnline()) {
              logger.log("⚠️ [UserProvider] Account inactive (confirmed by server), logging out.");
              logout();
              setLoginError("Usuario sin acceso");
              return;
            }

            setShowForcePasswordChangeModal(
              !!userData.forcePasswordChange && !isAdmin(userData.role)
            );

            // authReady=true inmediatamente después de perfil cargado (Optimización)
            if (!authReadyRef.current) {
              logger.log("🔑 [UserProvider] Profile loaded. Marks authReady = true (Optimized)");
              authReadyRef.current = true;
              setAuthReady(true);
              setIsAuthLoading(false);

              // Audit login se dispara en segundo plano sin bloquear el render
              claimsPromise.then(() => {
                auditService.logEvent({
                  userId: fullUser.id,
                  userName: fullUser.name,
                  email: fullUser.email,
                  role: fullUser.role,
                  action: 'login',
                  module: 'Auth',
                  route: window.location.pathname
                });
              });
            }
          } else {
            if (!docSnap.metadata.fromCache && networkProbe.isOnline() && !resolution.transientError) {
              logger.log("⚠️ [UserProvider] User not found in Firestore (confirmed by server).");
              logout();
              setLoginError("Usuario no encontrado");
            } else {
              logger.log("⚠️ [UserProvider] User doc from cache, offline, or transient error.");
              if (!authReadyRef.current) {
                authReadyRef.current = true;
                setAuthReady(true);
              }
            }
            setIsAuthLoading(false);
          }
        },
        (error) => {
          logger.error("🔥 [UserProvider] Profile sync error:", error);
          if (currentUserRef.current) {
            setIsAuthLoading(false);
            if (!authReadyRef.current) {
              authReadyRef.current = true;
              setAuthReady(true);
            }
          } else {
            setLoginError("Error de sincronización de perfil");
            setIsAuthLoading(false);
          }
        }
      );
    };

    syncProfile();

    return () => {
      isCancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (unsubProfile) unsubProfile();
    };
  }, [firebaseAuthUser?.uid, authCycle, isLoggedIn, logout]);

  const contextValue = useMemo(() => {
    return ({
      currentUser,
      isLoggedIn,
      isAuthLoading,
      isAuthResolving,
      loginError,
      showForcePasswordChangeModal,
      userPermisos,
      login,
      logout,
      updatePasswordSecurely,
      setLoginError,
      authReady,
      isAuthResolved: authReady,
      sessionHydrated: authReady
    });
  }, [
    currentUser,
    isLoggedIn,
    isAuthLoading,
    isAuthResolving,
    loginError,
    showForcePasswordChangeModal,
    userPermisos,
    login,
    logout,
    updatePasswordSecurely,
    authReady
  ]);

  return (
    <UserContext.Provider value={contextValue}>
      {children}
    </UserContext.Provider>
  );
};