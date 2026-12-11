import { redirect } from 'next/navigation';
import { hasSession } from '@/lib/auth';
import Admin from './Admin';
import { providerName } from '@/lib/providers';

export const dynamic = 'force-dynamic';

export default async function AdminPage() {
  if (!(await hasSession())) redirect('/login');
  return <Admin provider={providerName()} />;
}
