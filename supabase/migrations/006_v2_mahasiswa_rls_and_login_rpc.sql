-- ==================== UP MIGRATION (IDEMPOTEN) ====================

-- 1. RPC aman untuk resolusi login username/NIM/nickname -> email (format dibatasi & tanpa wildcard)
CREATE OR REPLACE FUNCTION public.resolve_login_email(p_identifier text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'public'
AS $$
DECLARE
  v_clean text := lower(trim(coalesce(p_identifier, '')));
  v_email text;
BEGIN
  IF v_clean = '' OR length(v_clean) > 80 THEN
    RETURN NULL;
  END IF;

  IF v_clean = 'admin' THEN
    RETURN 'admin@sifp013.com';
  END IF;

  IF position('@' in v_clean) > 0 THEN
    IF v_clean ~ '^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$' THEN
      RETURN v_clean;
    END IF;
    RETURN NULL;
  END IF;

  IF v_clean !~ '^[a-z0-9_.-]{2,30}$' THEN
    RETURN NULL;
  END IF;

  SELECT lower(m.email)
    INTO v_email
  FROM public.mahasiswa m
  WHERE m.email IS NOT NULL
    AND m.email <> ''
    AND (
      lower(coalesce(m.username, '')) = v_clean
      OR lower(coalesce(m.nickname, '')) = v_clean
      OR lower(coalesce(m.nim, '')) = v_clean
    )
  LIMIT 1;

  RETURN v_email;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_login_email(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_login_email(text) TO anon, authenticated;

-- 2. Hapus policy UPDATE anon berbahaya & claim langsung tanpa kode aktivasi
DROP POLICY IF EXISTS "Self or admin update mahasiswa" ON public.mahasiswa;
DROP POLICY IF EXISTS "Claim unregistered mahasiswa row" ON public.mahasiswa;
DROP POLICY IF EXISTS "Mahasiswa atau admin ubah profil sendiri" ON public.mahasiswa;

CREATE POLICY "Mahasiswa atau admin ubah profil sendiri"
  ON public.mahasiswa FOR UPDATE TO authenticated
  USING (
    public.is_portal_admin()
    OR (auth.uid() IS NOT NULL AND "userId" = auth.uid())
  )
  WITH CHECK (
    public.is_portal_admin()
    OR (auth.uid() IS NOT NULL AND "userId" = auth.uid())
  );

-- Catatan: Setelah Login.jsx dialihkan memanggil resolve_login_email(), jalankan pula
-- pembatasan SELECT anon (hapus "Public read mahasiswa", "Public read mahasiswa roster",
-- "Akses publik baca mahasiswa") agar email/nim privat tidak bisa di-scrape tanpa sesi.

-- ==================== DOWN MIGRATION (ROLLBACK) ====================
/*
DROP POLICY IF EXISTS "Mahasiswa atau admin ubah profil sendiri" ON public.mahasiswa;
DROP FUNCTION IF EXISTS public.resolve_login_email(text);

CREATE POLICY "Self or admin update mahasiswa"
  ON public.mahasiswa FOR UPDATE TO anon, authenticated
  USING (("userId" IS NULL) OR ("userId" = auth.uid()) OR ((auth.jwt() ->> 'email') = 'admin@sifp013.com'))
  WITH CHECK (((auth.uid() IS NOT NULL) AND ("userId" = auth.uid())) OR ((auth.uid() IS NULL) AND ("userId" IS NOT NULL)) OR ((auth.jwt() ->> 'email') = 'admin@sifp013.com'));
*/