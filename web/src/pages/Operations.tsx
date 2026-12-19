import { useMemo, useState, type FormEvent } from 'react';
import { Badge, Card, ConfirmDialog, Field, PageHead, Skeleton, State, Tabs, type ConfirmRequest } from '../components/ui';
import { asArray, dateTime, isMoney, money, text } from '../lib/format';
import type { JsonRecord, Limits, Payment, User } from '../lib/types';
import { useAsync } from '../lib/useAsync';
import { api } from '../services/api';

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date());
const titleCase = (value: string) => value.replace(/([A-Z])/g, ' $1').replace(/^./, (letter) => letter.toUpperCase());

function MetricGrid({ data }: { data: JsonRecord | null }) {
  if (!data) return <State kind="empty" message="No totals returned for this date." />;
  const entries = Object.entries(data).filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value));
  if (!entries.length) return <details className="raw-details"><summary>View raw API response</summary><pre className="json">{JSON.stringify(data, null, 2)}</pre></details>;
  return (
    <>
      <dl className="metric-grid">
        {entries.map(([key, value]) => (
          <div key={key}>
            <dt>{titleCase(key)}</dt>
            <dd>{/amount|fee|commission|total|revenue/i.test(key) && Number.isFinite(Number(value)) ? money(value) : text(value)}</dd>
          </div>
        ))}
      </dl>
      <details className="raw-details"><summary>View raw API response</summary><pre className="json">{JSON.stringify(data, null, 2)}</pre></details>
    </>
  );
}

const RecordList = ({ rows, empty }: { rows: JsonRecord[]; empty: string }) => !rows.length
  ? <State kind="empty" message={empty} />
  : (
    <ul className="record-list">
      {rows.map((row, index) => (
        <li key={text(row.id, String(index))}>
          <span>
            <strong>{text(row.name ?? row.code ?? row.billerCode ?? row.action ?? row.reference ?? row.id)}</strong>
            <small>{text(row.serviceType ?? row.entityReference ?? row.settlementDate ?? row.status ?? row.channel)}</small>
          </span>
          <span className="record-meta">
            {row.amount !== undefined ? <strong>{money(row.amount)}</strong> : <small>{row.createdAt ? dateTime(text(row.createdAt)) : text(row.isActive)}</small>}
          </span>
        </li>
      ))}
    </ul>
  );

type AdminTab = 'limits' | 'fees' | 'billers';

