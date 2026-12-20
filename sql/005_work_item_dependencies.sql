-- 005_work_item_dependencies.sql
-- Permite el tipo de vínculo BLOCKS en work_item_links para dependencias y bloqueos.

DO $$
DECLARE
    c_name TEXT;
BEGIN
    SELECT conname INTO c_name
    FROM pg_constraint
    WHERE conrelid = 'work_item_links'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%RELATED%';
    IF c_name IS NOT NULL THEN
        EXECUTE format('ALTER TABLE work_item_links DROP CONSTRAINT %I', c_name);
    END IF;
END $$;

ALTER TABLE work_item_links
    ADD CONSTRAINT work_item_links_type_check
    CHECK (link_type IN ('PARENT', 'CHILD', 'RELATED', 'BLOCKS'));
