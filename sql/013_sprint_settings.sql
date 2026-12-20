ALTER TABLE sprints
  ADD COLUMN IF NOT EXISTS capacity_points DECIMAL(6,2),
  ADD COLUMN IF NOT EXISTS capacity_hours DECIMAL(6,2),
  ADD COLUMN IF NOT EXISTS wip_limits JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS auto_rollover_incomplete BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'sprints_wip_limits_object_check'
  ) THEN
    ALTER TABLE sprints
      ADD CONSTRAINT sprints_wip_limits_object_check
      CHECK (jsonb_typeof(wip_limits) = 'object');
  END IF;
END $$;
