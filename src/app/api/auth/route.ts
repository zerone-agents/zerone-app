import { NextResponse } from 'next/server';
import { getCurrentUser, setCurrentUserId, upsertUser } from '@/lib/db';
import type { UserInfo } from '@/types';

export async function GET() {
  const user = getCurrentUser();
  
  if (!user) {
    return NextResponse.json({ authenticated: false, user: null });
  }
  
  return NextResponse.json({ authenticated: true, user });
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { userInfo } = body as { userInfo: UserInfo };
    
    if (!userInfo || !userInfo.id) {
      return NextResponse.json({ success: false, error: 'Invalid user info' }, { status: 400 });
    }
    
    const user = upsertUser(userInfo);
    setCurrentUserId(user.id);
    
    return NextResponse.json({ success: true, user });
  } catch (error) {
    console.error('[auth API] Error saving user:', error);
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
}
