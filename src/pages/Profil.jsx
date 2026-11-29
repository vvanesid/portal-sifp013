import { useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import {
  User,
  Mail,
  Lock,
  KeyRound,
  Send,
  CheckCircle2,
  Loader2,
  Camera,
  Trash2,
  Shield,
  AtSign,
  Eye,
  EyeOff,
  Save,
} from 'lucide-react';

function compressImageToBase64(file, maxSize = 400, quality = 0.85) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let { width, height } = img;

        if (width > height) {
          if (width > maxSize) {
            height = Math.round((height * maxSize) / width);
            width = maxSize;
          }
        } else if (height > maxSize) {
          width = Math.round((width * maxSize) / height);
          height = maxSize;
        }

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);

        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        resolve(dataUrl);
      };
      img.onerror = () => reject(new Error('File gambar tidak valid.'));
      img.src = ev.target.result;
    };
    reader.onerror = () => reject(new Error('Gagal membaca file gambar.'));
    reader.readAsDataURL(file);
  });
}

function getInitials(name) {
  if (!name) return 'SI';
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

export default function Profil({ userEmail, isAdmin, showAlert, onPasswordChanged }) {
  const [activeSubTab, setActiveSubTab] = useState('profil'); // 'profil' | 'pengaturan'
  const [profil, setProfil] = useState(null);
  const [loading, setLoading] = useState(true);

  // State Tab 1: Kustomisasi Profil
  const [nickname, setNickname] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('');
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [savingProfil, setSavingProfil] = useState(false);
  const fileInputRef = useRef(null);

  // State Tab 2: Pengaturan Keamanan Akun
  const [emailBaru, setEmailBaru] = useState('');
  const [passwordBaru, setPasswordBaru] = useState('');
  const [konfirmasiPassword, setKonfirmasiPassword] = useState('');
  const [showPass, setShowPass] = useState(false);

  // State OTP Reauthentication
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [sendingOtp, setSendingOtp] = useState(false);
  const [verifying, setVerifying] = useState(false);

  const fetchProfil = async () => {
    const [{ data: authData }, { data: mhsData }] = await Promise.all([
      supabase.auth.getUser(),
      supabase.from('mahasiswa').select('*').ilike('email', userEmail.trim()).maybeSingle(),
    ]);

    const meta = authData?.user?.user_metadata || {};

    if (mhsData) {
      setProfil(mhsData);
      setNickname(mhsData.nickname || meta.nickname || '');
      setAvatarUrl(mhsData.avatar_url || meta.avatar_url || '');
    } else {
      setNickname(meta.nickname || '');
      setAvatarUrl(meta.avatar_url || '');
    }

    setLoading(false);
  };

  useEffect(() => {
    fetchProfil();
  }, [userEmail]);

  const handleSelectAvatar = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      return showAlert('Pilih file gambar (JPG, PNG, atau WebP).', 'error');
    }
    if (file.size > 10 * 1024 * 1024) {
      return showAlert('Ukuran gambar maksimal 10 MB.', 'error');
    }

    setUploadingAvatar(true);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();

      if (!session?.access_token) {
        throw new Error('Sesi login tidak ditemukan. Silakan login ulang.');
      }

      const compressedDataUrl = await compressImageToBase64(file, 400, 0.85);

      const response = await fetch('/api/upload-avatar', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ image: compressedDataUrl }),
      });

      const result = await response.json();
      if (!response.ok || !result.url) {
        throw new Error(result?.error || 'Gagal mengunggah foto profil.');
      }

      setAvatarUrl(result.url);
    } catch (err) {
      showAlert(err.message || 'Gagal mengunggah foto profil.', 'error');
    } finally {
      setUploadingAvatar(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSaveCustomization = async (e) => {
    e.preventDefault();
    const cleanNick = nickname.trim();

    if (cleanNick.length > 25) {
      return showAlert('Nickname maksimal 25 karakter.', 'error');
    }

    setSavingProfil(true);
    try {
      const { error: metaErr } = await supabase.auth.updateUser({
        data: {
          nickname: cleanNick || null,
          avatar_url: avatarUrl || null,
        },
      });
      if (metaErr) throw metaErr;

      if (profil) {
        const { error: dbErr } = await supabase
          .from('mahasiswa')
          .update({
            nickname: cleanNick || null,
            avatar_url: avatarUrl || null,
          })
          .eq('id', profil.id);

        if (dbErr && !dbErr.message?.toLowerCase().includes('column')) {
          throw dbErr;
        }
      }

      await fetchProfil();
      window.dispatchEvent(new Event('profil-updated'));
      showAlert('Kustomisasi profil berhasil disimpan!', 'sukses');
    } catch (err) {
      showAlert('Gagal menyimpan profil: ' + err.message, 'error');
    } finally {
      setSavingProfil(false);
    }
  };

  const handleRequestOtp = async (e) => {
    e.preventDefault();
    if (!profil && !isAdmin) {
      return showAlert('Data mahasiswa tidak tertaut dengan akun ini.', 'error');
    }

    const cleanEmail = emailBaru.trim().toLowerCase();
    const cleanPass = passwordBaru.trim();

    const isEmailChanged = cleanEmail && cleanEmail !== userEmail.trim().toLowerCase();
    const isPassChanged = Boolean(cleanPass);

    if (!isEmailChanged && !isPassChanged) {
      return showAlert('Belum ada perubahan pada Email atau Password.', 'error');
    }

    if (isEmailChanged && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return showAlert('Format email baru tidak valid!', 'error');
    }

    if (isPassChanged) {
      if (cleanPass.length < 6) {
        return showAlert('Password baru minimal 6 karakter!', 'error');
      }
      if (cleanPass !== konfirmasiPassword.trim()) {
        return showAlert('Konfirmasi password baru tidak cocok!', 'error');
      }
    }

    setSendingOtp(true);
    const { error } = await supabase.auth.reauthenticate();
    setSendingOtp(false);

    if (error) {
      return showAlert('Gagal mengirim kode OTP: ' + error.message, 'error');
    }

    setOtpSent(true);
    showAlert(
      `Kode OTP 8-digit telah dikirim ke ${userEmail}. Silakan cek kotak masuk atau folder spam.`,
      'sukses'
    );
  };

  const handleVerifyAndSaveSecurity = async (e) => {
    e.preventDefault();
    const otpClean = otpCode.trim();
    if (!otpClean || otpClean.length < 8) {
      return showAlert('Masukkan 8 digit kode OTP dari email kamu!', 'error');
    }

    setVerifying(true);
    try {
      const cleanEmail = emailBaru.trim().toLowerCase();
      const cleanPass = passwordBaru.trim();
      const isPassChanged = Boolean(cleanPass);
      const isEmailChanged = Boolean(cleanEmail && cleanEmail !== userEmail.trim().toLowerCase());

      const updatePayload = { nonce: otpClean };
      if (isPassChanged) updatePayload.password = cleanPass;
      if (isEmailChanged) updatePayload.email = cleanEmail;

      const { data: updateData, error: updateErr } = await supabase.auth.updateUser(updatePayload);
      if (updateErr) {
        const msg = updateErr.message?.toLowerCase() || '';
        if (
          msg.includes('nonce') ||
          msg.includes('reauthentication') ||
          msg.includes('expired') ||
          msg.includes('invalid')
        ) {
          throw new Error('Kode OTP salah atau sudah kedaluwarsa. Silakan minta kode baru.');
        }
        throw updateErr;
      }

      let emailNotice = '';
      if (isEmailChanged) {
        if (updateData?.user?.email?.toLowerCase() === cleanEmail && profil) {
          await supabase.from('mahasiswa').update({ email: cleanEmail }).eq('id', profil.id);
        } else {
          emailNotice = ` Link konfirmasi perubahan email telah dikirim ke ${cleanEmail}.`;
        }
      }

      setOtpSent(false);
      setOtpCode('');
      setPasswordBaru('');
      setKonfirmasiPassword('');
      setEmailBaru('');

      if (isPassChanged) {
        const logoutMsg =
          'Password berhasil diubah! Demi keamanan, akun Anda otomatis keluar. Silakan login ulang menggunakan password baru.' +
          emailNotice;
        if (onPasswordChanged) {
          await onPasswordChanged(logoutMsg);
        } else {
          await supabase.auth.signOut();
          showAlert(logoutMsg, 'sukses');
        }
        return;
      }

      await fetchProfil();
      window.dispatchEvent(new Event('profil-updated'));
      showAlert(
        'Verifikasi OTP berhasil! Email akun telah diperbarui.' + emailNotice,
        'sukses'
      );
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

  const namaAsli = profil?.nama || (isAdmin ? 'Administrator SIFP013' : userEmail.split('@')[0]);
  const previewName = nickname.trim() || namaAsli;

  return (
    <div className="max-w-2xl mx-auto space-y-5 animate-fade-in">
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-5">
          <div>
            <h2 className="text-2xl font-bold text-gray-800 border-l-4 border-blue-700 pl-3">
              Akun Saya
            </h2>
            <p className="text-xs text-gray-500 mt-1 pl-4">
              Kelola tampilan profil publik dan keamanan akun portal kamu.
            </p>
          </div>

          <div className="grid grid-cols-2 bg-gray-100 p-1 rounded-xl w-full sm:w-auto">
            <button
              type="button"
              onClick={() => setActiveSubTab('profil')}
              className={`px-4 py-2 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 transition cursor-pointer ${
                activeSubTab === 'profil'
                  ? 'bg-blue-900 text-white shadow-sm'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <User className="w-3.5 h-3.5" />
              <span>Profil</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveSubTab('pengaturan')}
              className={`px-4 py-2 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 transition cursor-pointer ${
                activeSubTab === 'pengaturan'
                  ? 'bg-blue-900 text-white shadow-sm'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <Shield className="w-3.5 h-3.5" />
              <span>Pengaturan Akun</span>
            </button>
          </div>
        </div>

        {/* TAB 1: PROFIL */}
        {activeSubTab === 'profil' && (
          <form onSubmit={handleSaveCustomization} className="space-y-6 animate-fade-in">
            <div className="p-5 rounded-2xl bg-gradient-to-r from-blue-950 to-indigo-900 text-white flex flex-col sm:flex-row items-center gap-4 shadow-sm">
              <div className="relative shrink-0">
                {avatarUrl ? (
                  <img
                    src={avatarUrl}
                    alt="Foto Profil"
                    className="w-20 h-20 rounded-full object-cover border-2 border-yellow-400 shadow-md bg-white"
                  />
                ) : (
                  <div className="w-20 h-20 rounded-full bg-yellow-400 text-blue-950 font-extrabold text-2xl flex items-center justify-center border-2 border-white/30 shadow-md">
                    {getInitials(previewName)}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploadingAvatar}
                  title="Ganti Foto Profil"
                  className="absolute -bottom-1 -right-1 p-2 rounded-full bg-white text-blue-950 hover:bg-yellow-300 shadow-md transition cursor-pointer"
                >
                  {uploadingAvatar ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Camera className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>

              <div className="text-center sm:text-left min-w-0 flex-1">
                <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
                  <h3 className="font-extrabold text-lg truncate">{previewName}</h3>
                  {nickname.trim() && (
                    <span className="text-[11px] bg-white/15 text-yellow-300 px-2 py-0.5 rounded-full font-bold">
                      @{nickname.trim()}
                    </span>
                  )}
                </div>
                <p className="text-xs text-blue-200 mt-0.5 truncate">{namaAsli}</p>
                <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 mt-2 text-[11px]">
                  {profil?.nim && (
                    <span className="bg-blue-900/80 border border-blue-700 px-2.5 py-0.5 rounded font-mono text-blue-100">
                      NIM: {profil.nim}
                    </span>
                  )}
                  <span className="bg-white/10 px-2.5 py-0.5 rounded text-blue-100 truncate max-w-[220px]">
                    {userEmail}
                  </span>
                </div>
              </div>
            </div>

            <div className="p-4 bg-gray-50 rounded-xl border border-gray-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <span className="text-xs font-bold text-gray-800 block">Foto Profil</span>
                <span className="text-[11px] text-gray-500">
                  Format JPG, PNG, atau WebP (maks. 10 MB, otomatis dikompres).
                </span>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleSelectAvatar}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploadingAvatar}
                  className="px-3.5 py-2 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-800 border border-blue-200 text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer"
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>{uploadingAvatar ? 'Mengunggah...' : 'Pilih Foto'}</span>
                </button>

                {avatarUrl && (
                  <button
                    type="button"
                    onClick={() => setAvatarUrl('')}
                    className="px-3 py-2 rounded-xl bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 text-xs font-bold inline-flex items-center gap-1 transition cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Hapus</span>
                  </button>
                )}
              </div>
            </div>

            <div>
              <label className="text-xs font-bold text-gray-700 mb-1 flex items-center gap-1.5">
                <AtSign className="w-3.5 h-3.5 text-blue-700" />
                <span>Nickname / Username (Opsional)</span>
              </label>
              <input
                type="text"
                maxLength={25}
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                placeholder="Contoh: Ivan, Acedia, atau nama panggilanmu..."
                className="w-full px-3.5 py-2.5 bg-white border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <p className="text-[11px] text-gray-500 mt-1">
                Ditampilkan sebagai nama panggilan di navigasi, forum diskusi, dan direktori kelas.
                Kosongkan jika ingin memakai nama lengkap.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-gray-50 p-4 rounded-xl border border-gray-200 text-sm">
              <div>
                <span className="text-xs text-gray-500 block">Nama Lengkap (Data Kelas)</span>
                <span className="font-bold text-gray-900">{namaAsli}</span>
              </div>
              <div>
                <span className="text-xs text-gray-500 block">NIM</span>
                <span className="font-mono font-bold text-gray-800">{profil?.nim || '-'}</span>
              </div>
            </div>

            <button
              type="submit"
              disabled={savingProfil || uploadingAvatar}
              className="w-full bg-blue-800 hover:bg-blue-900 text-white font-bold py-2.5 px-4 rounded-xl transition shadow-sm text-sm flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
            >
              {savingProfil ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Save className="w-4 h-4" />
              )}
              <span>{savingProfil ? 'Menyimpan Profil...' : 'Simpan Kustomisasi Profil'}</span>
            </button>
          </form>
        )}

        {/* TAB 2: PENGATURAN AKUN */}
        {activeSubTab === 'pengaturan' && (
          <div className="space-y-5 animate-fade-in">
            <div className="p-4 rounded-xl bg-blue-50/70 border border-blue-100 flex items-center justify-between gap-3 text-sm">
              <div>
                <span className="text-xs text-blue-800 flex items-center gap-1 font-medium">
                  <Mail className="w-3.5 h-3.5" /> Email Akun Aktif (Tujuan Verifikasi OTP)
                </span>
                <span className="font-bold text-blue-950 block mt-0.5">{userEmail}</span>
              </div>
              <span className="text-[11px] font-bold bg-emerald-100 text-emerald-800 px-2.5 py-1 rounded-full shrink-0">
                Terverifikasi
              </span>
            </div>

            <form onSubmit={handleRequestOtp} className="space-y-4">
              <div>
                <label className="text-xs font-bold text-gray-700 mb-1 flex items-center gap-1.5">
                  <Mail className="w-3.5 h-3.5 text-blue-600" />
                  <span>Ganti Email Login (Kosongkan jika tidak ingin mengganti)</span>
                </label>
                <input
                  type="email"
                  value={emailBaru}
                  onChange={(e) => setEmailBaru(e.target.value)}
                  disabled={otpSent}
                  placeholder="Masukkan alamat email baru..."
                  className="w-full px-3.5 py-2.5 bg-white border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-100"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-bold text-gray-700 mb-1 flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-amber-600" />
                    <span>Password Baru</span>
                  </label>
                  <div className="relative">
                    <input
                      type={showPass ? 'text' : 'password'}
                      value={passwordBaru}
                      onChange={(e) => setPasswordBaru(e.target.value)}
                      disabled={otpSent}
                      placeholder="Minimal 6 karakter..."
                      className="w-full pl-3.5 pr-10 py-2.5 bg-white border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-100"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPass((prev) => !prev)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 cursor-pointer"
                    >
                      {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="text-xs font-bold text-gray-700 mb-1 flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-amber-600" />
                    <span>Konfirmasi Password Baru</span>
                  </label>
                  <input
                    type={showPass ? 'text' : 'password'}
                    value={konfirmasiPassword}
                    onChange={(e) => setKonfirmasiPassword(e.target.value)}
                    disabled={otpSent}
                    placeholder="Ulangi password baru..."
                    className="w-full px-3.5 py-2.5 bg-white border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-100"
                  />
                </div>
              </div>

              <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 px-3 py-2 rounded-xl">
                Setelah password berhasil diganti, sesi kamu akan otomatis keluar dan wajib login
                kembali menggunakan password baru.
              </p>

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

            {otpSent && (
              <form
                onSubmit={handleVerifyAndSaveSecurity}
                className="p-4 bg-blue-50 border border-blue-200 rounded-xl space-y-3 animate-fade-in"
              >
                <div className="flex items-center gap-2 text-blue-900 font-bold text-sm">
                  <KeyRound className="w-4 h-4" />
                  <span>Masukkan Kode OTP 6-Digit</span>
                </div>
                <p className="text-xs text-blue-800">
                  Kode verifikasi telah dikirim ke <b>{userEmail}</b>. Masukkan kode tersebut untuk
                  menyimpan perubahan keamanan akun.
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
        )}
      </div>
    </div>
  );
}