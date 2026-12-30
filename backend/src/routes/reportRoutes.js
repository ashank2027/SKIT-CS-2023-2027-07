/**
 * ============================================================
 * FILE: src/routes/reportRoutes.js
 * ROLE: Reports & PDF Export Route Definitions — mounted at /api/reports
 * AUTHOR: Chetan Sharma (Node.js / REST API / Backend)
 * PHASE: 19 Dec – 16 Jan — Reports + PDF
 * ============================================================
 *
 * All routes are PROTECTED — every request must include a valid JWT token.
 *
 * Mounted in server.js as:
 *   app.use('/api/reports', reportRoutes);
 *
 * ROUTES:
 *   POST   /api/reports              — Request & generate a PDF report
 *   GET    /api/reports              — List reports for authenticated user
 *   GET    /api/reports/:id          — Get report metadata (or ?download=true for PDF)
 *   GET    /api/reports/:id/download — Download generated PDF file
 *   DELETE /api/reports/:id          — Delete report and PDF file
 *
 * AUTH: protect middleware (JWT required)
 * DEPENDENCIES: express, reportController, authMiddleware
 * ============================================================
 */

const express = require('express');
const reportController = require('../controllers/reportController');
const { protect } = require('../middleware/authMiddleware');

const router = express.Router();

// All report routes require authentication
router.use(protect);

router.route('/')
  .post(reportController.createReport)
  .get(reportController.getReports);

router.route('/:id')
  .get(reportController.getReportById)
  .delete(reportController.deleteReport);

router.get('/:id/download', reportController.downloadReport);

module.exports = router;
