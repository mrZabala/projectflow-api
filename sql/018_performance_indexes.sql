CREATE INDEX IF NOT EXISTS idx_work_items_project_sprint_state_order
  ON work_items (project_id, sprint_id, state, backlog_order);

CREATE INDEX IF NOT EXISTS idx_work_items_company_assignee_active
  ON work_items (company_id, assigned_to)
  WHERE state NOT IN ('RESOLVED', 'CLOSED');

CREATE INDEX IF NOT EXISTS idx_work_item_links_target_type
  ON work_item_links (target_item_id, link_type);

CREATE INDEX IF NOT EXISTS idx_work_item_links_source_type
  ON work_item_links (source_item_id, link_type);

CREATE INDEX IF NOT EXISTS idx_notifications_company_user_unread_created
  ON notifications (company_id, user_id, created_at DESC)
  WHERE is_read = FALSE;

CREATE INDEX IF NOT EXISTS idx_user_role_assignments_user_resource
  ON user_role_assignments (user_id, resource_type, resource_id);
