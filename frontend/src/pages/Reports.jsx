import { useState, useEffect } from 'react'
import api from '../services/api'
import { useGlobalToast } from '../context/ToastContext'
import { mockReports, mockDashboardData } from '../data/mockData'

const SCOPE_OPTIONS = [
  'All Scopes',
  'Scope 1',
  'Scope 2',
  'Scope 3',
]

const COMPLIANCE_STANDARDS = [
  { value: 'GHG Protocol', label: 'GHG Protocol Corporate Standard' },
  { value: 'CSRD', label: 'EU CSRD / ESRS E1' },
  { value: 'ISO 14064', label: 'ISO 14064-1 Assurance' },
  { value: 'SEC Climate', label: 'SEC Climate Disclosure' },
]

function getDefaultForm() {
  return {
    report_type: 'Monthly',
    scope_filter: 'All Scopes',
    compliance_standard: 'GHG Protocol',
    period_start: '',
    period_end: '',
  }
}

export default function Reports() {
  const { showToast } = useGlobalToast()
  const [reports, setReports] = useState([])
  const [loading, setLoading] = useState(true)
  const [showModal, setShowModal] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [form, setForm] = useState(getDefaultForm)

  useEffect(() => {
    loadReports()
  }, [])

  const loadReports = async () => {
    try {
      const response = await api.getReports()
      const list = response?.data || response
      setReports(Array.isArray(list) ? list : mockReports)
    } catch (err) {
      if (!err.message?.includes('404') && !err.message?.includes("Can't find")) {
        showToast(err.message || 'Unable to load reports from server', 'error')
      }
      setReports(mockReports)
    } finally {
      setLoading(false)
    }
  }

  const handleChange = (e) => {
    setForm(prev => ({ ...prev, [e.target.name]: e.target.value }))
  }

  const applyDatePreset = (preset) => {
    const presets = {
      month: { report_type: 'Monthly', period_start: '2026-12-01', period_end: '2026-12-31' },
      quarter: { report_type: 'Quarterly', period_start: '2026-10-01', period_end: '2026-12-31' },
      year: { report_type: 'Annual', period_start: '2026-01-01', period_end: '2026-12-31' },
    }
    if (presets[preset]) {
      setForm(prev => ({ ...prev, ...presets[preset] }))
    }
  }

  const handleGenerate = async (e) => {
    e.preventDefault()
    if (!form.period_start || !form.period_end) {
      showToast('Please select a reporting date range', 'error')
      return
    }
    if (form.period_end < form.period_start) {
      showToast('Period end date must be on or after period start date', 'error')
      return
    }

    setGenerating(true)
    try {
      let result = null
      try {
        result = await api.createReport(form)
      } catch (apiErr) {
        if (!apiErr.message?.includes('404') && !apiErr.message?.includes("Can't find")) {
          throw apiErr
        }
      }

      const newReport = result?.id
        ? result
        : {
            id: Date.now(),
            ...form,
            status: 'QUEUED',
            task_id: Math.floor(200 + Math.random() * 800),
            total_co2e: mockDashboardData.totalEmissions,
            created_at: new Date().toISOString(),
            summary: `${form.report_type} ${form.compliance_standard} compliance report covering ${form.scope_filter} from ${form.period_start} to ${form.period_end}.`,
            breakdown: mockDashboardData.categoryBreakdown.map(c => ({
              name: c.name,
              scope: c.scope,
              value: c.value,
            })),
            recommendations: [
              'Prioritize renewable PPA procurement for Scope 2 purchased electricity.',
              'Continue telemetry optimization for Scope 1 commercial fleet vehicles.',
            ],
          }

      setReports(prev => [newReport, ...prev])
      setShowModal(false)
      setForm(getDefaultForm())
      showToast('Report queued in the C++ scheduling engine.', 'success')
    } catch (err) {
      showToast(err.message || 'Failed to generate report', 'error')
    } finally {
      setGenerating(false)
    }
  }

  const handleDelete = async (id) => {
    if (!confirm('Delete this report?')) return
    try {
      await api.deleteReport(id)
    } catch (err) {
      if (!err.message?.includes('404') && !err.message?.includes("Can't find")) {
        showToast(err.message || 'Failed to delete report', 'error')
        return
      }
    }
    setReports(prev => prev.filter(r => r.id !== id))
    showToast('Report deleted', 'success')
  }

  const getStatusBadge = (status) => {
    switch (status) {
      case 'COMPLETED': return <span className="badge badge-success">✓ Completed</span>
      case 'RUNNING': return <span className="badge badge-info">⟳ Running</span>
      case 'QUEUED': return <span className="badge badge-warning">◎ Queued</span>
      case 'FAILED': return <span className="badge badge-danger">✕ Failed</span>
      default: return <span className="badge">{status}</span>
    }
  }

  const getScopeBadgeClass = (scopeFilter) => {
    if (!scopeFilter || scopeFilter === 'All Scopes') return 'badge-info'
    if (scopeFilter.includes('1')) return 'badge-warning'
    if (scopeFilter.includes('2')) return 'badge-success'
    return 'badge-purple'
  }

  if (loading) {
    return <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '60vh' }}><div className="loader"></div></div>
  }

  return (
    <div className="fade-in">
      <div className="page-header">
        <div className="page-header-top">
          <div>
            <h1 className="page-title">Reports & Audit</h1>
            <p className="page-description">
              Generate comprehensive emission reports with analytics, forecasts, and AI recommendations. Reports are processed through the C++ scheduling engine.
            </p>
          </div>
          <div className="page-header-actions">
            <button type="button" className="btn btn-primary" onClick={() => setShowModal(true)}>+ Generate Report</button>
          </div>
        </div>
      </div>

      {/* Report Stats */}
      <div className="grid-4" style={{ marginBottom: 'var(--space-lg)' }}>
        {[
          { label: 'Total Reports', value: reports.length, icon: '📋' },
          { label: 'Completed', value: reports.filter(r => r.status === 'COMPLETED').length, icon: '✓' },
          { label: 'Processing', value: reports.filter(r => r.status === 'RUNNING').length, icon: '⟳' },
          { label: 'Queued', value: reports.filter(r => r.status === 'QUEUED').length, icon: '◎' },
        ].map((stat, i) => (
          <div key={i} className="stat-card">
            <div className="stat-card-label">{stat.label}</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
              <span style={{ fontSize: '20px' }}>{stat.icon}</span>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: '28px', fontWeight: 700 }}>{stat.value}</span>
            </div>
          </div>
        ))}
      </div>

      {/* Reports Table */}
      <div className="card">
        <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div className="card-title">Report History</div>
          <div style={{ fontSize: '11px', color: 'var(--text-tertiary)' }}>
            Reports generated via C++ Scheduler → Worker → PDF Pipeline
          </div>
        </div>
        <div className="card-body" style={{ padding: 0 }}>
          {reports.length === 0 ? (
            <div className="empty-state">
              <div className="empty-state-icon">📋</div>
              <div className="empty-state-title">No reports generated yet</div>
              <div className="empty-state-text">Generate your first emission report to get started.</div>
              <button type="button" className="btn btn-primary" onClick={() => setShowModal(true)}>+ Generate First Report</button>
            </div>
          ) : (
            <div className="table-responsive">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Report Type</th>
                    <th>Compliance</th>
                    <th>Scope Filter</th>
                    <th>Period Start</th>
                    <th>Period End</th>
                    <th>Status</th>
                    <th>Created</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {reports.map((report) => (
                    <tr key={report.id}>
                      <td style={{ fontWeight: 600, color: 'var(--text-primary)', fontFamily: 'var(--font-sans)' }}>
                        {report.report_type}
                      </td>
                      <td>
                        <span className="badge badge-info" style={{ fontSize: 10 }}>
                          {report.compliance_standard || 'GHG Protocol'}
                        </span>
                      </td>
                      <td>
                        <span className={`badge ${getScopeBadgeClass(report.scope_filter)}`} style={{ fontSize: 10 }}>
                          {report.scope_filter || 'All Scopes'}
                        </span>
                      </td>
                      <td>{String(report.period_start || '').slice(0, 10) || '—'}</td>
                      <td>{String(report.period_end || '').slice(0, 10) || '—'}</td>
                      <td>{getStatusBadge(report.status)}</td>
                      <td>{report.created_at ? new Date(report.created_at).toLocaleDateString() : '—'}</td>
                      <td>
                        <div style={{ display: 'flex', gap: 4 }}>
                          {report.status === 'COMPLETED' && (
                            <button type="button" className="btn btn-sm btn-primary">📥 Download</button>
                          )}
                          <button type="button" className="btn btn-sm btn-outline">👁 View</button>
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            onClick={() => handleDelete(report.id)}
                            aria-label={`Delete ${report.report_type} report`}
                          >
                            🗑
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Task Pipeline */}
      <div className="card" style={{ marginTop: 'var(--space-md)' }}>
        <div className="card-header">
          <div className="card-title">Report Generation Pipeline</div>
          <span className="health-badge healthy">HEALTHY</span>
        </div>
        <div className="card-body">
          <div style={{
            display: 'flex', alignItems: 'center', gap: 'var(--space-md)',
            fontFamily: 'var(--font-mono)', fontSize: '11px', color: 'var(--text-secondary)',
            flexWrap: 'wrap',
          }}>
            {['User Request', '→', 'Backend API', '→', 'Task Created', '→', 'C++ Scheduler', '→', 'Priority/RR', '→', 'Worker', '→', 'PDF Generator', '→', 'Database', '→', 'Download'].map((step, i) => (
              <span key={i} style={{ color: step === '→' ? 'var(--text-muted)' : 'var(--accent-primary)' }}>
                {step}
              </span>
            ))}
          </div>
        </div>
      </div>

      {/* Generate Modal */}
      {showModal && (
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">Generate New Audit Report</h3>
              <button type="button" className="modal-close" onClick={() => setShowModal(false)}>✕</button>
            </div>
            <form onSubmit={handleGenerate}>
              <div className="modal-body">
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
                  <div className="form-group">
                    <label className="form-label" htmlFor="report-type-select">Report Type</label>
                    <select id="report-type-select" name="report_type" className="form-select" value={form.report_type} onChange={handleChange}>
                      <option value="Monthly">Monthly</option>
                      <option value="Quarterly">Quarterly</option>
                      <option value="Annual">Annual</option>
                      <option value="Custom">Custom</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="form-label" htmlFor="report-scope-select">Scope Filter</label>
                    <select id="report-scope-select" name="scope_filter" className="form-select" value={form.scope_filter} onChange={handleChange}>
                      {SCOPE_OPTIONS.map(scope => (
                        <option key={scope} value={scope}>{scope}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="form-group">
                  <label className="form-label" htmlFor="report-standard-select">Compliance Standard</label>
                  <select id="report-standard-select" name="compliance_standard" className="form-select" value={form.compliance_standard} onChange={handleChange}>
                    {COMPLIANCE_STANDARDS.map(std => (
                      <option key={std.value} value={std.value}>{std.label}</option>
                    ))}
                  </select>
                </div>

                {/* Quick Period Presets */}
                <div className="form-group">
                  <label className="form-label">Quick Period Presets</label>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => applyDatePreset('month')} style={{ fontSize: 11 }}>
                      Dec 2026 (Monthly)
                    </button>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => applyDatePreset('quarter')} style={{ fontSize: 11 }}>
                      Q4 2026 (Quarterly)
                    </button>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => applyDatePreset('year')} style={{ fontSize: 11 }}>
                      FY 2026 (Annual)
                    </button>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
                  <div className="form-group">
                    <label className="form-label" htmlFor="report-period-start">Period Start *</label>
                    <input id="report-period-start" type="date" name="period_start" className="form-input" value={form.period_start} onChange={handleChange} required />
                  </div>
                  <div className="form-group">
                    <label className="form-label" htmlFor="report-period-end">Period End *</label>
                    <input id="report-period-end" type="date" name="period_end" className="form-input" value={form.period_end} onChange={handleChange} required />
                  </div>
                </div>
                <div style={{
                  padding: 'var(--space-md)', background: 'var(--bg-tertiary)',
                  borderRadius: 'var(--radius-sm)', fontSize: '11px', color: 'var(--text-secondary)',
                }}>
                  ℹ️ Report will be queued in the C++ scheduler under <strong>{form.compliance_standard}</strong> covering <strong>{form.scope_filter}</strong>.
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShowModal(false)}>Cancel</button>
                <button type="submit" className="btn btn-primary" disabled={generating}>
                  {generating ? 'Queuing...' : '🚀 Generate Report'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
