import { useId, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { Field, Logo, ProducedBy, State, Stepper } from '../components/ui';
import { useAuth } from '../services/auth';

const journey = [
  { title: 'Preview', body: 'See the bill, fee and exact total before any money moves.' },
  { title: 'Hold', body: 'PayLink reserves the total in your wallet, then calls the biller.' },
  { title: 'Settle or release', body: 'Success charges once. Failure releases the hold back to available balance.' },
];

const capabilities = [
  'Available and held wallet balance',
  'Ledger history for every money movement',
  'Refunds and payment notifications',
  'Dynamic limits and daily totals',
];

export function Landing() {
  const { user } = useAuth();
  if (user) return <Navigate to="/app" replace />;
  return (
    <main className="landing">
      <nav className="topbar" aria-label="Public">
        <Logo />
        <div className="topbar-links" aria-label="Product">
          <a href="#how-it-works">How it works</a>
          <a href="#wallet-control">Wallet</a>
          <a href="#wallet-control">Control</a>
        </div>
        <div>
          <Link className="button ghost" to="/login">Log in</Link>
          <Link className="button" to="/register">Create account</Link>
        </div>
      </nav>

      <section className="hero">
        <div className="hero-copy">
          <p className="eyebrow">Wallet · Bills · Control</p>
          <h1>Know the total before your money moves.</h1>
          <p>PayLink previews the fee, holds the exact total, calls the biller, then charges once or releases the hold. Every step stays visible in your ledger.</p>
          <div className="hero-actions">
            <Link className="button large" to="/register">Create free account</Link>
            <Link className="button ghost large" to="/login">I already have an account</Link>
          </div>
          <ul className="trust-list" id="wallet-control">
            {capabilities.map((item) => <li key={item}><span aria-hidden="true">✓</span>{item}</li>)}
          </ul>
        </div>

        <div className="hero-panel" id="how-it-works" aria-label="How a PayLink payment works">
          <div className="preview-receipt" aria-label="Example bill preview">
            <div className="preview-head">
              <span>Bill preview</span>
              <strong>ElectroCo</strong>
            </div>
            <dl>
              <div><dt>Electricity bill</dt><dd>200.00 EGP</dd></div>
              <div><dt>Service fee</dt><dd>2.50 EGP</dd></div>
              <div className="preview-total"><dt>Total to hold</dt><dd>202.50 EGP</dd></div>
            </dl>
            <p><span aria-hidden="true">●</span> Preview locked before payment</p>
          </div>
          <p className="eyebrow">How payment works</p>
          <h2>Three visible steps</h2>
          <ol className="journey-list">
            {journey.map((step, index) => (
              <li key={step.title}>
                <span aria-hidden="true">{index + 1}</span>
                <div><strong>{step.title}</strong><p>{step.body}</p></div>
              </li>
            ))}
          </ol>
          <div className="safety-note">
            <strong>No surprise charge</strong>
            <span>The pay button stays locked until the current bill and fee have been previewed.</span>
          </div>
        </div>
      </section>
      <ProducedBy />
    </main>
  );
}

function PasswordField({ value, onChange, autoComplete, hint }: {
  value: string;
  onChange: (value: string) => void;
  autoComplete: string;
  hint?: string;
}) {
  const [visible, setVisible] = useState(false);
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <div className="field">
      <label htmlFor={id}>Password <span aria-hidden="true">*</span></label>
      <span className="password-control">
        <input
          id={id}
          aria-describedby={hintId}
          required
          type={visible ? 'text' : 'password'}
          autoComplete={autoComplete}
          minLength={autoComplete === 'new-password' ? 8 : undefined}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        <button type="button" className="text-button" aria-pressed={visible} onClick={() => setVisible(!visible)}>
          {visible ? 'Hide' : 'Show'}
        </button>
      </span>
      {hint && <small id={hintId}>{hint}</small>}
    </div>
  );
}

