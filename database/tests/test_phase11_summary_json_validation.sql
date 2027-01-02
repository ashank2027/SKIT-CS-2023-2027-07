-- ============================================================================
-- ECOINSIGHT — Phase 11: PDF Metadata & summary_json Validation Test Suite
-- ============================================================================
-- File:    database/tests/test_phase11_summary_json_validation.sql
-- Author:  Bhavya Chautharamani (Lead Database Engineer)
-- Date:    02 January 2027
--
-- Verifies all Phase 11 Task 1 deliverables (31 Dec 2026 – 06 Jan 2027):
--   1. Validation helper functions exist (`get_report_summary_validation_errors`,
--      `validate_report_summary_json`)
--   2. Table constraints (`chk_reports_summary_json_valid`,
--      `chk_reports_completed_file_ref`) and GIN index exist
--   3. Valid canonical & extended payloads pass validation
--   4. NULL summary_json allowed for in-flight reports (QUEUED/RUNNING)
--   5. Malformed payloads rejected with clear diagnostic errors:
--      - non-object root (array, string)
--      - missing required keys
--      - negative total_co2e / scope values
--      - out-of-range net_zero_progress_pct (> 100)
--      - fractional record_count
--      - invalid compliance_standard / scope_filter / peak_month
--      - non-array category_breakdown
--      - scope sum mismatch (> 0.10 tolerance)
--   6. COMPLETED report without file_reference rejected
--   7. Existing seeded COMPLETED reports pass validation with 0 errors
--   8. Canonical builder logic matches validator contract
--   9. Clean transaction rollback
-- ============================================================================

\echo '----------------------------------------------------------------------'
\echo 'ECOINSIGHT PHASE 11 (31 DEC 2026 – 06 JAN 2027) PAYLOAD VALIDATION'
\echo '----------------------------------------------------------------------'

BEGIN;

-- ----------------------------------------------------------------------------
-- TEST 1: FUNCTIONS, CONSTRAINTS & GIN INDEX EXISTENCE
-- ----------------------------------------------------------------------------
\echo 'TEST 1: Verifying validation functions, constraints, and GIN index...'

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_proc WHERE proname = 'get_report_summary_validation_errors'
    ) THEN
        RAISE EXCEPTION 'Function get_report_summary_validation_errors(jsonb) is missing!';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_proc WHERE proname = 'validate_report_summary_json'
    ) THEN
        RAISE EXCEPTION 'Function validate_report_summary_json(jsonb) is missing!';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'reports'::regclass AND conname = 'chk_reports_summary_json_valid'
    ) THEN
        RAISE EXCEPTION 'Constraint chk_reports_summary_json_valid is missing!';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'reports'::regclass AND conname = 'chk_reports_completed_file_ref'
    ) THEN
        RAISE EXCEPTION 'Constraint chk_reports_completed_file_ref is missing!';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_indexes
        WHERE tablename = 'reports' AND indexname = 'idx_reports_summary_json_gin'
    ) THEN
        RAISE EXCEPTION 'Index idx_reports_summary_json_gin is missing!';
    END IF;

    RAISE NOTICE '✓ Functions, constraints, and GIN index verified successfully.';
END $$;


-- ----------------------------------------------------------------------------
-- TEST 2: VALID CANONICAL & EXTENDED PAYLOADS
-- ----------------------------------------------------------------------------
\echo 'TEST 2: Verifying valid canonical and extended summary_json payloads...'

DO $$
DECLARE
    v_minimal JSONB := '{
        "total_co2e": 1250.50,
        "scope1": 250.00,
        "scope2": 800.50,
        "scope3": 200.00,
        "top_category": "Electricity"
    }'::JSONB;
    v_extended JSONB := '{
        "schema_version": "1.0",
        "total_co2e": 12667.60,
        "scope1": 161.60,
        "scope2": 12218.00,
        "scope3": 288.00,
        "top_category": "Electricity",
        "net_zero_progress_pct": 14.5,
        "record_count": 5,
        "peak_month": "2026-07",
        "compliance_standard": "GHG Protocol",
        "scope_filter": "All Scopes",
        "category_breakdown": [
            {"category_name": "Electricity", "scope": "Scope 2", "total_co2e": 12218.00}
        ]
    }'::JSONB;
    v_scoped JSONB := '{
        "total_co2e": 800.00,
        "scope1": 0.00,
        "scope2": 800.00,
        "scope3": 0.00,
        "top_category": "Electricity",
        "scope_filter": "Scope 2",
        "compliance_standard": "ISO 14064"
    }'::JSONB;