export function Admin() {
  const [tab, setTab] = useState<AdminTab>('limits');
  const limits = useAsync(() => api.limits(), []);
  const totals = useAsync(() => api.dailyTotals(today()), []);
  const rules = useAsync(() => api.feeRules(), []);
  const promotions = useAsync(() => api.promotions(), []);
  const billers = useAsync(() => api.billers(), []);
  const [form, setForm] = useState<Partial<Limits>>({});
  const [date, setDate] = useState(today());
  const [promo, setPromo] = useState({ billerCode: 'electroco', serviceType: 'electricity', startAt: '', endAt: '' });
  const [biller, setBiller] = useState({ code: '', name: '' });
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const current = { ...limits.data, ...form } as Limits;
  const limitsDirty = Object.keys(form).length > 0;
  const limitsValid = [current.minAmount, current.maxAmount, current.basicDailyLimit, current.verifiedDailyLimit].every((value) => value && isMoney(value))
    && Number(current.minAmount) <= Number(current.maxAmount)
    && Number(current.basicDailyLimit) <= Number(current.verifiedDailyLimit);

  const run = async (action: () => Promise<void>, success: string) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await action();
      setConfirm(null);
      setMessage(success);
    } catch (err) {
      setConfirm(null);
      setError(err instanceof Error ? err.message : 'Action failed. Nothing was changed.');
    } finally {
      setBusy(false);
    }
  };

  const requestSaveLimits = (event: FormEvent) => {
    event.preventDefault();
    if (!limitsValid) {
      setError('Limits must be positive money values. Minimum cannot exceed maximum, and basic daily limit cannot exceed verified daily limit.');
      return;
    }
    setConfirm({
      title: 'Apply new transaction limits?',
      confirmLabel: 'Apply limits now',
      body: (
        <>
          <p>New payments will use these values immediately. Existing payments do not change.</p>
          <dl className="details">
            <div><dt>Minimum payment</dt><dd>{money(current.minAmount)}</dd></div>
            <div><dt>Maximum payment</dt><dd>{money(current.maxAmount)}</dd></div>
            <div><dt>Basic daily limit</dt><dd>{money(current.basicDailyLimit)}</dd></div>
            <div><dt>Verified daily limit</dt><dd>{money(current.verifiedDailyLimit)}</dd></div>
          </dl>
        </>
      ),
      onConfirm: () => run(async () => { await api.updateLimits(form); setForm({}); await limits.reload(); }, 'Limits updated and applied to new payments immediately.'),
    });
  };

  const loadTotals = async () => {
    setError('');
    try {
      totals.setData(await api.dailyTotals(date));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Daily totals failed.');
    }
  };

  const requestPromo = (event: FormEvent) => {
    event.preventDefault();
    if (!promo.startAt || !promo.endAt || new Date(promo.endAt) <= new Date(promo.startAt)) {
      setError('Promotion end must be after its start.');
      return;
    }
    setConfirm({
      title: 'Create zero-fee promotion?',
      confirmLabel: 'Create promotion',
      body: <p>{promo.billerCode} · {promo.serviceType || 'all services'} will charge zero fee from {dateTime(promo.startAt)} to {dateTime(promo.endAt)}.</p>,
      onConfirm: () => run(async () => {
        await api.createPromotion({ ...promo, startAt: new Date(promo.startAt).toISOString(), endAt: new Date(promo.endAt).toISOString() });
        await promotions.reload();
      }, 'Zero-fee promotion created.'),
    });
  };

  const requestBiller = (event: FormEvent) => {
    event.preventDefault();
    setConfirm({
      title: 'Create biller?',
      confirmLabel: 'Create biller',
      body: <p><strong>{biller.name}</strong> will be added with code <strong>{biller.code}</strong>. Services and input fields still need their detailed setup.</p>,
      onConfirm: () => run(async () => {
        await api.createBiller({ code: biller.code.trim(), name: biller.name.trim() });
        setBiller({ code: '', name: '' });
        await billers.reload();
      }, 'Biller created.'),
    });
  };

  const requestToggleRule = (rule: JsonRecord) => {
    const activating = !rule.isActive;
    setConfirm({
      title: activating ? 'Activate fee rule?' : 'Deactivate fee rule?',
      confirmLabel: activating ? 'Activate rule' : 'Deactivate rule',
      tone: activating ? 'primary' : 'danger',
      body: <p>{text(rule.serviceType)} · {text(rule.billerCode, 'all billers')} will {activating ? 'start' : 'stop'} applying to new fee calculations.</p>,
      onConfirm: () => run(async () => {
        await api.updateFeeRule(text(rule.id), { isActive: activating });
        await rules.reload();
      }, `Fee rule ${activating ? 'activated' : 'deactivated'}.`),
    });
  };

  return (
    <>
      <PageHead eyebrow="Control / Administration" title="Administration" description="Change system controls in the order operators need them: limits and totals, fees, then catalog." />
      {error && <State kind="error" message={error} />}
      {message && <State kind="success" message={message} />}
      <Tabs
        label="Administration sections"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'limits', label: 'Limits & totals' },
          { value: 'fees', label: 'Fees & promotions', count: rules.data?.length },
          { value: 'billers', label: 'Billers', count: asArray<JsonRecord>(billers.data).length },
        ]}
      />

      {tab === 'limits' && (
        <div className="grid two">
          <Card title="Transaction limits" description="Edits apply to new payments immediately after confirmation and are audit-logged.">
            {limits.loading ? <Skeleton label="Loading limits" /> :
              limits.error ? <State kind="error" message={limits.error} action={<button className="button small ghost" onClick={() => void limits.reload()}>Retry</button>} /> :
              <form className="form-grid" onSubmit={requestSaveLimits} noValidate>
                {(['minAmount', 'maxAmount', 'basicDailyLimit', 'verifiedDailyLimit'] as const).map((key) => (
                  <Field key={key} label={`${titleCase(key)} (EGP)`} required error={current[key] && !isMoney(current[key]) ? 'Positive money value required.' : undefined}>
                    <input inputMode="decimal" value={current[key] ?? ''} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
                  </Field>
                ))}
                <div className="button-row form-span">
                  <button className="button" disabled={!limitsDirty || !limitsValid || busy}>Review limit changes</button>
                  {limitsDirty && <button type="button" className="button ghost" onClick={() => setForm({})}>Discard edits</button>}
                </div>
                {!limitsValid && <p className="form-note form-span">Minimum ≤ maximum and basic daily ≤ verified daily.</p>}
              </form>}
          </Card>

          <Card title="Daily totals" description="Payments, fees, commissions and failures for one Cairo business day.">
            <div className="inline-form">
              <Field label="Date"><input type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} /></Field>
              <button className="button ghost" type="button" onClick={() => void loadTotals()}>Load date</button>
            </div>
            {totals.loading ? <Skeleton label="Loading daily totals" /> :
              totals.error ? <State kind="error" message={totals.error} action={<button className="button small ghost" onClick={() => void totals.reload()}>Retry</button>} /> :
              <MetricGrid data={totals.data} />}
          </Card>
        </div>
      )}

      {tab === 'fees' && (
        <div className="grid two">
          <Card title="Fee rules" description="Activate or deactivate rules for new calculations. Existing payments keep their snapshot.">
            {rules.loading ? <Skeleton label="Loading fee rules" /> :
              rules.error ? <State kind="error" message={rules.error} action={<button className="button small ghost" onClick={() => void rules.reload()}>Retry</button>} /> :
              !rules.data?.length ? <State kind="empty" message="No fee rules returned." /> :
              <ul className="record-list">
                {rules.data.map((rule) => (
                  <li key={text(rule.id)}>
                    <span>
                      <strong>{text(rule.serviceType)} · {text(rule.billerCode, 'all billers')}</strong>
                      <small>{text(rule.feeModel)} · commission {text(rule.commissionRate)}</small>
                    </span>
                    <span className="record-actions">
                      <Badge value={rule.isActive ? 'active' : 'inactive'} />
                      <button className="button small ghost" type="button" disabled={busy} onClick={() => requestToggleRule(rule)}>
                        {rule.isActive ? 'Deactivate' : 'Activate'}
                      </button>
                    </span>
                  </li>
                ))}
              </ul>}
          </Card>

          <Card title="Zero-fee promotion" description="Create a time-boxed promotion, then confirm its exact window.">
            <form onSubmit={requestPromo}>
              <div className="form-grid">
                <Field label="Biller code" required><input required value={promo.billerCode} onChange={(e) => setPromo({ ...promo, billerCode: e.target.value })} /></Field>
                <Field label="Service type" hint="Leave blank only if the API treats it as all services."><input value={promo.serviceType} onChange={(e) => setPromo({ ...promo, serviceType: e.target.value })} /></Field>
                <Field label="Starts" required><input required type="datetime-local" value={promo.startAt} onChange={(e) => setPromo({ ...promo, startAt: e.target.value })} /></Field>
                <Field label="Ends" required><input required type="datetime-local" value={promo.endAt} onChange={(e) => setPromo({ ...promo, endAt: e.target.value })} /></Field>
              </div>
              <button className="button full" disabled={busy}>Review promotion</button>
            </form>
            <h3 className="subhead">Existing promotions</h3>
            {promotions.loading ? <Skeleton label="Loading promotions" /> :
              promotions.error ? <State kind="error" message={promotions.error} /> :
              <RecordList rows={promotions.data ?? []} empty="No promotions." />}
          </Card>
        </div>
      )}

      {tab === 'billers' && (
        <div className="grid two">
          <Card title="Biller catalog" description="Billers returned by the admin catalog endpoint.">
            {billers.loading ? <Skeleton label="Loading billers" /> :
              billers.error ? <State kind="error" message={billers.error} action={<button className="button small ghost" onClick={() => void billers.reload()}>Retry</button>} /> :
              <RecordList rows={asArray<JsonRecord>(billers.data)} empty="No billers returned." />}
          </Card>
          <Card title="Create biller" description="Create the biller identity first. Service and input-field forms are a later admin increment.">
            <form onSubmit={requestBiller}>
              <Field label="Biller code" required hint="Stable lowercase code used by payments, for example electroco.">
                <input required pattern="[a-z0-9_-]+" value={biller.code} onChange={(e) => setBiller({ ...biller, code: e.target.value.toLowerCase() })} />
              </Field>
              <Field label="Display name" required>
                <input required value={biller.name} onChange={(e) => setBiller({ ...biller, name: e.target.value })} />
              </Field>
              <button className="button full" disabled={busy || !biller.code.trim() || !biller.name.trim()}>Review biller</button>
            </form>
            <State kind="empty" message="Detailed service and input-field administration is not exposed in this frontend yet." />
          </Card>
        </div>
      )}
      <ConfirmDialog request={confirm} busy={busy} onCancel={() => setConfirm(null)} />
    </>
  );
}

