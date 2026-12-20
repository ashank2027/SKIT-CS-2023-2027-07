import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, ReferenceLine,
} from 'recharts'
import api from '../services/api'
import { useGlobalToast } from '../context/ToastContext'
import { mockForecastData, mockCategories } from '../data/mockData'

const HORIZON_OPTIONS = [
  { value: 3, label: '3 Months' },
  { value: 6, label: '6 Months' },
  { value: 12, label: '12 Months' },
]

const TASK_STATUS_META = {
  QUEUED: { badge: 'badge-warning', icon: '◎', label: 'QUEUED' },
  RUNNING: { badge: 'badge-info', icon: '⟳', label: 'RUNNING' },
  COMPLETED: { badge: 'badge-success', icon: '✓', label: 'COMPLETED' },
  FAILED: { badge: 'badge-danger', icon: '✕', label: 'FAILED' },
}

const SCENARIO_PRESETS = {
  baseline: { label: 'Baseline (BAU)', renewablePpaPct: 0, fleetEvPct: 0, efficiencyPct: 0 },
  moderate: { label: 'Moderate Transition', renewablePpaPct: 40, fleetEvPct: 35, efficiencyPct: 12 },
  netZero: { label: 'Aggressive Net-Zero', renewablePpaPct: 85, fleetEvPct: 80, efficiencyPct: 25 },
}

/**
 * Apply interactive What-If decarbonization levers (PPA, Fleet EV, Efficiency)
 * with realistic gradual ramp-in across the forecast horizon.
 */
function applyScenarioToForecast(forecastPoints, controls, category) {
  const { renewablePpaPct = 0, fleetEvPct = 0, efficiencyPct = 0 } = controls || {}
  if (renewablePpaPct === 0 && fleetEvPct === 0 && efficiencyPct === 0) {
    return { adjustedForecast: forecastPoints, totalAvoided: 0, maxAbatementPct: 0 }
  }

  let baseAbatement = 0
  if (category === 'Electricity') {
    baseAbatement = (renewablePpaPct * 0.7 + efficiencyPct * 0.3) / 100
  } else if (category === 'Transportation') {
    baseAbatement = (fleetEvPct * 0.75 + efficiencyPct * 0.25) / 100
  } else if (category) {
    baseAbatement = (efficiencyPct * 0.8 + renewablePpaPct * 0.2) / 100
  } else {
    // Enterprise weighted across Scope 2 (48%), Fleet (23%), Efficiency across all ops (29%)
    baseAbatement = (renewablePpaPct * 0.48 + fleetEvPct * 0.23 + efficiencyPct * 0.55) / 100
  }

  const cappedAbatement = Math.min(0.75, Math.max(0, baseAbatement))
  const count = forecastPoints.length || 1
  let totalAvoided = 0

  const adjustedForecast = forecastPoints.map((pt, idx) => {
    const ramp = 0.45 + 0.55 * ((idx + 1) / count)
    const factor = 1 - cappedAbatement * ramp
    const nextPred = Math.max(0, Math.round(Number(pt.predicted) * factor))
    const nextLower = Math.max(0, Math.round(Number(pt.lower) * factor))
    const nextUpper = Math.max(0, Math.round(Number(pt.upper) * factor))
    totalAvoided += Math.max(0, Number(pt.predicted) - nextPred)
    return {
      ...pt,
      baselinePredicted: Number(pt.predicted),
      predicted: nextPred,
      lower: nextLower,
      upper: nextUpper,
    }
  })

  return {
    adjustedForecast,
    totalAvoided,
    maxAbatementPct: Math.round(cappedAbatement * 100),
  }
}

/**
 * Normalize backend forecast payloads (supports { historical, forecast },
 * { data: ... }, or raw PostgreSQL `forecasts` table rows) into safe numbers.
 */
function normalizeForecastResponse(raw, horizon, category) {
  const payload = raw?.data || raw
  if (!payload) {
    const share = category ? (mockForecastData.categoryShares?.[category] ?? 0.25) : 1
    return {
      isLive: false,
      modelVersion: mockForecastData.modelVersion || 'v2.1-NP',
      historical: mockForecastData.historical.map(h => ({
        period: h.period,
        actual: Math.round(Number(h.actual) * share),
      })),
      forecast: mockForecastData.forecast.slice(0, horizon).map(f => ({
        period: f.period,
        predicted: Math.round(Number(f.predicted) * share),
        lower: Math.round(Number(f.lower) * share),
        upper: Math.round(Number(f.upper) * share),
      })),
    }
  }

  // Handle raw array of DB `forecasts` rows if returned directly
  if (Array.isArray(payload)) {
    const forecastRows = payload.slice(0, horizon).map(row => {
      const pred = Number(row.predicted ?? row.predicted_co2e ?? 0)
      return {
        period: row.period,
        predicted: pred,
        lower: Number(row.lower ?? Math.round(pred * 0.88)),
        upper: Number(row.upper ?? Math.round(pred * 1.12)),
      }
    })
    return {
      isLive: true,
      modelVersion: payload[0]?.model_version || 'v2.1-NP',
      historical: mockForecastData.historical,
      forecast: forecastRows,
    }
  }

  const historical = (payload.historical || []).map(h => ({
    period: h.period,
    actual: Number(h.actual ?? h.value ?? 0),
  }))

  const forecast = (payload.forecast || []).slice(0, horizon).map(f => {
    const pred = Number(f.predicted ?? f.predicted_co2e ?? 0)
    return {
      period: f.period,
      predicted: pred,
      lower: Number(f.lower ?? Math.round(pred * 0.88)),
      upper: Number(f.upper ?? Math.round(pred * 1.12)),
    }
  })

  return {
    isLive: true,
    modelVersion: payload.modelVersion || payload.model_version || 'v2.1-NP',
    historical,
    forecast,
  }
}