BEGIN
    IF NOT validate_report_summary_json(NULL) THEN
        RAISE EXCEPTION 'NULL summary_json should be valid for in-flight reports!';
    END IF;

    IF NOT validate_report_summary_json(v_minimal) THEN
        RAISE EXCEPTION 'Minimal valid payload rejected: %', get_report_summary_validation_errors(v_minimal);
    END IF;

    IF NOT validate_report_summary_json(v_extended) THEN
        RAISE EXCEPTION 'Extended valid payload rejected: %', get_report_summary_validation_errors(v_extended);
    END IF;

    IF NOT validate_report_summary_json(v_scoped) THEN
        RAISE EXCEPTION 'Scoped valid payload rejected: %', get_report_summary_validation_errors(v_scoped);
    END IF;

    RAISE NOTICE '✓ NULL, minimal, extended, and scoped summary_json payloads accepted.';
END $$;


-- ----------------------------------------------------------------------------
-- TEST 3: MALFORMED PAYLOAD REJECTION & DIAGNOSTIC MESSAGES
-- ----------------------------------------------------------------------------
\echo 'TEST 3: Verifying malformed payloads are rejected with diagnostics...'

DO $$
DECLARE
    v_case RECORD;
    v_errs TEXT[];
BEGIN
    FOR v_case IN
        SELECT * FROM (VALUES
            ('array_root',            '[]'::JSONB),
            ('string_root',           '"not-an-object"'::JSONB),
            ('missing_required_keys', '{"total_co2e": 100.0}'::JSONB),
            ('negative_scope3',       '{"total_co2e": 90.0, "scope1": 100.0, "scope2": 0.0, "scope3": -10.0, "top_category": "Fuel"}'::JSONB),
            ('empty_top_category',    '{"total_co2e": 100.0, "scope1": 100.0, "scope2": 0.0, "scope3": 0.0, "top_category": "   "}'::JSONB),
            ('pct_over_100',          '{"total_co2e": 100.0, "scope1": 100.0, "scope2": 0.0, "scope3": 0.0, "top_category": "Fuel", "net_zero_progress_pct": 120}'::JSONB),
            ('fractional_count',      '{"total_co2e": 100.0, "scope1": 100.0, "scope2": 0.0, "scope3": 0.0, "top_category": "Fuel", "record_count": 3.5}'::JSONB),
            ('bad_standard',          '{"total_co2e": 100.0, "scope1": 100.0, "scope2": 0.0, "scope3": 0.0, "top_category": "Fuel", "compliance_standard": "INVALID"}'::JSONB),
            ('bad_scope_filter',      '{"total_co2e": 100.0, "scope1": 100.0, "scope2": 0.0, "scope3": 0.0, "top_category": "Fuel", "scope_filter": "Scope 9"}'::JSONB),
            ('bad_peak_month',        '{"total_co2e": 100.0, "scope1": 100.0, "scope2": 0.0, "scope3": 0.0, "top_category": "Fuel", "peak_month": "2026-13"}'::JSONB),
            ('bad_breakdown_type',    '{"total_co2e": 100.0, "scope1": 100.0, "scope2": 0.0, "scope3": 0.0, "top_category": "Fuel", "category_breakdown": {}}'::JSONB),
            ('scope_sum_mismatch',    '{"total_co2e": 500.0, "scope1": 100.0, "scope2": 100.0, "scope3": 100.0, "top_category": "Electricity"}'::JSONB)
        ) AS t(case_name, payload)
    LOOP
        IF validate_report_summary_json(v_case.payload) THEN
            RAISE EXCEPTION 'Malformed case "%" was unexpectedly accepted!', v_case.case_name;
        END IF;

        v_errs := get_report_summary_validation_errors(v_case.payload);
        IF COALESCE(array_length(v_errs, 1), 0) = 0 THEN
            RAISE EXCEPTION 'Malformed case "%" returned no diagnostic error messages!', v_case.case_name;
        END IF;
    END LOOP;

    RAISE NOTICE '✓ All 12 malformed payload cases rejected with clear diagnostic errors.';
