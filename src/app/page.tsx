import { redirect } from "next/navigation";
import { connection } from 'next/server';
import { getSession, getSetting } from '@/lib/db';
import { getSessionRestorePath, LAST_ACTIVE_SESSION_KEY } from '@/lib/navigation-state';

export default async function Home() {
  await connection();
  const id = getSetting(LAST_ACTIVE_SESSION_KEY);
  redirect(getSessionRestorePath(id ? getSession(id) : undefined));
}
