import { Component } from 'react'

/**
 * Global React Error Boundary to prevent full-page white-screen crashes.
 */
export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { hasError: false, error: null }
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error }
  }

  componentDidCatch(error, errorInfo) {
    console.error('EcoInsight UI ErrorBoundary caught:', error, errorInfo)
  }

  handleReset = () => {
    this.setState({ hasError: false, error: null })
  }

  handleGoHome = () => {
    this.setState({ hasError: false, error: null })
    window.location.href = '/dashboard'
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          style={{
            minHeight: '100vh',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
            background: 'var(--bg-primary)',
            color: 'var(--text-primary)',
          }}
        >
          <div className="card" style={{ maxWidth: 480, width: '100%', textAlign: 'center' }}>
            <div className="card-body" style={{ padding: '32px 24px' }}>
              <div style={{ fontSize: 40, marginBottom: 12 }}>⚠️</div>
              <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 8 }}>
                Something went wrong
              </h2>
              <p style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 16 }}>
                An unexpected UI error occurred. You can retry rendering this view or return to the dashboard.
              </p>
              {this.state.error?.message && (
                <div
                  style={{
                    padding: '8px 12px',
                    marginBottom: 20,
                    background: 'var(--bg-tertiary)',
                    border: '1px solid var(--border-primary)',
                    borderRadius: 'var(--radius-sm)',
                    fontFamily: 'var(--font-mono)',
                    fontSize: 11,
                    color: 'var(--accent-danger)',
                    wordBreak: 'break-word',
                  }}
                >
                  {this.state.error.message}
                </div>
              )}
              <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
                <button type="button" className="btn btn-secondary" onClick={this.handleReset}>
                  ↻ Try Again
                </button>
                <button type="button" className="btn btn-primary" onClick={this.handleGoHome}>
                  Go to Dashboard
                </button>
              </div>
            </div>
          </div>
        </div>
      )
    }

    return this.props.children
  }
}

