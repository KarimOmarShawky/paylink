import {
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useRef,
  type ReactElement,
  type ReactNode,
} from 'react';
import type { NavIcon } from '../lib/ux';

export const Logo = ({ compact = false }: { compact?: boolean }) => (
  <span className={`logo${compact ? ' compact' : ''}`} aria-label="PayLink">
    <svg viewBox="0 0 48 48" role="img" aria-hidden="true">
      <rect x="3" y="3" width="42" height="42" rx="13" fill="#0b2a4a" />
      <path d="M15 34V14h10.2c5 0 8.3 2.8 8.3 7s-3.3 7-8.3 7h-5.4v6H15Zm4.8-9.8h5c2.3 0 3.7-1.2 3.7-3.2s-1.4-3.2-3.7-3.2h-5v6.4Z" fill="#f4ead9" />
      <circle cx="34" cy="33" r="4" fill="#159a8c" />
    </svg>
    {!compact && <span>Pay<strong>Link</strong></span>}
  </span>
);

const ICON_PATHS: Record<NavIcon, ReactNode> = {
  home: <><path d="M4 11.5 12 4l8 7.5" /><path d="M6.5 10v9h11v-9" /><path d="M10 19v-5h4v5" /></>,
  wallet: <><rect x="3" y="6" width="18" height="13" rx="3" /><path d="M3 10h18" /><circle cx="16.5" cy="15" r="1" fill="currentColor" stroke="none" /></>,
  pay: <><rect x="5" y="3" width="14" height="18" rx="2" /><path d="M8.5 8h7M8.5 12h7M8.5 16h4" /></>,
  activity: <><path d="M4 12h4l2-6 4 12 2-6h4" /></>,
  bell: <><path d="M18 16H6c1.2-1.4 2-2.8 2-5a4 4 0 0 1 8 0c0 2.2.8 3.6 2 5Z" /><path d="M10 19a2.2 2.2 0 0 0 4 0" /></>,
  agent: <><circle cx="9" cy="8" r="3.5" /><path d="M3.5 20c.7-3.4 2.7-5 5.5-5s4.8 1.6 5.5 5" /><path d="m16 11 2 2 3.5-4" /></>,
  support: <><path d="M4 13a8 8 0 0 1 16 0" /><rect x="3" y="13" width="4" height="6" rx="2" /><rect x="17" y="13" width="4" height="6" rx="2" /><path d="M19 19c0 1.7-1.8 2.5-5 2.5" /></>,
  admin: <><path d="M12 3 5 6v5c0 4.6 2.8 8 7 10 4.2-2 7-5.4 7-10V6l-7-3Z" /><path d="m9 12 2 2 4-4" /></>,
  reports: <><path d="M5 20V10M12 20V4M19 20v-8" /></>,
};

export const Icon = ({ name }: { name: NavIcon }) => (
  <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {ICON_PATHS[name]}
  </svg>
);

export const PageHead = ({ eyebrow, title, description, action }: { eyebrow: string; title: string; description: string; action?: ReactNode }) => (
  <header className="page-head">
    <div>
      <p className="eyebrow">{eyebrow}</p>
      <h1>{title}</h1>
      <p className="page-description">{description}</p>
    </div>
    {action && <div className="page-action">{action}</div>}
  </header>
);

export const Card = ({ title, description, children, className = '', action }: {
  title?: string;
  description?: string;
  children: ReactNode;
  className?: string;
  action?: ReactNode;
}) => (
  <section className={`card ${className}`}>
    {(title || action) && (
      <div className="card-head">
        <div>
          {title && <h2>{title}</h2>}
          {description && <p>{description}</p>}
        </div>
        {action}
      </div>
    )}
    {children}
  </section>
);

export const State = ({ kind, message, action }: {
  kind: 'loading' | 'error' | 'empty' | 'success';
  message: string;
  action?: ReactNode;
}) => (
  <div className={`state ${kind}`} role={kind === 'error' ? 'alert' : 'status'} aria-live={kind === 'loading' ? 'polite' : undefined}>
    {kind === 'loading' && <span className="spinner" aria-hidden="true" />}
    <span>{message}</span>
    {action}
  </div>
);

