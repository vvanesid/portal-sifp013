-- ==================== UP MIGRATION (IDEMPOTEN) ====================

-- 1. Hapus policy permisif yang membuka celah spoofing & IDOR DELETE/UPDATE
DROP POLICY IF EXISTS "portal_notif_insert_auth" ON public.portal_notifications;
DROP POLICY IF EXISTS "portal_notif_delete_auth" ON public.portal_notifications;
DROP POLICY IF EXISTS "portal_notif_update_auth" ON public.portal_notifications;
DROP POLICY IF EXISTS "Owner or admin delete portal_notifications" ON public.portal_notifications;
DROP POLICY IF EXISTS "Owner or admin update personal portal_notifications" ON public.portal_notifications;

-- 2. Tegakkan DELETE khusus pemilik notifikasi personal atau Admin
CREATE POLICY "Owner or admin delete portal_notifications"
  ON public.portal_notifications FOR DELETE TO authenticated
  USING (
    public.is_portal_admin()
    OR (lower(recipient_email) <> 'all' AND public.is_own_email(recipient_email))
  );

-- 3. Tegakkan UPDATE langsung hanya untuk notifikasi personal pemilik atau Admin
--    (pembaruan read_by untuk recipient_email = 'all' wajib lewat RPC SECURITY DEFINER)
CREATE POLICY "Owner or admin update personal portal_notifications"
  ON public.portal_notifications FOR UPDATE TO authenticated
  USING (
    public.is_portal_admin()
    OR (lower(recipient_email) <> 'all' AND public.is_own_email(recipient_email))
  )
  WITH CHECK (
    public.is_portal_admin()
    OR (lower(recipient_email) <> 'all' AND public.is_own_email(recipient_email))
  );

-- 4. Hardening RPC mark_portal_notif_read (validasi kepemilikan p_user_email)
CREATE OR REPLACE FUNCTION public.mark_portal_notif_read(p_notif_id uuid, p_user_email text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'public'
AS $$
DECLARE
  v_email text := lower(trim(coalesce(p_user_email, '')));
BEGIN
  IF auth.uid() IS NULL OR v_email = '' OR NOT public.is_own_email(v_email) THEN
    RAISE EXCEPTION 'Unauthorized notification update' USING ERRCODE = '42501';
  END IF;

  UPDATE public.portal_notifications
  SET is_read = true
  WHERE id = p_notif_id
    AND lower(recipient_email) = v_email
    AND is_read = false;

  UPDATE public.portal_notifications
  SET read_by = array_append(COALESCE(read_by, '{}'::text[]), v_email)
  WHERE id = p_notif_id
    AND lower(recipient_email) = 'all'
    AND NOT (v_email = ANY(COALESCE(read_by, '{}'::text[])));
END;
$$;

-- 5. Hardening RPC mark_all_portal_notifs_read (validasi kepemilikan p_user_email)
CREATE OR REPLACE FUNCTION public.mark_all_portal_notifs_read(
  p_user_email text,
  p_category text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'public'
AS $$
DECLARE
  v_email text := lower(trim(coalesce(p_user_email, '')));
  v_cat text := NULLIF(lower(trim(coalesce(p_category, ''))), '');
BEGIN
  IF auth.uid() IS NULL OR v_email = '' OR NOT public.is_own_email(v_email) THEN
    RAISE EXCEPTION 'Unauthorized batch notification update' USING ERRCODE = '42501';
  END IF;

  UPDATE public.portal_notifications
  SET is_read = true
  WHERE lower(recipient_email) = v_email
    AND is_read = false
    AND (v_cat IS NULL OR v_cat = 'all' OR lower(category) = v_cat);

  UPDATE public.portal_notifications
  SET read_by = array_append(COALESCE(read_by, '{}'::text[]), v_email)
  WHERE lower(recipient_email) = 'all'
    AND NOT (v_email = ANY(COALESCE(read_by, '{}'::text[])))
    AND (v_cat IS NULL OR v_cat = 'all' OR lower(category) = v_cat);
END;
$$;

-- ==================== DOWN MIGRATION (ROLLBACK) ====================
/*
DROP POLICY IF EXISTS "Owner or admin update personal portal_notifications" ON public.portal_notifications;
DROP POLICY IF EXISTS "Owner or admin delete portal_notifications" ON public.portal_notifications;
*/