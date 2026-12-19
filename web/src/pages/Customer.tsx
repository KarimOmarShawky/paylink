import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Card, ConfirmDialog, Field, PageHead, Skeleton, State, Stepper, Tabs, type ConfirmRequest } from '../components/ui';
import { asArray, dateTime, isMoney, money, text } from '../lib/format';
import type { JsonRecord, LedgerEntry, Payment } from '../lib/types';
import { useAsync } from '../lib/useAsync';
import { canExecutePayment, catalogBillerCode, catalogRowForBiller, catalogSelection, catalogServiceCode, catalogServiceCodes, nextBestAction, notificationFilterMatches, notificationStatusLabel, paymentFingerprint, type NotificationFilter } from '../lib/ux';
import { api } from '../services/api';
import { useAuth } from '../services/auth';

const firstName = (name?: string) => name?.trim().split(/\s+/)[0] || 'there';

export function Dashboard() {
  const { user } = useAuth();
  const balance = useAsync(() => api.balance(user!.id), [user?.id]);
  const history = useAsync(() => api.history(user!.id, 6), [user?.id]);
  const limits = useAsync(() => api.limits(), []);
  const action = nextBestAction(balance.data?.balance.available, balance.data?.balance.held);
  const dailyLimit = user?.verificationLevel === 'verified' ? limits.data?.verifiedDailyLimit : limits.data?.basicDailyLimit;

  return (
    <>
      <PageHead
        eyebrow="Money / Overview"
        title={`Hello, ${firstName(user?.fullName)}`}
        description="Start with your balance, then take the one action that makes sense next."
      />

      {balance.error && <State kind="error" message={balance.error} action={<button className="button small ghost" onClick={() => void balance.reload()}>Retry</button>} />}

      <section className="balance-hero" aria-label="Wallet summary">
        <div className="balance-main">
          <span>Available balance</span>
          <strong>{balance.loading ? 'Loading…' : money(balance.data?.balance.available)}</strong>
          <p>{action.reason}</p>
          <div className="button-row">
            <Link className="button light" to={action.to}>{action.label}</Link>
            {action.to !== '/app/wallet' && <Link className="button outline-light" to="/app/wallet">Top up</Link>}
          </div>
        </div>
        <dl className="balance-facts">
          <div><dt>Held</dt><dd>{balance.loading ? '…' : money(balance.data?.balance.held)}</dd><small>Reserved for payments in progress</small></div>
          <div><dt>Daily limit</dt><dd>{limits.loading ? '…' : money(dailyLimit)}</dd><small>{text(user?.verificationLevel, 'basic')} account</small></div>
          <div><dt>Single payment</dt><dd>{limits.loading ? '…' : `${money(limits.data?.minAmount)} – ${money(limits.data?.maxAmount)}`}</dd><small>Current admin limits</small></div>
        </dl>
      </section>

      <div className="dashboard-grid">
        <Card
          title="Recent money movement"
          description="The latest signed ledger entries. Held money is never hidden inside available balance."
          action={<Link className="text-link" to="/app/activity">View all activity</Link>}
        >
          {history.loading ? <Skeleton label="Loading recent activity" /> :
            history.error ? <State kind="error" message={history.error} action={<button className="button small ghost" onClick={() => void history.reload()}>Retry</button>} /> :
            !history.data?.length ? <State kind="empty" message="No wallet activity yet." action={<Link className="button small" to="/app/wallet">Top up wallet</Link>} /> :
            <LedgerTable rows={history.data} compact />}
        </Card>

        <Card title="What do you need?" description="Tasks are ordered by how often customers use them.">
          <nav className="task-list" aria-label="Customer tasks">
            <Link to="/app/pay"><span><strong>Pay a bill</strong><small>Preview fee, confirm total, then pay</small></span><span aria-hidden="true">→</span></Link>
            <Link to="/app/wallet"><span><strong>Top up wallet</strong><small>Add money by card or agent cash</small></span><span aria-hidden="true">→</span></Link>
            <Link to="/app/activity"><span><strong>Track or refund</strong><small>Open a payment by reference</small></span><span aria-hidden="true">→</span></Link>
            <Link to="/app/notifications"><span><strong>Notifications</strong><small>Payment and account updates</small></span><span aria-hidden="true">→</span></Link>
          </nav>
        </Card>
      </div>
    </>
  );
}

