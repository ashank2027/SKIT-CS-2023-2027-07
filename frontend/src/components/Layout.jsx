import { useState, useEffect, useContext } from 'react'
import { Outlet, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { AuthContext } from '../App'

const navItems = [
  { path: '/dashboard', label: 'Dashboard', icon: '📊' },
  { path: '/emissions', label: 'Emissions Hub', icon: '🏭' },
  { path: '/calculator', label: 'Carbon Calculator', icon: '🔢' },
  { path: '/analytics', label: 'Analytics & Insights', icon: '📈' },
  { path: '/ai', label: 'AI Copilot', icon: '🤖' },
  { path: '/forecast', label: 'Predictive AI & Forecast', icon: '🔮' },
  { path: '/reports', label: 'Reports & Audit', icon: '📋' },
]

export default function Layout() {
  const { user, logout } = useContext(AuthContext)
  const location = useLocation()
  const navigate = useNavigate()
  const [mobileNavOpen, setMobileNavOpen] = useState(false)

  // Close mobile sidebar drawer whenever the route changes
  useEffect(() => {
    setMobileNavOpen(false)
  }, [location.pathname])

  const getCurrentPageName = () => {
    if (location.pathname === '/emissions/import') return 'CSV Bulk Import'
    if (location.pathname === '/profile') return 'Settings & Org'
    const item = navItems.find(n => n.path === location.pathname)
    return item ? item.label : 'Dashboard'
  }

  return (
    <div className="app-layout">
      {/* Mobile Sidebar Backdrop */}
      {mobileNavOpen && (
        <div
          className="sidebar-backdrop"
          onClick={() => setMobileNavOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar */}
      <aside
        className={`sidebar ${mobileNavOpen ? 'open' : ''}`}
        aria-label="Primary Navigation"
      >
        <div className="sidebar-logo">
          <div className="sidebar-logo-icon">🌿</div>
          <div className="sidebar-logo-text">
            <h3>EcoInsight OS</h3>
            <p>Enterprise Cloud ⚙</p>
          </div>
          <button
            type="button"
            className="mobile-menu-close"
            onClick={() => setMobileNavOpen(false)}
            aria-label="Close navigation menu"
          >
            ✕
          </button>
        </div>

        <div className="sidebar-section-label">Platform Telemetry</div>

        <nav className="sidebar-nav">
          {navItems.map((item) => (
            <NavLink
              key={item.path}
              to={item.path}
              className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}
            >
              <span className="sidebar-link-icon" aria-hidden="true">{item.icon}</span>
              <span>{item.label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-runtime">
            <span className="dot"></span>
            <div>
              <div style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '10px', textTransform: 'uppercase', letterSpacing: '1px' }}>Kernel Runtime</div>
              <div style={{ marginTop: 2 }}>C++ Scheduler • 4 Workers (RR/Prio)</div>
            </div>
            <span style={{ marginLeft: 'auto', color: 'var(--accent-primary)', fontWeight: 600 }}>12ms</span>
          </div>

          <NavLink
            to="/profile"
            className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}
            style={{ marginTop: 4 }}
          >
            <span className="sidebar-link-icon" aria-hidden="true">⚙</span>
            <span>Settings & Org</span>
          </NavLink>

          <div className="sidebar-user" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
              <div className="sidebar-user-avatar">
                {user?.name ? user.name.charAt(0).toUpperCase() : 'D'}
              </div>
              <div className="sidebar-user-info" style={{ minWidth: 0, overflow: 'hidden' }}>
                <p style={{ textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap' }}>{user?.name || 'Daksh Modi'}</p>
                <p style={{ textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap' }}>{user?.organization || 'EcoInsight'}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={logout}
              className="btn btn-outline btn-sm"
              style={{ fontSize: '11px', padding: '4px 8px', borderColor: 'var(--border-secondary)' }}
              title="Sign out of EcoInsight"
              aria-label="Sign out of EcoInsight"
            >
              Sign Out
            </button>
          </div>
        </div>
      </aside>

      {/* Topbar */}
      <div className="app-main">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="mobile-menu-btn"
              onClick={() => setMobileNavOpen(prev => !prev)}
              aria-label="Toggle navigation menu"
              aria-expanded={mobileNavOpen}
            >
              ☰
            </button>

            <div className="topbar-breadcrumb">
              <span>{user?.organization || 'Acme Corp'}</span>
              <span>/</span>
              <span className="current">{getCurrentPageName()}</span>
            </div>

            <div className="topbar-status">
              <NavLink
                to="/dashboard"
                className="topbar-status-item"
                style={{
                  textDecoration: 'none',
                  color: 'inherit',
                  fontWeight: location.pathname === '/dashboard' ? 700 : 400,
                  borderColor: location.pathname === '/dashboard' ? 'var(--accent-primary)' : 'var(--border-primary)',
                }}
              >
                <span className="topbar-status-dot"></span>
                Dashboard
              </NavLink>

              <div className="topbar-status-item">
                <span style={{ color: 'var(--accent-primary)' }}>PostgreSQL:</span> 99.98% uptime
              </div>
            </div>
          </div>

          <div className="topbar-right">
            <div className="topbar-status-item">
              📅 Q4 2026 (YTD)
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => navigate('/calculator')}
              title="Open Carbon Calculator"
            >
              ⚡ Run Calculator
            </button>
            <NavLink to="/emissions" className="btn btn-primary btn-sm" style={{ textDecoration: 'none' }}>
              + Log Emission
            </NavLink>
          </div>
        </header>

        <main className="app-content">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