export const Skeleton = ({ label = 'Loading' }: { label?: string }) => (
  <div className="skeleton" role="status" aria-label={label}>
    <span /><span /><span />
  </div>
);

export const Badge = ({ value }: { value: string }) => (
  <span className={`badge badge-${value.toLowerCase().replace(/[^a-z]+/g, '-')}`}>{value.replaceAll('_', ' ')}</span>
);

export const Field = ({ label, children, hint, error, required = false }: {
  label: string;
  children: ReactNode;
  hint?: string;
  error?: string;
  required?: boolean;
}) => {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  const control = isValidElement(children)
    ? cloneElement(children as ReactElement<Record<string, unknown>>, {
        id,
        'aria-describedby': describedBy,
        'aria-invalid': error ? true : undefined,
        required: required || (children.props as { required?: boolean }).required,
      })
    : children;
  return (
    <div className={`field${error ? ' has-error' : ''}`}>
      <label htmlFor={id}>{label}{required && <span aria-hidden="true"> *</span>}</label>
      {control}
      {hint && !error && <small id={hintId}>{hint}</small>}
      {error && <small id={errorId} className="field-error" role="alert">{error}</small>}
    </div>
  );
};

export const Tabs = <T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string; count?: number }>;
  onChange: (value: T) => void;
}) => (
  <div className="tabs" role="group" aria-label={label}>
    {options.map((option) => (
      <button
        key={option.value}
        type="button"
        aria-pressed={value === option.value}
        className={value === option.value ? 'active' : ''}
        onClick={() => onChange(option.value)}
      >
        {option.label}
        {option.count !== undefined && <span className="tab-count">{option.count}</span>}
      </button>
    ))}
  </div>
);

export const Stepper = ({ steps, current }: { steps: string[]; current: number }) => (
  <ol className="stepper" aria-label="Progress">
    {steps.map((step, index) => (
      <li key={step} className={index < current ? 'done' : index === current ? 'current' : ''} aria-current={index === current ? 'step' : undefined}>
        <span aria-hidden="true">{index < current ? '✓' : index + 1}</span>
        {step}
      </li>
    ))}
  </ol>
);

export interface ConfirmRequest {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  tone?: 'primary' | 'danger';
  onConfirm: () => void | Promise<void>;
}

export const ConfirmDialog = ({ request, busy, onCancel }: {
  request: ConfirmRequest | null;
  busy?: boolean;
  onCancel: () => void;
}) => {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (request && !dialog.open) dialog.showModal();
    if (!request && dialog.open) dialog.close();
  }, [request]);

  if (!request) return null;
  return (
    <dialog
      ref={ref}
      className="confirm-dialog"
      aria-labelledby="confirm-title"
      onCancel={(event) => { event.preventDefault(); if (!busy) onCancel(); }}
      onClick={(event) => { if (event.target === ref.current && !busy) onCancel(); }}
    >
      <form method="dialog" onSubmit={(event) => event.preventDefault()}>
        <h2 id="confirm-title">{request.title}</h2>
        <div className="confirm-body">{request.body}</div>
        <div className="confirm-actions">
          <button type="button" className="button ghost" disabled={busy} autoFocus onClick={onCancel}>Cancel</button>
          <button
            type="button"
            className={`button${request.tone === 'danger' ? ' danger' : ''}`}
            disabled={busy}
            onClick={() => void request.onConfirm()}
          >
            {busy ? 'Working…' : request.confirmLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
};

export const ProducedBy = () => (
  <footer className="produced">
    <span>Produced by</span>
    <strong>Karim Omar Shawkey Mahmoud</strong>
    <strong>Amal Hamdy Khedr Mohammed</strong>
    <strong>Omar Ragab</strong>
    <strong>Nada Nabil</strong>
  </footer>
);
