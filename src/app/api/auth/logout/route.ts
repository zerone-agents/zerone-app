import { NextResponse } from 'next/server';

const BACKEND_URL = process.env.AUTH_BACKEND_URL || 'https://oauth.yioneai.cn:8443';

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { access_token, refresh_token } = body;
    
    if (refresh_token) {
      await fetch(`${BACKEND_URL}/auth/logout`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ refresh_token }),
      });
    }
    
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[auth/logout] Error:', error);
    return NextResponse.json({ success: false }, { status: 500 });
  }
}