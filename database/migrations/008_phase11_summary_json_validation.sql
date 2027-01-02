-- ============================================================================
-- ECOINSIGHT — Migration 008: Phase 11 PDF Metadata & summary_json Validation
-- ============================================================================
-- Author:  Bhavya Chautharamani (Lead Database Engineer)
-- Date:    02 January 2027
-- Phase:   Phase 11 — PDF Generation Pipeline Integration (31 Dec – 06 Jan)
--
-- Objectives:
--   1. Define a canonical, PostgreSQL-native validation contract for C++ worker
--      and backend PDF metadata payloads stored in `reports.summary_json`:
--      - Required keys: `total_co2e`, `scope1`, `scope2`, `scope3`, `top_category`
--      - Optional validated keys: `net_zero_progress_pct`, `record_count`,
--        `compliance_standard`, `scope_filter`, `peak_month`,
--        `category_breakdown`, `breakdown`, `schema_version`
--      - Cross-field check: for 'All Scopes' payloads, `scope1 + scope2 + scope3`
--        must match `total_co2e` within 0.10 kg CO2e rounding tolerance.
--   2. Provide diagnostic helper `get_report_summary_validation_errors(JSONB)`
--      returning human-readable validation failure messages for worker callbacks.
--   3. Provide boolean wrapper `validate_report_summary_json(JSONB)` enforced
--      via CHECK constraint `chk_reports_summary_json_valid` on `reports`.
--   4. Enforce `chk_reports_completed_file_ref` so COMPLETED reports must carry
--      a non-empty `file_reference`.
--   5. Add partial GIN index `idx_reports_summary_json_gin` for fast JSONB
--      containment queries (e.g., filtering by compliance_standard or top_category).
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. DIAGNOSTIC VALIDATION FUNCTION (RETURNS ARRAY OF ERROR STRINGS)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION get_report_summary_validation_errors(payload JSONB)
RETURNS TEXT[]
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
    v_errors        TEXT[] := ARRAY[]::TEXT[];
    v_key           TEXT;
    v_num           NUMERIC;
    v_total         NUMERIC;
    v_scope1        NUMERIC;
    v_scope2        NUMERIC;
    v_scope3        NUMERIC;
    v_scope_filter  TEXT;
    v_required_nums TEXT[] := ARRAY['total_co2e', 'scope1', 'scope2', 'scope3'];
    v_valid_stds    TEXT[] := ARRAY['GHG Protocol', 'CSRD', 'ISO 14064', 'SEC Climate'];
    v_valid_filters TEXT[] := ARRAY['All Scopes', 'Scope 1', 'Scope 2', 'Scope 3'];
