import { Routes, Route, Navigate, useNavigate } from 'react-router-dom'
import { useState, useEffect, useCallback, createContext, lazy, Suspense } from 'react'
import Layout from './components/Layout'
import ErrorBoundary from './components/ErrorBoundary'
import { ToastProvider, useGlobalToast } from './context/ToastContext'

// Eagerly loaded — needed on first paint (public routes)
import Landing from './pages/Landing'
import Login from './pages/Login'
import Register from './pages/Register'

// Lazily loaded — code-split into separate chunks for smaller initial bundle
const Dashboard = lazy(() => import('./pages/Dashboard'))
const Emissions = lazy(() => import('./pages/Emissions'))
const Calculator = lazy(() => import('./pages/Calculator'))
const Analytics = lazy(() => import('./pages/Analytics'))
const AiCopilot = lazy(() => import('./pages/AiCopilot'))
const Forecast = lazy(() => import('./pages/Forecast'))
const Reports = lazy(() => import('./pages/Reports'))
const Profile = lazy(() => import('./pages/Profile'))

/** Fallback spinner shown while lazy chunks load */
function PageLoader() {
  return (
    <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '60vh' }}>
      <div className="loader" aria-label="Loading page"></div>
    </div>
  )
}

export const AuthContext = createContext(null)

function getStoredUser() {
  try {
    const stored = localStorage.getItem('ecoinsight_user')
    return stored ? JSON.parse(stored) : null
  } catch {
    localStorage.removeItem('ecoinsight_user')
    return null
  }
}

function AppContent() {
  const navigate = useNavigate()
  const { showToast } = useGlobalToast()

  const [user, setUser] = useState(getStoredUser)
  const [token, setToken] = useState(() => localStorage.getItem('ecoinsight_token') || null)

  const login = useCallback((userData, jwtToken) => {
    setUser(userData)
    setToken(jwtToken)
    localStorage.setItem('ecoinsight_user', JSON.stringify(userData))
    localStorage.setItem('ecoinsight_token', jwtToken)
  }, [])

  const logout = useCallback(() => {
    setUser(null)
    setToken(null)
    localStorage.removeItem('ecoinsight_user')
    localStorage.removeItem('ecoinsight_token')
  }, [])

  useEffect(() => {
    const handleUnauthorized = () => {
      logout()
      showToast('Session expired. Please sign in again.', 'warning')
      navigate('/login', { replace: true })
    }
    window.addEventListener('ecoinsight:unauthorized', handleUnauthorized)
    return () => window.removeEventListener('ecoinsight:unauthorized', handleUnauthorized)
  }, [logout, navigate, showToast])

  const isAuthenticated = !!token

  return (
    <AuthContext.Provider value={{ user, token, login, logout, isAuthenticated }}>
      <Suspense fallback={<PageLoader />}>
        <Routes>
          {/* Public routes */}
          <Route path="/" element={<Landing />} />
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />

          {/* Protected routes — lazy-loaded for code-splitting */}
          <Route element={<Layout />}>
            <Route path="/dashboard" element={isAuthenticated ? <Dashboard /> : <Navigate to="/login" />} />
            <Route path="/emissions" element={isAuthenticated ? <Emissions /> : <Navigate to="/login" />} />
            <Route path="/emissions/import" element={isAuthenticated ? <Emissions initialOpenCSV /> : <Navigate to="/login" />} />
            <Route path="/calculator" element={isAuthenticated ? <Calculator /> : <Navigate to="/login" />} />
            <Route path="/analytics" element={isAuthenticated ? <Analytics /> : <Navigate to="/login" />} />
            <Route path="/ai" element={isAuthenticated ? <AiCopilot /> : <Navigate to="/login" />} />
            <Route path="/forecast" element={isAuthenticated ? <Forecast /> : <Navigate to="/login" />} />
            <Route path="/reports" element={isAuthenticated ? <Reports /> : <Navigate to="/login" />} />
            <Route path="/profile" element={isAuthenticated ? <Profile /> : <Navigate to="/login" />} />
          </Route>

          {/* Catch-all */}
          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
      </Suspense>
    </AuthContext.Provider>
  )
}

function App() {
  return (
    <ErrorBoundary>
      <ToastProvider>
        <AppContent />
      </ToastProvider>
    </ErrorBoundary>
  )
}

export default App
