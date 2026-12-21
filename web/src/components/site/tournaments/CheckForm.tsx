import { Button } from '@/components/public/Button';
import { cn } from '@/lib/utils';
import s from './tournaments.module.css';

/**
 * Type a certificate's code to check it. A plain form (no client JS): it
 * opens /certificate?code=…, which sends on to the certificate's own page.
 */
export function CheckForm({
  value = '',
  problem,
  className,
}: {
  value?: string;
  /** What was wrong with the code just typed. */
  problem?: string;
  className?: string;
}) {
  return (
    <form action="/certificate" method="get" className={cn(s.checkForm, className)}>
      <div className="sv-field">
        <label htmlFor="cert-code" className="sv-field-label">
          Certificate code
        </label>
        <input
          id="cert-code"
          name="code"
          className={cn('sv-input', s.codeInput)}
          defaultValue={value}
          placeholder="7K2M-9QXR-4TWA"
          maxLength={40}
          required
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? 'cert-code-problem' : 'cert-code-hint'}
        />
        {problem ? (
          <p id="cert-code-problem" className="sv-form-err" role="alert">
            {problem}
          </p>
        ) : (
          <p id="cert-code-hint" className="t-meta text-fg-2">
            12 letters and numbers, at the bottom of the certificate.
          </p>
        )}
      </div>
      <Button variant="primary" type="submit">
        Check it
      </Button>
    </form>
  );
}
