-- ============================================================================
-- ECOINSIGHT — PostgreSQL Database Schema
-- ============================================================================
-- Author:  Bhavya Chautharamani (Lead Database Engineer)
-- Project: EcoInsight (SKIT-CS-2023-2027-07)
-- Phase:   Phase 11 (PDF Payload Validation Completed — 02 January 2027)
-- 
-- This schema implements the shared database contract defined in:
--   - EcoInsight_Complete_Project_Master_Document
--   - EcoInsight_Frontend_Backend_Database_Contract
--   - EcoInsight_Master_Team_Task_Specification_for_Codex
--
-- Table Inventory:
--   1. users                    (MVP — Auth, profile, organization)
--   2. emission_categories      (MVP — 6 environmental classification sectors)
--   3. emission_factors         (Phase 8 — 40+ international conversion factors & unit indexes)
--   4. emission_records         (MVP/Phase 8 — Core emission logs with fast batch composite indexes)
--   5. tasks                    (MVP/Scheduler — OS-inspired background task lifecycle & queues)
--   6. reports                  (Phase 11 Enhanced — PDF generation metadata, task linking & JSON summaries)
--   7. ai_conversations         (Phase 9 — Copilot threads, token budgeting, full-text title GIN)
--   8. ai_messages              (Phase 9 Enhanced — Role-based chat turns, SSE streaming, latency & SLA percentiles)
--   9. forecasts                (Phase 10 — Predictive ML emission projections & variance intervals)
--
-- Relational Cardinalities:
--   users 1:N emission_records
--   emission_categories 1:N emission_records
--   emission_categories 1:N emission_factors
--   users 1:N tasks
--   users 1:N reports
--   tasks 1:N reports (optional background generation linkage)
--   users 1:N ai_conversations
--   ai_conversations 1:N ai_messages
--   users 1:N forecasts
--   tasks 1:N forecasts (optional background generation linkage)
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1. USERS
-- ============================================================================
-- Stores user accounts for authentication and profile management.
-- Consumed by: POST /api/auth/register, POST /api/auth/login,
--              GET /api/users/me, PUT /api/users/me
-- ============================================================================

CREATE TABLE IF NOT EXISTS users (
    id              SERIAL PRIMARY KEY,
    name            VARCHAR(255)    NOT NULL,
    email           VARCHAR(255)    NOT NULL UNIQUE,
    password_hash   VARCHAR(255)    NOT NULL,
    industry        VARCHAR(255),
    location        VARCHAR(255),
    organization    VARCHAR(255),
    created_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- Index: fast email lookups during authentication
CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);


-- ============================================================================
-- 2. EMISSION_CATEGORIES
-- ============================================================================
-- Reference table for emission activity categories.
-- Consumed by: GET /api/categories, category dropdowns in frontend.
-- ============================================================================

CREATE TABLE IF NOT EXISTS emission_categories (
    id              SERIAL PRIMARY KEY,
    name            VARCHAR(100)    NOT NULL UNIQUE,
    description     TEXT,
    created_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);


-- ============================================================================
-- 3. EMISSION_FACTORS
-- ============================================================================
-- Conversion factors: activity quantity × factor = estimated CO2e.
-- Consumed by: GET /api/emission-factors, POST /api/calculator,
--              POST /api/emissions (backend CO2e calculation).
-- ============================================================================

CREATE TABLE IF NOT EXISTS emission_factors (
    id              SERIAL PRIMARY KEY,
    category_id     INTEGER         NOT NULL
                        REFERENCES emission_categories (id)
                        ON DELETE RESTRICT
                        ON UPDATE CASCADE,
    activity        VARCHAR(255)    NOT NULL,
    unit            VARCHAR(50)     NOT NULL,
    factor          NUMERIC(12, 6)  NOT NULL
                        CHECK (factor > 0),
    source          VARCHAR(255),
    created_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),

    -- A category + activity + unit combination should be unique
    UNIQUE (category_id, activity, unit)
);

-- Index: factor lookups by category
CREATE INDEX IF NOT EXISTS idx_emission_factors_category ON emission_factors (category_id);

-- Index: factor lookups by activity name
CREATE INDEX IF NOT EXISTS idx_emission_factors_activity ON emission_factors (activity);

-- Index: fast case-insensitive activity and unit lookup index (Phase 8)
CREATE INDEX IF NOT EXISTS idx_emission_factors_lower_activity_unit
    ON emission_factors (category_id, LOWER(activity), LOWER(unit));



