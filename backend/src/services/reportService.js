/**
 * ============================================================
 * FILE: src/services/reportService.js
 * ROLE: Report Data Aggregation & PDF Generation Service
 * AUTHOR: Chetan Sharma (Node.js / REST API / Backend)
 * PHASE: 19 Dec – 16 Jan — Reports + PDF
 * ============================================================
 *
 * This service handles collecting all sustainability datasets required for
 * an EcoInsight report and rendering them into a structured, downloadable PDF
 * document using PDFKit.
 *
 * COLLECTED DATASETS:
 *   1. User profile (name, email, organization, industry, location)
 *   2. Emission records within [period_start, period_end]
 *   3. Analytics (category breakdown, monthly trend, location breakdown, GHG scopes)
 *   4. Forecasts (stored or computed future emissions trajectory)
 *   5. AI recommendations (contextualized sustainability action plan)
 *
 * DEPENDENCIES: fs, path, pdfkit, database (pg pool), forecastService, aiService.
 * ============================================================
 */

const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const db = require('../config/database');
const forecastService = require('./forecastService');
const aiService = require('./aiService');

const REPORTS_DIR = path.join(__dirname, '../../uploads/reports');

let tableInitialized = false;

/**
 * Ensures the `reports` table and its indexes exist in PostgreSQL.
 */
