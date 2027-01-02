-- ==================== UP MIGRATION (IDEMPOTEN) ====================

-- 1. Hardening RLS public.kelas_polls (tulis khusus Admin, baca tetap publik)
DROP POLICY IF EXISTS "Semua bisa kelola poll" ON public.kelas_polls;
DROP POLICY IF EXISTS "Admin kelola kelas_polls" ON public.kelas_polls;

CREATE POLICY "Admin kelola kelas_polls"
  ON public.kelas_polls FOR ALL TO authenticated
  USING (public.is_portal_admin())
  WITH CHECK (public.is_portal_admin());

-- 2. Hardening RLS public.kelas_poll_votes (hanya user login pemilik user_id & polling aktif)
DROP POLICY IF EXISTS "User bisa mengirim vote" ON public.kelas_poll_votes;
DROP POLICY IF EXISTS "User bisa mengubah vote" ON public.kelas_poll_votes;
DROP POLICY IF EXISTS "Authenticated insert own poll vote" ON public.kelas_poll_votes;
DROP POLICY IF EXISTS "Authenticated update own poll vote" ON public.kelas_poll_votes;

CREATE POLICY "Authenticated insert own poll vote"
  ON public.kelas_poll_votes FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (
      SELECT 1 FROM public.kelas_polls p
      WHERE p.id = kelas_poll_votes.poll_id
        AND p.is_active = true
    )
  );

CREATE POLICY "Authenticated update own poll vote"
  ON public.kelas_poll_votes FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (
      SELECT 1 FROM public.kelas_polls p
      WHERE p.id = kelas_poll_votes.poll_id
        AND p.is_active = true
    )
  );

-- ==================== DOWN MIGRATION (ROLLBACK) ====================
/*
DROP POLICY IF EXISTS "Authenticated update own poll vote" ON public.kelas_poll_votes;
DROP POLICY IF EXISTS "Authenticated insert own poll vote" ON public.kelas_poll_votes;
DROP POLICY IF EXISTS "Admin kelola kelas_polls" ON public.kelas_polls;
*/