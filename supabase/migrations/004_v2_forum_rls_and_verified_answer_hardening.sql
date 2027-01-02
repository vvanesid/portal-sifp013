-- ==================== UP MIGRATION (IDEMPOTEN) ====================

-- 1. Hardening SELECT public.forum_threads (tutup akses anon + tegakkan isolasi is_mention_only)
DROP POLICY IF EXISTS "Baca thread forum" ON public.forum_threads;
DROP POLICY IF EXISTS "Public read forum_threads" ON public.forum_threads;
DROP POLICY IF EXISTS "Authenticated read visible forum_threads" ON public.forum_threads;

CREATE POLICY "Authenticated read visible forum_threads"
  ON public.forum_threads FOR SELECT TO authenticated
  USING (
    NOT COALESCE(is_mention_only, false)
    OR public.is_portal_admin()
    OR public.is_own_email(author_email)
    OR lower(coalesce(auth.jwt() ->> 'email', '')) = ANY(COALESCE(mentioned_emails, '{}'::text[]))
  );

-- 2. Hardening SELECT public.forum_comments (mengikuti visibilitas thread induk)
DROP POLICY IF EXISTS "Public read forum_comments" ON public.forum_comments;
DROP POLICY IF EXISTS "Baca komentar forum" ON public.forum_comments;
DROP POLICY IF EXISTS "Authenticated read visible forum_comments" ON public.forum_comments;

CREATE POLICY "Authenticated read visible forum_comments"
  ON public.forum_comments FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.forum_threads t
      WHERE t.id = forum_comments.thread_id
        AND (
          NOT COALESCE(t.is_mention_only, false)
          OR public.is_portal_admin()
          OR public.is_own_email(t.author_email)
          OR lower(coalesce(auth.jwt() ->> 'email', '')) = ANY(COALESCE(t.mentioned_emails, '{}'::text[]))
        )
    )
  );

-- 3. Perkuat Trigger protect_forum_threads_fields() agar solution_comment_id hanya bisa diubah Author atau Admin
CREATE OR REPLACE FUNCTION public.protect_forum_threads_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'public'
AS $$
BEGIN
  IF public.is_admin() OR public.is_portal_admin() THEN
    RETURN NEW;
  END IF;

  IF NEW.is_pinned IS DISTINCT FROM OLD.is_pinned
     OR NEW.is_locked IS DISTINCT FROM OLD.is_locked
     OR lower(COALESCE(NEW.author_email, '')) IS DISTINCT FROM lower(COALESCE(OLD.author_email, '')) THEN
    RAISE EXCEPTION 'Only admin can modify moderation or author identity fields' USING ERRCODE = '42501';
  END IF;

  IF NOT public.is_own_email(OLD.author_email) THEN
    IF NEW.judul IS DISTINCT FROM OLD.judul
       OR NEW.konten IS DISTINCT FROM OLD.konten
       OR NEW.kategori IS DISTINCT FROM OLD.kategori
       OR NEW.matkul IS DISTINCT FROM OLD.matkul
       OR NEW.semester IS DISTINCT FROM OLD.semester
       OR NEW.link_lampiran IS DISTINCT FROM OLD.link_lampiran
       OR NEW.author_name IS DISTINCT FROM OLD.author_name
       OR NEW.solution_comment_id IS DISTINCT FROM OLD.solution_comment_id THEN
      RAISE EXCEPTION 'Only thread author or admin can modify content or verified solution' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_forum_threads_fields ON public.forum_threads;
CREATE TRIGGER trg_protect_forum_threads_fields
  BEFORE UPDATE ON public.forum_threads
  FOR EACH ROW EXECUTE FUNCTION public.protect_forum_threads_fields();

-- 4. Trigger proteksi public.forum_comments (author ubah konten, pemilik thread/admin ubah is_solution, semua auth boleh toggle agrees)
CREATE OR REPLACE FUNCTION public.protect_forum_comments_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'public'
AS $$
DECLARE
  v_thread_owner text;
BEGIN
  IF public.is_admin() OR public.is_portal_admin() THEN
    RETURN NEW;
  END IF;

  IF lower(COALESCE(NEW.author_email, '')) IS DISTINCT FROM lower(COALESCE(OLD.author_email, ''))
     OR NEW.thread_id IS DISTINCT FROM OLD.thread_id
     OR NEW.parent_id IS DISTINCT FROM OLD.parent_id THEN
    RAISE EXCEPTION 'Immutable comment identity fields cannot be changed' USING ERRCODE = '42501';
  END IF;

  IF NEW.konten IS DISTINCT FROM OLD.konten AND NOT public.is_own_email(OLD.author_email) THEN
    RAISE EXCEPTION 'Only comment author or admin can edit comment content' USING ERRCODE = '42501';
  END IF;

  IF NEW.is_solution IS DISTINCT FROM OLD.is_solution THEN
    SELECT author_email INTO v_thread_owner FROM public.forum_threads WHERE id = OLD.thread_id;
    IF NOT public.is_own_email(v_thread_owner) THEN
      RAISE EXCEPTION 'Only thread author or admin can mark verified answer' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_forum_comments_fields ON public.forum_comments;
CREATE TRIGGER trg_protect_forum_comments_fields
  BEFORE UPDATE ON public.forum_comments
  FOR EACH ROW EXECUTE FUNCTION public.protect_forum_comments_fields();

-- 5. Hardening public.forum_notifications (hanya penerima/admin yang bisa membaca & menandai dibaca)
DROP POLICY IF EXISTS "notif_select_auth" ON public.forum_notifications;
DROP POLICY IF EXISTS "notif_update_auth" ON public.forum_notifications;
DROP POLICY IF EXISTS "Owner or admin read forum_notifications" ON public.forum_notifications;
DROP POLICY IF EXISTS "Owner or admin update forum_notifications" ON public.forum_notifications;

CREATE POLICY "Owner or admin read forum_notifications"
  ON public.forum_notifications FOR SELECT TO authenticated
  USING (public.is_portal_admin() OR public.is_own_email(recipient_email));

CREATE POLICY "Owner or admin update forum_notifications"
  ON public.forum_notifications FOR UPDATE TO authenticated
  USING (public.is_portal_admin() OR public.is_own_email(recipient_email))
  WITH CHECK (public.is_portal_admin() OR public.is_own_email(recipient_email));

-- ==================== DOWN MIGRATION (ROLLBACK) ====================
/*
DROP POLICY IF EXISTS "Owner or admin update forum_notifications" ON public.forum_notifications;
DROP POLICY IF EXISTS "Owner or admin read forum_notifications" ON public.forum_notifications;
DROP TRIGGER IF EXISTS trg_protect_forum_comments_fields ON public.forum_comments;
DROP FUNCTION IF EXISTS public.protect_forum_comments_fields();
DROP TRIGGER IF EXISTS trg_protect_forum_threads_fields ON public.forum_threads;
DROP POLICY IF EXISTS "Authenticated read visible forum_comments" ON public.forum_comments;
DROP POLICY IF EXISTS "Authenticated read visible forum_threads" ON public.forum_threads;
*/