BEGIN
    -- NULL is allowed for in-flight reports (PENDING, QUEUED, GENERATING, RUNNING)
    IF payload IS NULL THEN
        RETURN v_errors;
    END IF;

    -- Root must be a JSON object
    IF jsonb_typeof(payload) <> 'object' THEN
        v_errors := array_append(v_errors, 'summary_json must be a JSON object');
        RETURN v_errors;
    END IF;

    -- Required non-negative numeric fields
    FOREACH v_key IN ARRAY v_required_nums LOOP
        IF NOT (payload ? v_key) THEN
            v_errors := array_append(v_errors, format('missing required key: %s', v_key));
        ELSIF jsonb_typeof(payload->v_key) <> 'number' THEN
            v_errors := array_append(v_errors, format('%s must be a number', v_key));
        ELSE
            v_num := (payload->>v_key)::NUMERIC;
            IF v_num < 0 THEN
                v_errors := array_append(v_errors, format('%s must be >= 0', v_key));
            END IF;

            IF v_key = 'total_co2e' THEN v_total := v_num;
            ELSIF v_key = 'scope1' THEN v_scope1 := v_num;
            ELSIF v_key = 'scope2' THEN v_scope2 := v_num;
            ELSIF v_key = 'scope3' THEN v_scope3 := v_num;
            END IF;
        END IF;
    END LOOP;

    -- Required non-empty string field: top_category
    IF NOT (payload ? 'top_category') THEN
        v_errors := array_append(v_errors, 'missing required key: top_category');
    ELSIF jsonb_typeof(payload->'top_category') <> 'string'
       OR length(btrim(payload->>'top_category')) = 0 THEN
        v_errors := array_append(v_errors, 'top_category must be a non-empty string');
    END IF;

    -- Optional field: net_zero_progress_pct (0 to 100)
    IF (payload ? 'net_zero_progress_pct') AND jsonb_typeof(payload->'net_zero_progress_pct') <> 'null' THEN
        IF jsonb_typeof(payload->'net_zero_progress_pct') <> 'number' THEN
            v_errors := array_append(v_errors, 'net_zero_progress_pct must be a number');
        ELSIF (payload->>'net_zero_progress_pct')::NUMERIC < 0
           OR (payload->>'net_zero_progress_pct')::NUMERIC > 100 THEN
            v_errors := array_append(v_errors, 'net_zero_progress_pct must be between 0 and 100');
        END IF;
    END IF;

    -- Optional field: record_count (non-negative integer)
    IF (payload ? 'record_count') AND jsonb_typeof(payload->'record_count') <> 'null' THEN
        IF jsonb_typeof(payload->'record_count') <> 'number' THEN
            v_errors := array_append(v_errors, 'record_count must be an integer');
        ELSE
            v_num := (payload->>'record_count')::NUMERIC;
            IF v_num < 0 OR trunc(v_num) <> v_num THEN
                v_errors := array_append(v_errors, 'record_count must be a non-negative integer');
            END IF;
        END IF;
    END IF;

    -- Optional field: compliance_standard (aligned with frontend Reports.jsx)
    IF (payload ? 'compliance_standard') AND jsonb_typeof(payload->'compliance_standard') <> 'null' THEN
        IF jsonb_typeof(payload->'compliance_standard') <> 'string'
           OR NOT ((payload->>'compliance_standard') = ANY (v_valid_stds)) THEN
            v_errors := array_append(
                v_errors,
                'compliance_standard must be one of: GHG Protocol, CSRD, ISO 14064, SEC Climate'
            );
        END IF;
    END IF;

    -- Optional field: scope_filter (aligned with frontend Reports.jsx)
    IF (payload ? 'scope_filter') AND jsonb_typeof(payload->'scope_filter') <> 'null' THEN
        IF jsonb_typeof(payload->'scope_filter') <> 'string'
           OR NOT ((payload->>'scope_filter') = ANY (v_valid_filters)) THEN
            v_errors := array_append(
                v_errors,
                'scope_filter must be one of: All Scopes, Scope 1, Scope 2, Scope 3'
            );
        ELSE
            v_scope_filter := payload->>'scope_filter';
        END IF;
    END IF;

    -- Optional field: peak_month (YYYY-MM)
    IF (payload ? 'peak_month') AND jsonb_typeof(payload->'peak_month') <> 'null' THEN
        IF jsonb_typeof(payload->'peak_month') <> 'string'
           OR (payload->>'peak_month') !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
            v_errors := array_append(v_errors, 'peak_month must match YYYY-MM format');
        END IF;
    END IF;

    -- Optional field: category_breakdown (JSON array)
    IF (payload ? 'category_breakdown') AND jsonb_typeof(payload->'category_breakdown') <> 'null' THEN
        IF jsonb_typeof(payload->'category_breakdown') <> 'array' THEN
            v_errors := array_append(v_errors, 'category_breakdown must be a JSON array');
        END IF;
    END IF;

    -- Optional field: breakdown (JSON array alias used by frontend contract)
    IF (payload ? 'breakdown') AND jsonb_typeof(payload->'breakdown') <> 'null' THEN
        IF jsonb_typeof(payload->'breakdown') <> 'array' THEN
            v_errors := array_append(v_errors, 'breakdown must be a JSON array');
        END IF;
    END IF;

    -- Optional field: schema_version (non-empty string)
    IF (payload ? 'schema_version') AND jsonb_typeof(payload->'schema_version') <> 'null' THEN
        IF jsonb_typeof(payload->'schema_version') <> 'string'
           OR length(btrim(payload->>'schema_version')) = 0 THEN
            v_errors := array_append(v_errors, 'schema_version must be a non-empty string');
        END IF;
    END IF;

    -- Cross-field consistency: scope1 + scope2 + scope3 ~= total_co2e for All Scopes
    IF v_total IS NOT NULL AND v_scope1 IS NOT NULL AND v_scope2 IS NOT NULL AND v_scope3 IS NOT NULL THEN
        IF COALESCE(v_scope_filter, 'All Scopes') = 'All Scopes'
           AND abs(v_total - (v_scope1 + v_scope2 + v_scope3)) > 0.10 THEN
            v_errors := array_append(
                v_errors,
                format(
                    'scope sum mismatch: scope1+scope2+scope3 (%s) differs from total_co2e (%s) by more than 0.10',
                    v_scope1 + v_scope2 + v_scope3,
                    v_total
                )
            );
        END IF;
    END IF;

    RETURN v_errors;
END;
$$;


-- ----------------------------------------------------------------------------
-- 2. BOOLEAN VALIDATION WRAPPER (USED BY TABLE CHECK CONSTRAINT)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION validate_report_summary_json(payload JSONB)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT COALESCE(array_length(get_report_summary_validation_errors(payload), 1), 0) = 0;
$$;


-- ----------------------------------------------------------------------------
-- 3. TABLE CONSTRAINTS ON reports
-- ----------------------------------------------------------------------------

-- Drop and recreate idempotently so migration can be re-run safely
ALTER TABLE reports DROP CONSTRAINT IF EXISTS chk_reports_summary_json_valid;
ALTER TABLE reports
    ADD CONSTRAINT chk_reports_summary_json_valid
        CHECK (validate_report_summary_json(summary_json));

-- COMPLETED reports must always specify a non-empty PDF file_reference
ALTER TABLE reports DROP CONSTRAINT IF EXISTS chk_reports_completed_file_ref;
ALTER TABLE reports
    ADD CONSTRAINT chk_reports_completed_file_ref
        CHECK (
            status <> 'COMPLETED'
            OR (file_reference IS NOT NULL AND length(btrim(file_reference)) > 0)
        );


-- ----------------------------------------------------------------------------
-- 4. GIN INDEX FOR FAST JSONB METADATA QUERIES
-- ----------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_reports_summary_json_gin
    ON reports USING gin (summary_json jsonb_path_ops)
    WHERE summary_json IS NOT NULL;

COMMIT;

-- ============================================================================
-- END OF MIGRATION 008
-- ============================================================================
