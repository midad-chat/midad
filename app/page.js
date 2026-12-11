import { redirect } from 'next/navigation';
import { hasSession } from '@/lib/auth';
import Chat from './Chat';

export const dynamic = 'force-dynamic';

export default async function Home() {
  if (!(await hasSession())) redirect('/login');
  return <Chat />;
}