export function Login() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await login(email.trim(), password);
      navigate('/app');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed. Check your email and password.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="auth-page">
      <section className="auth-card" aria-labelledby="login-title">
        <Link to="/" aria-label="Back to PayLink home"><Logo /></Link>
        <h1 id="login-title">Welcome back</h1>
        <p>Log in to your wallet, payments and notifications.</p>
        {error && <State kind="error" message={error} />}
        <form onSubmit={submit} noValidate={false}>
          <Field label="Email" required>
            <input type="email" required autoComplete="email" placeholder="name@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <PasswordField value={password} onChange={setPassword} autoComplete="current-password" />
          <button className="button large full" disabled={busy}>{busy ? 'Logging in…' : 'Log in'}</button>
        </form>
        <p className="auth-switch">New to PayLink? <Link to="/register">Create an account</Link></p>
      </section>
      <ProducedBy />
    </main>
  );
}

export function Register() {
  const { register, login } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState({ nationalId: '', fullName: '', phoneNumber: '', email: '', password: '' });
  const [errors, setErrors] = useState<Partial<Record<keyof typeof form, string>>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const set = (key: keyof typeof form) => (event: React.ChangeEvent<HTMLInputElement>) => {
    setForm({ ...form, [key]: event.target.value });
    setErrors({ ...errors, [key]: undefined });
  };

  const validate = () => {
    const next: Partial<Record<keyof typeof form, string>> = {};
    if (form.fullName.trim().length < 3) next.fullName = 'Enter your full legal name.';
    if (!/^\d{14}$/.test(form.nationalId.trim())) next.nationalId = 'National ID must be 14 digits.';
    if (!/^\+?[0-9\s-]{10,15}$/.test(form.phoneNumber.trim())) next.phoneNumber = 'Enter a valid phone number.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) next.email = 'Enter a valid email address.';
    if (form.password.length < 8) next.password = 'Use at least 8 characters.';
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (!validate()) return;
    setBusy(true);
    try {
      const body = { ...form, fullName: form.fullName.trim(), email: form.email.trim() };
      await register(body);
      await login(body.email, form.password);
      navigate('/app');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed. Review your details and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="auth-page">
      <section className="auth-card wide" aria-labelledby="register-title">
        <Link to="/" aria-label="Back to PayLink home"><Logo /></Link>
        <h1 id="register-title">Create your account</h1>
        <p>One account creates your customer profile and empty wallet. You can top up after registration.</p>
        <Stepper steps={['Your details', 'Wallet created', 'Top up and pay']} current={0} />
        {error && <State kind="error" message={error} />}
        <form className="form-grid" onSubmit={submit} noValidate>
          <Field label="Full name" required error={errors.fullName}>
            <input required autoComplete="name" value={form.fullName} onChange={set('fullName')} />
          </Field>
          <Field label="National ID" required hint="14 digits, used to identify the account owner." error={errors.nationalId}>
            <input required inputMode="numeric" autoComplete="off" maxLength={14} value={form.nationalId} onChange={set('nationalId')} />
          </Field>
          <Field label="Phone number" required error={errors.phoneNumber}>
            <input required autoComplete="tel" inputMode="tel" value={form.phoneNumber} onChange={set('phoneNumber')} />
          </Field>
          <Field label="Email" required error={errors.email}>
            <input required type="email" autoComplete="email" placeholder="name@example.com" value={form.email} onChange={set('email')} />
          </Field>
          <div className="form-span">
            <PasswordField value={form.password} onChange={(value) => { setForm({ ...form, password: value }); setErrors({ ...errors, password: undefined }); }} autoComplete="new-password" hint={errors.password ?? 'Use at least 8 characters you do not reuse elsewhere.'} />
          </div>
          <button className="button large full" disabled={busy}>{busy ? 'Creating account…' : 'Create account and wallet'}</button>
        </form>
        <p className="auth-switch">Already registered? <Link to="/login">Log in</Link></p>
      </section>
      <ProducedBy />
    </main>
  );
}