export function LedgerTable({ rows, compact = false }: { rows: LedgerEntry[]; compact?: boolean }) {
  return (
    <div className="table-wrap">
      <table>
        <caption className="sr-only">Ledger entries</caption>
        <thead><tr><th scope="col">Movement</th><th scope="col">Bucket</th><th scope="col" className="numeric">Amount</th><th scope="col">Date</th></tr></thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td data-label="Movement"><Badge value={row.type} />{!compact && row.reference && <small className="mono">{row.reference}</small>}</td>
              <td data-label="Bucket">{row.bucket}</td>
              <td data-label="Amount" className={`numeric ${Number(row.amount) < 0 ? 'negative' : 'positive'}`}>{money(row.amount)}</td>
              <td data-label="Date">{dateTime(row.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const TOP_UP_PRESETS = ['100.00', '200.00', '500.00', '1000.00'];

export function Wallet() {
  const { user } = useAuth();
  const balance = useAsync(() => api.balance(user!.id), [user?.id]);
  const history = useAsync(() => api.history(user!.id, 50), [user?.id]);
  const [amount, setAmount] = useState('500.00');
  const [method, setMethod] = useState('card');
  const [filter, setFilter] = useState('all');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);

  const rows = useMemo(() => (history.data ?? []).filter((row) => filter === 'all' || row.bucket === filter || row.type === filter), [history.data, filter]);
  const filters = useMemo(() => ['all', ...Array.from(new Set((history.data ?? []).flatMap((row) => [row.bucket, row.type])))], [history.data]);

  const executeTopUp = async () => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await api.topup(user!.id, amount, method);
      setConfirm(null);
      setMessage(`${money(amount)} was added to your available balance.`);
      await Promise.all([balance.reload(), history.reload()]);
    } catch (err) {
      setConfirm(null);
      setError(err instanceof Error ? err.message : 'Top-up failed. No money was added.');
    } finally {
      setBusy(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setMessage('');
    if (!isMoney(amount)) {
      setError('Enter an amount greater than zero with at most two decimals.');
      return;
    }
    setConfirm({
      title: 'Confirm wallet top-up',
      confirmLabel: `Top up ${money(amount)}`,
      body: (
        <dl className="details">
          <div><dt>Amount</dt><dd>{money(amount)}</dd></div>
          <div><dt>Method</dt><dd>{method === 'card' ? 'Card' : 'Agent cash'}</dd></div>
          <div><dt>New available balance</dt><dd>{money(Number(balance.data?.balance.available ?? 0) + Number(amount))}</dd></div>
        </dl>
      ),
      onConfirm: executeTopUp,
    });
  };

  return (
    <>
      <PageHead eyebrow="Money / Wallet" title="Wallet" description="Add money first, then review the ledger that proves every balance change." />
      {error && <State kind="error" message={error} />}
      {message && <State kind="success" message={message} />}

      <div className="wallet-layout">
        <Card title="Top up wallet" description="Choose an amount, review it, then confirm. Nothing is charged before confirmation." className="sticky-card">
          <div className="balance-pair">
            <div><span>Available</span><strong>{balance.loading ? '…' : money(balance.data?.balance.available)}</strong></div>
            <div><span>Held</span><strong>{balance.loading ? '…' : money(balance.data?.balance.held)}</strong></div>
          </div>
          <form onSubmit={submit} noValidate>
            <Field label="Amount (EGP)" required error={amount && !isMoney(amount) ? 'Use a positive amount with at most two decimals.' : undefined}>
              <input required inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </Field>
            <div className="preset-row" aria-label="Quick amounts">
              {TOP_UP_PRESETS.map((preset) => (
                <button key={preset} type="button" className={amount === preset ? 'chip active' : 'chip'} aria-pressed={amount === preset} onClick={() => setAmount(preset)}>
                  {money(preset)}
                </button>
              ))}
            </div>
            <Field label="Payment method" required hint={method === 'agent_cash' ? 'Use this only when an agent collected the cash.' : 'Card top-up is recorded immediately in the ledger.'}>
              <select value={method} onChange={(e) => setMethod(e.target.value)}>
                <option value="card">Card</option>
                <option value="agent_cash">Agent cash</option>
              </select>
            </Field>
            <button className="button full" disabled={busy || !isMoney(amount)}>Review top-up</button>
          </form>
        </Card>

        <Card
          title="Ledger history"
          description="Signed entries explain available and held balance. Filter by bucket or movement type."
          action={history.data?.length ? (
            <label className="compact-filter">
              <span className="sr-only">Filter ledger</span>
              <select value={filter} onChange={(e) => setFilter(e.target.value)}>
                {filters.map((item) => <option key={item} value={item}>{item === 'all' ? 'All movements' : item.replaceAll('_', ' ')}</option>)}
              </select>
            </label>
          ) : undefined}
        >
          {history.loading ? <Skeleton label="Loading ledger" /> :
            history.error ? <State kind="error" message={history.error} action={<button className="button small ghost" onClick={() => void history.reload()}>Retry</button>} /> :
            !history.data?.length ? <State kind="empty" message="No ledger entries yet. Your first top-up will appear here." /> :
            !rows.length ? <State kind="empty" message="No entries match this filter." action={<button className="button small ghost" onClick={() => setFilter('all')}>Show all</button>} /> :
            <LedgerTable rows={rows} />}
        </Card>
      </div>
      <ConfirmDialog request={confirm} busy={busy} onCancel={() => setConfirm(null)} />
    </>
  );
}

const catalogItems = (value: unknown): JsonRecord[] => {
  const rows = asArray<JsonRecord>(value);
  if (rows.length) return rows;
  const record = value as JsonRecord;
  return asArray<JsonRecord>(record?.billers ?? record?.catalog ?? record?.items);
};

const billerCode = (row: JsonRecord) => catalogBillerCode(row);
const billerName = (row: JsonRecord) => text(row.name ?? row.code ?? row.billerCode, 'Biller');
const serviceCode = (row: JsonRecord) => catalogServiceCode(row);

export function PayBill({ agentMode = false }: { agentMode?: boolean }) {
  const { user } = useAuth();
  const catalog = useAsync(() => api.catalog(), []);
  const balance = useAsync(() => api.balance(user!.id), [user?.id]);
  const [form, setForm] = useState({ billerCode: 'electroco', serviceCode: 'electricity', billReference: '', amount: '200.00' });
  const [preview, setPreview] = useState<JsonRecord | null>(null);
  const [previewFingerprint, setPreviewFingerprint] = useState<string | null>(null);
  const [result, setResult] = useState<Payment | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);

  const billers = useMemo(() => catalogItems(catalog.data), [catalog.data]);
  const selectedBiller = useMemo(() => catalogRowForBiller(billers, form.billerCode), [billers, form.billerCode]);
  const selectedServices = useMemo(() => selectedBiller ? catalogServiceCodes(selectedBiller) : [], [selectedBiller]);
  const serviceOptions = useMemo(() => selectedServices.map((value) => ({
    value,
    label: `${selectedBiller ? billerName(selectedBiller) : form.billerCode} · ${value}`,
  })), [form.billerCode, selectedBiller, selectedServices]);
  // Never send a stale biller/service pair: if the catalog knows this biller,
  // its service wins over whatever an older form state still contains.
  const effectiveForm = useMemo(() => selectedBiller ? {
    ...form,
    billerCode: catalogBillerCode(selectedBiller),
    serviceCode: selectedServices.includes(form.serviceCode) ? form.serviceCode : (selectedServices[0] ?? form.serviceCode),
  } : form, [form, selectedBiller, selectedServices]);

  useEffect(() => {
    if (selectedBiller && (form.billerCode !== effectiveForm.billerCode || form.serviceCode !== effectiveForm.serviceCode)) {
      setForm(effectiveForm);
    }
  }, [effectiveForm, form.billerCode, form.serviceCode, selectedBiller]);

  const fingerprint = paymentFingerprint(effectiveForm);
  const valid = Boolean(isMoney(effectiveForm.amount) && effectiveForm.billerCode.trim() && effectiveForm.serviceCode.trim() && effectiveForm.billReference.trim());
  const previewCurrent = previewFingerprint === fingerprint;
  const total = Number(preview?.totalAmount ?? preview?.total ?? Number(form.amount || 0) + Number(preview?.feeAmount ?? preview?.fee ?? 0));
  const available = Number(balance.data?.balance.available ?? 0);
  const insufficient = previewCurrent && Number.isFinite(total) && total > available;
  const step = result ? 2 : previewCurrent ? 1 : 0;

  const update = (key: keyof typeof form, value: string) => {
    if (key === 'billerCode') {
      const row = catalogRowForBiller(billers, value);
      if (row) {
        setForm({ ...form, ...catalogSelection(row) });
        setResult(null);
        setError('');
        return;
      }
    }
    setForm({ ...form, [key]: value });
    setResult(null);
    setError('');
  };
  const set = (key: keyof typeof form) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => update(key, event.target.value);

  const chooseBiller = (row: JsonRecord) => {
    const selection = catalogSelection(row);
    setForm({
      ...form,
      billerCode: selection.billerCode || form.billerCode,
      serviceCode: selection.serviceCode || form.serviceCode,
    });
    setResult(null);
    setError('');
  };

  const check = async () => {
    setError('');
    if (!valid) {
      setError('Complete the biller, service, bill reference and a valid amount before preview.');
      return;
    }
    setBusy('check');
    try {
      const [inquiry, fee] = await Promise.allSettled([
        api.inquiry(effectiveForm),
        api.calculateFee({ serviceType: effectiveForm.serviceCode, billerCode: effectiveForm.billerCode, amount: effectiveForm.amount, isAgentAssisted: agentMode }),
      ]);
      if (fee.status === 'rejected') throw fee.reason;
      setPreview({
        ...(inquiry.status === 'fulfilled' ? inquiry.value : {}),
        ...fee.value,
      });
      setPreviewFingerprint(fingerprint);
      if (inquiry.status === 'rejected') {
        setError('Bill inquiry could not confirm the reference, but the fee preview is current. Verify the reference before confirming.');
      }
    } catch (err) {
      setPreview(null);
      setPreviewFingerprint(null);
      setError(err instanceof Error ? err.message : 'Bill check failed. No money was held.');
    } finally {
      setBusy('');
    }
  };

  const executePayment = async () => {
    setBusy('pay');
    setError('');
    try {
      const payment = await api.pay(effectiveForm);
      setResult(payment);
      setConfirm(null);
      await balance.reload();
    } catch (err) {
      setConfirm(null);
      setError(err instanceof Error ? err.message : 'Payment failed. Check activity before trying again.');
    } finally {
      setBusy('');
    }
  };

  const requestPayment = (event: FormEvent) => {
    event.preventDefault();
    if (!canExecutePayment({ valid, previewFingerprint, currentFingerprint: fingerprint, busy: Boolean(busy) })) {
      setError('Preview the current bill and fee before paying. Changing any field requires a new preview.');
      return;
    }
    if (insufficient) {
      setError(`Available balance is ${money(available)}, but this payment needs ${money(total)}. Top up first.`);
      return;
    }
    setConfirm({
      title: agentMode ? 'Confirm agent-assisted payment' : 'Confirm bill payment',
      confirmLabel: `Hold and pay ${money(total)}`,
      body: (
        <>
          <p>PayLink will hold the total first, call the biller, then charge once or release the hold.</p>
          <dl className="details">
            <div><dt>Biller</dt><dd>{effectiveForm.billerCode} · {effectiveForm.serviceCode}</dd></div>
            <div><dt>Bill reference</dt><dd>{effectiveForm.billReference}</dd></div>
            <div><dt>Bill amount</dt><dd>{money(effectiveForm.amount)}</dd></div>
            <div><dt>Fee</dt><dd>{money(preview?.feeAmount ?? preview?.fee)}</dd></div>
            <div><dt>Total held</dt><dd>{money(total)}</dd></div>
            {agentMode && <div><dt>Commission if completed</dt><dd>{money(preview?.commissionAmount)}</dd></div>}
          </dl>
        </>
      ),
      onConfirm: executePayment,
    });
  };

  const resetForAnother = () => {
    setResult(null);
    setPreview(null);
    setPreviewFingerprint(null);
    setForm({ ...form, billReference: '' });
  };

  return (
    <>
      <PageHead
        eyebrow={agentMode ? 'Work queues / Agent desk' : 'Money / Pay a bill'}
        title={agentMode ? 'Agent-assisted payment' : 'Pay a bill'}
        description={agentMode
          ? 'Use the same safe flow: preview, confirm, hold, then settle. Commission is credited once only after completion.'
          : 'Preview first, confirm the exact total, then PayLink holds the money before calling the biller.'}
      />
      <Stepper steps={['Bill details', 'Preview and confirm', 'Result']} current={step} />
      {error && <State kind="error" message={error} />}

      <div className="pay-layout">
        <div className="stack">
          <Card title="1. Choose the biller" description="Pick from the active catalog when available. Codes stay visible so the payment is never ambiguous.">
            {catalog.loading ? <Skeleton label="Loading biller catalog" /> :
              catalog.error ? <State kind="error" message={catalog.error} action={<button className="button small ghost" onClick={() => void catalog.reload()}>Retry</button>} /> :
              !billers.length ? <State kind="empty" message="The catalog returned no displayable billers. Enter a known biller and service code below." /> :
              <div className="biller-grid">
                {billers.map((row, index) => {
                  const code = billerCode(row);
                  const selected = code.toLowerCase() === form.billerCode.toLowerCase();
                  return (
                    <button key={`${code}-${index}`} type="button" className={selected ? 'biller-card active' : 'biller-card'} aria-pressed={selected} onClick={() => chooseBiller(row)}>
                      <strong>{billerName(row)}</strong>
                      <span>{text(row.code ?? row.billerCode, '') || 'Code unavailable'}{serviceCode(row) ? ` · ${serviceCode(row)}` : ''}</span>
                    </button>
                  );
                })}
              </div>}
          </Card>

          <Card title="2. Enter bill details" description="Changing any field after preview locks payment until you preview again.">
            <form onSubmit={requestPayment} noValidate>
              <div className="form-grid">
                <Field label="Biller code" required>
                  <input required value={form.billerCode} onChange={set('billerCode')} list="billers" autoComplete="off" />
                </Field>
                <datalist id="billers">
                  {billers.map((row, index) => <option key={index} value={billerCode(row)}>{billerName(row)}</option>)}
                </datalist>
                <Field label="Service code" required hint="Set from the selected biller catalog service.">
                  {serviceOptions.length ? (
                    <select required value={form.serviceCode} onChange={set('serviceCode')}>
                      {serviceOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </select>
                  ) : (
                    <input required value={form.serviceCode} onChange={set('serviceCode')} autoComplete="off" />
                  )}
                </Field>
                <Field label="Bill reference" required hint="Meter, account or phone reference printed on the bill.">
                  <input required value={form.billReference} onChange={set('billReference')} placeholder="Enter bill reference" autoComplete="off" />
                </Field>
                <Field label="Bill amount (EGP)" required error={form.amount && !isMoney(form.amount) ? 'Use a positive amount with at most two decimals.' : undefined}>
                  <input required inputMode="decimal" value={form.amount} onChange={set('amount')} />
                </Field>
              </div>
              <div className="button-row form-actions">
                <button type="button" className="button ghost" disabled={!valid || Boolean(busy)} onClick={() => void check()}>
                  {busy === 'check' ? 'Checking bill…' : previewCurrent ? 'Preview again' : 'Preview bill and fee'}
                </button>
                <button className="button" disabled={!canExecutePayment({ valid, previewFingerprint, currentFingerprint: fingerprint, busy: Boolean(busy) }) || insufficient}>
                  {busy === 'pay' ? 'Paying…' : 'Review and pay'}
                </button>
              </div>
              {!previewCurrent && <p className="form-note">Payment unlocks after previewing the exact current bill.</p>}
              {insufficient && <State kind="error" message={`Available balance is ${money(available)}, but the total is ${money(total)}.`} action={<Link className="button small" to="/app/wallet">Top up wallet</Link>} />}
            </form>
          </Card>
        </div>

        <aside className="stack" aria-label="Payment summary">
          <Card title="Payment summary" description="This panel updates only from the latest preview." className="sticky-card summary-card">
            <div className="summary-balance">
              <span>Available balance</span>
              <strong>{balance.loading ? '…' : money(balance.data?.balance.available)}</strong>
              <small>Held {balance.loading ? '…' : money(balance.data?.balance.held)}</small>
            </div>
            {previewCurrent && preview ? (
              <dl className="details">
                <div><dt>Bill amount</dt><dd>{money(preview.billAmount ?? preview.amount ?? form.amount)}</dd></div>
                <div><dt>Service fee</dt><dd>{money(preview.feeAmount ?? preview.fee)}</dd></div>
                <div className="total-row"><dt>Total held</dt><dd>{money(total)}</dd></div>
                {agentMode && <div><dt>Commission if completed</dt><dd>{money(preview.commissionAmount)}</dd></div>}
              </dl>
            ) : (
              <State kind="empty" message={preview ? 'Details changed. Preview again to refresh the fee and total.' : 'Preview the bill to see fee and total held.'} />
            )}
          </Card>

          {result && (
            <Card title="3. Payment result" className="result-card">
              <div className="result-head"><Badge value={result.status} /><strong>{money(result.totalAmount)}</strong></div>
              <dl className="details">
                <div><dt>Reference</dt><dd className="mono">{result.reference}</dd></div>
                <div><dt>Bill</dt><dd>{result.billerCode} · {result.serviceCode} · {result.billReference}</dd></div>
                <div><dt>Fee</dt><dd>{money(result.feeAmount)}</dd></div>
                {result.failureReason && <div><dt>Reason</dt><dd>{result.failureReason}</dd></div>}
                {result.balance && <div><dt>Balance after</dt><dd>{money(result.balance.available)} available · {money(result.balance.held)} held</dd></div>}
              </dl>
              <div className="button-row">
                <Link className="button small" to="/app/activity">Track in activity</Link>
                <button type="button" className="button small ghost" onClick={resetForAnother}>Pay another bill</button>
              </div>
            </Card>
          )}
        </aside>
      </div>
      <ConfirmDialog request={confirm} busy={busy === 'pay'} onCancel={() => setConfirm(null)} />
    </>
  );
}

type ActivityTab = 'payment' | 'refunds' | 'ledger';

export function Activity() {
  const { user } = useAuth();
  const [tab, setTab] = useState<ActivityTab>('payment');
  const history = useAsync(() => api.history(user!.id, 50), [user?.id]);
  const refunds = useAsync(() => api.refunds(), []);
  const [reference, setReference] = useState('');
  const [payment, setPayment] = useState<Payment | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);

  const lookup = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setMessage('');
    setBusy(true);
    try {
      setPayment(await api.payment(reference.trim()));
    } catch (err) {
      setPayment(null);
      setError(err instanceof Error ? err.message : 'Payment lookup failed.');
    } finally {
      setBusy(false);
    }
  };

  const executeRefund = async () => {
    if (!payment) return;
    setBusy(true);
    setError('');
    try {
      await api.requestRefund(payment.id, reason);
      setConfirm(null);
      setMessage('Refund request submitted for review. If approved, the bill amount returns and PayLink keeps the service fee.');
      setTab('refunds');
      await refunds.reload();
    } catch (err) {
      setConfirm(null);
      setError(err instanceof Error ? err.message : 'Refund request failed.');
    } finally {
      setBusy(false);
    }
  };

  const requestRefund = () => {
    if (!payment) return;
    setConfirm({
      title: 'Request a refund?',
      confirmLabel: 'Submit refund request',
      body: (
        <>
          <p>This sends the payment for review. It does not move money immediately.</p>
          <dl className="details">
            <div><dt>Payment</dt><dd className="mono">{payment.reference}</dd></div>
            <div><dt>Bill amount</dt><dd>{money(payment.amount)}</dd></div>
            <div><dt>Service fee kept if approved</dt><dd>{money(payment.feeAmount)}</dd></div>
            <div><dt>Reason</dt><dd>{reason.trim() || 'No reason provided'}</dd></div>
          </dl>
        </>
      ),
      onConfirm: executeRefund,
    });
  };

  return (
    <>
      <PageHead
        eyebrow="Money / Activity"
        title="Activity"
        description="Track one payment, review refund requests, or inspect the full ledger. Each job has its own tab."
      />
      {error && <State kind="error" message={error} />}
      {message && <State kind="success" message={message} />}
      <Tabs
        label="Activity sections"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'payment', label: 'Find payment' },
          { value: 'refunds', label: 'Refunds', count: refunds.data?.length },
          { value: 'ledger', label: 'Ledger', count: history.data?.length },
        ]}
      />

      {tab === 'payment' && (
        <div className="activity-layout">
          <Card title="Find a payment" description="The backend has no list-my-payments endpoint yet, so payments open by reference.">
            <form onSubmit={lookup}>
              <Field label="Payment reference" required hint="Copy it from the payment result or notification.">
                <input required value={reference} onChange={(e) => setReference(e.target.value)} placeholder="pay_…" autoComplete="off" />
              </Field>
              <button className="button full" disabled={busy || !reference.trim()}>{busy ? 'Opening…' : 'Open payment'}</button>
            </form>
          </Card>

          <Card title="Payment detail" description="Status history shows exactly how the payment reached its current state.">
            {!payment ? <State kind="empty" message="Open a payment to see its amount, status history and refund eligibility." /> : (
              <div className="stack">
                <div className="result-head"><Badge value={payment.status} /><strong>{money(payment.totalAmount)}</strong></div>
                <dl className="details">
                  <div><dt>Reference</dt><dd className="mono">{payment.reference}</dd></div>
                  <div><dt>Bill</dt><dd>{payment.billerCode} · {payment.serviceCode} · {payment.billReference}</dd></div>
                  <div><dt>Bill amount</dt><dd>{money(payment.amount)}</dd></div>
                  <div><dt>Fee</dt><dd>{money(payment.feeAmount)}</dd></div>
                  <div><dt>Created</dt><dd>{dateTime(payment.createdAt)}</dd></div>
                  {payment.failureReason && <div><dt>Failure reason</dt><dd>{payment.failureReason}</dd></div>}
                </dl>
                {!!payment.history?.length && (
                  <ol className="timeline" aria-label="Payment status history">
                    {payment.history.map((item, index) => (
                      <li key={index}><Badge value={item.toStatus} /><span>{dateTime(item.createdAt)}{item.reason ? ` · ${item.reason}` : ''}</span></li>
                    ))}
                  </ol>
                )}
                {payment.status === 'completed' ? (
                  <div className="refund-box">
                    <h3>Need a refund?</h3>
                    <p>Support reviews the request. If approved, the bill amount returns; the service fee stays with PayLink.</p>
                    <Field label="Refund reason" hint="Optional, but a clear reason helps review.">
                      <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why should this payment be refunded?" />
                    </Field>
                    <button type="button" className="button ghost" disabled={busy} onClick={requestRefund}>Review refund request</button>
                  </div>
                ) : (
                  <State kind="empty" message="Refund requests are available only for completed payments." />
                )}
              </div>
            )}
          </Card>
        </div>
      )}

      {tab === 'refunds' && (
        <Card title="Refund requests" description="Pending means support review has not finished. Approved and rejected are final review outcomes.">
          {refunds.loading ? <Skeleton label="Loading refunds" /> :
            refunds.error ? <State kind="error" message={refunds.error} action={<button className="button small ghost" onClick={() => void refunds.reload()}>Retry</button>} /> :
            !refunds.data?.length ? <State kind="empty" message="No refund requests yet." action={<button className="button small" onClick={() => setTab('payment')}>Find a payment</button>} /> :
            <ul className="record-list">
              {refunds.data.map((refund) => (
                <li key={refund.id}>
                  <span><strong>{money(refund.amount)}</strong><small>{dateTime(refund.createdAt)}{refund.reason ? ` · ${refund.reason}` : ''}{refund.rejectionReason ? ` · ${refund.rejectionReason}` : ''}</small></span>
                  <Badge value={refund.status} />
                </li>
              ))}
            </ul>}
        </Card>
      )}

      {tab === 'ledger' && (
        <Card title="Ledger history" description="Every top-up, hold, charge, release, fee, commission and refund movement.">
          {history.loading ? <Skeleton label="Loading ledger" /> :
            history.error ? <State kind="error" message={history.error} action={<button className="button small ghost" onClick={() => void history.reload()}>Retry</button>} /> :
            !history.data?.length ? <State kind="empty" message="No ledger entries yet." action={<Link className="button small" to="/app/wallet">Top up wallet</Link>} /> :
            <LedgerTable rows={history.data} />}
        </Card>
      )}
      <ConfirmDialog request={confirm} busy={busy} onCancel={() => setConfirm(null)} />
    </>
  );
}

