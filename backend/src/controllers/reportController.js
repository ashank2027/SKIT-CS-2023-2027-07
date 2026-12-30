/**
 * ============================================================
 * FILE: src/controllers/reportController.js
 * ROLE: Reports & PDF Export Controller
 * AUTHOR: Chetan Sharma (Node.js / REST API / Backend)
 * PHASE: 19 Dec – 16 Jan — Reports + PDF
 * ============================================================
 *
 * Manages sustainability report generation, metadata persistence, PDF file
 * streaming/downloading, and report lifecycle management.
 * All endpoints are scoped to the authenticated user (`req.user.id`).
 *
 * ENDPOINTS:
 *   POST   /api/reports              — Create & generate PDF report (with task queue tracking)
 *   GET    /api/reports              — List user's reports (paginated)
 *   GET    /api/reports/:id          — Get report metadata (or stream PDF if ?download=true)
 *   GET    /api/reports/:id/download — Stream/download generated PDF file
 *   DELETE /api/reports/:id          — Delete report record and associated PDF file
 *
 * DATABASE TABLES:
 *   reports, tasks, users, emission_records, emission_categories, forecasts.
 *
 * DEPENDENCIES: fs, path, database (pg pool), reportService, AppError.
 * ============================================================
 */

const fs = require('fs');
const path = require('path');
const db = require('../config/database');
const reportService = require('../services/reportService');
const AppError = require('../utils/AppError');

const VALID_REPORT_TYPES = ['SUSTAINABILITY', 'MONTHLY', 'QUARTERLY', 'ANNUAL', 'CUSTOM'];

/**
 * Helper to validate YYYY-MM-DD / parseable date string.
 */
function isValidDate(value) {
  if (!value || typeof value !== 'string') return false;
  const d = new Date(value);
  return !isNaN(d.getTime());
}

/**
 * Helper to stream a report's PDF file to the HTTP response.
 */
function streamReportPDF(report, res, next) {
  if (report.status !== 'COMPLETED' || !report.file_reference) {
    return next(new AppError('Report PDF is not ready for download', 400));
  }

  const resolvedPath = path.isAbsolute(report.file_reference)
    ? report.file_reference
    : path.resolve(report.file_reference);

  if (!fs.existsSync(resolvedPath)) {
    return next(new AppError('Generated PDF file could not be found on server', 404));
  }

  const downloadName = `EcoInsight_${report.report_type}_Report_${report.id}.pdf`;
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);

  const stream = fs.createReadStream(resolvedPath);
  stream.on('error', (err) => next(err));
  stream.pipe(res);
}

/**
 * POST /api/reports
 * Creates a report metadata record, logs a REPORT_GENERATION task,
 * aggregates user/emissions/analytics/forecast/AI data, generates PDF, and stores metadata.
 */
