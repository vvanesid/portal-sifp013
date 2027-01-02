-- ==================== UP MIGRATION (IDEMPOTEN) ====================

-- 1. Sinkronisasi hak Broadcast ('all') untuk Admin, Sekretaris & Panitia (pasca migrasi 005)
DROP POLICY IF EXISTS "Kirim notifikasi sesuai identitas pengirim" ON public.portal_notifications;
CREATE POLICY "Kirim notifikasi sesuai identitas pengirim"
  ON public.portal_notifications FOR INSERT TO authenticated
  WITH CHECK (
    lower(coalesce(sender_email, '')) = lower(coalesce(auth.jwt() ->> 'email', ''))
    AND (
      lower(recipient_email) <> 'all'
      OR public.is_portal_admin()
      OR public.has_role('sekretaris')
      OR public.has_role('panitia')
    )
  );

DROP POLICY IF EXISTS "Owner or admin delete portal_notifications" ON public.portal_notifications;
CREATE POLICY "Owner or admin delete portal_notifications"
  ON public.portal_notifications FOR DELETE TO authenticated
  USING (
    public.is_portal_admin()
    OR (lower(recipient_email) <> 'all' AND public.is_own_email(recipient_email))
    OR (
      lower(recipient_email) = 'all'
      AND (public.has_role('sekretaris') OR public.has_role('panitia'))
    )
  );

-- 2. Tutup celah tulis publik pada public.seminar_workshop & tambahkan policy UPDATE
DROP POLICY IF EXISTS "Semua bisa menambah seminar" ON public.seminar_workshop;
DROP POLICY IF EXISTS "Semua bisa menghapus seminar" ON public.seminar_workshop;
DROP POLICY IF EXISTS "Pengelola insert seminar_workshop" ON public.seminar_workshop;
DROP POLICY IF EXISTS "Pengelola update seminar_workshop" ON public.seminar_workshop;
DROP POLICY IF EXISTS "Pengelola delete seminar_workshop" ON public.seminar_workshop;

CREATE POLICY "Pengelola insert seminar_workshop"
  ON public.seminar_workshop FOR INSERT TO authenticated
  WITH CHECK (
    public.is_portal_admin()
    OR public.has_role('sekretaris')
    OR public.has_role('panitia')
  );

CREATE POLICY "Pengelola update seminar_workshop"
  ON public.seminar_workshop FOR UPDATE TO authenticated
  USING (
    public.is_portal_admin()
    OR public.has_role('sekretaris')
    OR public.has_role('panitia')
  )
  WITH CHECK (
    public.is_portal_admin()
    OR public.has_role('sekretaris')
    OR public.has_role('panitia')
  );

CREATE POLICY "Pengelola delete seminar_workshop"
  ON public.seminar_workshop FOR DELETE TO authenticated
  USING (
    public.is_portal_admin()
    OR public.has_role('sekretaris')
    OR public.has_role('panitia')
  );

-- 3. Tutup celah kelola poll publik pada public.kelas_polls & ikat suara polling ke auth.uid()
DROP POLICY IF EXISTS "Semua bisa kelola poll" ON public.kelas_polls;
DROP POLICY IF EXISTS "Admin kelola kelas_polls" ON public.kelas_polls;

CREATE POLICY "Admin kelola kelas_polls"
  ON public.kelas_polls FOR ALL TO authenticated
  USING (public.is_portal_admin() OR public.has_role('sekretaris'))
  WITH CHECK (public.is_portal_admin() OR public.has_role('sekretaris'));

DROP POLICY IF EXISTS "User bisa mengirim vote" ON public.kelas_poll_votes;
DROP POLICY IF EXISTS "User bisa mengubah vote" ON public.kelas_poll_votes;
DROP POLICY IF EXISTS "Authenticated insert own poll vote" ON public.kelas_poll_votes;
DROP POLICY IF EXISTS "Authenticated update own poll vote" ON public.kelas_poll_votes;

CREATE POLICY "Authenticated insert own poll vote"
  ON public.kelas_poll_votes FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Authenticated update own poll vote"
  ON public.kelas_poll_votes FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- ==================== DOWN MIGRATION (ROLLBACK) ====================
/*
DROP POLICY IF EXISTS "Authenticated update own poll vote" ON public.kelas_poll_votes;
DROP POLICY IF EXISTS "Authenticated insert own poll vote" ON public.kelas_poll_votes;
CREATE POLICY "User bisa mengirim vote" ON public.kelas_poll_votes FOR INSERT TO public WITH CHECK (true);
CREATE POLICY "User bisa mengubah vote" ON public.kelas_poll_votes FOR UPDATE TO public USING (true);

DROP POLICY IF EXISTS "Admin kelola kelas_polls" ON public.kelas_polls;
CREATE POLICY "Semua bisa kelola poll" ON public.kelas_polls FOR ALL TO public USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Pengelola delete seminar_workshop" ON public.seminar_workshop;
DROP POLICY IF EXISTS "Pengelola update seminar_workshop" ON public.seminar_workshop;
DROP POLICY IF EXISTS "Pengelola insert seminar_workshop" ON public.seminar_workshop;
CREATE POLICY "Semua bisa menambah seminar" ON public.seminar_workshop FOR INSERT TO public WITH CHECK (true);
CREATE POLICY "Semua bisa menghapus seminar" ON public.seminar_workshop FOR DELETE TO public USING (true);
*/