-- Additional metadata and indexes for the inbox and delivery-risk views.
ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS actor_id UUID REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_work_items_company_assignee_state
  ON work_items (company_id, assigned_to, state);

CREATE INDEX IF NOT EXISTS idx_notifications_actor_id
  ON notifications (actor_id);