END $$;


-- ----------------------------------------------------------------------------
-- TEST 4: TABLE CHECK CONSTRAINTS ENFORCED ON INSERT / UPDATE
-- ----------------------------------------------------------------------------
\echo 'TEST 4: Verifying table-level CHECK constraints block bad writes...'

DO $$
DECLARE
    v_user_id INTEGER;
    v_failed  BOOLEAN;
BEGIN
    SELECT id INTO v_user_id FROM users LIMIT 1;
    IF v_user_id IS NULL THEN
        INSERT INTO users (name, email, password_hash)
        VALUES ('Validation Test User', 'test.phase11.val@example.com', 'hash123')
        RETURNING id INTO v_user_id;
    END IF;

    -- Invalid summary_json must fail CHECK constraint
    v_failed := FALSE;
    BEGIN
        INSERT INTO reports (user_id, report_type, period_start, period_end, status, file_reference, summary_json)
        VALUES (
            v_user_id, 'MONTHLY', '2026-12-01', '2026-12-31', 'COMPLETED',
            '/storage/reports/bad.pdf',
            '{"total_co2e": 100, "scope1": 100, "scope2": 0, "scope3": -5, "top_category": "Fuel"}'::JSONB
        );
    EXCEPTION WHEN check_violation THEN
        v_failed := TRUE;
    END;
    IF NOT v_failed THEN
        RAISE EXCEPTION 'Constraint failed: negative scope3 payload was inserted!';
    END IF;

    -- COMPLETED without file_reference must fail CHECK constraint
    v_failed := FALSE;
    BEGIN
        INSERT INTO reports (user_id, report_type, period_start, period_end, status, file_reference, summary_json)
        VALUES (
            v_user_id, 'MONTHLY', '2026-12-01', '2026-12-31', 'COMPLETED',
            '   ',
            '{"total_co2e": 100, "scope1": 100, "scope2": 0, "scope3": 0, "top_category": "Fuel"}'::JSONB
        );
    EXCEPTION WHEN check_violation THEN
        v_failed := TRUE;
    END;
    IF NOT v_failed THEN
        RAISE EXCEPTION 'Constraint failed: COMPLETED report without file_reference was inserted!';
    END IF;

    -- Valid COMPLETED write must succeed
    INSERT INTO reports (user_id, report_type, period_start, period_end, status, file_reference, file_size_bytes, generated_at, summary_json)
    VALUES (
        v_user_id, 'MONTHLY', '2026-12-01', '2026-12-31', 'COMPLETED',
        '/storage/reports/valid_test.pdf', 102400, NOW(),
        '{"schema_version": "1.0", "total_co2e": 200, "scope1": 50, "scope2": 100, "scope3": 50, "top_category": "Electricity", "compliance_standard": "GHG Protocol", "scope_filter": "All Scopes"}'::JSONB
    );

    RAISE NOTICE '✓ Table CHECK constraints correctly blocked invalid writes and accepted valid payload.';
END $$;


-- ----------------------------------------------------------------------------
-- TEST 5: AUDIT ALL EXISTING SEEDED COMPLETED REPORTS
-- ----------------------------------------------------------------------------
\echo 'TEST 5: Auditing all existing COMPLETED reports for valid payloads...'

DO $$
DECLARE
    v_invalid_count INTEGER;