/**
 * Custom Recharts tooltip clearly separating Historical Actuals from AI Forecast & CI range.
 */
function ForecastTooltip({ active, payload, label, boundaryPeriod, showComparison }) {
  if (!active || !payload || payload.length === 0) return null
  const point = payload[0]?.payload || {}
  const hasActual = point.actual !== null && point.actual !== undefined
  const hasPredicted = point.predicted !== null && point.predicted !== undefined
  const isBoundary = label === boundaryPeriod
  const monthlySaved = point.baseline != null && point.predicted != null
    ? Math.max(0, Number(point.baseline) - Number(point.predicted))
    : 0

  return (
    <div style={{
      background: '#111820',
      border: '1px solid rgba(255,255,255,0.1)',
      borderRadius: 8,
      padding: '10px 12px',
      fontSize: 11,
      fontFamily: 'var(--font-mono)',
      minWidth: 210,
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 10 }}>
        <span style={{ color: '#e8edf3', fontWeight: 700 }}>{label}</span>
        <span style={{
          fontSize: 9,
          padding: '2px 6px',
          borderRadius: 4,
          background: isBoundary ? 'rgba(255,171,0,0.15)' : hasActual ? 'rgba(0,229,160,0.15)' : 'rgba(0,188,212,0.15)',
          color: isBoundary ? '#ffab00' : hasActual ? '#00e5a0' : '#00bcd4',
          textTransform: 'uppercase',
        }}>
          {isBoundary ? 'Handoff' : hasActual ? 'Historical' : 'Forecast'}
        </span>
      </div>
      {hasActual && (
        <div style={{ color: '#00e5a0', marginBottom: 3 }}>
          Actual: <strong>{Number(point.actual).toLocaleString()} tCO₂e</strong>
        </div>
      )}
      {hasPredicted && !isBoundary && (
        <>
          <div style={{ color: '#00bcd4', marginBottom: 3 }}>
            Predicted: <strong>{Number(point.predicted).toLocaleString()} tCO₂e</strong>
          </div>
          {showComparison && point.baseline != null && point.baseline !== point.predicted && (
            <div style={{ color: '#8899aa', marginBottom: 3 }}>
              Baseline (BAU): {Number(point.baseline).toLocaleString()} tCO₂e
            </div>
          )}
          {showComparison && point.netZero != null && (
            <div style={{ color: '#a78bfa', marginBottom: 3 }}>
              Net-Zero Target: {Number(point.netZero).toLocaleString()} tCO₂e
            </div>
          )}
          {monthlySaved > 0 && (
            <div style={{ color: '#00e5a0', fontSize: 10, marginBottom: 3 }}>
              Scenario Savings: -{monthlySaved.toLocaleString()} tCO₂e
            </div>
          )}
          {point.lower != null && point.upper != null && (
            <div style={{ color: '#8899aa', fontSize: 10 }}>
              95% CI: {Number(point.lower).toLocaleString()} – {Number(point.upper).toLocaleString()} t
            </div>
          )}
        </>
      )}
    </div>
  )
}

