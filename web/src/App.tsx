import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { Icon, Logo, ProducedBy } from './components/ui';
import { navGroupsForRole, primaryNavForRole } from './lib/ux';
import { Landing, Login, Register } from './pages/Auth';
import { Activity, Dashboard, Notifications, PayBill, Wallet } from './pages/Customer';
import { Admin, Reports, Support } from './pages/Operations';
import { useAuth } from './services/auth';

const PAGE_CONTEXT: Record<string, string> = {
  '/app': 'Money / Overview',
  '/app/wallet': 'Money / Wallet',
  '/app/pay': 'Money / Pay a bill',
  '/app/activity': 'Money / Activity',
  '/app/notifications': 'Money / Notifications',
  '/app/agent': 'Work queues / Agent desk',
  '/app/support': 'Work queues / Support queue',
  '/app/admin': 'Control / Administration',
  '/app/reports': 'Control / Reports',
};

function Shell() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  if (!user) return <Navigate to="/login" replace />;

  const groups = navGroupsForRole(user.role);
  const primary = primaryNavForRole(user.role);
  const initials = user.fullName.split(' ').filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase();
  const signOut = () => { logout(); navigate('/'); };

  return (
    <div className="shell">
      <a className="skip-link" href="#main-content">Skip to main content</a>

      <aside className="sidebar">
        <Link to="/app" className="brand-link" aria-label="PayLink overview"><Logo /></Link>
        <nav aria-label="Primary">
          {groups.map((group) => (
            <section className="nav-group" key={group.label} aria-label={group.label}>
              <h2>{group.label}</h2>
              {group.items.map((item) => (
                <NavLink key={item.to} to={item.to} end={item.to === '/app'}>
                  <Icon name={item.icon} />
                  <span>{item.label}</span>
                </NavLink>
              ))}
            </section>
          ))}
        </nav>
        <div className="sidebar-user">
          <span className="avatar" aria-hidden="true">{initials}</span>
          <span className="user-meta">
            <strong>{user.fullName}</strong>
            <small>{user.role} · {user.email}</small>
          </span>
          <button className="button ghost small" type="button" onClick={signOut}>Log out</button>
        </div>
      </aside>

      <div className="workspace">
        <header className="workspace-bar">
          <div>
            <span className="context-label">{PAGE_CONTEXT[location.pathname] ?? 'PayLink'}</span>
            <strong>{user.role === 'customer' ? 'Your money' : `${user.role} workspace`}</strong>
          </div>
          <div className="workspace-actions">
            {(user.role === 'customer' || user.role === 'agent' || user.role === 'admin') && (
              <Link className="button small" to={user.role === 'agent' ? '/app/agent' : '/app/pay'}>
                <Icon name="pay" /> Pay a bill
              </Link>
            )}
            <button className="button ghost small mobile-logout" type="button" onClick={signOut}>Log out</button>
          </div>
        </header>

        <main className="content" id="main-content" tabIndex={-1}>
          <Routes>
            <Route index element={<Dashboard />} />
            <Route path="wallet" element={<Wallet />} />
            <Route path="pay" element={<PayBill />} />
            <Route path="activity" element={<Activity />} />
            <Route path="notifications" element={<Notifications />} />
            <Route path="agent" element={['agent', 'admin'].includes(user.role) ? <PayBill agentMode /> : <Navigate to="/app" replace />} />
            <Route path="support" element={['support', 'admin'].includes(user.role) ? <Support /> : <Navigate to="/app" replace />} />
            <Route path="admin" element={user.role === 'admin' ? <Admin /> : <Navigate to="/app" replace />} />
            <Route path="reports" element={['support', 'admin'].includes(user.role) ? <Reports /> : <Navigate to="/app" replace />} />
            <Route path="*" element={<Navigate to="/app" replace />} />
          </Routes>
          <ProducedBy />
        </main>
      </div>

      <nav className="bottom-nav" aria-label="Primary mobile">
        {primary.map((item) => (
          <NavLink key={item.to} to={item.to} end={item.to === '/app'}>
            <Icon name={item.icon} />
            <span>{item.label.replace('Support queue', 'Support').replace('Administration', 'Admin')}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/app/*" element={<Shell />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