type SupportTab = 'queue' | 'lookup';

export function Support() {
  const [tab, setTab] = useState<SupportTab>('queue');
  const refunds = useAsync(() => api.refunds('pending'), []);
  const undelivered = useAsync(() => api.undelivered(), []);
  const [userId, setUserId] = useState('');
  const [foundUser, setFoundUser] = useState<User | null>(null);
  const [reference, setReference] = useState('');
  const [payment, setPayment] = useState<Payment | null>(null);
  const [userReason, setUserReason] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const undeliveredRows = asArray<JsonRecord>(undelivered.data);

  const run = async (action: () => Promise<unknown>, success: string) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await action();
      setConfirm(null);
      setMessage(success);
      return result;
    } catch (err) {
      setConfirm(null);
      setError(err instanceof Error ? err.message : 'Action failed. Nothing was changed.');
      return null;
    } finally {
      setBusy(false);
    }
  };

  const requestReview = (id: string, amount: string, status: 'approved' | 'rejected') => {
    if (status === 'rejected' && !refundReason.trim()) {
      setError('Enter a rejection reason before rejecting a refund.');
      return;
    }
    setConfirm({
      title: status === 'approved' ? 'Approve refund?' : 'Reject refund?',
      confirmLabel: status === 'approved' ? 'Approve refund' : 'Reject refund',
      tone: status === 'approved' ? 'primary' : 'danger',
      body: (
        <p>
          {status === 'approved'
            ? `${money(amount)} bill amount will be returned. PayLink keeps the service fee.`
            : `The customer will see this rejection reason: ${refundReason.trim()}`}
        </p>
      ),
      onConfirm: async () => {
        await run(() => api.reviewRefund(id, status === 'approved' ? { status } : { status, rejectionReason: refundReason.trim() }), `Refund ${status}.`);
        await refunds.reload();
      },
    });
  };

  const requestUserAction = (action: 'upgrade' | 'block' | 'unblock') => {
    if (!foundUser) return;
    if (action === 'block' && !userReason.trim()) {
      setError('Enter a block reason first. It belongs in the audit trail.');
      return;
    }
    const labels = { upgrade: 'Upgrade user', block: 'Block user', unblock: 'Unblock user' };
    setConfirm({
      title: `${labels[action]}?`,
      confirmLabel: labels[action],
      tone: action === 'block' ? 'danger' : 'primary',
      body: <p>{foundUser.fullName} · {foundUser.email}{action === 'block' ? ` will be blocked for: ${userReason.trim()}` : ''}</p>,
      onConfirm: async () => {
        const result = await run(
          () => action === 'upgrade' ? api.upgradeUser(foundUser.id) : action === 'block' ? api.blockUser(foundUser.id, userReason.trim()) : api.unblockUser(foundUser.id),
          `User ${action === 'upgrade' ? 'upgraded' : action === 'block' ? 'blocked' : 'unblocked'}.`,
        );
        if (result) setFoundUser(result as User);
      },
    });
  };

  const requestResolve = (outcome: 'completed' | 'failed') => {
    if (!payment) return;
    setConfirm({
      title: outcome === 'completed' ? 'Resolve as completed?' : 'Resolve as failed?',
      confirmLabel: outcome === 'completed' ? 'Charge held total' : 'Release hold',
      tone: outcome === 'completed' ? 'primary' : 'danger',
      body: (
        <p>
          Payment <strong className="mono">{payment.reference}</strong> for {money(payment.totalAmount)} will be marked {outcome}.
          {outcome === 'completed' ? ' The held total will be charged.' : ' The held total will return to available balance.'}
        </p>
      ),
      onConfirm: async () => {
        const result = await run(() => api.resolvePayment(payment.reference, outcome), `Payment resolved as ${outcome}.`);
        if (result) setPayment(result as Payment);
      },
    });
  };

  return (
    <>
      <PageHead eyebrow="Work queues / Support" title="Support queue" description="Start with work waiting for a decision, then use lookup tools for individual cases." />
      {error && <State kind="error" message={error} />}
      {message && <State kind="success" message={message} />}

      <section className="queue-summary" aria-label="Support queue summary">
        <button type="button" onClick={() => setTab('queue')}>
          <span>Pending refunds</span><strong>{refunds.loading ? '…' : refunds.data?.length ?? 0}</strong><small>Need approve or reject</small>
        </button>
        <button type="button" onClick={() => setTab('queue')}>
          <span>Undelivered notifications</span><strong>{undelivered.loading ? '…' : undeliveredRows.length}</strong><small>Need retry or investigation</small>
        </button>
        <button type="button" onClick={() => setTab('lookup')}>
          <span>Individual case</span><strong>Lookup</strong><small>User or Unknown payment</small>
        </button>
      </section>

      <Tabs
        label="Support sections"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'queue', label: 'Decision queue', count: (refunds.data?.length ?? 0) + undeliveredRows.length },
          { value: 'lookup', label: 'Case lookup' },
        ]}
      />

      {tab === 'queue' && (
        <div className="grid two">
          <Card title="Pending refunds" description="Approve returns the bill amount only. Rejection requires a customer-visible reason.">
            <Field label="Rejection reason" hint="Required only when rejecting.">
              <input value={refundReason} onChange={(e) => setRefundReason(e.target.value)} placeholder="Reason shown to the customer" />
            </Field>
            {refunds.loading ? <Skeleton label="Loading pending refunds" /> :
              refunds.error ? <State kind="error" message={refunds.error} action={<button className="button small ghost" onClick={() => void refunds.reload()}>Retry</button>} /> :
              !refunds.data?.length ? <State kind="empty" message="No pending refunds. The refund queue is clear." /> :
              <ul className="record-list">
                {refunds.data.map((refund) => (
                  <li key={refund.id}>
                    <span><strong>{money(refund.amount)}</strong><small>{text(refund.reason, 'No reason provided')} · {dateTime(refund.createdAt)}</small></span>
                    <span className="record-actions">
                      <button className="button small" type="button" disabled={busy} onClick={() => requestReview(refund.id, refund.amount, 'approved')}>Approve</button>
                      <button className="button small danger-ghost" type="button" disabled={busy} onClick={() => requestReview(refund.id, refund.amount, 'rejected')}>Reject</button>
                    </span>
                  </li>
                ))}
              </ul>}
          </Card>

          <Card title="Undelivered notifications" description="Retry only after checking channel and attempt count.">
            {undelivered.loading ? <Skeleton label="Loading undelivered notifications" /> :
              undelivered.error ? <State kind="error" message={undelivered.error} action={<button className="button small ghost" onClick={() => void undelivered.reload()}>Retry</button>} /> :
              !undeliveredRows.length ? <State kind="empty" message="No undelivered notifications." /> :
              <ul className="record-list">
                {undeliveredRows.map((row, index) => (
                  <li key={text(row.id, String(index))}>
                    <span><strong>{text(row.channel ?? row.type, 'Notification')}</strong><small>{text(row.status)} · attempts {text(row.attempts)}</small></span>
                    {!!row.id && (
                      <button className="button small ghost" type="button" disabled={busy} onClick={async () => { await run(() => api.retryNotification(text(row.id)), 'Notification retry attempted.'); await undelivered.reload(); }}>
                        Retry
                      </button>
                    )}
                  </li>
                ))}
              </ul>}
          </Card>
        </div>
      )}

      {tab === 'lookup' && (
        <div className="grid two">
          <Card title="Find user" description="Load the account before upgrade, block or unblock. Dangerous actions require confirmation.">
            <form onSubmit={async (event) => {
              event.preventDefault();
              const result = await run(() => api.user(userId.trim()), 'User loaded.');
              if (result) setFoundUser(result as User);
            }}>
              <Field label="User ID" required><input required value={userId} onChange={(e) => setUserId(e.target.value)} autoComplete="off" /></Field>
              <button className="button full" disabled={busy || !userId.trim()}>Open user</button>
            </form>
            {foundUser && (
              <div className="case-panel">
                <div className="result-head"><strong>{foundUser.fullName}</strong><Badge value={text(foundUser.status, foundUser.role)} /></div>
                <dl className="details">
                  <div><dt>Email</dt><dd>{foundUser.email}</dd></div>
                  <div><dt>Role</dt><dd>{foundUser.role}</dd></div>
                  <div><dt>Verification</dt><dd>{text(foundUser.verificationLevel)}</dd></div>
                </dl>
                <Field label="Block reason" hint="Required for blocking and recorded for audit.">
                  <input value={userReason} onChange={(e) => setUserReason(e.target.value)} placeholder="Why is this account being blocked?" />
                </Field>
                <div className="button-row">
                  <button className="button ghost" type="button" disabled={busy} onClick={() => requestUserAction('upgrade')}>Upgrade</button>
                  <button className="button danger-ghost" type="button" disabled={busy} onClick={() => requestUserAction('block')}>Block</button>
                  <button className="button ghost" type="button" disabled={busy} onClick={() => requestUserAction('unblock')}>Unblock</button>
                </div>
              </div>
            )}
          </Card>

          <Card title="Resolve Unknown payment" description="Only resolve after checking the biller outcome. Completed charges the hold; failed releases it.">
            <form onSubmit={async (event) => {
              event.preventDefault();
              const result = await run(() => api.payment(reference.trim()), 'Payment loaded.');
              if (result) setPayment(result as Payment);
            }}>
              <Field label="Payment reference" required><input required value={reference} onChange={(e) => setReference(e.target.value)} autoComplete="off" /></Field>
              <button className="button full" disabled={busy || !reference.trim()}>Open payment</button>
            </form>
            {payment && (
              <div className="case-panel">
                <div className="result-head"><Badge value={payment.status} /><strong>{money(payment.totalAmount)}</strong></div>
                <dl className="details">
                  <div><dt>Reference</dt><dd className="mono">{payment.reference}</dd></div>
                  <div><dt>Bill</dt><dd>{payment.billerCode} · {payment.serviceCode} · {payment.billReference}</dd></div>
                </dl>
                {payment.status === 'unknown' ? (
                  <div className="button-row">
                    <button className="button" type="button" disabled={busy} onClick={() => requestResolve('completed')}>Resolve completed</button>
                    <button className="button danger-ghost" type="button" disabled={busy} onClick={() => requestResolve('failed')}>Resolve failed</button>
                  </div>
                ) : <State kind="empty" message="This payment is not Unknown, so resolution actions are locked." />}
              </div>
            )}
          </Card>
        </div>
      )}
      <ConfirmDialog request={confirm} busy={busy} onCancel={() => setConfirm(null)} />
    </>
  );
}