exports.createReport = async (req, res, next) => {
  let reportId = null;
  let taskId = null;
  const userId = req.user.id;

  try {
    const rawType = req.body.report_type || req.body.reportType || 'SUSTAINABILITY';
    const reportType = String(rawType).trim().toUpperCase();
    const periodStart = req.body.period_start || req.body.periodStart;
    const periodEnd = req.body.period_end || req.body.periodEnd;

    if (!VALID_REPORT_TYPES.includes(reportType)) {
      return next(
        new AppError(
          `Invalid report_type "${rawType}". Must be one of: ${VALID_REPORT_TYPES.join(', ')}`,
          400
        )
      );
    }

    if (!periodStart || !periodEnd) {
      return next(new AppError('Both period_start and period_end are required', 400));
    }

    if (!isValidDate(periodStart) || !isValidDate(periodEnd)) {
      return next(new AppError('period_start and period_end must be valid date strings (YYYY-MM-DD)', 400));
    }

    if (new Date(periodEnd) < new Date(periodStart)) {
      return next(new AppError('period_end must be on or after period_start', 400));
    }

    await reportService.ensureReportTable();

    // 1. Create initial report metadata record
    const reportInsert = await db.query(
      `INSERT INTO reports (user_id, report_type, period_start, period_end, status)
       VALUES ($1, $2, $3, $4, 'GENERATING')
       RETURNING id, user_id, report_type, period_start, period_end, status, file_reference, created_at, updated_at`,
      [userId, reportType, periodStart, periodEnd]
    );
    const report = reportInsert.rows[0];
    reportId = report.id;

    // 2. Create a tracking task in `tasks` table (Scheduler pipeline)
    try {
      const taskRes = await db.query(
        `INSERT INTO tasks (user_id, task_type, priority, status, started_at)
         VALUES ($1, 'REPORT_GENERATION', 2, 'RUNNING', NOW())
         RETURNING id`,
        [userId]
      );
      taskId = taskRes.rows[0].id;
    } catch (taskErr) {
      console.warn('[Report Controller] Could not create task entry:', taskErr.message);
    }

    // 3. Collect all 5 required datasets
    const reportData = await reportService.collectReportData(userId, periodStart, periodEnd);

    // 4. Generate PDF file on disk
    const { filePath, fileName } = await reportService.generateReportPDF({
      reportId,
      reportType,
      reportData,
    });

    // 5. Update report record with COMPLETED status and file_reference
    const updatedRes = await db.query(
      `UPDATE reports
       SET status = 'COMPLETED',
           file_reference = $1,
           updated_at = NOW()
       WHERE id = $2 AND user_id = $3
       RETURNING id, user_id, report_type, period_start, period_end, status, file_reference, created_at, updated_at`,
      [filePath, reportId, userId]
    );
    const completedReport = updatedRes.rows[0];

    // 6. Mark task as COMPLETED
    if (taskId) {
      try {
        const resultRef = JSON.stringify({
          reportId,
          reportType,
          periodStart,
          periodEnd,
          fileName,
          totalCo2e: reportData.emissions.totalCo2e,
          recordCount: reportData.emissions.recordCount,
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
        console.warn('[Report Controller] Could not update task to COMPLETED:', updateErr.message);
      }
    }

    res.status(201).json({
      status: 'success',
      message: 'Report generated successfully',
      taskId,
      report: completedReport,
      data: completedReport,
    });
  } catch (err) {
    // Handle failure gracefully across both `reports` and `tasks` tables
    if (reportId) {
      try {
        await db.query(
          `UPDATE reports SET status = 'FAILED', updated_at = NOW() WHERE id = $1 AND user_id = $2`,
          [reportId, userId]
        );
      } catch (rErr) {
        console.error('[Report Controller] Failed to mark report as FAILED:', rErr.message);
      }
    }

    if (taskId) {
      try {
        await db.query(
          `UPDATE tasks
           SET status = 'FAILED', completed_at = NOW(), error_message = $1
           WHERE id = $2 AND user_id = $3`,
          [err.message, taskId, userId]
        );
      } catch (tErr) {
        console.error('[Report Controller] Failed to mark task as FAILED:', tErr.message);
      }
    }

    next(err);
  }
};

/**
 * GET /api/reports
 * Lists all reports for the authenticated user.
 */
exports.getReports = async (req, res, next) => {
  try {
    await reportService.ensureReportTable();

    const userId = req.user.id;
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
    const status = req.query.status ? String(req.query.status).trim().toUpperCase() : null;

    let query = `
      SELECT id, report_type, period_start, period_end, status, file_reference, created_at, updated_at
      FROM reports
      WHERE user_id = $1
    `;
    const params = [userId];

    if (status) {
      params.push(status);
      query += ` AND status = $${params.length}`;
    }

    params.push(limit, offset);
    query += ` ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`;

    const result = await db.query(query, params);

    res.status(200).json({
      status: 'success',
      count: result.rows.length,
      reports: result.rows,
      data: result.rows,
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/reports/:id
 * Retrieves a single report's metadata, or streams the PDF if ?download=true.
 */
exports.getReportById = async (req, res, next) => {
  try {
    await reportService.ensureReportTable();

    const reportId = parseInt(req.params.id, 10);
    if (isNaN(reportId) || reportId <= 0) {
      return next(new AppError('Invalid report ID', 400));
    }

    const result = await db.query(
      `SELECT id, user_id, report_type, period_start, period_end, status, file_reference, created_at, updated_at
       FROM reports
       WHERE id = $1 AND user_id = $2`,
      [reportId, req.user.id]
    );

    if (result.rows.length === 0) {
      return next(new AppError('Report not found', 404));
    }

    const report = result.rows[0];

    if (req.query.download === 'true' || req.query.format === 'pdf') {
      return streamReportPDF(report, res, next);
    }

    res.status(200).json({
      status: 'success',
      report,
      data: report,
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/reports/:id/download
 * Streams the generated PDF file for download.
 */
exports.downloadReport = async (req, res, next) => {
  try {
    await reportService.ensureReportTable();

    const reportId = parseInt(req.params.id, 10);
    if (isNaN(reportId) || reportId <= 0) {
      return next(new AppError('Invalid report ID', 400));
    }

    const result = await db.query(
      `SELECT id, user_id, report_type, period_start, period_end, status, file_reference, created_at, updated_at
       FROM reports
       WHERE id = $1 AND user_id = $2`,
      [reportId, req.user.id]
    );

    if (result.rows.length === 0) {
      return next(new AppError('Report not found', 404));
    }

    return streamReportPDF(result.rows[0], res, next);
  } catch (err) {
    next(err);
  }
};

/**
 * DELETE /api/reports/:id
 * Deletes a report record and its generated PDF file from disk.
 */
exports.deleteReport = async (req, res, next) => {
  try {
    await reportService.ensureReportTable();

    const reportId = parseInt(req.params.id, 10);
    if (isNaN(reportId) || reportId <= 0) {
      return next(new AppError('Invalid report ID', 400));
    }

    const result = await db.query(
      `DELETE FROM reports
       WHERE id = $1 AND user_id = $2
       RETURNING id, file_reference`,
      [reportId, req.user.id]
    );

    if (result.rows.length === 0) {
      return next(new AppError('Report not found', 404));
    }

    const deleted = result.rows[0];
    if (deleted.file_reference && fs.existsSync(deleted.file_reference)) {
      try {
        fs.unlinkSync(deleted.file_reference);
      } catch (fsErr) {
        console.warn('[Report Controller] Could not remove PDF file:', fsErr.message);
      }
    }

    res.status(200).json({
      status: 'success',
      message: 'Report deleted successfully',
      data: null,
    });
  } catch (err) {
    next(err);
  }
};

exports.VALID_REPORT_TYPES = VALID_REPORT_TYPES;