-- ============================================================================
-- 4. EMISSION_RECORDS
-- ============================================================================
-- Core data entity — each row is one emission activity logged by a user.
-- Consumed by: GET/POST/PUT/DELETE /api/emissions,
--              GET /api/dashboard, GET /api/analytics.
-- ============================================================================

CREATE TABLE IF NOT EXISTS emission_records (
    id              SERIAL PRIMARY KEY,
    user_id         INTEGER         NOT NULL
                        REFERENCES users (id)
                        ON DELETE CASCADE
                        ON UPDATE CASCADE,
    category_id     INTEGER         NOT NULL
                        REFERENCES emission_categories (id)
                        ON DELETE RESTRICT
                        ON UPDATE CASCADE,
    activity        VARCHAR(255)    NOT NULL,
    quantity        NUMERIC(14, 4)  NOT NULL
                        CHECK (quantity > 0),
    unit            VARCHAR(50)     NOT NULL,
    emission_factor NUMERIC(12, 6)  NOT NULL
                        CHECK (emission_factor > 0),
    co2e            NUMERIC(14, 4)  NOT NULL
                        CHECK (co2e >= 0),
    location        VARCHAR(255),
    date            DATE            NOT NULL,
    created_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- Index: user-scoped queries (isolation + pagination)
CREATE INDEX IF NOT EXISTS idx_emission_records_user ON emission_records (user_id);

-- Index: category-based aggregation
CREATE INDEX IF NOT EXISTS idx_emission_records_category ON emission_records (category_id);

-- Index: date-range filtering and trend queries
CREATE INDEX IF NOT EXISTS idx_emission_records_date ON emission_records (date);

-- Index: location-based aggregation
CREATE INDEX IF NOT EXISTS idx_emission_records_location ON emission_records (location);

-- Composite index: user + date for dashboard/trend queries
CREATE INDEX IF NOT EXISTS idx_emission_records_user_date ON emission_records (user_id, date);

-- Composite index: user + category for category breakdown per user
CREATE INDEX IF NOT EXISTS idx_emission_records_user_category ON emission_records (user_id, category_id);

-- Composite index: user + date + category for high-throughput batch and CSV queries (Phase 8)
CREATE INDEX IF NOT EXISTS idx_emission_records_user_date_category
    ON emission_records (user_id, date, category_id);



-- ============================================================================
-- 5. TASKS
-- ============================================================================
-- Tracks background/computational tasks handled by C++ scheduler.
-- Consumed by: POST/GET /api/tasks, GET /api/tasks/:id/status
-- ============================================================================

CREATE TABLE IF NOT EXISTS tasks (
    id                  SERIAL PRIMARY KEY,
    user_id             INTEGER         NOT NULL
                            REFERENCES users (id)
                            ON DELETE CASCADE
                            ON UPDATE CASCADE,
    task_type           VARCHAR(50)     NOT NULL
                            CHECK (task_type IN (
                                'CSV_PROCESSING',
                                'ANALYTICS',
                                'FORECAST',
                                'REPORT_GENERATION',
                                'AI_ANALYSIS'
                            )),
    priority            INTEGER         NOT NULL DEFAULT 0
                            CHECK (priority >= 0),
    status              VARCHAR(20)     NOT NULL DEFAULT 'QUEUED'
                            CHECK (status IN (
                                'QUEUED',
                                'RUNNING',
                                'COMPLETED',
                                'FAILED',
                                'RETRYING'
                            )),
    retry_count         INTEGER         NOT NULL DEFAULT 0
                            CHECK (retry_count >= 0),
    created_at          TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    started_at          TIMESTAMP WITH TIME ZONE,
    completed_at        TIMESTAMP WITH TIME ZONE,
    result_reference    TEXT,
    error_message       TEXT
);

-- Index: user-scoped task queries
CREATE INDEX IF NOT EXISTS idx_tasks_user ON tasks (user_id);

-- Index: status-based filtering (active/failed/completed)
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks (status);

-- Index: task type filtering
CREATE INDEX IF NOT EXISTS idx_tasks_type ON tasks (task_type);



-- ============================================================================
-- 6. REPORTS (Phase 11 Enhanced — 02 January 2027)
-- ============================================================================
-- Report metadata & PDF artifact reference management.
-- Includes `summary_json` schema validation for C++ worker & backend payloads.
-- Consumed by: POST/GET/DELETE /api/reports, C++ Scheduler PDF engine.
-- ============================================================================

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
    IF payload IS NULL THEN
        RETURN v_errors;
    END IF;

    IF jsonb_typeof(payload) <> 'object' THEN
        v_errors := array_append(v_errors, 'summary_json must be a JSON object');
        RETURN v_errors;
    END IF;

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

    IF NOT (payload ? 'top_category') THEN
        v_errors := array_append(v_errors, 'missing required key: top_category');
    ELSIF jsonb_typeof(payload->'top_category') <> 'string'
       OR length(btrim(payload->>'top_category')) = 0 THEN
        v_errors := array_append(v_errors, 'top_category must be a non-empty string');
    END IF;

    IF (payload ? 'net_zero_progress_pct') AND jsonb_typeof(payload->'net_zero_progress_pct') <> 'null' THEN
        IF jsonb_typeof(payload->'net_zero_progress_pct') <> 'number' THEN
            v_errors := array_append(v_errors, 'net_zero_progress_pct must be a number');
        ELSIF (payload->>'net_zero_progress_pct')::NUMERIC < 0
           OR (payload->>'net_zero_progress_pct')::NUMERIC > 100 THEN
            v_errors := array_append(v_errors, 'net_zero_progress_pct must be between 0 and 100');
        END IF;
    END IF;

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

    IF (payload ? 'compliance_standard') AND jsonb_typeof(payload->'compliance_standard') <> 'null' THEN
        IF jsonb_typeof(payload->'compliance_standard') <> 'string'
           OR NOT ((payload->>'compliance_standard') = ANY (v_valid_stds)) THEN
            v_errors := array_append(
                v_errors,
                'compliance_standard must be one of: GHG Protocol, CSRD, ISO 14064, SEC Climate'
            );
        END IF;
    END IF;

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

    IF (payload ? 'peak_month') AND jsonb_typeof(payload->'peak_month') <> 'null' THEN
        IF jsonb_typeof(payload->'peak_month') <> 'string'
           OR (payload->>'peak_month') !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
            v_errors := array_append(v_errors, 'peak_month must match YYYY-MM format');
        END IF;
    END IF;

    IF (payload ? 'category_breakdown') AND jsonb_typeof(payload->'category_breakdown') <> 'null' THEN
        IF jsonb_typeof(payload->'category_breakdown') <> 'array' THEN
            v_errors := array_append(v_errors, 'category_breakdown must be a JSON array');
        END IF;
    END IF;

    IF (payload ? 'breakdown') AND jsonb_typeof(payload->'breakdown') <> 'null' THEN
        IF jsonb_typeof(payload->'breakdown') <> 'array' THEN
            v_errors := array_append(v_errors, 'breakdown must be a JSON array');
        END IF;
    END IF;

    IF (payload ? 'schema_version') AND jsonb_typeof(payload->'schema_version') <> 'null' THEN
        IF jsonb_typeof(payload->'schema_version') <> 'string'
           OR length(btrim(payload->>'schema_version')) = 0 THEN
            v_errors := array_append(v_errors, 'schema_version must be a non-empty string');
        END IF;
    END IF;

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

CREATE OR REPLACE FUNCTION validate_report_summary_json(payload JSONB)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT COALESCE(array_length(get_report_summary_validation_errors(payload), 1), 0) = 0;
$$;

CREATE TABLE IF NOT EXISTS reports (
    id              SERIAL PRIMARY KEY,
    user_id         INTEGER         NOT NULL
                        REFERENCES users (id)
                        ON DELETE CASCADE
                        ON UPDATE CASCADE,
    task_id         INTEGER         DEFAULT NULL
                        REFERENCES tasks (id)
                        ON DELETE SET NULL
                        ON UPDATE CASCADE,
    report_type     VARCHAR(50)     NOT NULL DEFAULT 'SUSTAINABILITY'
                        CHECK (report_type IN (
                            'SUSTAINABILITY',
                            'MONTHLY',
                            'QUARTERLY',
                            'ANNUAL',
                            'CUSTOM'
                        )),
    period_start    DATE            NOT NULL,
    period_end      DATE            NOT NULL,
    status          VARCHAR(20)     NOT NULL DEFAULT 'QUEUED'
                        CHECK (status IN (
                            'PENDING',
                            'QUEUED',
                            'GENERATING',
                            'RUNNING',
                            'COMPLETED',
                            'FAILED'
                        )),
    file_reference  TEXT            DEFAULT NULL,
    file_size_bytes BIGINT          DEFAULT NULL
                        CHECK (file_size_bytes IS NULL OR file_size_bytes >= 0),
    download_count  INTEGER         NOT NULL DEFAULT 0
                        CHECK (download_count >= 0),
    generated_at    TIMESTAMP WITH TIME ZONE DEFAULT NULL,
    error_message   TEXT            DEFAULT NULL,
    summary_json    JSONB           DEFAULT NULL,
    created_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),

    -- End date must be after start date
    CHECK (period_end >= period_start),

    -- Enforce canonical summary_json payload schema (Phase 11 Task 1)
    CONSTRAINT chk_reports_summary_json_valid
        CHECK (validate_report_summary_json(summary_json)),

    -- COMPLETED reports must always carry a non-empty PDF file_reference
    CONSTRAINT chk_reports_completed_file_ref
        CHECK (
            status <> 'COMPLETED'
            OR (file_reference IS NOT NULL AND length(btrim(file_reference)) > 0)
        )
);

