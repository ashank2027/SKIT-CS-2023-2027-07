/**
 * ============================================================
 * FILE: src/routes/forecastRoutes.js
 * ROLE: Predictive Forecasting Route Definitions — mounted at /api/forecast
 * AUTHOR: Chetan Sharma (Node.js / REST API / Backend)
 * PHASE: 21 Nov – 18 Dec — Forecasting
 * ============================================================
 *
 * This router exposes the EcoInsight predictive forecasting endpoints.
 * All routes are PROTECTED — every request must include a valid JWT token
 * in the Authorization header.
 *
 * Mounted in server.js as:
 *   app.use('/api/forecast', forecastRoutes);
 *
 * ROUTES:
 *   GET   /api/forecast           — Retrieve historical emissions and 6-month forecast
 *   POST  /api/forecast/generate  — Trigger fresh forecast generation run
 *
 * AUTH: protect middleware (JWT required)
 * DEPENDENCIES: express, forecastController, authMiddleware
 * ============================================================
 */

const express = require('express');
const forecastController = require('../controllers/forecastController');
const { protect } = require('../middleware/authMiddleware');

const router = express.Router();

// All forecast routes require authentication
router.use(protect);

router.get('/', forecastController.getForecast);
router.post('/generate', forecastController.generateForecast);

module.exports = router;
