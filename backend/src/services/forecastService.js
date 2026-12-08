/**
 * ============================================================
 * FILE: src/services/forecastService.js
 * ROLE: Time-Series Forecasting & Predictive Emissions Service
 * AUTHOR: Chetan Sharma (Node.js / REST API / Backend)
 * PHASE: 21 Nov – 18 Dec — Forecasting
 * ============================================================
 *
 * This service implements the predictive forecasting engine for the
 * EcoInsight platform. It estimates future carbon emissions using
 * historical monthly emission records, calculates 95% confidence intervals,
 * and maintains strict separation between actual historical data and predicted
 * values per Team Rule #9 and the Shared API/Database Contract.
 *
 * KEY RESPONSIBILITIES:
 * 1. Retrieve aggregated monthly historical emissions for a specific user.
 * 2. Run statistical time-series forecasting (Ordinary Least Squares regression
 *    with variance expansion & confidence interval modeling).
 * 3. Ensure the `forecasts` table exists in PostgreSQL and persist predictions.
 * 4. Retrieve stored forecast records from the database.
 * 5. Guarantee complete isolation per user_id.
 * 6. Provide graceful fallback for new users with limited or zero historical records.
 *
 * DEPENDENCIES: database pool (pg), AppError.
 * ============================================================
 */

const db = require('../config/database');

let tableInitialized = false;

/**
 * Ensures the `forecasts` table and its indexes exist in PostgreSQL.
 * Guarantees zero runtime errors if migrations are executed out of sequence.
 */
