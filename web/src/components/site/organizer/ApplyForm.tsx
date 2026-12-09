'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/public/Button';
import {
  Checkbox,
  Field,
  FormMessage,
  Input,
  Select,
  Textarea,
} from '@/components/public/forms/Field';
import s from '@/components/site/site.module.css';
import { errorMessage, orgApi } from '@/organizer/api';
import o from './organizer.module.css';

/** The API's ORG_TYPES and their labels (organizer.dto.ts). */
const ORG_TYPES = [
  ['college', 'College or university'],
  ['club', 'Student club or society'],
  ['company', 'Company'],
  ['community', 'Trading community'],
  ['other', 'Other'],
] as const;

interface Details {
  orgName: string;
  orgType: string;
  contactName: string;
  contactRole: string;
  phone: string;
  website: string;
  city: string;
  expectedParticipants: string;
  about: string;
}

type FieldName = keyof Details | 'email' | 'code' | 'agree';
type Errors = Partial<Record<FieldName, string>>;

const EMPTY: Details = {
  orgName: '',
  orgType: '',
  contactName: '',
  contactRole: '',
  phone: '',
  website: '',
  city: '',
  expectedParticipants: '',
  about: '',
};

// The API's own checks (organizer.dto.ts), so most mistakes show at once.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CODE = /^\d{6}$/;
const PHONE = /^[+\d][\d\s-]{6,19}$/;
const WEBSITE = /^(https?:\/\/)?[^\s/$.?#].[^\s]*$/i;

function checkDetails(code: string, d: Details, agree: boolean): Errors {
  const e: Errors = {};
  if (!CODE.test(code.trim())) e.code = 'Enter the 6-digit code from the email.';
  if (d.orgName.trim().length < 2) e.orgName = 'Enter your organization’s name.';
  if (!d.orgType) e.orgType = 'Choose what kind of organization it is.';
  if (d.contactName.trim().length < 2) {
    e.contactName = 'Enter the contact person’s name.';
  }
  const phone = d.phone.trim();
  if (phone && !PHONE.test(phone)) {
    e.phone = 'Enter a phone number with digits only (and + for the country).';
  }
  const website = d.website.trim();
  if (website && !WEBSITE.test(website)) {
    e.website = 'Enter the website’s address, e.g. https://example.edu.';
  }
  const expected = d.expectedParticipants.trim();
  if (expected) {
    const n = Number(expected);
    if (!Number.isInteger(n) || n < 2 || n > 1_000_000) {
      e.expectedParticipants = 'Enter a whole number from 2 to 10,00,000.';
    }
  }
  if (d.about.trim().length < 20) {
    e.about = 'Tell us in a sentence or two what you plan to host.';
  }
  if (!agree) e.agree = 'Confirm you accept the organizer terms to apply.';
  return e;
}

type Step = 'email' | 'details' | 'done';

/**
 * The organizer application at stockvirtue.com/organizer/apply: the email
 * first (the API sends it a 6-digit code), then the code with the details.
 * Calls the API through the organizer portal's server (/organizer/api).
 */
export function ApplyForm() {
  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState('');
  const [sentTo, setSentTo] = useState('');
  const [code, setCode] = useState('');
  const [details, setDetails] = useState<Details>(EMPTY);
  const [agree, setAgree] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [message, setMessage] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [updated, setUpdated] = useState(false);
  // Bumped on each failed check, to move focus to the first problem.
  const [attempt, setAttempt] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);
  const topRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!attempt) return;
    const bad = formRef.current?.querySelector<HTMLElement>(
      '[aria-invalid="true"]',
    );
    bad?.focus();
  }, [attempt]);

  function set<K extends keyof Details>(key: K, value: string) {
    setDetails((d) => ({ ...d, [key]: value }));
    if (errors[key]) setErrors((e) => ({ ...e, [key]: undefined }));
  }

  async function sendCode(again: boolean) {
    setMessage(null);
    setInfo(null);
    const address = email.trim();
    if (!EMAIL.test(address)) {
      setErrors({ email: 'Enter a valid email address.' });
      setAttempt((n) => n + 1);
      return;
    }
    setBusy(true);
    try {
      const res = await orgApi<{ sentTo: string; expiresInSeconds: number }>(
        'organizer/apply/code',
        { method: 'POST', body: { email: address }, signInFlow: true },
      );
      const minutes = Math.round(res.expiresInSeconds / 60);
      setSentTo(res.sentTo);
      setErrors({});
      setInfo(
        `${again ? 'We sent a new code' : 'We sent a 6-digit code'} to ${res.sentTo}. It works for ${minutes} minutes.`,
      );
      if (again) setCode('');
      setStep('details');
    } catch (err) {
      setMessage(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitDetails() {
    setMessage(null);
    const found = checkDetails(code, details, agree);
    setErrors(found);
    if (Object.keys(found).length) {
      setAttempt((n) => n + 1);
      return;
    }
    const trimmed = (v: string) => v.trim() || undefined;
    setBusy(true);
    try {
      const res = await orgApi<{ status: 'PENDING'; updated: boolean }>(
        'organizer/apply',
        {
          method: 'POST',
          signInFlow: true,
          body: {
            email: email.trim(),
            code: code.trim(),
            orgName: details.orgName.trim(),
            orgType: details.orgType,
            contactName: details.contactName.trim(),
            contactRole: trimmed(details.contactRole),
            phone: trimmed(details.phone),
            website: trimmed(details.website),
            city: trimmed(details.city),
            expectedParticipants: details.expectedParticipants.trim()
              ? Number(details.expectedParticipants.trim())
              : undefined,
            about: details.about.trim(),
            agree: true,
          },
        },
      );
      setUpdated(res.updated);
      setStep('done');
      topRef.current?.scrollIntoView({ block: 'start' });
    } catch (err) {
      setMessage(errorMessage(err));
      topRef.current?.scrollIntoView({ block: 'start' });
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    void (step === 'email' ? sendCode(false) : submitDetails());
  }

  function changeEmail() {
    setStep('email');
    setCode('');
    setInfo(null);
    setMessage(null);
    setErrors({});
  }

  if (step === 'done') {
    return (
      <div ref={topRef}>
        <FormMessage tone="success">
          {updated
            ? 'We’ve updated your application.'
            : 'Application received.'}{' '}
          We’ve emailed a copy to {email.trim()}. Our team reviews
          applications within a few working days. Once you’re approved, we’ll
          email you a link to choose your password for the organizer portal.
        </FormMessage>
      </div>
    );
  }

  return (
    <div ref={topRef} style={{ scrollMarginTop: 96 }}>
      <form ref={formRef} onSubmit={onSubmit} noValidate className="grid gap-4">
        {message ? <FormMessage tone="error">{message}</FormMessage> : null}
        {step === 'email' ? (
          <>
            <Field
              id="org-email"
              label="Your work email"
              hint="Use an address at your organization if you have one. We send a code to it."
              error={errors.email}
            >
              <Input
                type="email"
                autoComplete="email"
                inputMode="email"
                maxLength={160}
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (errors.email) setErrors({});
                }}
                required
              />
            </Field>
            <div>
              <Button
                variant="primary"
                type="submit"
                disabled={busy}
                className="w-full sm:w-auto"
              >
                {busy ? 'Sending…' : 'Email me a code'}
              </Button>
            </div>
          </>
        ) : (
          <>
            {info ? (
              <p className="t-small m-0 text-fg-2" role="status">
                {info}
              </p>
            ) : null}
            <p className="t-small m-0 text-fg-2">
              Applying as <b className="text-fg">{email.trim()}</b>.{' '}
              <span className={o.actions} style={{ display: 'inline-flex' }}>
                <button
                  type="button"
                  className={`${o.textButton} ${s.link}`}
                  onClick={changeEmail}
                  disabled={busy}
                >
                  Use a different email
                </button>
                <button
                  type="button"
                  className={`${o.textButton} ${s.link}`}
                  onClick={() => void sendCode(true)}
                  disabled={busy}
                >
                  Send a new code
                </button>
              </span>
            </p>
            <Field
              id="org-code"
              label="The 6-digit code"
              hint={sentTo ? `From the email we sent to ${sentTo}.` : undefined}
              error={errors.code}
            >
              <Input
                className={o.code}
                autoComplete="one-time-code"
                inputMode="numeric"
                maxLength={6}
                value={code}
                onChange={(e) => {
                  setCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                  if (errors.code) setErrors((x) => ({ ...x, code: undefined }));
                }}
                required
              />
            </Field>
            <Field
              id="org-name"
              label="Organization’s name"
              hint="As participants know it, e.g. the club and the institute."
              error={errors.orgName}
            >
              <Input
                maxLength={120}
                autoComplete="organization"
                value={details.orgName}
                onChange={(e) => set('orgName', e.target.value)}
                required
              />
            </Field>
            <Field
              id="org-type"
              label="What kind of organization"
              error={errors.orgType}
            >
              <Select
                value={details.orgType}
                onChange={(e) => set('orgType', e.target.value)}
                required
              >
                <option value="" disabled>
                  Choose one
                </option>
                {ORG_TYPES.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
            <div className={o.pair}>
              <Field
                id="org-contact"
                label="Your name"
                error={errors.contactName}
              >
                <Input
                  maxLength={80}
                  autoComplete="name"
                  value={details.contactName}
                  onChange={(e) => set('contactName', e.target.value)}
                  required
                />
              </Field>
              <Field
                id="org-role"
                label="Your role (optional)"
                hint="E.g. Head of the finance club."
                error={errors.contactRole}
              >
                <Input
                  maxLength={80}
                  autoComplete="organization-title"
                  value={details.contactRole}
                  onChange={(e) => set('contactRole', e.target.value)}
                />
              </Field>
            </div>
            <div className={o.pair}>
              <Field
                id="org-phone"
                label="Phone (optional)"
                error={errors.phone}
              >
                <Input
                  type="tel"
                  maxLength={20}
                  autoComplete="tel"
                  inputMode="tel"
                  value={details.phone}
                  onChange={(e) => set('phone', e.target.value)}
                />
              </Field>
              <Field id="org-city" label="City (optional)" error={errors.city}>
                <Input
                  maxLength={80}
                  autoComplete="address-level2"
                  value={details.city}
                  onChange={(e) => set('city', e.target.value)}
                />
              </Field>
            </div>
            <div className={o.pair}>
              <Field
                id="org-website"
                label="Website (optional)"
                error={errors.website}
              >
                <Input
                  type="url"
                  maxLength={200}
                  autoComplete="url"
                  inputMode="url"
                  placeholder="https://"
                  value={details.website}
                  onChange={(e) => set('website', e.target.value)}
                />
              </Field>
              <Field
                id="org-expected"
                label="Expected participants (optional)"
                error={errors.expectedParticipants}
              >
                <Input
                  inputMode="numeric"
                  maxLength={7}
                  value={details.expectedParticipants}
                  onChange={(e) =>
                    set(
                      'expectedParticipants',
                      e.target.value.replace(/\D/g, ''),
                    )
                  }
                />
              </Field>
            </div>
            <Field
              id="org-about"
              label="What you plan to host"
              hint="A sentence or two: the event, who takes part and roughly when."
              error={errors.about}
            >
              <Textarea
                maxLength={2000}
                value={details.about}
                onChange={(e) => set('about', e.target.value)}
                required
              />
            </Field>
            <div>
              <Checkbox
                id="org-agree"
                checked={agree}
                aria-invalid={errors.agree ? true : undefined}
                aria-describedby={errors.agree ? 'org-agree-error' : undefined}
                onChange={(e) => {
                  setAgree(e.target.checked);
                  if (errors.agree) {
                    setErrors((x) => ({ ...x, agree: undefined }));
                  }
                }}
                label={
                  <>
                    I accept the{' '}
                    <a
                      href="/organizer/terms"
                      target="_blank"
                      rel="noopener"
                      className={s.link}
                    >
                      organizer terms
                    </a>{' '}
                    for my organization.
                  </>
                }
              />
              {errors.agree ? (
                <p id="org-agree-error" className="t-meta mt-1 mb-0 text-danger">
                  {errors.agree}
                </p>
              ) : null}
            </div>
            <div>
              <Button
                variant="primary"
                type="submit"
                disabled={busy}
                className="w-full sm:w-auto"
              >
                {busy ? 'Sending…' : 'Send application'}
              </Button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}