BEGIN
    SELECT COUNT(*) INTO v_invalid_count
    FROM reports
    WHERE status = 'COMPLETED'
      AND (
          file_reference IS NULL
          OR length(btrim(file_reference)) = 0
          OR (summary_json IS NOT NULL AND NOT validate_report_summary_json(summary_json))
      );

    IF v_invalid_count > 0 THEN
        RAISE EXCEPTION 'Found % existing COMPLETED report(s) failing validation!', v_invalid_count;
    END IF;

    RAISE NOTICE '✓ All existing COMPLETED reports pass summary_json and file_reference validation.';
END $$;


-- ----------------------------------------------------------------------------
-- TEST 6: CANONICAL BUILDER OUTPUT VALIDATES CLEANLY
-- ----------------------------------------------------------------------------
\echo 'TEST 6: Verifying canonical period summary builder produces valid JSONB...'

DO $$
DECLARE
    v_user_id INTEGER;
    v_payload JSONB;
BEGIN
    SELECT id INTO v_user_id FROM users LIMIT 1;

    WITH scoped_records AS (
        SELECT
            r.id,
            c.name AS category_name,
            r.co2e,
            TO_CHAR(r.date, 'YYYY-MM') AS month_period,
            CASE
                WHEN LOWER(c.name) LIKE '%fuel%' OR LOWER(c.name) LIKE '%gas%' THEN 'Scope 1'
                WHEN LOWER(c.name) LIKE '%electricity%' THEN 'Scope 2'
                ELSE 'Scope 3'
            END AS ghg_scope
        FROM emission_records r
        JOIN emission_categories c ON r.category_id = c.id
        WHERE r.user_id = v_user_id
          AND r.date >= '2026-07-01'
          AND r.date <= '2026-09-30'
    ),
    totals AS (
        SELECT
            ROUND(COALESCE(SUM(co2e), 0)::NUMERIC, 2) AS total_co2e,
            ROUND(COALESCE(SUM(co2e) FILTER (WHERE ghg_scope = 'Scope 1'), 0)::NUMERIC, 2) AS scope1,
            ROUND(COALESCE(SUM(co2e) FILTER (WHERE ghg_scope = 'Scope 2'), 0)::NUMERIC, 2) AS scope2,
            ROUND(COALESCE(SUM(co2e) FILTER (WHERE ghg_scope = 'Scope 3'), 0)::NUMERIC, 2) AS scope3,
            COUNT(id)::INTEGER AS record_count
        FROM scoped_records
    ),
    top_cat AS (
        SELECT category_name AS top_category
        FROM scoped_records
        GROUP BY category_name
        ORDER BY SUM(co2e) DESC
        LIMIT 1
    ),
    peak_mo AS (
        SELECT month_period AS peak_month
        FROM scoped_records
        GROUP BY month_period
        ORDER BY SUM(co2e) DESC
        LIMIT 1
    )
    SELECT jsonb_strip_nulls(
        jsonb_build_object(
            'schema_version', '1.0',
            'total_co2e', t.total_co2e,
            'scope1', t.scope1,
            'scope2', t.scope2,
            'scope3', t.scope3,
            'top_category', COALESCE(tc.top_category, 'None'),
            'record_count', t.record_count,
            'peak_month', pm.peak_month,
            'compliance_standard', 'GHG Protocol',
            'scope_filter', 'All Scopes'
        )
    )
    INTO v_payload
    FROM totals t
    LEFT JOIN top_cat tc ON TRUE
    LEFT JOIN peak_mo pm ON TRUE;

    IF NOT validate_report_summary_json(v_payload) THEN
        RAISE EXCEPTION 'Canonical builder produced invalid summary_json: % (errors: %)',
            v_payload, get_report_summary_validation_errors(v_payload);
    END IF;

    RAISE NOTICE '✓ Canonical period builder produced valid summary_json: %', v_payload;
END $$;

-- Clean up test records
ROLLBACK;

\echo '----------------------------------------------------------------------'
\echo 'ALL PHASE 11 summary_json PAYLOAD VALIDATION TESTS PASSED (100%)'
\echo '----------------------------------------------------------------------'