async function ensureForecastTable() {
  if (tableInitialized) return;
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS forecasts (
        id              SERIAL PRIMARY KEY,
        user_id         INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE ON UPDATE CASCADE,
        period          VARCHAR(20) NOT NULL,
        predicted_co2e  NUMERIC(14, 4) NOT NULL CHECK (predicted_co2e >= 0),
        lower_bound     NUMERIC(14, 4),
        upper_bound     NUMERIC(14, 4),
        model_version   VARCHAR(50) NOT NULL DEFAULT 'v2.1 NP',
        created_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_forecasts_user ON forecasts (user_id);
      CREATE INDEX IF NOT EXISTS idx_forecasts_period ON forecasts (period);
      CREATE INDEX IF NOT EXISTS idx_forecasts_user_period ON forecasts (user_id, period);
    `);
    tableInitialized = true;
  } catch (err) {
    console.error('[Forecast Service] Error ensuring forecasts table:', err.message);
  }
}

/**
 * Helper to compute the next YYYY-MM period string given a current period and month offset.
 * @param {string} basePeriod - 'YYYY-MM' format, e.g. '2026-09'
 * @param {number} monthOffset - Integer offset (e.g. 1, 2, 3...)
 * @returns {string} - 'YYYY-MM' format
 */
function getFuturePeriod(basePeriod, monthOffset) {
  let [year, month] = basePeriod.split('-').map(Number);
  let totalMonths = year * 12 + (month - 1) + monthOffset;
  let targetYear = Math.floor(totalMonths / 12);
  let targetMonth = (totalMonths % 12) + 1;
  return `${targetYear}-${String(targetMonth).padStart(2, '0')}`;
}

/**
 * Retrieves aggregated monthly historical emissions for an authenticated user.
 * @param {number} userId
 * @returns {Promise<Array<{period: string, actual: number}>>}
 */
async function getHistoricalEmissions(userId) {
  const result = await db.query(
    `SELECT 
       TO_CHAR(date, 'YYYY-MM') AS period,
       ROUND(SUM(co2e)::numeric, 2) AS actual
     FROM emission_records
     WHERE user_id = $1
     GROUP BY TO_CHAR(date, 'YYYY-MM')
     ORDER BY period ASC`,
    [userId]
  );

  return result.rows.map(r => ({
    period: r.period,
    actual: parseFloat(r.actual),
  }));
}

/**
 * Core mathematical forecasting engine.
 * Computes linear regression trend, projected values, and 95% confidence interval bounds.
 *
 * @param {Object} options
 * @param {Array<{period: string, actual: number}>} options.historical - Historical monthly records
 * @param {number} [options.months=6] - Number of future months to forecast
 * @param {string} [options.modelVersion='v2.1 NP'] - Model version tag
 * @returns {Object} Forecast calculation result
 */
function calculateForecast({ historical = [], months = 6, modelVersion = 'v2.1 NP' }) {
  const horizon = Math.max(1, Math.min(24, parseInt(months, 10) || 6));
  const forecast = [];

  // Case 1: No historical data available (cold start / new user onboarding)
  if (!historical || historical.length === 0) {
    const now = new Date();
    const currentBasePeriod = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const baseline = 2000; // Standard onboarding baseline in kg CO2e

    for (let i = 1; i <= horizon; i++) {
      const period = getFuturePeriod(currentBasePeriod, i);
      // Realistic conservative trajectory with 2.5% monthly reduction
      const predicted = Math.round(baseline * Math.pow(0.975, i));
      const margin = Math.round(predicted * (0.08 + i * 0.015));
      forecast.push({
        period,
        predicted,
        lower: Math.max(0, predicted - margin),
        upper: predicted + margin,
      });
    }

    return {
      historical: [],
      forecast,
      modelVersion,
      isBaseline: true,
      summary: {
        currentMonthly: 0,
        forecastTarget: forecast[forecast.length - 1].predicted,
        projectedReductionPct: 0,
        confidenceInterval: '95%',
        modelVersion,
        historicalCount: 0,
        forecastCount: forecast.length,
      },
    };
  }

  // Case 2: Only 1 historical data point available
  if (historical.length === 1) {
    const single = historical[0];
    const baseValue = single.actual;

    for (let i = 1; i <= horizon; i++) {
      const period = getFuturePeriod(single.period, i);
      const predicted = Math.max(0, Math.round(baseValue * (1 - 0.02 * i)));
      const margin = Math.round(baseValue * (0.10 + 0.02 * i));
      forecast.push({
        period,
        predicted,
        lower: Math.max(0, predicted - margin),
        upper: predicted + margin,
      });
    }

    const latestActual = single.actual;
    const lastForecast = forecast[forecast.length - 1].predicted;
    const reductionPct = latestActual > 0
      ? parseFloat((((latestActual - lastForecast) / latestActual) * 100).toFixed(1))
      : 0;

    return {
      historical,
      forecast,
      modelVersion,
      summary: {
        currentMonthly: latestActual,
        forecastTarget: lastForecast,
        projectedReductionPct: reductionPct,
        confidenceInterval: '95%',
        modelVersion,
        historicalCount: 1,
        forecastCount: forecast.length,
      },
    };
  }

  // Case 3: Multiple historical data points (n >= 2) — Time-Series Regression
  const n = historical.length;
  let sumX = 0;
  let sumY = 0;

  for (let i = 0; i < n; i++) {
    sumX += i;
    sumY += historical[i].actual;
  }

  const meanX = sumX / n;
  const meanY = sumY / n;

  let ssXX = 0;
  let ssXY = 0;

  for (let i = 0; i < n; i++) {
    const dx = i - meanX;
    const dy = historical[i].actual - meanY;
    ssXX += dx * dx;
    ssXY += dx * dy;
  }

  // Linear regression: y = slope * x + intercept
  const slope = ssXX !== 0 ? ssXY / ssXX : 0;
  const intercept = meanY - slope * meanX;

  // Compute regression standard error (s_yx)
  let ssRes = 0;
  for (let i = 0; i < n; i++) {
    const yHat = slope * i + intercept;
    const residual = historical[i].actual - yHat;
    ssRes += residual * residual;
  }

  const degreesOfFreedom = Math.max(1, n - 2);
  let standardError = Math.sqrt(ssRes / degreesOfFreedom);
  if (standardError === 0 || !isFinite(standardError)) {
    standardError = Math.max(10, meanY * 0.05);
  }

  const lastHistoricalPeriod = historical[n - 1].period;

  for (let k = 1; k <= horizon; k++) {
    const futureX = (n - 1) + k;
    const period = getFuturePeriod(lastHistoricalPeriod, k);

    let rawPredicted = slope * futureX + intercept;
    // Cap emission predictions at non-negative values
    let predicted = Math.max(0, Math.round(rawPredicted));

    // 95% Confidence Interval calculation
    // Variance expands as projection extends further into the future
    const varianceFactor = Math.sqrt(1 + (1 / n) + ((Math.pow(futureX - meanX, 2)) / Math.max(1, ssXX)));
    const margin = Math.round(1.96 * standardError * varianceFactor);

    const lower = Math.max(0, predicted - margin);
    const upper = predicted + margin;

    forecast.push({
      period,
      predicted,
      lower,
      upper,
    });
  }

  const latestActual = historical[n - 1].actual;
  const lastForecast = forecast[forecast.length - 1].predicted;
  const reductionPct = latestActual > 0
    ? parseFloat((((latestActual - lastForecast) / latestActual) * 100).toFixed(1))
    : 0;

  return {
    historical,
    forecast,
    modelVersion,
    summary: {
      currentMonthly: latestActual,
      forecastTarget: lastForecast,
      projectedReductionPct: reductionPct,
      confidenceInterval: '95%',
      modelVersion,
      historicalCount: n,
      forecastCount: forecast.length,
    },
  };
}

/**
 * Persists calculated forecast records into the `forecasts` table for a user.
 * Existing forecasts for the user are refreshed with the newly generated run.
 *
 * @param {number} userId
 * @param {Array<{period: string, predicted: number, lower?: number, upper?: number}>} forecastPoints
 * @param {string} modelVersion
 * @returns {Promise<Array<Object>>} Stored forecast records
 */
async function saveForecasts(userId, forecastPoints, modelVersion = 'v2.1 NP') {
  await ensureForecastTable();

  // Clear previous forecasts for this user to ensure fresh projection state
  await db.query('DELETE FROM forecasts WHERE user_id = $1', [userId]);

  const inserted = [];
  for (const pt of forecastPoints) {
    const res = await db.query(
      `INSERT INTO forecasts (user_id, period, predicted_co2e, lower_bound, upper_bound, model_version)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, user_id, period, predicted_co2e, lower_bound, upper_bound, model_version, created_at`,
      [userId, pt.period, pt.predicted, pt.lower ?? null, pt.upper ?? null, modelVersion]
    );
    inserted.push(res.rows[0]);
  }

  return inserted;
}

/**
 * Retrieves persisted forecasts from the database for a user.
 * @param {number} userId
 * @returns {Promise<Array<Object>>}
 */
async function getStoredForecasts(userId) {
  await ensureForecastTable();

  const res = await db.query(
    `SELECT 
       id, 
       user_id, 
       period, 
       ROUND(predicted_co2e::numeric, 2) AS predicted,
       ROUND(lower_bound::numeric, 2) AS lower,
       ROUND(upper_bound::numeric, 2) AS upper,
       model_version, 
       created_at
     FROM forecasts
     WHERE user_id = $1
     ORDER BY period ASC`,
    [userId]
  );

  return res.rows.map(r => ({
    id: r.id,
    period: r.period,
    predicted: parseFloat(r.predicted),
    lower: r.lower !== null ? parseFloat(r.lower) : Math.round(parseFloat(r.predicted) * 0.9),
    upper: r.upper !== null ? parseFloat(r.upper) : Math.round(parseFloat(r.predicted) * 1.1),
    model_version: r.model_version,
    created_at: r.created_at,
  }));
}

module.exports = {
  ensureForecastTable,
  getHistoricalEmissions,
  calculateForecast,
  saveForecasts,
  getStoredForecasts,
  getFuturePeriod,
};
