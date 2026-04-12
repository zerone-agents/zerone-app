import { NextResponse } from 'next/server';

const BACKEND_URL = process.env.AUTH_BACKEND_URL || 'https://oauth.yioneai.cn:8443';
const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';

export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  
  if (!code) {
    return NextResponse.redirect(`${APP_URL}/?error=missing_code`);
  }
  
  try {
    const callbackUrl = `${BACKEND_URL}/auth/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state || '')}`;
    
    const response = await fetch(callbackUrl, {
      headers: { 'Accept': 'application/json' },
    });
    
    if (!response.ok) {
      return NextResponse.redirect(`${APP_URL}/?error=token_exchange_failed`);
    }
    
    const body = await response.json();
    const data = body.data || body;
    
    if (!data.accessToken && !data.access_token) {
      return NextResponse.redirect(`${APP_URL}/?error=no_token`);
    }
    
    const accessToken = data.accessToken || data.access_token;
    const refreshToken = data.refreshToken || data.refresh_token;
    const expiresIn = data.expiresIn || data.expires_in || 3600;
    const user = data.user || {};
    
    const tokens = {
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_at: Date.now() + expiresIn * 1000,
      user_info: {
        id: String(user.id || ''),
        username: String(user.name || user.username || ''),
        email: String(user.email || ''),
        display_name: String(user.name || user.display_name || user.username || ''),
        tenant_id: String(data.tenant_id || ''),
        org_id: String(data.org_id || ''),
        avatar: user.avatar || undefined,
        roles: [],
        permissions: [],
      },
    };
    
    const encodedTokens = Buffer.from(JSON.stringify(tokens)).toString('base64');
    const redirectUrl = `${APP_URL}/?auth_tokens=${encodeURIComponent(encodedTokens)}`;
    
    return NextResponse.redirect(redirectUrl);
  } catch (error) {
    console.error('[auth/callback] Error:', error);
    return NextResponse.redirect(`${APP_URL}/?error=callback_failed`);
  }
}