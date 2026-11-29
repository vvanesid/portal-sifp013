import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { User, Phone, Mail, Lock, KeyRound, Send, CheckCircle2, Loader2 } from 'lucide-react';

export default function Profil({ userEmail, isAdmin, showAlert }) {
  const [profil, setProfil] = useState(null);
  const [loading, setLoading] = useState(true);

  const [noHpBaru, setNoHpBaru] = useState('');
  const [passwordBaru, setPasswordBaru] = useState('');

  // State OTP
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [sendingOtp, setSendingOtp] = useState(false);
  const [verifying, setVerifying] = useState(false);

  const fetchProfil = async () => {
    const { data } = await supabase
      .from('mahasiswa')
      .select('*')
      .ilike('email', userEmail.trim())
      .maybeSingle();

    if (data) {
      setProfil(data);
      setNoHpBaru(data.noHp && data.noHp !== '-' ? data.noHp : '');
    }
    setLoading(false);
  };

  useEffect(() => {
    fetchProfil();
  }, [userEmail]);

  const handleRequestOtp = async (e) => {
    e.preventDefault();
    if (!profil && !isAdmin) {
      return showAlert('Data mahasiswa tidak tertaut dengan akun ini.', 'error');
    }

    if (!noHpBaru.trim() && !passwordBaru.trim()) {
      return showAlert('Isi No. WhatsApp baru atau Password baru terlebih dahulu.', 'error');
    }

    if (passwordBaru.trim() && passwordBaru.trim().length < 6) {
      return showAlert('Password baru minimal 6 karakter!', 'error');
    }

    setSendingOtp(true);
    const { error } = await supabase.auth.signInWithOtp({
      email: userEmail,
      options: { shouldCreateUser: false },
    });
    setSendingOtp(false);

    if (error) {
      return showAlert('Gagal mengirim kode OTP: ' + error.message, 'error');
    }

    setOtpSent(true);
    showAlert(
      `Kode OTP 6-digit telah dikirim ke email ${userEmail}. Silakan cek kotak masuk atau folder spam.`,
      'sukses'
    );
  };

  const handleVerifyAndSave = async (e) => {
    e.preventDefault();
    if (!otpCode.trim() || otpCode.trim().length < 6) {
      return showAlert('Masukkan 6 digit kode OTP dari email kamu!', 'error');
    }

    setVerifying(true);
    try {
      // 1. Verifikasi OTP Email
      const { error: otpError } = await supabase.auth.verifyOtp({
        email: userEmail,
        token: otpCode.trim(),
        type: 'email',
      });

      if (otpError) throw new Error('Kode OTP salah atau sudah kedaluwarsa.');

      // 2. Perbarui No. WhatsApp di tabel mahasiswa
      if (profil) {
        const { error: updateMhsErr } = await supabase
          .from('mahasiswa')
          .update({ noHp: noHpBaru.trim() || '-' })
          .eq('id', profil.id);

        if (updateMhsErr) throw updateMhsErr;
      }

      // 3. Perbarui Password jika diisi
      if (passwordBaru.trim()) {
        const { error: passErr } = await supabase.auth.updateUser({
          password: passwordBaru.trim(),
        });
        if (passErr) throw passErr;
      }

      setOtpSent(false);
      setOtpCode('');
      setPasswordBaru('');
      await fetchProfil();
      showAlert('Verifikasi OTP berhasil! Data profil kamu telah diperbarui.', 'sukses');
    } catch (err) {
      showAlert(err.message, 'error');
    } finally {
      setVerifying(false);
    }
  };

  if (loading) {
    return (
      <div className="bg-white rounded-2xl p-8 text-center text-sm text-gray-400">
        Memuat profil...
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto space-y-6 animate-fade-in">
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
        <h2 className="text-2xl font-bold text-gray-800 border-l-4 border-blue-700 pl-3 mb-5">
          Profil & Keamanan Akun
        </h2>

        {/* Info Identitas Terkunci */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-gray-50 p-4 rounded-xl border border-gray-200 mb-6 text-sm">
          <div>
            <span className="text-xs text-gray-500 block">Nama Lengkap</span>
            <span className="font-bold text-gray-900">
              {profil?.nama || (isAdmin ? 'Administrator SIFP013' : '-')}
            </span>
          </div>
          <div>
            <span className="text-xs text-gray-500 block">NIM</span>
            <span className="font-mono font-bold text-gray-800">{profil?.nim || '-'}</span>
          </div>
          <div className="sm:col-span-2">
            <span className="text-xs text-gray-500 flex items-center gap-1">
              <Mail className="w-3.5 h-3.5" /> Email Terdaftar (Tujuan OTP)
            </span>
            <span className="font-semibold text-blue-700">{userEmail}</span>
          </div>
        </div>

        {/* Form Ubah Data */}
        <form onSubmit={handleRequestOtp} className="space-y-4">
          <div>
            <label className="text-xs font-bold text-gray-700 mb-1 flex items-center gap-1.5">
              <Phone className="w-3.5 h-3.5 text-emerald-600" />
              <span>Nomor WhatsApp Aktif</span>
            </label>
            <input
              type="text"
              value={noHpBaru}
              onChange={(e) => setNoHpBaru(e.target.value)}
              disabled={otpSent}
              placeholder="Contoh: 081234567890"
              className="w-full px-3.5 py-2.5 bg-white border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-100"
            />
          </div>

          <div>
            <label className="text-xs font-bold text-gray-700 mb-1 flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 text-amber-600" />
              <span>Password Baru (Kosongkan jika tidak ingin mengganti)</span>
            </label>
            <input
              type="password"
              value={passwordBaru}
              onChange={(e) => setPasswordBaru(e.target.value)}
              disabled={otpSent}
              placeholder="Minimal 6 karakter..."
              className="w-full px-3.5 py-2.5 bg-white border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-100"
            />
          </div>

          {!otpSent && (
            <button
              type="submit"
              disabled={sendingOtp}
              className="w-full bg-blue-800 hover:bg-blue-900 text-white font-bold py-2.5 px-4 rounded-xl transition shadow-sm text-sm flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
            >
              {sendingOtp ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Send className="w-4 h-4" />
              )}
              <span>Kirim Kode OTP Verifikasi ke Email</span>
            </button>
          )}
        </form>

        {/* Langkah Verifikasi Kode OTP */}
        {otpSent && (
          <form
            onSubmit={handleVerifyAndSave}
            className="mt-6 p-4 bg-blue-50 border border-blue-200 rounded-xl space-y-3 animate-fade-in"
          >
            <div className="flex items-center gap-2 text-blue-900 font-bold text-sm">
              <KeyRound className="w-4 h-4" />
              <span>Masukkan Kode OTP 6-Digit</span>
            </div>
            <p className="text-xs text-blue-800">
              Kami telah mengirim kode OTP ke <b>{userEmail}</b>. Masukkan kode tersebut untuk
              memastikan pembaruan data riil.
            </p>
            <input
              type="text"
              maxLength={8}
              value={otpCode}
              onChange={(e) => setOtpCode(e.target.value)}
              placeholder="Contoh: 123456"
              className="w-full px-4 py-2.5 bg-white border border-blue-300 rounded-xl text-center font-mono text-lg tracking-widest font-bold focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={verifying}
                className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-2.5 px-4 rounded-xl text-sm flex items-center justify-center gap-1.5 transition cursor-pointer"
              >
                {verifying ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="w-4 h-4" />
                )}
                <span>Verifikasi & Simpan</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setOtpSent(false);
                  setOtpCode('');
                }}
                className="px-4 py-2.5 bg-white border border-gray-300 text-gray-700 font-bold rounded-xl text-xs hover:bg-gray-100 cursor-pointer"
              >
                Batal
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}