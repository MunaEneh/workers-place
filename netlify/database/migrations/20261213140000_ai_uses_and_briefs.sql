-- counts AI Gateway calls per place, per visitor and per day, so credits can't be drained
CREATE TABLE IF NOT EXISTS ai_uses (
  bucket TEXT PRIMARY KEY,
  n INTEGER NOT NULL DEFAULT 0,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- the project brief PDF each place uploads; its text also lives in the place state for the AI
CREATE TABLE IF NOT EXISTS briefs (
  place_id TEXT PRIMARY KEY REFERENCES places(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  pdf_b64 TEXT NOT NULL,
  size INTEGER NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
