import { useState, useEffect } from 'react';
import { supabase } from '../lib/supabase';
import { Loader2 } from 'lucide-react';

export default function Auth({ showAlert }) {
  const [mode, setMode] = useState('login'); // 'login' | 'register'
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  // State Login
  const [loginUsername, setLoginUsername] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // State Register
  const [mahasiswaList, setMahasiswaList] = useState([]);
  const [regNama, setRegNama] = useState('');
  const [regNim, setRegNim] = useState('');
  const [regUsername, setRegUsername] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');

  useEffect(() => {
    if (mode === 'register') {
      supabase
        .from('mahasiswa')
        .select('id, nama, nim, username')
        .order('no', { ascending: true })
        .then(({ data }) => {
          if (data) setMahasiswaList(data);
        });
    }
  }, [mode]);

  const switchMode = (targetMode) => {
    setMode(targetMode);
    setErrorMsg('');
    setSuccessMsg('');
  };

  // Auto-isi NIM saat nama mahasiswa dipilih dari datalist
  const handleNamaChange = (val) => {
    setRegNama(val);
    const matched = mahasiswaList.find(
      (m) => m.nama.toLowerCase() === val.trim().toLowerCase()
    );
    if (matched && matched.nim) {
      setRegNim(matched.nim);
    }
  };

  // Proses Login
  const handleLogin = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setSuccessMsg('');

    const usernameClean = loginUsername.trim().toLowerCase();
    if (!usernameClean || !loginPassword) {
      return setErrorMsg('Username dan Password wajib diisi!');
    }

    setLoading(true);
    try {
      let emailToLogin = usernameClean;

      if (usernameClean !== 'admin@sifp013.com') {
        const { data, error } = await supabase
          .from('mahasiswa')
          .select('email')
          .eq('username', usernameClean)
          .maybeSingle();

        if (error) throw error;
        if (!data) {
          throw new Error('Username tidak ditemukan! Periksa kembali pengetikan Anda.');
        }
        if (!data.email) {
          throw new Error('Akun ini belum memiliki email terikat. Hubungi Admin.');
        }
        emailToLogin = data.email;
      }

      const { error: authError } = await supabase.auth.signInWithPassword({
        email: emailToLogin,
        password: loginPassword,
      });

      if (authError) {
        if (authError.message.toLowerCase().includes('invalid login')) {
          throw new Error('Username atau Password yang Anda masukkan salah.');
        }
        throw authError;
      }
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setLoading(false);
    }
  };

  // Proses Daftar
  const handleRegister = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setSuccessMsg('');

    const namaInput = regNama.trim();
    const nimClean = regNim.trim();
    const usernameClean = regUsername.trim().toLowerCase().replace(/\s+/g, '');
    const emailClean = regEmail.trim().toLowerCase();

    if (!namaInput || !nimClean || !usernameClean || !emailClean || !regPassword) {
      return setErrorMsg('Semua kolom pendaftaran wajib diisi!');
    }

    if (regPassword.length < 6) {
      return setErrorMsg('Password minimal 6 karakter.');
    }

    setLoading(true);
    try {
      const namaScan = namaInput.toLowerCase().replace(/[^a-z]/g, '');

      // 1. Cek kecocokan nama di tabel mahasiswa
      const { data: allMhs, error: fetchErr } = await supabase
        .from('mahasiswa')
        .select('id, nama, username');

      if (fetchErr) throw fetchErr;

      const matched = allMhs?.find(
        (m) => (m.nama || '').toLowerCase().replace(/[^a-z]/g, '') === namaScan
      );

      if (!matched) {
        throw new Error('Nama tidak terdaftar di absen! Pilih nama dari rekomendasi dropdown.');
      }

      if (matched.username) {
        throw new Error('Nama mahasiswa ini sudah memiliki akun terdaftar! Hubungi admin jika perlu reset.');
      }

      // 2. Cek apakah username sudah dipakai orang lain
      const usernameTaken = allMhs?.some((m) => m.username === usernameClean);
      if (usernameTaken) {
        throw new Error('Username sudah digunakan mahasiswa lain, silakan pilih username berbeda.');
      }

      // 3. Daftarkan akun ke Supabase Auth
      const { data: authData, error: signUpErr } = await supabase.auth.signUp({
        email: emailClean,
        password: regPassword,
      });

      if (signUpErr) {
        if (signUpErr.message.toLowerCase().includes('already registered')) {
          throw new Error('Email ini sudah dipakai oleh akun lain.');
        }
        throw signUpErr;
      }

      // 4. Tautkan userId, username, dan email ke tabel mahasiswa
      const { error: updateErr } = await supabase
        .from('mahasiswa')
        .update({
          nim: nimClean,
          userId: authData.user?.id,
          username: usernameClean,
          email: emailClean,
        })
        .eq('id', matched.id);

      if (updateErr) throw updateErr;

      showAlert('Pendaftaran berhasil! Selamat datang di Portal SIFP013.', 'sukses');
    } catch (err) {
      setErrorMsg('Gagal mendaftar: ' + err.message);
    } finally {
      setLoading(false);
    }
  };

  // Lupa Password
  const handleForgotPassword = async () => {
    setErrorMsg('');
    setSuccessMsg('');
    const usernameClean = loginUsername.trim().toLowerCase();

    if (!usernameClean) {
      return setErrorMsg("Ketik Username Anda di kolom login terlebih dahulu, lalu klik 'Lupa password?'.");
    }

    setLoading(true);
    try {
      let targetEmail = usernameClean;

      if (usernameClean !== 'admin@sifp013.com') {
        const { data, error } = await supabase
          .from('mahasiswa')
          .select('email')
          .eq('username', usernameClean)
          .maybeSingle();

        if (error) throw error;
        if (!data || !data.email) {
          throw new Error('Username tidak ditemukan atau belum memiliki email terdaftar.');
        }
        targetEmail = data.email;
      }

      const { error: resetErr } = await supabase.auth.resetPasswordForEmail(targetEmail);
      if (resetErr) throw resetErr;

      setSuccessMsg('Link reset password telah dikirim ke email yang terdaftar pada akun Anda.');
    } catch (err) {
      setErrorMsg('Gagal: ' + err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-gray-50 py-12 px-4 sm:px-6 lg:px-8">
      <div className="max-w-md w-full bg-white p-8 rounded-2xl shadow-lg border border-gray-100">
        <div className="text-center mb-6">
          <span className="inline-block text-xs unpam-yellow px-2.5 py-0.5 rounded font-bold mb-2">
            UNIVERSITAS PAMULANG
          </span>
          <h2 className="text-3xl font-extrabold unpam-text-blue">Portal SIFP013</h2>
          <p className="mt-1.5 text-sm text-gray-500">
            {mode === 'login'
              ? 'Silakan masuk ke akun kelas Anda'
              : 'Buat akun untuk bergabung ke portal kelas'}
          </p>
        </div>

        {errorMsg && (
          <div className="bg-red-50 border border-red-300 text-red-700 px-4 py-3 rounded-xl text-xs font-medium text-center mb-4">
            {errorMsg}
          </div>
        )}

        {successMsg && (
          <div className="bg-green-50 border border-green-300 text-green-700 px-4 py-3 rounded-xl text-xs font-medium text-center mb-4">
            {successMsg}
          </div>
        )}

        {mode === 'login' ? (
          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-bold text-gray-700 mb-1">Username</label>
              <input
                type="text"
                value={loginUsername}
                onChange={(e) => setLoginUsername(e.target.value)}
                className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 text-sm"
                placeholder="Masukkan username Anda"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-gray-700 mb-1">Password</label>
              <input
                type="password"
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 text-sm"
                placeholder="Password"
              />
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleForgotPassword}
                className="text-xs text-blue-700 hover:underline font-medium cursor-pointer"
              >
                Lupa password?
              </button>
            </div>
            <button
              type="submit"
              disabled={loading}
              className="w-full flex justify-center items-center gap-2 py-2.5 px-4 text-sm font-bold rounded-xl text-white unpam-blue hover:bg-blue-900 transition disabled:opacity-60 cursor-pointer"
            >
              {loading && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{loading ? 'Memproses...' : 'Masuk'}</span>
            </button>
            <p className="text-center text-xs text-gray-500 pt-2">
              Belum punya akun?{' '}
              <button
                type="button"
                onClick={() => switchMode('register')}
                className="text-blue-700 font-bold hover:underline cursor-pointer"
              >
                Daftar di sini
              </button>
            </p>
          </form>
        ) : (
          <form onSubmit={handleRegister} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-bold text-gray-700 mb-1">
                  Nama Lengkap (Sesuai Absen)
                </label>
                <input
                  type="text"
                  list="list-nama-mhs"
                  autoComplete="off"
                  value={regNama}
                  onChange={(e) => handleNamaChange(e.target.value)}
                  className="w-full px-3.5 py-2 border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 text-sm uppercase"
                  placeholder="Ketik & pilih nama Anda..."
                />
                <datalist id="list-nama-mhs">
                  {mahasiswaList
                    .filter((m) => !m.username)
                    .map((m) => (
                      <option key={m.id} value={m.nama} />
                    ))}
                </datalist>
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">NIM</label>
                <input
                  type="text"
                  value={regNim}
                  onChange={(e) => setRegNim(e.target.value)}
                  className="w-full px-3.5 py-2 border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 text-sm bg-gray-50"
                  placeholder="25101170..."
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">Username</label>
                <input
                  type="text"
                  value={regUsername}
                  onChange={(e) => setRegUsername(e.target.value)}
                  className="w-full px-3.5 py-2 border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 text-sm"
                  placeholder="Nama panggilan"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">Email Aktif</label>
                <input
                  type="email"
                  value={regEmail}
                  onChange={(e) => setRegEmail(e.target.value)}
                  className="w-full px-3.5 py-2 border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 text-sm"
                  placeholder="nama@gmail.com"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">Password</label>
                <input
                  type="password"
                  value={regPassword}
                  onChange={(e) => setRegPassword(e.target.value)}
                  className="w-full px-3.5 py-2 border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 text-sm"
                  placeholder="Min. 6 Karakter"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={loading}
              className="w-full flex justify-center items-center gap-2 py-2.5 px-4 text-sm font-bold rounded-xl text-white bg-green-600 hover:bg-green-700 transition disabled:opacity-60 cursor-pointer"
            >
              {loading && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{loading ? 'Mendaftarkan...' : 'Daftar & Gabung Kelas'}</span>
            </button>
            <p className="text-center text-xs text-gray-500 pt-2">
              Sudah punya akun?{' '}
              <button
                type="button"
                onClick={() => switchMode('login')}
                className="text-blue-700 font-bold hover:underline cursor-pointer"
              >
                Masuk di sini
              </button>
            </p>
          </form>
        )}
      </div>
    </div>
  );
}