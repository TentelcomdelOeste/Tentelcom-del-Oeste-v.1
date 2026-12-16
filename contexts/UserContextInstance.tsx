import { createContext } from 'react';
import { User } from '../utils/types';

export type ProfileResolutionStatus =
  | 'unauthenticated'
  | 'resolving'
  | 'validated_active'
  | 'disabled'
  | 'not_found'
  | 'transient_error';

export interface LoginResult {
  success: boolean;
  error?: string;
  code?: string;
}

export interface UserContextType {
  currentUser: User | null;
  isLoggedIn: boolean;
  isAuthLoading: boolean;
  isAuthResolving: boolean;
  profileStatus: ProfileResolutionStatus;
  profileError: string | null;
  loginError: string | null;
  showForcePasswordChangeModal: boolean;
  userPermisos: any;
  login: (emailOrUsername: string, password: string) => Promise<LoginResult>;
  logout: () => Promise<void>;
  retryProfileSync: () => void;
  updatePasswordSecurely: (newPassword: string) => Promise<{ success: boolean; message?: string }>;
  setLoginError: (error: string | null) => void;
  authReady: boolean;
  isAuthResolved: boolean;
  sessionHydrated: boolean;
}

export const UserContext = createContext<UserContextType | null>(null);
