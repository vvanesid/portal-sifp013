export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method tidak diizinkan.' });
  }

  const imgbbApiKey = process.env.IMGBB_API_KEY;
  if (!imgbbApiKey) {
    return res.status(500).json({ error: 'IMGBB_API_KEY belum dikonfigurasi di server.' });
  }

  // 1. Validasi sesi login user Supabase agar endpoint tidak disalahgunakan publik
  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
  const authHeader = req.headers.authorization || '';

  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Akses ditolak: Anda belum login.' });
  }

  if (supabaseUrl && supabaseAnonKey) {
    const authCheck = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: {
        apikey: supabaseAnonKey,
        Authorization: authHeader,
      },
    });

    if (!authCheck.ok) {
      return res.status(401).json({ error: 'Sesi login tidak valid atau telah kedaluwarsa.' });
    }
  }

  // 2. Ambil & validasi payload gambar base64
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const rawImage = body?.image || '';
    const base64Data = rawImage.replace(/^data:image\/\w+;base64,/, '').trim();

    if (!base64Data) {
      return res.status(400).json({ error: 'Data gambar tidak ditemukan.' });
    }

    // Batasi ukuran base64 (~2 MB setelah kompresi)
    if (base64Data.length > 2_800_000) {
      return res.status(413).json({ error: 'Ukuran gambar terlalu besar setelah kompresi.' });
    }

    // 3. Teruskan ke ImgBB dari sisi server
    const params = new URLSearchParams();
    params.append('image', base64Data);

    const imgbbResponse = await fetch(`https://api.imgbb.com/1/upload?key=${imgbbApiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });

    const result = await imgbbResponse.json();
    if (!imgbbResponse.ok || !result.success) {
      return res.status(502).json({
        error: result?.error?.message || 'Gagal mengunggah gambar ke ImgBB.',
      });
    }

    return res.status(200).json({
      url: result.data.display_url || result.data.url,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Terjadi kesalahan pada server upload.' });
  }
}