async function ensureReportTable() {
  if (tableInitialized) return;
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS reports (
        id              SERIAL PRIMARY KEY,
        user_id         INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE ON UPDATE CASCADE,
        report_type     VARCHAR(50) NOT NULL DEFAULT 'SUSTAINABILITY'
                          CHECK (report_type IN ('SUSTAINABILITY', 'MONTHLY', 'QUARTERLY', 'ANNUAL', 'CUSTOM')),
        period_start    DATE NOT NULL,
        period_end      DATE NOT NULL,
        status          VARCHAR(20) NOT NULL DEFAULT 'PENDING'
                          CHECK (status IN ('PENDING', 'GENERATING', 'COMPLETED', 'FAILED')),
        file_reference  TEXT,
        created_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
        updated_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
        CHECK (period_end >= period_start)
      );

      CREATE INDEX IF NOT EXISTS idx_reports_user ON reports (user_id);
      CREATE INDEX IF NOT EXISTS idx_reports_status ON reports (status);
    `);
    tableInitialized = true;
  } catch (err) {
    console.error('[Report Service] Error ensuring reports table:', err.message);
  }
}

/**
 * Maps category names to GHG Protocol Scopes.
 */
function getScopeForCategory(categoryName) {
  const lower = (categoryName || '').toLowerCase();
  if (lower.includes('fuel') || lower.includes('gas')) return 'Scope 1 (Direct)';
  if (lower.includes('electricity')) return 'Scope 2 (Indirect Energy)';
  return 'Scope 3 (Value Chain)';
}

/**
 * Collects all 5 datasets for a report: user, emissions, analytics, forecasts, AI recommendations.
 *
 * @param {number} userId
 * @param {string} periodStart - YYYY-MM-DD
 * @param {string} periodEnd - YYYY-MM-DD
 * @returns {Promise<Object>}
 */
async function collectReportData(userId, periodStart, periodEnd) {
  // 1. User profile
  const userRes = await db.query(
    `SELECT id, name, email, industry, location, organization, created_at
     FROM users
     WHERE id = $1`,
    [userId]
  );
  const user = userRes.rows[0] || { id: userId, name: 'EcoInsight User', email: '' };

  // 2. Emission records within reporting period
  const emissionsRes = await db.query(
    `SELECT er.id, ec.name AS category, er.activity, er.quantity, er.unit,
            er.emission_factor, er.co2e, er.location, er.date
     FROM emission_records er
     JOIN emission_categories ec ON er.category_id = ec.id
     WHERE er.user_id = $1 AND er.date >= $2 AND er.date <= $3
     ORDER BY er.date DESC, er.created_at DESC`,
    [userId, periodStart, periodEnd]
  );
  const emissions = emissionsRes.rows.map(r => ({
    ...r,
    quantity: parseFloat(r.quantity),
    emission_factor: parseFloat(r.emission_factor),
    co2e: parseFloat(r.co2e),
  }));

  const totalCo2e = emissions.reduce((sum, r) => sum + r.co2e, 0);

  // 3. Analytics: Category, Location, Monthly Trend, GHG Scope breakdown
  const catRes = await db.query(
    `SELECT ec.name, COALESCE(SUM(er.co2e), 0) AS total_co2e, COUNT(er.id) AS record_count
     FROM emission_records er
     JOIN emission_categories ec ON er.category_id = ec.id
     WHERE er.user_id = $1 AND er.date >= $2 AND er.date <= $3
     GROUP BY ec.name
     ORDER BY total_co2e DESC`,
    [userId, periodStart, periodEnd]
  );
  const categoryBreakdown = catRes.rows.map(r => ({
    name: r.name,
    value: parseFloat(r.total_co2e),
    recordCount: parseInt(r.record_count, 10),
    scope: getScopeForCategory(r.name),
  }));

  const trendRes = await db.query(
    `SELECT TO_CHAR(date, 'YYYY-MM') AS period, COALESCE(SUM(co2e), 0) AS total_co2e
     FROM emission_records
     WHERE user_id = $1 AND date >= $2 AND date <= $3
     GROUP BY TO_CHAR(date, 'YYYY-MM')
     ORDER BY period ASC`,
    [userId, periodStart, periodEnd]
  );
  const monthlyTrend = trendRes.rows.map(r => ({
    period: r.period,
    value: parseFloat(r.total_co2e),
  }));

  const locRes = await db.query(
    `SELECT location AS name, COALESCE(SUM(co2e), 0) AS total_co2e
     FROM emission_records
     WHERE user_id = $1 AND date >= $2 AND date <= $3 AND location IS NOT NULL AND location <> ''
     GROUP BY location
     ORDER BY total_co2e DESC`,
    [userId, periodStart, periodEnd]
  );
  const locationBreakdown = locRes.rows.map(r => ({
    name: r.name,
    value: parseFloat(r.total_co2e),
  }));

  const scopeTotals = {
    'Scope 1 (Direct)': 0,
    'Scope 2 (Indirect Energy)': 0,
    'Scope 3 (Value Chain)': 0,
  };
  for (const cat of categoryBreakdown) {
    scopeTotals[cat.scope] = (scopeTotals[cat.scope] || 0) + cat.value;
  }

  // 4. Forecasts
  let forecasts = [];
  try {
    forecasts = await forecastService.getStoredForecasts(userId);
    if (!forecasts || forecasts.length === 0) {
      const historical = await forecastService.getHistoricalEmissions(userId);
      const calc = forecastService.calculateForecast({ historical, months: 6 });
      forecasts = calc.forecast;
    }
  } catch (err) {
    forecasts = [];
  }

  // 5. AI Recommendations
  const highestCategory = categoryBreakdown.length > 0 ? categoryBreakdown[0].name : 'Electricity';
  const emissionsContext = {
    total_co2e: totalCo2e,
    record_count: emissions.length,
    highest_category: highestCategory,
    categories: categoryBreakdown.map(c => ({
      name: c.name,
      total_co2e: c.value,
      record_count: c.recordCount,
    })),
    recent: emissions.slice(0, 5).map(e => ({
      date: e.date,
      category_name: e.category,
      activity: e.activity,
      quantity: e.quantity,
      unit: e.unit,
      co2e: e.co2e,
    })),
  };

  let aiRecommendations = '';
  try {
    aiRecommendations = await aiService.generateChatResponse(
      'Provide a concise 3-point executive sustainability recommendation plan based on my emissions in this reporting period.',
      user,
      emissionsContext,
      []
    );
  } catch (err) {
    aiRecommendations = aiService.generateFallbackResponse(
      'How can I reduce emissions?',
      user,
      emissionsContext
    );
  }

  return {
    user,
    periodStart,
    periodEnd,
    emissions: {
      totalCo2e: parseFloat(totalCo2e.toFixed(2)),
      recordCount: emissions.length,
      records: emissions,
    },
    analytics: {
      highestCategory,
      categoryBreakdown,
      monthlyTrend,
      locationBreakdown,
      scopeTotals,
    },
    forecasts,
    aiRecommendations,
  };
}

/**
 * Generates a formatted PDF sustainability report on disk and returns its file path.
 *
 * @param {Object} options
 * @param {number} options.reportId
 * @param {string} options.reportType
 * @param {Object} options.reportData - Output of collectReportData()
 * @returns {Promise<{ filePath: string, fileName: string }>}
 */
function generateReportPDF({ reportId, reportType, reportData }) {
  return new Promise((resolve, reject) => {
    try {
      fs.mkdirSync(REPORTS_DIR, { recursive: true });

      const timestamp = Date.now();
      const fileName = `ecoinsight_report_${reportId}_user_${reportData.user.id}_${timestamp}.pdf`;
      const filePath = path.join(REPORTS_DIR, fileName);

      const doc = new PDFDocument({ margin: 50, size: 'A4' });
      const writeStream = fs.createWriteStream(filePath);

      writeStream.on('finish', () => resolve({ filePath, fileName }));
      writeStream.on('error', (err) => reject(err));
      doc.on('error', (err) => reject(err));

      doc.pipe(writeStream);

      const { user, periodStart, periodEnd, emissions, analytics, forecasts, aiRecommendations } = reportData;

      // Header Banner
      doc.rect(0, 0, doc.page.width, 95).fill('#0d1b2a');
      doc.fillColor('#00e5a0').fontSize(22).font('Helvetica-Bold')
        .text('ECOINSIGHT', 50, 28);
      doc.fillColor('#ffffff').fontSize(12).font('Helvetica')
        .text(`${reportType} CARBON EMISSIONS & SUSTAINABILITY REPORT`, 50, 56);
      doc.fillColor('#94a3b8').fontSize(9)
        .text(`Report ID: #${reportId}  |  Generated: ${new Date().toISOString().split('T')[0]}`, 50, 74);

      doc.moveDown(3);
      doc.y = 115;

      // Section 1: Organization & Reporting Period
      doc.fillColor('#0f172a').fontSize(13).font('Helvetica-Bold')
        .text('1. Organization & Reporting Scope');
      doc.moveTo(50, doc.y + 2).lineTo(545, doc.y + 2).strokeColor('#cbd5e1').stroke();
      doc.moveDown(0.6);

      doc.fontSize(10).font('Helvetica').fillColor('#334155');
      doc.text(`Organization: ${user.organization || 'N/A'}    |    Prepared For: ${user.name || 'User'} (${user.email || ''})`);
      doc.text(`Industry: ${user.industry || 'General'}    |    Location: ${user.location || 'Unspecified'}`);
      doc.text(`Reporting Period: ${periodStart} to ${periodEnd}`);
      doc.moveDown(1);

      // Section 2: Executive Summary
      doc.fillColor('#0f172a').fontSize(13).font('Helvetica-Bold')
        .text('2. Executive Emissions Summary');
      doc.moveTo(50, doc.y + 2).lineTo(545, doc.y + 2).strokeColor('#cbd5e1').stroke();
      doc.moveDown(0.6);

      doc.fontSize(10).font('Helvetica').fillColor('#334155');
      doc.text(`Total Recorded Emissions: ${emissions.totalCo2e.toLocaleString()} kg CO2e`);
      doc.text(`Total Activity Records: ${emissions.recordCount}`);
      doc.text(`Primary Emission Driver: ${analytics.highestCategory}`);
      doc.moveDown(0.5);

      doc.font('Helvetica-Bold').text('GHG Protocol Scope Allocation:');
      doc.font('Helvetica');
      Object.entries(analytics.scopeTotals).forEach(([scope, val]) => {
        const pct = emissions.totalCo2e > 0 ? ((val / emissions.totalCo2e) * 100).toFixed(1) : '0.0';
        doc.text(`  • ${scope}: ${val.toFixed(2)} kg CO2e (${pct}%)`);
      });
      doc.moveDown(1);

      // Section 3: Category Breakdown
      doc.fillColor('#0f172a').fontSize(13).font('Helvetica-Bold')
        .text('3. Category & Location Analytics');
      doc.moveTo(50, doc.y + 2).lineTo(545, doc.y + 2).strokeColor('#cbd5e1').stroke();
      doc.moveDown(0.6);

      doc.fontSize(10).font('Helvetica').fillColor('#334155');
      if (analytics.categoryBreakdown.length === 0) {
        doc.text('No emission records logged during this reporting period.');
      } else {
        analytics.categoryBreakdown.forEach((cat) => {
          doc.text(`  • ${cat.name} [${cat.scope}]: ${cat.value.toFixed(2)} kg CO2e (${cat.recordCount} records)`);
        });
      }

      if (analytics.locationBreakdown.length > 0) {
        doc.moveDown(0.5);
        doc.font('Helvetica-Bold').text('Top Emitting Locations:');
        doc.font('Helvetica');
        analytics.locationBreakdown.slice(0, 5).forEach((loc) => {
          doc.text(`  • ${loc.name}: ${loc.value.toFixed(2)} kg CO2e`);
        });
      }
      doc.moveDown(1);

      // Section 4: Predictive Emissions Forecast
      doc.fillColor('#0f172a').fontSize(13).font('Helvetica-Bold')
        .text('4. Predictive Emissions Forecast (6-Month Trajectory)');
      doc.moveTo(50, doc.y + 2).lineTo(545, doc.y + 2).strokeColor('#cbd5e1').stroke();
      doc.moveDown(0.6);

      doc.fontSize(10).font('Helvetica').fillColor('#334155');
      if (!forecasts || forecasts.length === 0) {
        doc.text('No forecast projections available yet.');
      } else {
        forecasts.slice(0, 6).forEach((f) => {
          const lower = f.lower !== undefined ? `${Number(f.lower).toFixed(0)}` : 'N/A';
          const upper = f.upper !== undefined ? `${Number(f.upper).toFixed(0)}` : 'N/A';
          doc.text(`  • ${f.period}: ${Number(f.predicted).toFixed(2)} kg CO2e (95% CI: ${lower} – ${upper})`);
        });
      }
      doc.moveDown(1);

      // Section 5: AI Sustainability Recommendations
      doc.fillColor('#0f172a').fontSize(13).font('Helvetica-Bold')
        .text('5. AI Copilot Sustainability Recommendations');
      doc.moveTo(50, doc.y + 2).lineTo(545, doc.y + 2).strokeColor('#cbd5e1').stroke();
      doc.moveDown(0.6);

      const cleanRecommendations = (aiRecommendations || '')
        .replace(/###\s*/g, '')
        .replace(/\*\*/g, '')
        .trim();

      doc.fontSize(9.5).font('Helvetica').fillColor('#334155')
        .text(cleanRecommendations || 'Continue logging monthly activities to unlock tailored AI reduction insights.', {
          align: 'left',
          lineGap: 2,
        });

      // Section 6: Recent Activity Ledger (on new page if needed)
      if (emissions.records.length > 0) {
        doc.moveDown(1.2);
        doc.fillColor('#0f172a').fontSize(13).font('Helvetica-Bold')
          .text('6. Activity Ledger (Top 15 Entries)');
        doc.moveTo(50, doc.y + 2).lineTo(545, doc.y + 2).strokeColor('#cbd5e1').stroke();
        doc.moveDown(0.6);

        doc.fontSize(9).font('Helvetica').fillColor('#334155');
        emissions.records.slice(0, 15).forEach((rec) => {
          const dateStr = rec.date ? new Date(rec.date).toISOString().split('T')[0] : 'N/A';
          doc.text(`${dateStr} | ${rec.category} | ${rec.activity} (${rec.quantity} ${rec.unit}) → ${rec.co2e.toFixed(2)} kg CO2e`);
        });
      }

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

module.exports = {
  ensureReportTable,
  collectReportData,
  generateReportPDF,
  REPORTS_DIR,
};
