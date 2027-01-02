-- ==================== UP MIGRATION (IDEMPOTEN) ====================

-- 1. Hardening RLS public.seminar_workshop (tutup INSERT/DELETE publik & aktifkan UPDATE pengelola)
DROP POLICY IF EXISTS "Semua bisa menambah seminar" ON public.seminar_workshop;
DROP POLICY IF EXISTS "Semua bisa menghapus seminar" ON public.seminar_workshop;
DROP POLICY IF EXISTS "Pengelola insert seminar_workshop" ON public.seminar_workshop;
DROP POLICY IF EXISTS "Pengelola update seminar_workshop" ON public.seminar_workshop;
DROP POLICY IF EXISTS "Pengelola delete seminar_workshop" ON public.seminar_workshop;

CREATE POLICY "Pengelola insert seminar_workshop"
  ON public.seminar_workshop FOR INSERT TO authenticated
  WITH CHECK (
    public.is_admin()
    OR public.has_role('sekretaris')
    OR public.has_role('panitia')
  );

CREATE POLICY "Pengelola update seminar_workshop"
  ON public.seminar_workshop FOR UPDATE TO authenticated
  USING (
    public.is_admin()
    OR public.has_role('sekretaris')
    OR public.has_role('panitia')
  )
  WITH CHECK (
    public.is_admin()
    OR public.has_role('sekretaris')
    OR public.has_role('panitia')
  );

CREATE POLICY "Pengelola delete seminar_workshop"
  ON public.seminar_workshop FOR DELETE TO authenticated
  USING (
    public.is_admin()
    OR public.has_role('sekretaris')
    OR public.has_role('panitia')
  );

-- 2. Hardening RLS public.portal_notifications (tutup DELETE/INSERT permisif)
DROP POLICY IF EXISTS "portal_notif_insert_auth" ON public.portal_notifications;
DROP POLICY IF EXISTS "portal_notif_delete_auth" ON public.portal_notifications;
DROP POLICY IF EXISTS "Kirim notifikasi sesuai identitas pengirim" ON public.portal_notifications;
DROP POLICY IF EXISTS "Pengguna atau admin hapus notifikasi" ON public.portal_notifications;

CREATE POLICY "Kirim notifikasi sesuai identitas pengirim"
  ON public.portal_notifications FOR INSERT TO authenticated
  WITH CHECK (
    public.is_own_email(sender_email)
    AND (
      lower(recipient_email) <> 'all'
      OR public.is_portal_admin()
      OR public.has_role('sekretaris')
      OR public.has_role('panitia')
    )
  );

CREATE POLICY "Pengguna atau admin hapus notifikasi"
  ON public.portal_notifications FOR DELETE TO authenticated
  USING (
    public.is_portal_admin()
    OR public.is_own_email(recipient_email)
    OR (
      lower(recipient_email) = 'all'
      AND (public.has_role('sekretaris') OR public.has_role('panitia'))
    )
  );

-- 3. Tabel Audit Log Persisten V2.0 (Immutable: Admin SELECT & Pengelola INSERT; tanpa UPDATE/DELETE)
CREATE TABLE IF NOT EXISTS public.admin_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_email text NOT NULL,
  actor_role text NOT NULL DEFAULT 'admin',
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.admin_audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admin baca admin_audit_logs" ON public.admin_audit_logs;
DROP POLICY IF EXISTS "Pengelola catat admin_audit_logs" ON public.admin_audit_logs;

CREATE POLICY "Admin baca admin_audit_logs"
  ON public.admin_audit_logs FOR SELECT TO authenticated
  USING (public.is_portal_admin());

CREATE POLICY "Pengelola catat admin_audit_logs"
  ON public.admin_audit_logs FOR INSERT TO authenticated
  WITH CHECK (
    public.is_own_email(actor_email)
    AND (
      public.is_portal_admin()
      OR public.has_role('sekretaris')
      OR public.has_role('bendahara')
      OR public.has_role('panitia')
    )
  );

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created_desc
  ON public.admin_audit_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_portal_notifications_type_created
  ON public.portal_notifications (type, created_at DESC);

-- ==================== DOWN MIGRATION (ROLLBACK) ====================
/*
DROP INDEX IF EXISTS public.idx_portal_notifications_type_created;
DROP INDEX IF EXISTS public.idx_admin_audit_logs_created_desc;
DROP TABLE IF EXISTS public.admin_audit_logs;

DROP POLICY IF EXISTS "Pengelola delete seminar_workshop" ON public.seminar_workshop;
DROP POLICY IF EXISTS "Pengelola update seminar_workshop" ON public.seminar_workshop;
DROP POLICY IF EXISTS "Pengelola insert seminar_workshop" ON public.seminar_workshop;

DROP POLICY IF EXISTS "Pengguna atau admin hapus notifikasi" ON public.portal_notifications;
*/