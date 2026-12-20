CREATE TABLE IF NOT EXISTS sprint_participants (
  sprint_id UUID NOT NULL REFERENCES sprints(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (sprint_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_sprint_participants_user
  ON sprint_participants (user_id);
