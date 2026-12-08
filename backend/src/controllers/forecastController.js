/**
 * ============================================================
 * FILE: src/controllers/forecastController.js
 * ROLE: Predictive Forecasting Controller (GET /api/forecast, POST /api/forecast/generate)
 * AUTHOR: Chetan Sharma (Node.js / REST API / Backend)
 * PHASE: 21 Nov – 18 Dec — Forecasting
 * ============================================================
 *
 * This controller powers the Predictive AI & Forecast page in the EcoInsight
 * platform. It connects the historical emission data layer, the forecasting
 * service, the PostgreSQL `forecasts` table, and the background task queue
 * into an end-to-end forecasting pipeline per the Master Development Task
 * Specification (21 Nov – 18 Dec) and the Shared API/Database Contract.
 *
 * ──────────────────────────────────────────────────────────────
 * ENDPOINTS IMPLEMENTED:
 * ──────────────────────────────────────────────────────────────
 *
 * 1. GET /api/forecast
 *    Retrieves the authenticated user's historical monthly emissions alongside
 *    their latest stored forecast projections. If no forecast has been persisted
 *    yet, it automatically computes an initial projection and returns both
 *    datasets so the frontend chart renders immediately without extra user clicks.
 *    Strictly separates actuals from predictions:
 *      - historical: [ { period: 'YYYY-MM', actual: number } ]
 *      - forecast:   [ { period: 'YYYY-MM', predicted: number, lower: number, upper: number } ]
 *      - summary:    { currentMonthly, forecastTarget, projectedReductionPct, confidenceInterval, modelVersion }
 *
 * 2. POST /api/forecast/generate
 *    Triggers generation of a new forward projection run.
 *    Coordinates with the asynchronous task system:
 *      - Creates a task record in `tasks` with task_type='FORECAST', status='RUNNING'.
 *      - Fetches historical emission records for the user.
 *      - Invokes the statistical forecasting engine in forecastService.
 *      - Persists the generated data points to the `forecasts` table.
 *      - Updates the task in `tasks` with status='COMPLETED' and result reference.
 *      - Returns HTTP 201 with the fresh forecast payload and taskId.
 *
 * DATABASE TABLES:
 *   - emission_records (read historical actuals)
 *   - forecasts (read/write future projections)
 *   - tasks (task queue lifecycle tracking)
 *
 * DEPENDENCIES: database pool (pg), forecastService, AppError.
 * ============================================================
 */

const db = require('../config/database');
const forecastService = require('../services/forecastService');
const AppError = require('../utils/AppError');

/**
 * GET /api/forecast
 * Retrieves historical emission actuals and forecasted projection data.
 */
