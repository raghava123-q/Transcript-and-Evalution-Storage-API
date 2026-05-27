-- PostgreSQL Supabase Schema Setup

-- Enable uuid-ossp extension if not exists
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- TABLE 1: interview_sessions
CREATE TABLE IF NOT EXISTS interview_sessions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    session_id VARCHAR UNIQUE NOT NULL,
    candidate_id VARCHAR NOT NULL,
    interviewer_type VARCHAR NOT NULL,
    interview_role VARCHAR NOT NULL,
    status VARCHAR DEFAULT 'initialized', -- initialized, in_progress, paused, completed, finalized
    started_at TIMESTAMPTZ,
    ended_at TIMESTAMPTZ,
    duration INTEGER, -- in seconds
    metadata JSONB DEFAULT '{}'::jsonb,
    final_transcript TEXT,
    memory_context JSONB DEFAULT '{}'::jsonb,
    is_deleted BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- TABLE 2: transcript_chunks
CREATE TABLE IF NOT EXISTS transcript_chunks (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    session_id VARCHAR NOT NULL REFERENCES interview_sessions(session_id) ON DELETE CASCADE,
    chunk_id VARCHAR UNIQUE NOT NULL,
    speaker VARCHAR NOT NULL, -- 'ai' or 'candidate'
    timestamp NUMERIC NOT NULL,
    text TEXT NOT NULL,
    confidence NUMERIC,
    partial BOOLEAN DEFAULT FALSE,
    sequence_number INTEGER NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    CONSTRAINT unique_session_sequence UNIQUE(session_id, sequence_number)
);

-- TABLE 3: evaluations
CREATE TABLE IF NOT EXISTS evaluations (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    session_id VARCHAR NOT NULL REFERENCES interview_sessions(session_id) ON DELETE CASCADE,
    communication_score NUMERIC,
    technical_score NUMERIC,
    confidence_score NUMERIC,
    behavioral_score NUMERIC,
    strengths TEXT[],
    weaknesses TEXT[],
    ai_feedback TEXT,
    recommendation TEXT,
    generated_at TIMESTAMPTZ DEFAULT NOW(),
    CONSTRAINT unique_session_evaluation UNIQUE(session_id)
);

-- Indexes for performance and scalability
CREATE INDEX idx_interview_sessions_candidate_id ON interview_sessions(candidate_id);
CREATE INDEX idx_interview_sessions_status ON interview_sessions(status);
CREATE INDEX idx_interview_sessions_is_deleted ON interview_sessions(is_deleted);

CREATE INDEX idx_transcript_chunks_session_id_seq ON transcript_chunks(session_id, sequence_number);
CREATE INDEX idx_transcript_chunks_session_id_partial ON transcript_chunks(session_id, partial);

-- Triggers for updated_at
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
   NEW.updated_at = NOW(); 
   RETURN NEW;
END;
$$ language 'plpgsql';

DROP TRIGGER IF EXISTS update_interview_sessions_updated_at ON interview_sessions;
CREATE TRIGGER update_interview_sessions_updated_at
BEFORE UPDATE ON interview_sessions
FOR EACH ROW EXECUTE PROCEDURE update_updated_at_column();

-- Row Level Security (RLS) Configuration
ALTER TABLE interview_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE transcript_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE evaluations ENABLE ROW LEVEL SECURITY;

-- Allow read/write for authenticated service role
CREATE POLICY "Service Role Full Access Sessions" ON interview_sessions
    FOR ALL USING (auth.role() = 'service_role');

CREATE POLICY "Service Role Full Access Transcripts" ON transcript_chunks
    FOR ALL USING (auth.role() = 'service_role');

CREATE POLICY "Service Role Full Access Evaluations" ON evaluations
    FOR ALL USING (auth.role() = 'service_role');
