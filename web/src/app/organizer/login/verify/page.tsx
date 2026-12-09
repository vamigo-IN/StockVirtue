import type { Metadata } from 'next';
import { OrganizerAuthScreen } from '@/components/organizer/OrganizerAuthScreen';
import { VerifyForm } from './VerifyForm';

export const metadata: Metadata = { title: 'Enter your code' };

export default function OrganizerVerifyPage() {
  return (
    <OrganizerAuthScreen>
      <VerifyForm />
    </OrganizerAuthScreen>
  );
}
