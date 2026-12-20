ALTER TABLE public.sprint_participants ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.sprint_participants FROM anon, authenticated;
