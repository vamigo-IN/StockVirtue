'use client';

import { ArrowBigUp, Check, Eye, EyeOff, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

/**
 * The organizer sign-in screens' own parts (OrganizerAuthScreen frames
 * them): taller fields, a dark call-to-action, the two-step indicator.
 * The newsroom's sign-in at /admin keeps the plain card look.
 */

/** Text fields on the organizer sign-in screens. */
export const authField = 'h-11 rounded-xl bg-card px-3.5 text-[15px] md:text-[15px]';

/** The main button: ink on light, white on dark. */
export const authButton =
  'h-11 w-full rounded-xl bg-foreground text-[15px] font-semibold text-background shadow-sm hover:bg-foreground/85';

/** Notices above a form. */
export const authAlert = 'rounded-xl';

/** Where the sign-in is: 1 password, 2 the emailed code. */
export function SignInSteps({ step }: { step: 1 | 2 }) {
  const steps = ['Password', 'Email code'];
  return (
    <ol
      aria-label={`Sign-in, step ${step} of 2`}
      className="mb-8 flex items-center gap-3 text-xs font-medium"
    >
      {steps.map((label, i) => {
        const n = i + 1;
        const state = n < step ? 'done' : n === step ? 'current' : 'next';
        return (
          <li
            key={label}
            className="flex items-center gap-3"
            aria-current={state === 'current' ? 'step' : undefined}
          >
            {i > 0 && (
              <span
                aria-hidden
                className={cn('h-px w-8', n <= step ? 'bg-foreground/60' : 'bg-border')}
              />
            )}
            <span
              className={cn(
                'flex items-center gap-2',
                state === 'next' ? 'text-muted-foreground' : 'text-foreground',
              )}
            >
              <span
                className={cn(
                  'grid size-6 place-items-center rounded-full text-[11px] font-semibold',
                  state === 'done' && 'bg-primary text-primary-foreground',
                  state === 'current' && 'bg-foreground text-background',
                  state === 'next' && 'border text-muted-foreground',
                )}
              >
                {state === 'done' ? <Check className="size-3.5" aria-label="Done" /> : n}
              </span>
              {label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** A screen's heading and body: the page's h1, then the form. */
export function AuthPanel({
  icon: Icon,
  step,
  title,
  description,
  children,
}: {
  icon?: LucideIcon;
  step?: 1 | 2;
  title: React.ReactNode;
  description?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <section aria-labelledby="auth-title">
      {step && <SignInSteps step={step} />}
      {Icon && (
        <span className="mb-5 grid size-12 place-items-center rounded-2xl bg-linear-to-br from-primary/20 to-primary/5 ring-1 ring-primary/20">
          <Icon className="size-5 text-primary" aria-hidden />
        </span>
      )}
      <h1
        id="auth-title"
        className="font-display text-[1.75rem] leading-tight font-semibold tracking-tight text-balance"
      >
        {title}
      </h1>
      {description && (
        <div className="mt-2 text-[15px] leading-relaxed text-muted-foreground">
          {description}
        </div>
      )}
      {children && <div className="mt-7">{children}</div>}
    </section>
  );
}

/** A password field with show/hide and a Caps Lock warning. */
export function PasswordInput({
  className,
  onKeyDown,
  onKeyUp,
  onBlur,
  ...props
}: Omit<React.ComponentProps<'input'>, 'type'>) {
  const [shown, setShown] = useState(false);
  const [caps, setCaps] = useState(false);
  const readCaps = (e: React.KeyboardEvent<HTMLInputElement>) =>
    setCaps(e.getModifierState('CapsLock'));
  return (
    <div>
      <div className="relative">
        <Input
          {...props}
          type={shown ? 'text' : 'password'}
          // Edge adds its own reveal button: one eye is enough.
          className={cn(
            authField,
            'pr-12 [&::-ms-clear]:hidden [&::-ms-reveal]:hidden',
            className,
          )}
          onKeyDown={(e) => {
            readCaps(e);
            onKeyDown?.(e);
          }}
          onKeyUp={(e) => {
            readCaps(e);
            onKeyUp?.(e);
          }}
          onBlur={(e) => {
            setCaps(false);
            onBlur?.(e);
          }}
        />
        <button
          type="button"
          onClick={() => setShown((s) => !s)}
          aria-label={shown ? 'Hide password' : 'Show password'}
          aria-pressed={shown}
          disabled={props.disabled}
          className="absolute inset-y-0 right-0 grid w-12 place-items-center rounded-r-xl text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-50"
        >
          {shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      </div>
      {caps && (
        <p className="mt-1.5 flex items-center gap-1 text-xs font-medium text-warning">
          <ArrowBigUp className="size-3.5" aria-hidden /> Caps Lock is on
        </p>
      )}
    </div>
  );
}

const CODE_LENGTH = 6;

/**
 * The emailed code as six boxes. One real field sits over them, so typing,
 * pasting, the phone's number pad and one-time-code autofill all work as
 * in a plain field; the boxes only show what it holds.
 */
export function CodeInput({
  id,
  value,
  onChange,
  disabled,
  autoFocus,
  describedBy,
}: {
  id: string;
  value: string;
  onChange: (raw: string) => void;
  disabled?: boolean;
  autoFocus?: boolean;
  describedBy?: string;
}) {
  const [focused, setFocused] = useState(false);
  const at = Math.min(value.length, CODE_LENGTH - 1);
  return (
    <div className="relative">
      <input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="\d{6}"
        maxLength={CODE_LENGTH}
        autoFocus={autoFocus}
        disabled={disabled}
        aria-describedby={describedBy}
        spellCheck={false}
        className="absolute inset-0 z-10 size-full cursor-text rounded-xl border-0 bg-transparent font-mono text-transparent caret-transparent outline-none selection:bg-transparent disabled:cursor-not-allowed"
      />
      <div aria-hidden className="grid grid-cols-6 gap-2">
        {Array.from({ length: CODE_LENGTH }, (_, i) => {
          const digit = value[i] ?? '';
          const active = focused && !disabled && i === at && value.length < CODE_LENGTH;
          return (
            <div
              key={i}
              className={cn(
                'grid h-14 place-items-center rounded-xl border bg-card font-mono text-2xl font-semibold shadow-xs transition-[border-color,box-shadow]',
                active
                  ? 'border-foreground ring-[3px] ring-ring/40'
                  : digit
                    ? 'border-foreground/35'
                    : 'border-input',
                disabled && 'opacity-50',
              )}
            >
              {digit ||
                (active && (
                  <span className="h-6 w-0.5 rounded-full bg-foreground motion-safe:animate-pulse" />
                ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