exports.getForecast = async (req, res, next) => {
  try {
    const userId = req.user.id;
    const months = req.query.months ? parseInt(req.query.months, 10) : 6;

    if (isNaN(months) || months < 1 || months > 24) {
      return next(new AppError('Query parameter "months" must be an integer between 1 and 24', 400));
    }

    // 1. Fetch user's historical monthly emissions
    const historical = await forecastService.getHistoricalEmissions(userId);

    // 2. Fetch existing persisted forecast from database
    let storedForecast = await forecastService.getStoredForecasts(userId);

    // 3. If no stored forecast exists yet, compute and persist initial forecast
    let modelVersion = 'v2.1 NP';
    if (storedForecast.length === 0) {
      const calcResult = forecastService.calculateForecast({
        historical,
        months,
        modelVersion,
      });

      if (calcResult.forecast.length > 0) {
        try {
          await forecastService.saveForecasts(userId, calcResult.forecast, modelVersion);
          storedForecast = calcResult.forecast;
        } catch (dbErr) {
          // If DB write fails, still return calculated forecast
          storedForecast = calcResult.forecast;
        }
      }
    } else {
      modelVersion = storedForecast[0].model_version || modelVersion;
    }

    // Format forecast points cleanly for frontend consumption
    const forecast = storedForecast.map(f => ({
      period: f.period,
      predicted: parseFloat(f.predicted),
      lower: parseFloat(f.lower),
      upper: parseFloat(f.upper),
    }));

    // Compute summary metrics for frontend stat cards
    const latestActual = historical.length > 0 ? historical[historical.length - 1] : null;
    const lastForecast = forecast.length > 0 ? forecast[forecast.length - 1] : null;

    let projectedReductionPct = 0;
    if (latestActual && lastForecast && latestActual.actual > 0) {
      projectedReductionPct = parseFloat(
        (((latestActual.actual - lastForecast.predicted) / latestActual.actual) * 100).toFixed(1)
      );
    }

    const summary = {
      currentMonthly: latestActual ? latestActual.actual : 0,
      forecastTarget: lastForecast ? lastForecast.predicted : 0,
      projectedReductionPct,
      confidenceInterval: '95%',
      modelVersion,
      historicalCount: historical.length,
      forecastCount: forecast.length,
    };

    const payload = {
      historical,
      forecast,
      summary,
      modelVersion,
      confidenceInterval: '95%',
    };

    res.status(200).json({
      status: 'success',
      ...payload,
      data: payload,
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/forecast/generate
 * Generates a fresh forward projection, updates the task queue, and stores to DB.
 */
exports.generateForecast = async (req, res, next) => {
  let taskId = null;
  const userId = req.user.id;

  try {
    const months = req.body.months ? parseInt(req.body.months, 10) : 6;
    const modelVersion = req.body.model || 'v2.1 NP';

    if (isNaN(months) || months < 1 || months > 24) {
      return next(new AppError('Body parameter "months" must be an integer between 1 and 24', 400));
    }

    // 1. Create a tracking task in `tasks` table (Ashank C++ scheduler integration)
    try {
      const taskRes = await db.query(
        `INSERT INTO tasks (user_id, task_type, priority, status, started_at)
         VALUES ($1, 'FORECAST', 1, 'RUNNING', NOW())
         RETURNING id`,
        [userId]
      );
      taskId = taskRes.rows[0].id;
    } catch (taskErr) {
      console.warn('[Forecast Controller] Could not create task entry:', taskErr.message);
    }

    // 2. Fetch user's historical emission records
    const historical = await forecastService.getHistoricalEmissions(userId);

    // 3. Execute forecasting calculation
    const calcResult = forecastService.calculateForecast({
      historical,
      months,
      modelVersion,
    });

    // 4. Persist newly calculated forecast into `forecasts` table
    await forecastService.saveForecasts(userId, calcResult.forecast, modelVersion);

    // 5. Update background task status to COMPLETED
    if (taskId) {
      try {
        const resultRef = JSON.stringify({
          forecastCount: calcResult.forecast.length,
          modelVersion,
          horizonMonths: months,
          periods: calcResult.forecast.map(f => f.period),
        });

        await db.query(
          `UPDATE tasks
           SET status = 'COMPLETED',
               completed_at = NOW(),
               result_reference = $1
           WHERE id = $2 AND user_id = $3`,
          [resultRef, taskId, userId]
        );
      } catch (updateErr) {
        console.warn('[Forecast Controller] Could not update task to COMPLETED:', updateErr.message);
      }
    }

    const latestActual = historical.length > 0 ? historical[historical.length - 1] : null;
    const lastForecast = calcResult.forecast.length > 0
      ? calcResult.forecast[calcResult.forecast.length - 1]
      : null;

    let projectedReductionPct = 0;
    if (latestActual && lastForecast && latestActual.actual > 0) {
      projectedReductionPct = parseFloat(
        (((latestActual.actual - lastForecast.predicted) / latestActual.actual) * 100).toFixed(1)
      );
    }

    const summary = {
      currentMonthly: latestActual ? latestActual.actual : 0,
      forecastTarget: lastForecast ? lastForecast.predicted : 0,
      projectedReductionPct,
      confidenceInterval: '95%',
      modelVersion,
      historicalCount: historical.length,
      forecastCount: calcResult.forecast.length,
    };

    const payload = {
      taskId,
      historical,
      forecast: calcResult.forecast,
      summary,
      modelVersion,
      confidenceInterval: '95%',
    };

    res.status(201).json({
      status: 'success',
      message: 'Forecast generated successfully',
      ...payload,
      data: payload,
    });
  } catch (err) {
    // If task was registered, mark it as FAILED
    if (taskId) {
      try {
        await db.query(
          `UPDATE tasks
           SET status = 'FAILED',
               completed_at = NOW(),
               error_message = $1
           WHERE id = $2 AND user_id = $3`,
          [err.message, taskId, userId]
        );
      } catch (failErr) {
        console.error('[Forecast Controller] Could not record task failure:', failErr.message);
      }
    }
    next(err);
  }
};