export function Notifications() {
  const { user } = useAuth();
  const notifications = useAsync(() => api.notifications(user!.id), [user?.id]);
  const [filter, setFilter] = useState<NotificationFilter>('all');
  const rows = asArray<JsonRecord>(notifications.data);
  const statusOf = (row: JsonRecord) => text(row.status ?? row.deliveryStatus, '').toLowerCase();
  const visible = rows.filter((row) => notificationFilterMatches(statusOf(row), filter));
  const count = (value: NotificationFilter) => rows.filter((row) => notificationFilterMatches(statusOf(row), value)).length;

  return (
    <>
      <PageHead
        eyebrow="Money / Notifications"
        title="Notifications"
        description="Payment and account updates, newest information first when the API provides it."
        action={<button className="button ghost" type="button" onClick={() => void notifications.reload()}>Refresh</button>}
      />
      <Tabs
        label="Notification filters"
        value={filter}
        onChange={setFilter}
        options={[
          { value: 'all', label: 'All', count: count('all') },
          { value: 'delivered', label: 'Delivered', count: count('delivered') },
          { value: 'pending', label: 'Pending', count: count('pending') },
          { value: 'failed', label: 'Failed', count: count('failed') },
        ]}
      />
      <Card>
        {notifications.loading ? <Skeleton label="Loading notifications" /> :
          notifications.error ? <State kind="error" message={notifications.error} action={<button className="button small ghost" onClick={() => void notifications.reload()}>Retry</button>} /> :
          !rows.length ? <State kind="empty" message="No notifications yet. Payment updates will appear here." /> :
          !visible.length ? <State kind="empty" message="No notifications match this filter." action={<button className="button small ghost" onClick={() => setFilter('all')}>Show all</button>} /> :
          <ul className="record-list notification-list">
            {visible.map((row, index) => (
              <li key={text(row.id, String(index))}>
                <span>
                  <strong>{text(row.subject ?? row.title ?? row.eventType ?? row.type ?? row.channel, 'Notification')}</strong>
                  <small>{text(row.message ?? row.body ?? row.channel ?? 'PayLink update')}</small>
                </span>
                <span className="record-meta">
                  {statusOf(row) && <Badge value={notificationStatusLabel(statusOf(row))} />}
                  <small>{dateTime(text(row.createdAt, ''))}</small>
                </span>
              </li>
            ))}
          </ul>}
      </Card>
    </>
  );
}
