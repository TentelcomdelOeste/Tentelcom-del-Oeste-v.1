import React from 'react';
import { useUserContext } from '../contexts/UserContext';

interface AuthGuardProps {
  children: React.ReactNode;
}

export const AuthGuard: React.FC<AuthGuardProps> = ({ children }) => {
  const {
    isLoggedIn,
    currentUser,
    authReady,
    profileStatus,
    isAuthLoading,
    isAuthResolving
  } = useUserContext();

  // Mientras se verifica la autenticación o se recupera/valida el perfil, mostrar estado de carga controlado
  if (isAuthLoading || isAuthResolving || profileStatus === 'resolving') {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-slate-50">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mb-4"></div>
        <p className="text-slate-500 font-bold animate-pulse">Verificando perfil...</p>
      </div>
    );
  }

  // No renderizar módulos protegidos si el perfil no fue validado como usuario activo
  if (
    profileStatus !== 'validated_active' ||
    !authReady ||
    !isLoggedIn ||
    !currentUser ||
    !currentUser.active
  ) {
    return null;
  }

  return <>{children}</>;
};
