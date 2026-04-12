import { NextResponse } from 'next/server';

const BACKEND_URL = process.env.AUTH_BACKEND_URL || 'https://oauth.yioneai.cn:8443';
const TENANT = process.env.AUTH_TENANT || 'default-tenant';

export async function GET() {
  const redirectUri = `${process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'}/api/auth/callback`;
  const loginUrl = `${BACKEND_URL}/auth/login?redirect_uri=${encodeURIComponent(redirectUri)}&tenant=${encodeURIComponent(TENANT)}`;
  
  return NextResponse.json({ loginUrl });
}