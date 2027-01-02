-- ============================================================================
-- ECOINSIGHT — Migration 008 Down: Rollback summary_json Validation
-- ============================================================================
-- Author:  Bhavya Chautharamani (Lead Database Engineer)
-- Date:    02 January 2027
-- Phase:   Phase 11 Rollback
-- ============================================================================

BEGIN;

-- Drop GIN index
DROP INDEX IF EXISTS idx_reports_summary_json_gin;

-- Drop validation check constraints
ALTER TABLE reports DROP CONSTRAINT IF EXISTS chk_reports_completed_file_ref;
ALTER TABLE reports DROP CONSTRAINT IF EXISTS chk_reports_summary_json_valid;

-- Drop helper functions (wrapper first, then diagnostic helper)
DROP FUNCTION IF EXISTS validate_report_summary_json(JSONB);
DROP FUNCTION IF EXISTS get_report_summary_validation_errors(JSONB);

COMMIT;

-- ============================================================================
-- END OF MIGRATION 008 DOWN
-- ============================================================================
