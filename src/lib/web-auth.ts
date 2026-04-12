import type { UserInfo } from '@/types';

const STORAGE_KEY = 'web_auth_tokens';
const BACKEND_URL = process.env.NEXT_PUBLIC_AUTH_BACKEND_URL || 'https://oauth.yioneai.cn:8443';

interface WebAuthTokens {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  user_info: UserInfo;
}

function encodeTokens(tokens: WebAuthTokens): string {
  return btoa(JSON.stringify(tokens));
}

function decodeTokens(encoded: string): WebAuthTokens | null {
  try {
    const decoded = atob(encoded);
    return JSON.parse(decoded);
  } catch {
    return null;
  }
}

function getTokens(): WebAuthTokens | null {
  if (typeof window === 'undefined') return null;
  const encoded = localStorage.getItem(STORAGE_KEY);
  if (!encoded) return null;
  return decodeTokens(encoded);
}

export function setTokens(tokens: WebAuthTokens): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(STORAGE_KEY, encodeTokens(tokens));
}

function clearTokens(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(STORAGE_KEY);
}

export const isWebMode = typeof window !== 'undefined' && !window.electronAPI?.auth;

export async function login(): Promise<UserInfo | null> {
  if (typeof window === 'undefined') return null;
  
  try {
    const response = await fetch('/api/auth/login');
    const data = await response.json();
    
    if (data.loginUrl) {
      window.location.href = data.loginUrl;
    }
    return null;
  } catch {
    return null;
  }
}

export async function logout(): Promise<void> {
  const tokens = getTokens();
  
  if (tokens?.refresh_token) {
    try {
      await fetch(`${BACKEND_URL}/auth/logout`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${tokens.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ refresh_token: tokens.refresh_token }),
      });
    } catch {
      // ignore
    }
  }
  
  clearTokens();
}

export async function getUserInfo(): Promise<UserInfo | null> {
  const tokens = getTokens();
  
  if (!tokens) return null;
  
  if (Date.now() >= tokens.expires_at) {
    clearTokens();
    return null;
  }
  
  return tokens.user_info;
}

export async function fetchAvatar(url: string): Promise<string | null> {
  try {
    const response = await fetch(url);
    const blob = await response.blob();
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result as string);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

export function onInitialized(callback: (success: boolean) => void): () => void {
  callback(true);
  return () => {};
}