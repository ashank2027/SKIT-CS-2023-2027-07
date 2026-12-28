import { useState, useEffect, useRef, useCallback } from 'react'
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
  const [refreshing, setRefreshing] = useState(false)
  const [errorState, setErrorState] = useState(null)
  const [showModal, setShowModal] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [form, setForm] = useState(getDefaultForm)
  const pollTimersRef = useRef(new Map())

  const clearPollTimer = useCallback((reportId) => {
    const timer = pollTimersRef.current.get(reportId)
    if (timer) {
      clearTimeout(timer)
      pollTimersRef.current.delete(reportId)
    }
  }, [])

  useEffect(() => {
    return () => {
      pollTimersRef.current.forEach(timer => clearTimeout(timer))
      pollTimersRef.current.clear()
    }
  }, [])

  const loadReports = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setErrorState(null)
    try {
      const response = await api.getReports()
      const list = response?.data || response
      setReports(Array.isArray(list) ? list : mockReports)
    } catch (err) {
      if (!err.message?.includes('404') && !err.message?.includes("Can't find")) {
        setErrorState(err.message || 'Unable to load reports from server.')
        showToast(err.message || 'Unable to load reports from server', 'error')
      }
      setReports(prev => (prev.length > 0 ? prev : mockReports))
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [showToast])

  useEffect(() => {
    loadReports()
  }, [loadReports])

  const startReportPolling = useCallback((report, offlineMode = false) => {
    const reportId = report.id
    clearPollTimer(reportId)

    if (offlineMode) {
      const t1 = setTimeout(() => {
        setReports(prev =>
          prev.map(r => (r.id === reportId ? { ...r, status: 'RUNNING' } : r))
        )
        const t2 = setTimeout(() => {
          setReports(prev =>
            prev.map(r =>
              r.id === reportId
                ? {
                    ...r,
                    status: 'COMPLETED',
                    file_reference:
                      r.file_reference ||
                      `ecoinsight_${(r.report_type || 'report').toLowerCase()}_${reportId}.pdf`,
                  }
                : r
            )
          )
          pollTimersRef.current.delete(reportId)
          showToast(`${report.report_type} report ready for preview & download!`, 'success')
        }, 1600)
        pollTimersRef.current.set(reportId, t2)
      }, 900)
      pollTimersRef.current.set(reportId, t1)
      return
    }

    let attempts = 0
    const maxAttempts = 25

    const poll = async () => {
      attempts++
      if (attempts > maxAttempts) {
        pollTimersRef.current.delete(reportId)
        setReports(prev =>
          prev.map(r => (r.id === reportId ? { ...r, status: 'FAILED' } : r))
        )
        showToast('Report scheduler polling timed out', 'warning')
        return
      }

      try {
        const taskId = report.task_id
        let nextStatus = null
        let updatedPayload = null

        if (taskId) {
          try {
            const taskRes = await api.getTaskStatus(taskId)
            nextStatus = taskRes?.status || taskRes?.data?.status || null
          } catch {
            // Fall back to GET /reports/:id if task endpoint is unavailable
          }
        }

        if (!nextStatus || nextStatus === 'COMPLETED') {
          const repRes = await api.getReport(reportId)
          updatedPayload = repRes?.data || repRes
          nextStatus = updatedPayload?.status || nextStatus
        }

        if (nextStatus) {
          setReports(prev =>
            prev.map(r =>
              r.id === reportId
                ? { ...r, ...updatedPayload, status: nextStatus }
                : r
            )
          )
        }

        if (nextStatus === 'COMPLETED') {
          pollTimersRef.current.delete(reportId)
          showToast(`${report.report_type} report completed!`, 'success')
          return
        }

        if (nextStatus === 'FAILED') {
          pollTimersRef.current.delete(reportId)
          showToast(`${report.report_type} report failed in scheduler`, 'error')
          return
        }

        const nextTimer = setTimeout(poll, 2000)
        pollTimersRef.current.set(reportId, nextTimer)
      } catch {
        const retryTimer = setTimeout(poll, 2500)
        pollTimersRef.current.set(reportId, retryTimer)
      }
    }

    const initialTimer = setTimeout(poll, 1500)
    pollTimersRef.current.set(reportId, initialTimer)
  }, [clearPollTimer, showToast])

  const handleRefresh = () => {
    setRefreshing(true)
    loadReports()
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
    setErrorState(null)
    try {
      let result = null
      let offlineOrUnmounted = false

      try {
        result = await api.createReport(form)
        if (!result) offlineOrUnmounted = true
      } catch (apiErr) {
        if (apiErr.message?.includes('404') || apiErr.message?.includes("Can't find")) {
          offlineOrUnmounted = true
        } else {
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
      showToast('Report queued — monitoring C++ scheduler status...', 'info')
      startReportPolling(newReport, offlineOrUnmounted)
    } catch (err) {
      setErrorState(err.message || 'Failed to generate report')
      showToast(err.message || 'Failed to generate report', 'error')
    } finally {
      setGenerating(false)
    }
  }

  const handleRetryReport = async (report) => {
    setReports(prev =>
      prev.map(r => (r.id === report.id ? { ...r, status: 'QUEUED' } : r))
    )
    showToast(`Retrying ${report.report_type} report generation...`, 'info')
    let offlineMode = false
    try {
      const res = await api.retryTask(report.task_id || report.id)
      if (!res) offlineMode = true
    } catch (err) {
      if (err.message?.includes('404') || err.message?.includes("Can't find")) {
        offlineMode = true
      } else {
        setReports(prev =>
          prev.map(r => (r.id === report.id ? { ...r, status: 'FAILED' } : r))
        )
        showToast(err.message || 'Retry failed', 'error')
        return
      }
    }
    startReportPolling({ ...report, status: 'QUEUED' }, offlineMode)
  }

  const handleDelete = async (id) => {
    if (!confirm('Delete this report?')) return
    clearPollTimer(id)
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

  const activeJobsCount = reports.filter(r => r.status === 'QUEUED' || r.status === 'RUNNING').length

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
          <div className="page-header-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-secondary btn-sm" onClick={handleRefresh} disabled={refreshing}>
              {refreshing ? '⟳ Syncing...' : '⟳ Refresh'}
            </button>
            <button type="button" className="btn btn-primary" onClick={() => setShowModal(true)}>+ Generate Report</button>
          </div>
        </div>
      </div>

      {/* Inline Error Banner */}
      {errorState && (
        <div
          role="alert"
          style={{
            padding: '12px 16px',
            marginBottom: 'var(--space-md)',
            borderRadius: 'var(--radius-sm)',
            background: 'var(--accent-danger-dim)',
            border: '1px solid rgba(255, 82, 82, 0.35)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ fontSize: 12, color: 'var(--accent-danger)' }}>
            <strong>⚠ Report Service Error:</strong> {errorState}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn btn-sm btn-secondary" onClick={handleRefresh}>
              ↻ Retry
            </button>
            <button type="button" className="btn btn-sm btn-outline" onClick={() => setErrorState(null)}>
              Dismiss
            </button>
          </div>
        </div>
      )}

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
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="card-title">Report History</div>
            {activeJobsCount > 0 && (
              <span className="badge badge-info" style={{ fontSize: 10 }}>
                ⟳ {activeJobsCount} Active in Scheduler
              </span>
            )}
          </div>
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
                          {report.status === 'FAILED' && (
                            <button
                              type="button"
                              className="btn btn-sm btn-secondary"
                              onClick={() => handleRetryReport(report)}
                            >
                              ↻ Retry
                            </button>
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