type ReportTab = 'totals' | 'reconciliation' | 'audit';

export function Reports() {
  const [tab, setTab] = useState<ReportTab>('totals');
  const [date, setDate] = useState(today());
  const totals = useAsync(() => api.dailyTotals(today()), []);
  const audit = useAsync(() => api.auditLogs(), []);
  const reports = useAsync(() => api.reconciliationReports(), []);
  const [selected, setSelected] = useState<JsonRecord | null>(null);
  const [error, setError] = useState('');
  const summary = useMemo(() => {
    const rows = reports.data ?? [];
    return {
      reports: rows.length,
      matched: rows.reduce((sum, row) => sum + Number(row.matchedCount ?? 0), 0),
      differences: rows.reduce((sum, row) => sum + Number(row.differenceCount ?? 0), 0),
      resolved: rows.reduce((sum, row) => sum + Number(row.resolvedCount ?? 0), 0),
    };
  }, [reports.data]);

  const loadTotals = async () => {
    setError('');
    try {
      totals.setData(await api.dailyTotals(date));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Daily totals failed.');
    }
  };

  return (
    <>
      <PageHead eyebrow="Control / Reports" title="Reports" description="Daily totals first, then settlement differences, then the audit trail that explains operator actions." />
      {error && <State kind="error" message={error} />}
      <section className="queue-summary" aria-label="Reconciliation summary">
        <button type="button" onClick={() => setTab('reconciliation')}><span>Reports</span><strong>{reports.loading ? '…' : summary.reports}</strong><small>Settlement files processed</small></button>
        <button type="button" onClick={() => setTab('reconciliation')}><span>Matched</span><strong>{reports.loading ? '…' : summary.matched}</strong><small>Payments agreed with biller</small></button>
        <button type="button" onClick={() => setTab('reconciliation')}><span>Differences</span><strong>{reports.loading ? '…' : summary.differences}</strong><small>{summary.resolved} resolved</small></button>
      </section>
      <Tabs
        label="Report sections"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'totals', label: 'Daily totals' },
          { value: 'reconciliation', label: 'Reconciliation', count: reports.data?.length },
          { value: 'audit', label: 'Audit log', count: audit.data?.length },
        ]}
      />

      {tab === 'totals' && (
        <Card title="Daily totals" description="Choose a Cairo business day. Structured metrics are shown first; raw JSON stays available for verification.">
          <div className="inline-form">
            <Field label="Date"><input type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} /></Field>
            <button className="button ghost" type="button" onClick={() => void loadTotals()}>Load date</button>
          </div>
          {totals.loading ? <Skeleton label="Loading daily totals" /> :
            totals.error ? <State kind="error" message={totals.error} action={<button className="button small ghost" onClick={() => void totals.reload()}>Retry</button>} /> :
            <MetricGrid data={totals.data} />}
        </Card>
      )}

      {tab === 'reconciliation' && (
        <div className="grid two">
          <Card title="Settlement reports" description="Open a report to inspect matched, different and resolved payments.">
            {reports.loading ? <Skeleton label="Loading reconciliation reports" /> :
              reports.error ? <State kind="error" message={reports.error} action={<button className="button small ghost" onClick={() => void reports.reload()}>Retry</button>} /> :
              !reports.data?.length ? <State kind="empty" message="No reconciliation reports yet. Settlement-file upload UI is not included in this frontend yet." /> :
              <ul className="record-list">
                {reports.data.map((report) => (
                  <li key={text(report.id)}>
                    <span>
                      <strong>{text(report.billerCode)} · {text(report.settlementDate)}</strong>
                      <small>Matched {text(report.matchedCount)} · differences {text(report.differenceCount)} · resolved {text(report.resolvedCount)}</small>
                    </span>
                    <button className="button small ghost" type="button" onClick={async () => {
                      setError('');
                      try { setSelected(await api.reconciliationReport(text(report.id))); }
                      catch (err) { setError(err instanceof Error ? err.message : 'Report failed to load.'); }
                    }}>Open</button>
                  </li>
                ))}
              </ul>}
          </Card>
          <Card title="Report detail" description="Differences need operator review; matched payments need no action.">
            {selected ? <MetricGrid data={selected} /> : <State kind="empty" message="Select a settlement report to inspect it here." />}
          </Card>
        </div>
      )}

      {tab === 'audit' && (
        <Card title="Audit log" description="Operator and admin actions recorded by the backend.">
          {audit.loading ? <Skeleton label="Loading audit log" /> :
            audit.error ? <State kind="error" message={audit.error} action={<button className="button small ghost" onClick={() => void audit.reload()}>Retry</button>} /> :
            <RecordList rows={audit.data ?? []} empty="No audit entries." />}
        </Card>
      )}
    </>
  );
}