export default function Forecast() {
  const { showToast } = useGlobalToast()
  const navigate = useNavigate()
  const [data, setData] = useState(null)
  const [categories, setCategories] = useState(mockCategories)
  const [horizon, setHorizon] = useState(6)
  const [selectedCategory, setSelectedCategory] = useState('')
  const [loading, setLoading] = useState(true)
  const [generating, setGenerating] = useState(false)
  const [errorState, setErrorState] = useState(null)
  const [schedulerJob, setSchedulerJob] = useState(null)
  const [sortField, setSortField] = useState('period')
  const [sortAsc, setSortAsc] = useState(true)
  const [scenarioId, setScenarioId] = useState('baseline')
  const [scenarioControls, setScenarioControls] = useState(SCENARIO_PRESETS.baseline)
  const [showScenarioPanel, setShowScenarioPanel] = useState(true)
  const [compareScenarios, setCompareScenarios] = useState(true)
  const pollTimerRef = useRef(null)

  useEffect(() => {
    return () => {
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current)
    }
  }, [])

  useEffect(() => {
    api.getCategories()
      .then(res => {
        const list = res?.data || res
        if (Array.isArray(list) && list.length > 0) {
          setCategories(list)
        }
      })
      .catch(() => {
        // Keep mockCategories fallback
      })
  }, [])

  const loadForecast = useCallback(async (targetHorizon = horizon, targetCategory = selectedCategory) => {
    setErrorState(null)
    try {
      const response = await api.getForecast({
        horizon: targetHorizon,
        category: targetCategory,
      })
      setData(normalizeForecastResponse(response, targetHorizon, targetCategory))
    } catch (err) {
      if (!err.message?.includes('404') && !err.message?.includes("Can't find")) {
        setErrorState({
          message: err.message || 'Failed to load forecast data from server.',
          action: 'load',
        })
      }
      setData(normalizeForecastResponse(null, targetHorizon, targetCategory))
    } finally {
      setLoading(false)
    }
  }, [horizon, selectedCategory])

  useEffect(() => {
    loadForecast(horizon, selectedCategory)
  }, [horizon, selectedCategory, loadForecast])

  const handleHorizonChange = (nextHorizon) => {
    setHorizon(nextHorizon)
    showToast(`Forecast horizon set to ${nextHorizon} months`, 'info')
  }

  const handleCategoryChange = (e) => {
    const nextCat = e.target.value
    setSelectedCategory(nextCat)
    showToast(nextCat ? `Filtered forecast: ${nextCat}` : 'Showing all categories', 'info')
  }

  const handleResetFilters = () => {
    setHorizon(6)
    setSelectedCategory('')
    showToast('Forecast filters reset', 'info')
  }

  const handleScenarioPreset = (presetKey) => {
    const preset = SCENARIO_PRESETS[presetKey]
    if (!preset) return
    setScenarioId(presetKey)
    setScenarioControls({
      renewablePpaPct: preset.renewablePpaPct,
      fleetEvPct: preset.fleetEvPct,
      efficiencyPct: preset.efficiencyPct,
    })
    showToast(`Scenario applied: ${preset.label}`, 'info')
  }

  const handleScenarioSlider = (field, value) => {
    setScenarioId('custom')
    setScenarioControls(prev => ({ ...prev, [field]: Number(value) }))
  }

  const pollForecastTask = useCallback((taskId) => {
    let attempts = 0
    const maxAttempts = 20

    const poll = async () => {
      attempts++
      if (attempts > maxAttempts) {
        setGenerating(false)
        setSchedulerJob({ taskId, status: 'FAILED', progressLabel: 'Scheduler polling timed out' })
        setErrorState({ message: 'Forecast task timed out while waiting for C++ scheduler.', action: 'generate' })
        return
      }

      try {
        const statusRes = await api.getTaskStatus(taskId)
        const nextStatus = statusRes?.status || statusRes?.data?.status || 'RUNNING'
        setSchedulerJob({
          taskId,
          status: nextStatus,
          progressLabel:
            nextStatus === 'COMPLETED'
              ? 'Forecast stored in PostgreSQL'
              : nextStatus === 'FAILED'
                ? (statusRes?.error_message || 'Worker execution failed')
                : 'C++ Priority Scheduler executing forecast worker...',
        })

        if (nextStatus === 'COMPLETED') {
          await loadForecast(horizon, selectedCategory)
          setGenerating(false)
          showToast('Forecast regenerated via C++ scheduler!', 'success')
          return
        }

        if (nextStatus === 'FAILED') {
          setGenerating(false)
          setErrorState({
            message: statusRes?.error_message || 'Forecast generation task failed.',
            action: 'generate',
          })
          showToast('Forecast generation failed', 'error')
          return
        }

        pollTimerRef.current = setTimeout(poll, 1500)
      } catch {
        pollTimerRef.current = setTimeout(poll, 2000)
      }
    }

    pollTimerRef.current = setTimeout(poll, 1200)
  }, [horizon, selectedCategory, loadForecast, showToast])

  const handleGenerate = async () => {
    if (pollTimerRef.current) clearTimeout(pollTimerRef.current)
    setErrorState(null)
    setGenerating(true)
    setSchedulerJob({
      status: 'QUEUED',
      progressLabel: 'Dispatching FORECAST_GENERATION job to C++ scheduler...',
    })

    try {
      let response = null
      let offlineOrUnmounted = false

      try {
        response = await api.generateForecast({
          horizon,
          category: selectedCategory || undefined,
          scenario: scenarioId !== 'baseline' ? { id: scenarioId, ...scenarioControls } : undefined,
        })
        if (!response) offlineOrUnmounted = true
      } catch (genErr) {
        if (genErr.message?.includes('404') || genErr.message?.includes("Can't find")) {
          offlineOrUnmounted = true
        } else {
          throw genErr
        }
      }

      const taskId = response?.taskId || response?.task_id || response?.data?.taskId
      if (taskId) {
        setSchedulerJob({
          taskId,
          status: response?.status || 'QUEUED',
          progressLabel: 'Task queued — polling C++ scheduler status...',
        })
        pollForecastTask(taskId)
        return
      }

      if (offlineOrUnmounted) {
        // Simulate scheduler lifecycle smoothly when backend forecast route is offline/unmounted
        pollTimerRef.current = setTimeout(() => {
          setSchedulerJob({
            status: 'RUNNING',
            progressLabel: 'Baseline predictive engine computing projection...',
          })
          pollTimerRef.current = setTimeout(async () => {
            await loadForecast(horizon, selectedCategory)
            setSchedulerJob({
              status: 'COMPLETED',
              progressLabel: 'Baseline forecast refreshed (offline simulation)',
            })
            setGenerating(false)
            showToast('Baseline forecast refreshed', 'success')
          }, 800)
        }, 500)
        return
      }

      await loadForecast(horizon, selectedCategory)
      setSchedulerJob({
        status: 'COMPLETED',
        progressLabel: 'Forecast regenerated and persisted',
      })
      setGenerating(false)
      showToast('Forecast regenerated successfully', 'success')
    } catch (err) {
      setGenerating(false)
      setSchedulerJob({
        status: 'FAILED',
        progressLabel: err.message || 'Generation failed',
      })
      setErrorState({
        message: err.message || 'Failed to generate new forecast.',
        action: 'generate',
      })
      showToast(err.message || 'Forecast generation failed', 'error')
    }
  }

  const d = data || normalizeForecastResponse(null, horizon, selectedCategory)

  const scenarioResult = useMemo(
    () => applyScenarioToForecast(d.forecast || [], scenarioControls, selectedCategory),
    [d.forecast, scenarioControls, selectedCategory]
  )
  const netZeroResult = useMemo(
    () => applyScenarioToForecast(d.forecast || [], SCENARIO_PRESETS.netZero, selectedCategory),
    [d.forecast, selectedCategory]
  )
  const activeForecast = scenarioResult.adjustedForecast
  const netZeroForecast = netZeroResult.adjustedForecast
  const latestActual = d.historical[d.historical.length - 1]
  const latestActualValue = Number(latestActual?.actual || 0)

  const sortedForecastRows = useMemo(() => {
    const enriched = (activeForecast || []).map(f => {
      const deltaPct = latestActualValue > 0
        ? ((Number(f.predicted) - latestActualValue) / latestActualValue) * 100
        : 0
      return { ...f, deltaPct }
    })

    return enriched.sort((a, b) => {
      const aVal = sortField === 'delta' ? a.deltaPct : a[sortField]
      const bVal = sortField === 'delta' ? b.deltaPct : b[sortField]
      if (typeof aVal === 'string') {
        return sortAsc ? aVal.localeCompare(bVal) : bVal.localeCompare(aVal)
      }
      return sortAsc ? Number(aVal) - Number(bVal) : Number(bVal) - Number(aVal)
    })
  }, [activeForecast, latestActualValue, sortField, sortAsc])

  const forecastNarrative = useMemo(() => {
    const endPoint = activeForecast[activeForecast.length - 1]
    const netZeroEnd = netZeroForecast[netZeroForecast.length - 1]
    const endPred = Number(endPoint?.predicted || 0)
    const pctChange = latestActualValue > 0
      ? (((endPred - latestActualValue) / latestActualValue) * 100).toFixed(1)
      : '0.0'
    const totalProjected = activeForecast.reduce((sum, f) => sum + Number(f.predicted || 0), 0)
    const endSpread = endPoint ? Math.round((Number(endPoint.upper) - Number(endPoint.lower)) / 2) : 0
    const velocity = latestActualValue && endPoint && activeForecast.length > 0
      ? Math.round((endPred - latestActualValue) / activeForecast.length)
      : 0
    const remainingToNetZero = Math.max(0, endPred - Number(netZeroEnd?.predicted || 0))
    const scenarioName = SCENARIO_PRESETS[scenarioId]?.label || 'Custom Scenario'
    const catLabel = selectedCategory || 'All Enterprise Categories'

    const directionPhrase = Number(pctChange) <= 0
      ? `a ${Math.abs(Number(pctChange))}% reduction`
      : `a ${pctChange}% increase`

    const headline = endPoint
      ? `${catLabel} projected to reach ${endPred.toLocaleString()} tCO₂e by ${endPoint.period} (${directionPhrase} vs ${latestActual?.period || 'latest actual'}).`
      : `Select a horizon or generate a forecast to view projected trajectory.`

    const bullets = [
      `Trajectory & Uncertainty: Averaging ${velocity > 0 ? `+${velocity}` : velocity} t/mo across ${horizon} months (${totalProjected.toLocaleString()} tCO₂e cumulative), with a 95% confidence spread of ±${endSpread.toLocaleString()} t at horizon end.`,
      scenarioResult.totalAvoided > 0
        ? `Scenario Impact (${scenarioName}): Active abatement levers avoid ${scenarioResult.totalAvoided.toLocaleString()} tCO₂e compared to BAU (${remainingToNetZero.toLocaleString()} t/mo gap remaining to Aggressive Net-Zero).`
        : `Abatement Opportunity: Modeling Aggressive Net-Zero (85% PPA, 80% Fleet EV, 25% Efficiency) can unlock up to ${netZeroResult.totalAvoided.toLocaleString()} tCO₂e in cumulative avoidance over ${horizon} months.`,
      `Recommended Focus: Prioritize ${selectedCategory === 'Transportation' ? 'fleet electrification & HVO100 routing' : selectedCategory ? `${selectedCategory} efficiency & green sourcing` : 'Scope 2 renewable PPA procurement alongside HVAC & fleet electrification'} to stay inside the Net-Zero corridor.`,
    ]

    const copilotPrompt = `Analyze our ${horizon}-month carbon forecast for ${catLabel} under "${scenarioName}": latest actual is ${latestActualValue.toLocaleString()} tCO₂e, projected end-of-horizon is ${endPred.toLocaleString()} tCO₂e (${pctChange}%), with ${scenarioResult.totalAvoided.toLocaleString()} tCO₂e scenario savings. What concrete reduction actions should we prioritize?`

    return { headline, bullets, copilotPrompt }
  }, [
    activeForecast,
    netZeroForecast,
    latestActualValue,
    latestActual,
    horizon,
    selectedCategory,
    scenarioId,
    scenarioResult.totalAvoided,
    netZeroResult.totalAvoided,
  ])

  if (loading) {
    return <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '60vh' }}><div className="loader"></div></div>
  }

  // Combine historical and forecast into one chart dataset
  const lastHist = d.historical[d.historical.length - 1]
  const chartData = [
    ...d.historical.map(h => ({
      period: h.period,
      actual: h.actual,
      predicted: null,
      baseline: null,
      netZero: null,
      upper: null,
      lower: null,
    })),
    ...(lastHist ? [{
      period: lastHist.period,
      actual: lastHist.actual,
      predicted: lastHist.actual,
      baseline: lastHist.actual,
      netZero: lastHist.actual,
      upper: lastHist.actual,
      lower: lastHist.actual,
    }] : []),
    ...activeForecast.map((f, idx) => ({
      period: f.period,
      actual: null,
      predicted: f.predicted,
      baseline: f.baselinePredicted ?? d.forecast[idx]?.predicted ?? f.predicted,
      netZero: netZeroForecast[idx]?.predicted ?? f.predicted,
      upper: f.upper,
      lower: f.lower,
    })),
  ]

  // Remove duplicate bridge point
  const uniqueChart = chartData.filter((item, index, self) =>
    index === self.findIndex(t => t.period === item.period && t.predicted === item.predicted)
  )

  const lastForecast = activeForecast[activeForecast.length - 1]
  const reductionPct = latestActual && lastForecast && latestActual.actual > 0
    ? (((latestActual.actual - lastForecast.predicted) / latestActual.actual) * 100).toFixed(1)
    : 0

  const avgHistorical = d.historical.length > 0
    ? Math.round(d.historical.reduce((sum, h) => sum + Number(h.actual || 0), 0) / d.historical.length)
    : 0
  const cumulativeProjected = activeForecast.reduce((sum, f) => sum + Number(f.predicted || 0), 0)
  const avgForecast = activeForecast.length > 0 ? Math.round(cumulativeProjected / activeForecast.length) : 0
  const monthlyVelocity = latestActual && lastForecast && activeForecast.length > 0
    ? Math.round((Number(lastForecast.predicted) - Number(latestActual.actual)) / activeForecast.length)
    : 0
  const trendStatus = monthlyVelocity < -15
    ? { label: '↓ Decarbonizing', badge: 'badge-success' }
    : monthlyVelocity > 15
      ? { label: '↑ Rising Trend', badge: 'badge-warning' }
      : { label: '→ Stabilizing', badge: 'badge-info' }

  const handleSort = (field) => {
    if (sortField === field) {
      setSortAsc(prev => !prev)
    } else {
      setSortField(field)
      setSortAsc(field === 'period')
    }
  }

  const handleExportForecastCSV = () => {
    if ((d.historical?.length || 0) === 0 && (activeForecast?.length || 0) === 0) {
      showToast('No forecast data available to export', 'error')
      return
    }
    const scenarioLabel = SCENARIO_PRESETS[scenarioId]?.label || `Custom (PPA ${scenarioControls.renewablePpaPct}%, EV ${scenarioControls.fleetEvPct}%, Eff ${scenarioControls.efficiencyPct}%)`
    const metaLines = [
      '# EcoInsight Carbon Emissions Forecast Export',
      `# Horizon: ${horizon} Months | Category: ${selectedCategory || 'All Categories'} | Scenario: ${scenarioLabel} | Model: ${d.modelVersion}`,
      `# Exported At: ${new Date().toISOString()}`,
      'Type,Period,Value (tCO2e),Lower 95% CI (tCO2e),Upper 95% CI (tCO2e),Delta vs Latest Actual (%)',
    ]
    const histRows = (d.historical || []).map(h =>
      `Actual,${h.period},${h.actual},,,`
    )
    const predRows = sortedForecastRows.map(f =>
      `Forecast,${f.period},${f.predicted},${f.lower},${f.upper},${f.deltaPct.toFixed(1)}%`
    )
    const csvContent = [...metaLines, ...histRows, ...predRows].join('\n')
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    const catSlug = (selectedCategory || 'all').toLowerCase().replace(/[^a-z0-9]/gi, '_')
    link.download = `ecoinsight_forecast_${catSlug}_${horizon}m_${new Date().toISOString().slice(0, 10)}.csv`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
    showToast(`Exported ${horizon}-month forecast CSV`, 'success')
  }

  return (
    <div className="fade-in">
      <div className="page-header">
        <div className="page-header-top">
          <div>
            <h1 className="page-title" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              Predictive AI & Forecast
              <span className={`badge ${d.isLive ? 'badge-success' : 'badge-info'}`} style={{ fontSize: 10 }}>
                {d.isLive ? 'LIVE API' : 'BASELINE MODEL'}
              </span>
            </h1>
            <p className="page-description">
              AI-driven emission trajectory projection across {horizon}-month forward horizon. Historical actuals vs predicted future values.
            </p>
          </div>
          <div className="page-header-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-secondary btn-sm" onClick={handleExportForecastCSV}>
              📥 Export Forecast CSV
            </button>
            <button type="button" className="btn btn-primary" onClick={handleGenerate} disabled={generating}>
              {generating ? (
                <><span className="loader" style={{ width: 14, height: 14, borderWidth: 2 }}></span> Generating...</>
              ) : (
                '🔮 Generate New Forecast'
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Error Banner with Retry */}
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
            <strong>⚠ Forecast Error:</strong> {errorState.message}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={() => (errorState.action === 'generate' ? handleGenerate() : loadForecast(horizon, selectedCategory))}
            >
              ↻ Retry
            </button>
            <button type="button" className="btn btn-sm btn-outline" onClick={() => setErrorState(null)}>
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* C++ Scheduler Task Status Bar */}
      {schedulerJob && (
        <div
          className="card"
          style={{
            marginBottom: 'var(--space-md)',
            borderColor: schedulerJob.status === 'FAILED' ? 'rgba(255,82,82,0.4)' : 'var(--border-hover)',
          }}
        >
          <div className="card-body" style={{ padding: '10px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span className={`badge ${(TASK_STATUS_META[schedulerJob.status] || TASK_STATUS_META.QUEUED).badge}`}>
                {(TASK_STATUS_META[schedulerJob.status] || TASK_STATUS_META.QUEUED).icon}{' '}
                {(TASK_STATUS_META[schedulerJob.status] || TASK_STATUS_META.QUEUED).label}
              </span>
              {schedulerJob.taskId && (
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text-tertiary)' }}>
                  TASK #{schedulerJob.taskId}
                </span>
              )}
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                {schedulerJob.progressLabel}
              </span>
            </div>
            {!generating && (
              <button
                type="button"
                className="btn btn-sm btn-outline"
                onClick={() => setSchedulerJob(null)}
                style={{ fontSize: 11, padding: '2px 8px' }}
              >
                ✕ Clear
              </button>
            )}
          </div>
        </div>
      )}

      {/* Forecast Period & Category Filters */}
      <div className="card" style={{ marginBottom: 'var(--space-lg)' }}>
        <div className="card-body" style={{ padding: 'var(--space-md) var(--space-lg)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 1, color: 'var(--text-tertiary)' }}>
              Forecast Horizon
            </span>
            <div className="page-header-tabs" style={{ margin: 0 }}>
              {HORIZON_OPTIONS.map(opt => (
                <button
                  key={opt.value}
                  type="button"
                  className={`page-header-tab ${horizon === opt.value ? 'active' : ''}`}
                  onClick={() => handleHorizonChange(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <label htmlFor="forecast-category-filter" style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-tertiary)' }}>
              Category:
            </label>
            <select
              id="forecast-category-filter"
              className="form-select"
              value={selectedCategory}
              onChange={handleCategoryChange}
              style={{ width: 180 }}
            >
              <option value="">All Categories</option>
              {categories.map(cat => (
                <option key={cat.id} value={cat.name}>{cat.name}</option>
              ))}
            </select>
            {(horizon !== 6 || selectedCategory) && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={handleResetFilters}>
                ↺ Reset
              </button>
            )}
          </div>
        </div>
      </div>

      {/* What-If Reduction Scenario Controls */}
      <div className="card" style={{ marginBottom: 'var(--space-lg)' }}>
        <div
          className="card-header"
          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div className="card-title">🎛️ What-If Reduction Scenario Controls</div>
            {scenarioResult.totalAvoided > 0 ? (
              <span className="badge badge-success" style={{ fontSize: 10 }}>
                -{scenarioResult.totalAvoided.toLocaleString()} tCO₂e avoided ({horizon}M)
              </span>
            ) : (
              <span className="badge badge-info" style={{ fontSize: 10 }}>Baseline (BAU)</span>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {Object.entries(SCENARIO_PRESETS).map(([key, preset]) => (
              <button
                key={key}
                type="button"
                className={`btn btn-sm ${scenarioId === key ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => handleScenarioPreset(key)}
                style={{ fontSize: 11 }}
              >
                {preset.label}
              </button>
            ))}
            <button
              type="button"
              className="btn btn-sm btn-outline"
              onClick={() => setShowScenarioPanel(prev => !prev)}
              style={{ fontSize: 11 }}
            >
              {showScenarioPanel ? '▲ Hide Sliders' : '▼ Tune Levers'}
            </button>
          </div>
        </div>

        {showScenarioPanel && (
          <div className="card-body" style={{ paddingTop: 'var(--space-md)' }}>
            <div className="grid-3" style={{ gap: 'var(--space-lg)' }}>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 6 }}>
                  <label htmlFor="slider-ppa" style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>
                    ⚡ Renewable Power / PPA
                  </label>
                  <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent-primary)', fontWeight: 700 }}>
                    {scenarioControls.renewablePpaPct}%
                  </span>
                </div>
                <input
                  id="slider-ppa"
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={scenarioControls.renewablePpaPct}
                  onChange={(e) => handleScenarioSlider('renewablePpaPct', e.target.value)}
                  style={{ width: '100%', accentColor: 'var(--accent-primary)', cursor: 'pointer' }}
                />
                <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginTop: 4 }}>
                  Scope 2 grid electricity transition via green tariffs & solar PPAs
                </div>
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 6 }}>
                  <label htmlFor="slider-ev" style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>
                    🚛 Fleet Electrification (EV)
                  </label>
                  <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent-secondary)', fontWeight: 700 }}>
                    {scenarioControls.fleetEvPct}%
                  </span>
                </div>
                <input
                  id="slider-ev"
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={scenarioControls.fleetEvPct}
                  onChange={(e) => handleScenarioSlider('fleetEvPct', e.target.value)}
                  style={{ width: '100%', accentColor: 'var(--accent-secondary)', cursor: 'pointer' }}
                />
                <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginTop: 4 }}>
                  Diesel vehicle replacement & HVO100 renewable fuel adoption
                </div>
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 6 }}>
                  <label htmlFor="slider-eff" style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>
                    🏭 HVAC & Ops Efficiency
                  </label>
                  <span style={{ fontFamily: 'var(--font-mono)', color: '#7c4dff', fontWeight: 700 }}>
                    {scenarioControls.efficiencyPct}%
                  </span>
                </div>
                <input
                  id="slider-eff"
                  type="range"
                  min={0}
                  max={40}
                  step={2}
                  value={scenarioControls.efficiencyPct}
                  onChange={(e) => handleScenarioSlider('efficiencyPct', e.target.value)}
                  style={{ width: '100%', accentColor: '#7c4dff', cursor: 'pointer' }}
                />
                <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginTop: 4 }}>
                  Smart facility setbacks, heat recovery & server load balancing
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Stats */}
      <div className="grid-4" style={{ marginBottom: 'var(--space-lg)' }}>
        <div className="stat-card">
          <div className="stat-card-label">Current Monthly</div>
          <div className="stat-card-value" style={{ fontSize: '22px' }}>
            {(latestActual?.actual ?? 0).toLocaleString()}<span className="unit">t</span>
          </div>
          <div style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
            Latest actual ({latestActual?.period || '—'})
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-card-label">{horizon}-Month Forecast</div>
          <div className="stat-card-value" style={{ fontSize: '22px', color: 'var(--accent-primary)' }}>
            {(lastForecast?.predicted ?? 0).toLocaleString()}<span className="unit">t</span>
          </div>
          <div style={{ fontSize: '11px', color: Number(reductionPct) >= 0 ? 'var(--accent-primary)' : 'var(--accent-warning)' }}>
            {Number(reductionPct) >= 0 ? `↓ ${reductionPct}% projected reduction` : `↑ ${Math.abs(Number(reductionPct))}% projected rise`}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-card-label">Confidence Interval</div>
          <div className="stat-card-value" style={{ fontSize: '22px' }}>
            95%<span className="unit">CI</span>
          </div>
          <div style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>Upper/lower bounds shown</div>
        </div>
        <div className="stat-card">
          <div className="stat-card-label">Model Version</div>
          <div className="stat-card-value" style={{ fontSize: '22px' }}>
            {d.modelVersion}
          </div>
          <div style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
            {selectedCategory ? `Scope: ${selectedCategory}` : 'All enterprise categories'}
          </div>
        </div>
      </div>

      {/* Forecast Chart */}
      <div className="card" style={{ marginBottom: 'var(--space-md)' }}>
        <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
          <div>
            <div className="card-title">
              Emission Forecast — Actual vs Predicted {selectedCategory ? `(${selectedCategory})` : ''}
            </div>
            <div className="card-subtitle">
              Historical data with {horizon}-month forward projection and 95% confidence intervals
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
            <div className="chart-legend">
              <div className="chart-legend-item">
                <div className="chart-legend-dot" style={{ background: '#00e5a0' }}></div>
                Actual
              </div>
              <div className="chart-legend-item">
                <div className="chart-legend-dot" style={{ background: '#00bcd4' }}></div>
                {scenarioId === 'baseline' ? 'Predicted' : 'Active Scenario'}
              </div>
              {compareScenarios && scenarioId !== 'baseline' && (
                <div className="chart-legend-item">
                  <div className="chart-legend-dot" style={{ background: '#8899aa' }}></div>
                  Baseline (BAU)
                </div>
              )}
              {compareScenarios && scenarioId !== 'netZero' && (
                <div className="chart-legend-item">
                  <div className="chart-legend-dot" style={{ background: '#7c4dff' }}></div>
                  Net-Zero Target
                </div>
              )}
              <div className="chart-legend-item">
                <div className="chart-legend-dot" style={{ background: 'rgba(0,188,212,0.2)', width: 16, borderRadius: 2, height: 8 }}></div>
                95% CI Band
              </div>
            </div>
            <button
              type="button"
              className={`btn btn-sm ${compareScenarios ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setCompareScenarios(prev => !prev)}
              style={{ fontSize: 11 }}
            >
              {compareScenarios ? '✓ Compare Scenarios ON' : 'Compare Scenarios OFF'}
            </button>
          </div>
        </div>
        <div className="card-body">
          {/* Actual vs Forecast Trend Summary Strip */}
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 16,
            padding: '12px 16px',
            marginBottom: 'var(--space-md)',
            background: 'var(--bg-tertiary)',
            borderRadius: 'var(--radius-sm)',
            border: '1px solid var(--border-primary)',
          }}>
            <div style={{ display: 'flex', gap: 'var(--space-xl)', flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: '1.2px', color: 'var(--text-tertiary)', textTransform: 'uppercase' }}>
                  Historical Avg
                </div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 15, fontWeight: 700, color: '#00e5a0' }}>
                  {avgHistorical.toLocaleString()} t/mo
                </div>
              </div>
              <div>
                <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: '1.2px', color: 'var(--text-tertiary)', textTransform: 'uppercase' }}>
                  Forecast Avg
                </div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 15, fontWeight: 700, color: '#00bcd4' }}>
                  {avgForecast.toLocaleString()} t/mo
                </div>
              </div>
              <div>
                <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: '1.2px', color: 'var(--text-tertiary)', textTransform: 'uppercase' }}>
                  Projected Velocity
                </div>
                <div style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: 15,
                  fontWeight: 700,
                  color: monthlyVelocity <= 0 ? 'var(--accent-primary)' : 'var(--accent-warning)',
                }}>
                  {monthlyVelocity > 0 ? `+${monthlyVelocity}` : monthlyVelocity} t/mo
                </div>
              </div>
              <div>
                <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: '1.2px', color: 'var(--text-tertiary)', textTransform: 'uppercase' }}>
                  Cumulative ({horizon}M)
                </div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>
                  {cumulativeProjected.toLocaleString()} tCO₂e
                </div>
              </div>
            </div>
            <span className={`badge ${trendStatus.badge}`} style={{ fontSize: 11 }}>
              {trendStatus.label}
            </span>
          </div>

          <div style={{ height: 400 }}>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={uniqueChart} margin={{ top: 18, right: 30, left: 0, bottom: 5 }}>
                <defs>
                  <linearGradient id="forecastActualGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#00e5a0" stopOpacity={0.25} />
                    <stop offset="100%" stopColor="#00e5a0" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="forecastPredGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#00bcd4" stopOpacity={0.15} />
                    <stop offset="100%" stopColor="#00bcd4" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.04)" />
                <XAxis
                  dataKey="period"
                  tick={{ fill: '#556677', fontSize: 10, fontFamily: 'var(--font-mono)' }}
                  axisLine={{ stroke: 'rgba(255,255,255,0.06)' }}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fill: '#556677', fontSize: 10, fontFamily: 'var(--font-mono)' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip content={<ForecastTooltip boundaryPeriod={lastHist?.period} showComparison={compareScenarios} />} />
                {lastHist?.period && (
                  <ReferenceLine
                    x={lastHist.period}
                    stroke="#ffab00"
                    strokeDasharray="4 4"
                    label={{
                      value: 'FORECAST START',
                      fill: '#ffab00',
                      fontSize: 9,
                      fontFamily: 'var(--font-mono)',
                      position: 'top',
                    }}
                  />
                )}
                {/* Confidence band */}
                <Area type="monotone" dataKey="upper" stroke="none" fill="rgba(0,188,212,0.08)" connectNulls={false} />
                <Area type="monotone" dataKey="lower" stroke="none" fill="var(--bg-card)" connectNulls={false} />
                {/* Baseline comparison overlay when a custom/preset reduction scenario is active */}
                {compareScenarios && scenarioId !== 'baseline' && (
                  <Area
                    type="monotone" dataKey="baseline" stroke="#8899aa" fill="none"
                    strokeWidth={1.75} strokeDasharray="3 3" dot={false}
                    name="Baseline (BAU)" connectNulls={false}
                  />
                )}
                {/* Net-Zero target trajectory overlay */}
                {compareScenarios && scenarioId !== 'netZero' && (
                  <Area
                    type="monotone" dataKey="netZero" stroke="#7c4dff" fill="none"
                    strokeWidth={1.75} strokeDasharray="5 3" dot={false}
                    name="Net-Zero Target" connectNulls={false}
                  />
                )}
                {/* Actual */}
                <Area
                  type="monotone" dataKey="actual" stroke="#00e5a0" fill="url(#forecastActualGrad)"
                  strokeWidth={2.5} dot={{ fill: '#00e5a0', r: 4, strokeWidth: 0 }} name="Actual"
                  connectNulls={false}
                />
                {/* Predicted / Active Scenario */}
                <Area
                  type="monotone" dataKey="predicted" stroke="#00bcd4" fill="url(#forecastPredGrad)"
                  strokeWidth={2.5} strokeDasharray="6 3" dot={{ fill: '#00bcd4', r: 4, strokeWidth: 0 }}
                  name={scenarioId === 'baseline' ? 'Predicted' : 'Active Scenario'} connectNulls={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* AI Forecast Narrative & Copilot Handoff */}
      <div className="card" style={{ marginBottom: 'var(--space-md)', borderColor: 'var(--border-hover)' }}>
        <div
          className="card-header"
          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div className="card-title">🤖 AI Forecast Narrative & Executive Brief</div>
            <span className="badge badge-success" style={{ fontSize: 10 }}>SCENARIO GROUNDED</span>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                const summaryText = `${forecastNarrative.headline}\n\n${forecastNarrative.bullets.map(b => `• ${b}`).join('\n')}`
                navigator.clipboard.writeText(summaryText)
                showToast('Forecast narrative copied to clipboard!', 'success')
              }}
            >
              📋 Copy Brief
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => navigate('/ai', { state: { initialPrompt: forecastNarrative.copilotPrompt } })}
            >
              🤖 Discuss in AI Copilot ➔
            </button>
          </div>
        </div>
        <div className="card-body">
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', marginBottom: 10 }}>
            {forecastNarrative.headline}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {forecastNarrative.bullets.map((bullet, idx) => (
              <div key={idx} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                <span style={{ color: 'var(--accent-primary)', fontWeight: 700 }}>•</span>
                <span>{bullet}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Forecast Table */}
      <div className="card">
        <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div>
            <div className="card-title">Forecast Data Points</div>
            <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 2 }}>
              Click column headers to sort • Delta calculated vs latest actual ({latestActual?.period || '—'})
            </div>
          </div>
          <span className="badge badge-info">{horizon}-month projection</span>
        </div>
        <div className="card-body" style={{ padding: 0 }}>
          {sortedForecastRows.length === 0 ? (
            <div className="empty-state" style={{ padding: 'var(--space-xl)' }}>
              <div className="empty-state-icon">🔮</div>
              <div className="empty-state-title">No forecast points available</div>
              <div className="empty-state-text">
                Generate a new forecast or reset active filters to view projected emissions.
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn btn-primary btn-sm" onClick={handleGenerate} disabled={generating}>
                  🔮 Generate Forecast
                </button>
                {selectedCategory && (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={handleResetFilters}>
                    ↺ Reset Filters
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="table-responsive">
              <table className="data-table">
                <thead>
                  <tr>
                    <th style={{ cursor: 'pointer' }} onClick={() => handleSort('period')}>
                      Period {sortField === 'period' ? (sortAsc ? '▲' : '▼') : '↕'}
                    </th>
                    <th style={{ cursor: 'pointer' }} onClick={() => handleSort('predicted')}>
                      Predicted CO₂e {sortField === 'predicted' ? (sortAsc ? '▲' : '▼') : '↕'}
                    </th>
                    <th style={{ cursor: 'pointer' }} onClick={() => handleSort('lower')}>
                      Lower Bound (95% CI) {sortField === 'lower' ? (sortAsc ? '▲' : '▼') : '↕'}
                    </th>
                    <th style={{ cursor: 'pointer' }} onClick={() => handleSort('upper')}>
                      Upper Bound (95% CI) {sortField === 'upper' ? (sortAsc ? '▲' : '▼') : '↕'}
                    </th>
                    <th>Variance Range</th>
                    <th style={{ cursor: 'pointer' }} onClick={() => handleSort('delta')}>
                      Delta vs Latest {sortField === 'delta' ? (sortAsc ? '▲' : '▼') : '↕'}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sortedForecastRows.map((f, i) => {
                    const isReduction = f.deltaPct <= 0
                    return (
                      <tr key={f.period || i}>
                        <td style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{f.period}</td>
                        <td style={{ color: 'var(--accent-secondary)', fontWeight: 600 }}>
                          {f.predicted.toLocaleString()} t
                        </td>
                        <td>{f.lower.toLocaleString()} t</td>
                        <td>{f.upper.toLocaleString()} t</td>
                        <td>
                          <span style={{ color: 'var(--accent-warning)' }}>
                            ±{Math.round((f.upper - f.lower) / 2).toLocaleString()} t
                          </span>
                        </td>
                        <td>
                          <span className={`badge ${isReduction ? 'badge-success' : 'badge-warning'}`}>
                            {f.deltaPct > 0 ? `+${f.deltaPct.toFixed(1)}%` : `${f.deltaPct.toFixed(1)}%`}
                          </span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