-- Indexes for user-scoped pagination, scheduler integration, and JSONB metadata filtering
CREATE INDEX IF NOT EXISTS idx_reports_user_created ON reports (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_user ON reports (user_id);
CREATE INDEX IF NOT EXISTS idx_reports_task_id ON reports (task_id) WHERE task_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_reports_status_created ON reports (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_status ON reports (status);
CREATE INDEX IF NOT EXISTS idx_reports_period_range ON reports (user_id, period_start, period_end);
CREATE INDEX IF NOT EXISTS idx_reports_summary_json_gin ON reports USING gin (summary_json jsonb_path_ops) WHERE summary_json IS NOT NULL;



-- ============================================================================
-- 7. AI_CONVERSATIONS (Phase 9 — 24 October 2026)
-- ============================================================================
-- Stores AI chat sessions for users with the EcoInsight AI Copilot.
-- Consumed by: POST /api/ai/chat, GET /api/ai/conversations
-- ============================================================================

CREATE TABLE IF NOT EXISTS ai_conversations (
    id                      SERIAL PRIMARY KEY,
    user_id                 INTEGER         NOT NULL
                                REFERENCES users (id)
                                ON DELETE CASCADE
                                ON UPDATE CASCADE,
    title                   VARCHAR(255)    NOT NULL DEFAULT 'New Conversation',
    system_prompt_tokens    INTEGER         NOT NULL DEFAULT 0
                                CHECK (system_prompt_tokens >= 0),
    context_window_tokens   INTEGER         NOT NULL DEFAULT 0
                                CHECK (context_window_tokens >= 0),
    created_at              TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- Index: user-scoped conversation history
CREATE INDEX IF NOT EXISTS idx_ai_conversations_user_updated 
    ON ai_conversations (user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_ai_conversations_user 
    ON ai_conversations (user_id);

-- (Phase 9 — 05 Nov 2026: Fast user-to-conversation joins & title search)
CREATE INDEX IF NOT EXISTS idx_ai_conversations_user_id 
    ON ai_conversations (user_id, id);

CREATE INDEX IF NOT EXISTS idx_ai_conversations_title_tsv 
    ON ai_conversations USING gin (to_tsvector('english', title));



-- ============================================================================
-- 8. AI_MESSAGES (Phase 9 — 24 October 2026, Enhanced 20 November 2026)
-- ============================================================================
-- Stores individual message turns (user query, Gemini assistant response).
-- Enhanced for real-time SSE / WebSocket streaming and latency tracking.
-- Consumed by: POST /api/ai/chat, GET /api/ai/conversations/:id
-- ============================================================================

CREATE TABLE IF NOT EXISTS ai_messages (
    id              SERIAL PRIMARY KEY,
    conversation_id INTEGER         NOT NULL
                        REFERENCES ai_conversations (id)
                        ON DELETE CASCADE
                        ON UPDATE CASCADE,
    role            VARCHAR(20)     NOT NULL
                        CHECK (role IN ('user', 'assistant', 'system')),
    content         TEXT            NOT NULL,
    tokens_used     INTEGER         DEFAULT 0
                        CHECK (tokens_used >= 0),
    status          VARCHAR(20)     NOT NULL DEFAULT 'completed'
                        CHECK (status IN ('streaming', 'completed', 'failed')),
    latency_ms      INTEGER         DEFAULT NULL
                        CHECK (latency_ms IS NULL OR latency_ms >= 0),
    chunk_count     INTEGER         NOT NULL DEFAULT 1
                        CHECK (chunk_count >= 1),
    model_version   VARCHAR(50)     NOT NULL DEFAULT 'gemini-1.5-pro',
    created_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- Index: ordered conversation message retrieval
CREATE INDEX IF NOT EXISTS idx_ai_messages_convo_created 
    ON ai_messages (conversation_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_ai_messages_conversation 
    ON ai_messages (conversation_id);

-- (Phase 9 — 05 Nov 2026: Full-text search across message content)
CREATE INDEX IF NOT EXISTS idx_ai_messages_content_tsv 
    ON ai_messages USING gin (to_tsvector('english', content));

-- (Phase 9 — 05 Nov 2026: Token consumption rate-limiting & window aggregations)
CREATE INDEX IF NOT EXISTS idx_ai_messages_tokens_convo_created 
    ON ai_messages (conversation_id, created_at, tokens_used);

-- (Phase 9 — 20 Nov 2026: Streaming recovery, latency SLA & multi-turn alternation)
CREATE INDEX IF NOT EXISTS idx_ai_messages_status_created
    ON ai_messages (status, created_at)
    WHERE status = 'streaming';

CREATE INDEX IF NOT EXISTS idx_ai_messages_latency
    ON ai_messages (conversation_id, latency_ms)
    WHERE latency_ms IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_ai_messages_convo_role_created
    ON ai_messages (conversation_id, role, created_at ASC);



-- ============================================================================
-- 9. FORECASTS (Phase 10 — 18 December 2026)
-- ============================================================================
-- Stores predictive carbon emission projections generated by ML models
-- (Linear Regression, Polynomial, Neural Prophet).
-- Strict separation: actual emission_records remain clean and separate.
-- Consumed by: GET /api/forecast, POST /api/forecast/generate,
--              C++ Forecasting Engine.
-- ============================================================================

CREATE TABLE IF NOT EXISTS forecasts (
    id                  SERIAL PRIMARY KEY,
    user_id             INTEGER         NOT NULL
                            REFERENCES users (id)
                            ON DELETE CASCADE
                            ON UPDATE CASCADE,
    task_id             INTEGER         DEFAULT NULL
                            REFERENCES tasks (id)
                            ON DELETE SET NULL
                            ON UPDATE CASCADE,
    period              VARCHAR(7)      NOT NULL
                            CHECK (period ~ '^\d{4}-\d{2}$'),
    predicted_co2e      NUMERIC(14, 4)  NOT NULL
                            CHECK (predicted_co2e >= 0),
    confidence_lower    NUMERIC(14, 4)  DEFAULT NULL
                            CHECK (confidence_lower IS NULL OR confidence_lower >= 0),
    confidence_upper    NUMERIC(14, 4)  DEFAULT NULL
                            CHECK (confidence_upper IS NULL OR confidence_upper >= confidence_lower),
    model_version       VARCHAR(50)     NOT NULL DEFAULT 'linear-regression-v1',
    created_at          TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),

    -- Unique forecast point per user, period, and model version
    CONSTRAINT uq_forecasts_user_period_model UNIQUE (user_id, period, model_version)
);

-- User-scoped forecast retrieval ordered by monthly period
CREATE INDEX IF NOT EXISTS idx_forecasts_user_period
    ON forecasts (user_id, period ASC);

-- Fast lookup by scheduler task ID for worker verification and batch updates
CREATE INDEX IF NOT EXISTS idx_forecasts_task
    ON forecasts (task_id)
    WHERE task_id IS NOT NULL;

-- Chronological index for cross-user trend aggregation
CREATE INDEX IF NOT EXISTS idx_forecasts_period
    ON forecasts (period ASC);

-- Model version comparisons and user-scoped model benchmarks
CREATE INDEX IF NOT EXISTS idx_forecasts_user_model
    ON forecasts (user_id, model_version);



-- ============================================================================
-- TRIGGER: auto-update updated_at on row modification
-- ============================================================================

CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Apply trigger to tables that have updated_at
CREATE TRIGGER trg_users_updated_at
    BEFORE UPDATE ON users
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER trg_emission_factors_updated_at
    BEFORE UPDATE ON emission_factors
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER trg_emission_records_updated_at
    BEFORE UPDATE ON emission_records
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER trg_reports_updated_at
    BEFORE UPDATE ON reports
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER trg_ai_conversations_updated_at
    BEFORE UPDATE ON ai_conversations
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER trg_forecasts_updated_at
    BEFORE UPDATE ON forecasts
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();


COMMIT;


-- ============================================================================
-- END OF SCHEMA
-- ============================================================================
