import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import {
  ArrowBigUp,
  MessageSquare,
  Reply,
  Pin,
  Plus,
  Search,
  Send,
  Trash2,
  ExternalLink,
  X,
  Flame,
  Clock,
  UploadCloud,
  FileText,
  Film,
  Image as ImageIcon,
  Lock,
  Unlock,
  ShieldCheck,
  Edit3,
  Check,
} from 'lucide-react';

const ADMIN_EMAIL = 'admin@sifp013.com';
const KATEGORI_FORUM = ['Semua', 'Kisi-Kisi', 'Catatan Materi', 'Tanya Tugas', 'Diskusi'];

const UPLOAD_PLATFORMS = [
  {
    name: 'Pixeldrain',
    url: 'https://pixeldrain.com/',
    desc: 'Foto / Video / PDF',
    badgeCls: 'bg-sky-50 text-sky-800 border-sky-200 hover:bg-sky-100',
  },
  {
    name: 'Catbox.moe',
    url: 'https://catbox.moe/',
    desc: 'Tanpa Akun • Max 200MB',
    badgeCls: 'bg-purple-50 text-purple-800 border-purple-200 hover:bg-purple-100',
  },
  {
    name: 'Google Drive',
    url: 'https://drive.google.com/',
    desc: 'Dokumen / PPT / Word',
    badgeCls: 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100',
  },
  {
    name: 'YouTube',
    url: 'https://studio.youtube.com/',
    desc: 'Video Panjang',
    badgeCls: 'bg-red-50 text-red-800 border-red-200 hover:bg-red-100',
  },
];

function getInitials(name) {
  if (!name) return 'SI';
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function getKategoriStyle(kat) {
  switch (kat) {
    case 'Kisi-Kisi':
      return 'bg-rose-100 text-rose-800 border-rose-200';
    case 'Catatan Materi':
      return 'bg-blue-100 text-blue-800 border-blue-200';
    case 'Tanya Tugas':
      return 'bg-amber-100 text-amber-800 border-amber-200';
    default:
      return 'bg-emerald-100 text-emerald-800 border-emerald-200';
  }
}

function parseMediaInfo(rawUrl) {
  if (!rawUrl) return null;
  const url = rawUrl.trim();

  const ytMatch = url.match(
    /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/
  );
  if (ytMatch) {
    return {
      type: 'youtube',
      embedUrl: `https://www.youtube.com/embed/${ytMatch[1]}`,
      originalUrl: url,
    };
  }

  const driveMatch = url.match(
    /drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?id=)([a-zA-Z0-9_-]+)/
  );
  if (driveMatch) {
    return {
      type: 'gdrive',
      embedUrl: `https://drive.google.com/file/d/${driveMatch[1]}/preview`,
      originalUrl: url,
    };
  }

  const pdMatch = url.match(/pixeldrain\.com\/(?:u|api\/file)\/([a-zA-Z0-9_-]+)/);
  const directUrl = pdMatch ? `https://pixeldrain.com/api/file/${pdMatch[1]}` : url;

  if (/\.(jpg|jpeg|png|gif|webp|svg)(\?.*)?$/i.test(directUrl)) {
    return { type: 'image', embedUrl: directUrl, originalUrl: url };
  }
  if (/\.(mp4|webm|ogg|mov)(\?.*)?$/i.test(directUrl)) {
    return { type: 'video', embedUrl: directUrl, originalUrl: url };
  }
  if (/\.pdf(\?.*)?$/i.test(directUrl)) {
    return { type: 'pdf', embedUrl: directUrl, originalUrl: url };
  }
  if (/\.(doc|docx|ppt|pptx|xls|xlsx)(\?.*)?$/i.test(directUrl)) {
    return {
      type: 'office',
      embedUrl: `https://docs.google.com/gview?url=${encodeURIComponent(directUrl)}&embedded=true`,
      originalUrl: url,
    };
  }

  if (pdMatch) {
    return { type: 'pixeldrain-auto', embedUrl: directUrl, originalUrl: url };
  }

  return { type: 'link', embedUrl: url, originalUrl: url };
}

function MediaEmbed({ url }) {
  const info = useMemo(() => parseMediaInfo(url), [url]);
  const [pdStage, setPdStage] = useState('image');

  useEffect(() => {
    setPdStage('image');
  }, [url]);

  if (!info) return null;

  const activeType = info.type === 'pixeldrain-auto' ? pdStage : info.type;

  return (
    <div className="mt-3 space-y-2">
      {activeType === 'youtube' && (
        <div className="relative w-full aspect-video rounded-xl overflow-hidden border border-gray-200 bg-black">
          <iframe
            src={info.embedUrl}
            title="YouTube Video Player"
            className="w-full h-full"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
          />
        </div>
      )}

      {activeType === 'image' && (
        <div className="rounded-xl overflow-hidden border border-gray-200 bg-gray-50 max-w-xl">
          <a href={info.originalUrl} target="_blank" rel="noreferrer" title="Klik untuk ukuran penuh">
            <img
              src={info.embedUrl}
              alt="Lampiran gambar thread"
              className="w-full max-h-96 object-contain bg-gray-900/5 hover:opacity-95 transition"
              onError={() => {
                if (info.type === 'pixeldrain-auto') setPdStage('video');
              }}
            />
          </a>
        </div>
      )}

      {activeType === 'video' && (
        <div className="rounded-xl overflow-hidden border border-gray-200 bg-black max-w-2xl">
          <video
            src={info.embedUrl}
            controls
            preload="metadata"
            className="w-full max-h-96"
            onError={() => {
              if (info.type === 'pixeldrain-auto') setPdStage('pdf');
            }}
          />
        </div>
      )}

      {(activeType === 'gdrive' || activeType === 'pdf' || activeType === 'office') && (
        <div className="rounded-xl overflow-hidden border border-gray-200 bg-gray-50">
          <div className="px-3.5 py-2 bg-gray-100 border-b border-gray-200 flex items-center justify-between text-xs">
            <span className="font-bold text-gray-700 inline-flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 text-blue-700" />
              <span>Preview Dokumen</span>
            </span>
            <a
              href={info.originalUrl}
              target="_blank"
              rel="noreferrer"
              className="font-bold text-blue-700 hover:underline inline-flex items-center gap-1"
            >
              <span>Buka Tab Baru</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
          <iframe
            src={info.embedUrl}
            title="Document Preview"
            className="w-full h-80 bg-white"
            loading="lazy"
          />
        </div>
      )}

      <div>
        <a
          href={info.originalUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 text-xs font-bold bg-blue-50 hover:bg-blue-100 text-blue-700 px-3 py-1.5 rounded-xl border border-blue-200 transition"
        >
          <ExternalLink className="w-3.5 h-3.5" />
          <span>Buka Tautan Lampiran</span>
        </a>
      </div>
    </div>
  );
}

export default function Forum({
  userEmail,
  isAdmin,
  showAlert,
  showConfirm,
  requireLogin,
  focusedThreadId,
  onClearFocusedThread,
}) {
  const isGuest = !userEmail;
  const [threads, setThreads] = useState([]);
  const [comments, setComments] = useState([]);
  const [matkulList, setMatkulList] = useState([]);
  const [mahasiswaMap, setMahasiswaMap] = useState({});
  const [daftarSemester, setDaftarSemester] = useState([1, 2, 3]);
  const [aktifSmt, setAktifSmt] = useState(3);
  const [currentUserName, setCurrentUserName] = useState('');
  const [loading, setLoading] = useState(true);

  // Filter & Sort
  const [filterKategori, setFilterKategori] = useState('Semua');
  const [filterSemester, setFilterSemester] = useState('Semua');
  const [filterMatkul, setFilterMatkul] = useState('Semua');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState('terbaru');

  // Form Buat Thread Baru
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newKategori, setNewKategori] = useState('Kisi-Kisi');
  const [newSemester, setNewSemester] = useState(3);
  const [newMatkul, setNewMatkul] = useState('Umum');
  const [newJudul, setNewJudul] = useState('');
  const [newKonten, setNewKonten] = useState('');
  const [newLink, setNewLink] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // State Edit Thread
  const [editingThreadId, setEditingThreadId] = useState(null);
  const [editJudul, setEditJudul] = useState('');
  const [editKonten, setEditKonten] = useState('');
  const [editLink, setEditLink] = useState('');

  // State Komentar Aktif
  const [expandedThreadId, setExpandedThreadId] = useState(null);
  const [commentInputs, setCommentInputs] = useState({});
  const [sendingCommentId, setSendingCommentId] = useState(null);
  const commentInputRefs = useRef({});
  const threadRefs = useRef({});

  const fetchForumData = async () => {
    const [mhsAllRes, authRes, setSmtRes, matkulRes, threadRes, commentRes] = await Promise.all([
      supabase.from('mahasiswa').select('*'),
      isGuest ? Promise.resolve({ data: null }) : supabase.auth.getUser(),
      supabase.from('pengaturan').select('data').eq('id', 'semester_jadwal').maybeSingle(),
      supabase.from('matkul').select('id, nama, semester').order('nama', { ascending: true }),
      supabase.from('forum_threads').select('*').order('created_at', { ascending: false }),
      supabase.from('forum_comments').select('*').order('created_at', { ascending: true }),
    ]);

    const mapByEmail = {};
    if (mhsAllRes.data) {
      mhsAllRes.data.forEach((m) => {
        if (m.email) mapByEmail[m.email.trim().toLowerCase()] = m;
      });
    }
    setMahasiswaMap(mapByEmail);

    const meta = authRes?.data?.user?.user_metadata || {};
    const myMhs = userEmail ? mapByEmail[userEmail.trim().toLowerCase()] : null;
    const myNick = myMhs?.nickname || meta.nickname || '';

    if (myNick) {
      setCurrentUserName(myNick);
    } else if (isAdmin) {
      setCurrentUserName('Admin SIFP013');
    } else if (myMhs?.nama) {
      setCurrentUserName(myMhs.nama);
    } else if (userEmail) {
      setCurrentUserName(userEmail.split('@')[0]);
    }

    if (setSmtRes.data?.data) {
      const list = setSmtRes.data.data.list || [1, 2, 3];
      const aktif = Number(setSmtRes.data.data.aktif) || list[list.length - 1];
      setDaftarSemester(list);
      setAktifSmt(aktif);
      setNewSemester((prev) => (list.includes(Number(prev)) ? prev : aktif));
    }

    if (matkulRes.data) setMatkulList(matkulRes.data);
    if (threadRes.data) setThreads(threadRes.data);
    if (commentRes.data) setComments(commentRes.data);
    setLoading(false);
  };

  useEffect(() => {
    fetchForumData();

    const setupChannel = () =>
      supabase
        .channel(`public-forum-${Date.now()}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'forum_threads' }, fetchForumData)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'forum_comments' }, fetchForumData)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'matkul' }, fetchForumData)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'mahasiswa' }, fetchForumData)
        .subscribe();

    let channel = setupChannel();

    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        fetchForumData();
        supabase.removeChannel(channel);
        channel = setupChannel();
      }
    };

    const handleProfilUpdated = () => fetchForumData();

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('pageshow', handleResume);
    window.addEventListener('profil-updated', handleProfilUpdated);

    return () => {
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('profil-updated', handleProfilUpdated);
      supabase.removeChannel(channel);
    };
  }, [userEmail, isAdmin]);

  // Buka otomatis thread yang diklik dari widget Beranda
  useEffect(() => {
    if (!focusedThreadId || loading) return;
    setExpandedThreadId(focusedThreadId);
    setTimeout(() => {
      const el = threadRefs.current[focusedThreadId];
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (onClearFocusedThread) onClearFocusedThread();
    }, 100);
  }, [focusedThreadId, loading]);

  const matkulFormOptions = useMemo(() => {
    return matkulList.filter((m) => Number(m.semester) === Number(newSemester));
  }, [matkulList, newSemester]);

  const matkulFilterOptions = useMemo(() => {
    const base =
      filterSemester === 'Semua'
        ? matkulList
        : matkulList.filter((m) => Number(m.semester) === Number(filterSemester));
    return Array.from(new Set(base.map((m) => m.nama)));
  }, [matkulList, filterSemester]);

  const handleChangeNewSemester = (smtVal) => {
    setNewSemester(Number(smtVal));
    setNewMatkul('Umum');
  };

  const resolveAuthorProfile = (email, fallbackName) => {
    const key = email?.trim().toLowerCase();
    const mhs = key ? mahasiswaMap[key] : null;
    const displayName = mhs?.nickname || fallbackName || mhs?.nama || 'Anggota';
    const avatarUrl = mhs?.avatar_url || null;
    return { displayName, avatarUrl };
  };

  const handleOpenCreateForm = () => {
    if (isGuest) {
      return requireLogin?.('forum', 'Silakan login terlebih dahulu untuk membuat thread baru.');
    }
    setShowCreateForm((prev) => !prev);
  };

  const handleCreateThread = async (e) => {
    e.preventDefault();
    if (isGuest) return requireLogin?.('forum');
    if (!newJudul.trim() || !newKonten.trim()) {
      return showAlert('Judul dan isi postingan wajib diisi!', 'error');
    }

    setSubmitting(true);
    const { error } = await supabase.from('forum_threads').insert([
      {
        author_email: userEmail,
        author_name: currentUserName || userEmail.split('@')[0],
        kategori: newKategori,
        semester: Number(newSemester),
        matkul: newMatkul || 'Umum',
        judul: newJudul.trim(),
        konten: newKonten.trim(),
        link_lampiran: newLink.trim() || null,
        upvotes: [userEmail],
        is_locked: false,
      },
    ]);
    setSubmitting(false);

    if (error) return showAlert('Gagal membuat postingan: ' + error.message, 'error');

    setNewJudul('');
    setNewKonten('');
    setNewLink('');
    setNewMatkul('Umum');
    setNewSemester(aktifSmt);
    setShowCreateForm(false);
    fetchForumData();
    showAlert('Postingan berhasil diterbitkan ke forum kelas!', 'sukses');
  };

  const startEditThread = (thread) => {
    setEditingThreadId(thread.id);
    setEditJudul(thread.judul);
    setEditKonten(thread.konten);
    setEditLink(thread.link_lampiran || '');
  };

  const handleSaveEditThread = async (threadId) => {
    if (!editJudul.trim() || !editKonten.trim()) {
      return showAlert('Judul dan isi postingan tidak boleh kosong!', 'error');
    }

    const { error } = await supabase
      .from('forum_threads')
      .update({
        judul: editJudul.trim(),
        konten: editKonten.trim(),
        link_lampiran: editLink.trim() || null,
      })
      .eq('id', threadId);

    if (error) return showAlert('Gagal memperbarui thread: ' + error.message, 'error');
    setEditingThreadId(null);
    fetchForumData();
    showAlert('Perubahan postingan berhasil disimpan!', 'sukses');
  };

  const handleToggleUpvote = async (thread) => {
    if (isGuest) {
      return requireLogin?.('forum', 'Silakan login untuk memberikan upvote pada thread.');
    }

    const currentUpvotes = Array.isArray(thread.upvotes) ? thread.upvotes : [];
    const hasVoted = currentUpvotes.includes(userEmail);
    const nextUpvotes = hasVoted
      ? currentUpvotes.filter((e) => e !== userEmail)
      : [...currentUpvotes, userEmail];

    setThreads((prev) =>
      prev.map((t) => (t.id === thread.id ? { ...t, upvotes: nextUpvotes } : t))
    );

    await supabase.from('forum_threads').update({ upvotes: nextUpvotes }).eq('id', thread.id);
  };

  const handleTogglePin = async (thread) => {
    await supabase
      .from('forum_threads')
      .update({ is_pinned: !thread.is_pinned })
      .eq('id', thread.id);
    fetchForumData();
  };

  const handleToggleLock = async (thread) => {
    await supabase
      .from('forum_threads')
      .update({ is_locked: !thread.is_locked })
      .eq('id', thread.id);
    fetchForumData();
  };

  const handleDeleteThread = (thread) => {
    showConfirm(`Yakin ingin menghapus thread "${thread.judul}"?`, async () => {
      await supabase.from('forum_threads').delete().eq('id', thread.id);
      fetchForumData();
    });
  };

  const handleOpenCommentInput = (thread) => {
    if (isGuest) {
      return requireLogin?.('forum', 'Silakan login terlebih dahulu untuk menulis komentar.');
    }
    setExpandedThreadId(thread.id);
    setTimeout(() => {
      const inputEl = commentInputRefs.current[thread.id];
      if (inputEl) {
        inputEl.focus();
        inputEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }, 60);
  };

  const handleAddComment = async (e, thread) => {
    e.preventDefault();
    if (isGuest) return requireLogin?.('forum');
    if (thread.is_locked && !isAdmin) {
      return showAlert('Komentar untuk thread ini telah dikunci oleh Admin.', 'error');
    }

    const text = (commentInputs[thread.id] || '').trim();
    if (!text || sendingCommentId === thread.id) return;

    setSendingCommentId(thread.id);
    const { error } = await supabase.from('forum_comments').insert([
      {
        thread_id: thread.id,
        author_email: userEmail,
        author_name: currentUserName || userEmail.split('@')[0],
        konten: text,
      },
    ]);
    setSendingCommentId(null);

    if (error) return showAlert('Gagal mengirim balasan: ' + error.message, 'error');
    setCommentInputs((prev) => ({ ...prev, [thread.id]: '' }));
    fetchForumData();
  };

  const handleDeleteComment = async (commentId) => {
    await supabase.from('forum_comments').delete().eq('id', commentId);
    fetchForumData();
  };

  const filteredThreads = threads
    .filter((t) => {
      const matchKat = filterKategori === 'Semua' || t.kategori === filterKategori;
      const threadSmt = Number(t.semester) || 3;
      const matchSmt = filterSemester === 'Semua' || threadSmt === Number(filterSemester);
      const matchMatkul = filterMatkul === 'Semua' || t.matkul === filterMatkul;
      const q = searchQuery.trim().toLowerCase();
      const authorInfo = resolveAuthorProfile(t.author_email, t.author_name);
      const matchSearch =
        !q ||
        t.judul.toLowerCase().includes(q) ||
        t.konten.toLowerCase().includes(q) ||
        (t.matkul || '').toLowerCase().includes(q) ||
        (t.author_name || '').toLowerCase().includes(q) ||
        authorInfo.displayName.toLowerCase().includes(q);
      return matchKat && matchSmt && matchMatkul && matchSearch;
    })
    .sort((a, b) => {
      if (a.is_pinned !== b.is_pinned) return a.is_pinned ? -1 : 1;
      if (sortBy === 'populer') {
        const upA = (a.upvotes || []).length;
        const upB = (b.upvotes || []).length;
        if (upB !== upA) return upB - upA;
      }
      return new Date(b.created_at) - new Date(a.created_at);
    });

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header & Tombol Buat Postingan */}
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-2xl font-bold text-gray-800 border-l-4 border-rose-500 pl-3">
              Forum Kelas SIFP013
            </h2>
            <p className="text-xs text-gray-500 mt-1 pl-4">
              Tempatnya Berbagi Informasi, Kisi-Kisi, Catatan Materi, dan Diskusi!
            </p>
          </div>

          <button
            type="button"
            onClick={handleOpenCreateForm}
            className="bg-blue-900 hover:bg-blue-950 text-white font-bold px-4 py-2.5 rounded-xl text-xs inline-flex items-center justify-center gap-1.5 shadow-sm transition cursor-pointer w-fit"
          >
            {showCreateForm ? <X className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
            <span>{showCreateForm ? 'Tutup Form' : 'Buat Thread Baru'}</span>
          </button>
        </div>

        {/* Form Buat Thread Baru */}
        {showCreateForm && !isGuest && (
          <form
            onSubmit={handleCreateThread}
            className="mt-5 p-5 bg-gray-50 rounded-2xl border border-gray-200 space-y-4 animate-fade-in"
          >
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">Kategori</label>
                <select
                  value={newKategori}
                  onChange={(e) => setNewKategori(e.target.value)}
                  className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm font-bold"
                >
                  {KATEGORI_FORUM.filter((k) => k !== 'Semua').map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">Semester</label>
                <select
                  value={newSemester}
                  onChange={(e) => handleChangeNewSemester(e.target.value)}
                  className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm font-bold text-indigo-900"
                >
                  {daftarSemester.map((smt) => (
                    <option key={smt} value={smt}>
                      Semester {smt}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">
                  Mata Kuliah (SMT {newSemester})
                </label>
                <select
                  value={newMatkul}
                  onChange={(e) => setNewMatkul(e.target.value)}
                  className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm font-medium"
                >
                  <option value="Umum">Umum / Lintas Matkul</option>
                  {matkulFormOptions.map((m) => (
                    <option key={m.id} value={m.nama}>
                      {m.nama}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-gray-700 mb-1">
                Judul Postingan / Pertanyaan
              </label>
              <input
                type="text"
                value={newJudul}
                onChange={(e) => setNewJudul(e.target.value)}
                placeholder="Contoh: Kisi-Kisi UAS Rekayasa Web dari Pak Santosa..."
                className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm font-semibold"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-gray-700 mb-1">
                Isi Catatan / Detail Pembahasan
              </label>
              <textarea
                rows="4"
                value={newKonten}
                onChange={(e) => setNewKonten(e.target.value)}
                placeholder="Tulis poin-poin kisi-kisi, rangkuman, atau pertanyaanmu di sini..."
                className="w-full p-3.5 bg-white border border-gray-300 rounded-xl text-sm"
              />
            </div>

            {/* Lampiran Media & Rekomendasi Upload */}
            <div className="p-4 bg-white rounded-xl border border-gray-200 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-bold text-gray-800 flex items-center gap-1.5">
                  <UploadCloud className="w-4 h-4 text-blue-700" />
                  <span>Lampiran Foto, Video, atau Dokumen (Opsional)</span>
                </label>
                <div className="flex items-center gap-2 text-[11px] text-gray-500">
                  <span className="inline-flex items-center gap-1">
                    <ImageIcon className="w-3 h-3" /> Foto
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Film className="w-3 h-3" /> Video
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <FileText className="w-3 h-3" /> PDF/Docs
                  </span>
                </div>
              </div>

              <div>
                <p className="text-[11px] text-gray-500 mb-2">
                  Upload file dulu ke salah satu platform gratis di bawah, lalu tempel link-nya:
                </p>
                <div className="flex flex-wrap gap-2">
                  {UPLOAD_PLATFORMS.map((plat) => (
                    <a
                      key={plat.name}
                      href={plat.url}
                      target="_blank"
                      rel="noreferrer"
                      className={`px-3 py-1.5 rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 transition ${plat.badgeCls}`}
                    >
                      <span>{plat.name}</span>
                      <span className="text-[10px] font-medium opacity-80">({plat.desc})</span>
                      <ExternalLink className="w-3 h-3 opacity-75" />
                    </a>
                  ))}
                </div>
              </div>

              <input
                type="url"
                value={newLink}
                onChange={(e) => setNewLink(e.target.value)}
                placeholder="Tempel link Pixeldrain, Catbox, Google Drive, atau YouTube di sini..."
                className="w-full px-3.5 py-2 bg-gray-50 focus:bg-white border border-gray-300 rounded-xl text-sm"
              />

              <p className="text-[11px] text-gray-400">
                *Khusus Google Drive, pastikan akses file diatur ke{' '}
                <b className="text-gray-600">Siapa saja yang memiliki link</b> agar preview
                muncul.
              </p>

              {newLink.trim() && (
                <div className="pt-2 border-t border-gray-100">
                  <span className="text-[11px] font-bold text-gray-500 block">
                    Preview Tampilan Lampiran:
                  </span>
                  <MediaEmbed url={newLink.trim()} />
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="bg-blue-800 hover:bg-blue-900 text-white font-bold px-5 py-2.5 rounded-xl text-xs inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{submitting ? 'Menerbitkan...' : 'Terbitkan Postingan'}</span>
            </button>
          </form>
        )}

        {/* Filter Bar */}
        <div className="mt-5 pt-4 border-t border-gray-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5">
            {KATEGORI_FORUM.map((kat) => (
              <button
                key={kat}
                type="button"
                onClick={() => setFilterKategori(kat)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                  filterKategori === kat
                    ? 'bg-blue-900 text-white shadow-sm'
                    : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                }`}
              >
                {kat}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={filterSemester}
              onChange={(e) => {
                setFilterSemester(e.target.value);
                setFilterMatkul('Semua');
              }}
              className="px-3 py-1.5 bg-gray-50 border border-gray-200 rounded-xl text-xs font-bold text-indigo-900"
            >
              <option value="Semua">Semua SMT</option>
              {daftarSemester.map((smt) => (
                <option key={smt} value={smt}>
                  SMT {smt}
                </option>
              ))}
            </select>

            <select
              value={filterMatkul}
              onChange={(e) => setFilterMatkul(e.target.value)}
              className="px-3 py-1.5 bg-gray-50 border border-gray-200 rounded-xl text-xs font-bold text-gray-700 max-w-[175px]"
            >
              <option value="Semua">Semua Matkul</option>
              <option value="Umum">Umum</option>
              {matkulFilterOptions.map((nama) => (
                <option key={nama} value={nama}>
                  {nama}
                </option>
              ))}
            </select>

            <div className="flex bg-gray-100 p-1 rounded-xl">
              <button
                type="button"
                onClick={() => setSortBy('terbaru')}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold inline-flex items-center gap-1 cursor-pointer ${
                  sortBy === 'terbaru' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500'
                }`}
              >
                <Clock className="w-3 h-3" />
                <span>Terbaru</span>
              </button>
              <button
                type="button"
                onClick={() => setSortBy('populer')}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold inline-flex items-center gap-1 cursor-pointer ${
                  sortBy === 'populer' ? 'bg-white text-orange-600 shadow-sm' : 'text-gray-500'
                }`}
              >
                <Flame className="w-3 h-3" />
                <span>Populer</span>
              </button>
            </div>

            <div className="relative flex-1 sm:w-48">
              <Search className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari thread..."
                className="w-full pl-8 pr-3 py-1.5 bg-gray-50 border border-gray-200 rounded-xl text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Feed Daftar Thread */}
      {loading ? (
        <div className="bg-white rounded-2xl p-8 text-center text-sm text-gray-400">
          Memuat diskusi kelas...
        </div>
      ) : filteredThreads.length === 0 ? (
        <div className="bg-white rounded-2xl p-10 text-center border-2 border-dashed border-gray-200 text-sm text-gray-500">
          Belum ada postingan untuk filter ini. Jadilah yang pertama berbagi catatan atau kisi-kisi!
        </div>
      ) : (
        <div className="space-y-4">
          {filteredThreads.map((thread) => {
            const upvoteList = Array.isArray(thread.upvotes) ? thread.upvotes : [];
            const isUpvoted = !isGuest && upvoteList.includes(userEmail);
            const threadComments = comments.filter((c) => c.thread_id === thread.id);
            const isExpanded = expandedThreadId === thread.id;
            const isAuthor =
              !isGuest && thread.author_email?.toLowerCase() === userEmail?.toLowerCase();
            const isAuthorAdmin = thread.author_email?.toLowerCase() === ADMIN_EMAIL;
            const canManage = isAdmin || isAuthor;
            const isEditing = editingThreadId === thread.id;
            const authorInfo = resolveAuthorProfile(thread.author_email, thread.author_name);

            return (
              <div
                key={thread.id}
                ref={(el) => {
                  threadRefs.current[thread.id] = el;
                }}
                className={`bg-white rounded-2xl shadow-sm border transition overflow-hidden ${
                  thread.is_pinned ? 'border-amber-300 ring-1 ring-amber-200' : 'border-gray-100'
                }`}
              >
                <div className="p-5 flex gap-4">
                  {/* Kolom Upvote */}
                  <div className="flex flex-col items-center shrink-0">
                    <button
                      type="button"
                      onClick={() => handleToggleUpvote(thread)}
                      title="Bermanfaat / Upvote"
                      className={`p-2 rounded-xl border transition cursor-pointer ${
                        isUpvoted
                          ? 'bg-orange-50 border-orange-300 text-orange-600'
                          : 'bg-gray-50 border-gray-200 text-gray-500 hover:bg-gray-100'
                      }`}
                    >
                      <ArrowBigUp className={`w-5 h-5 ${isUpvoted ? 'fill-orange-500' : ''}`} />
                    </button>
                    <span
                      className={`text-xs font-extrabold mt-1 ${
                        isUpvoted ? 'text-orange-600' : 'text-gray-700'
                      }`}
                    >
                      {upvoteList.length}
                    </span>
                  </div>

                  {/* Konten Utama Thread */}
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5 mb-2">
                      {thread.is_pinned && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-extrabold bg-amber-100 text-amber-900 px-2 py-0.5 rounded-full">
                          <Pin className="w-3 h-3" />
                          Disematkan
                        </span>
                      )}
                      {thread.is_locked && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-extrabold bg-gray-200 text-gray-800 px-2 py-0.5 rounded-full">
                          <Lock className="w-3 h-3" />
                          Dikunci
                        </span>
                      )}
                      <span
                        className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${getKategoriStyle(
                          thread.kategori
                        )}`}
                      >
                        {thread.kategori}
                      </span>
                      <span className="text-[11px] font-extrabold bg-indigo-100 text-indigo-800 px-2.5 py-0.5 rounded-full">
                        SMT {thread.semester || 3}
                      </span>
                      <span className="text-[11px] font-bold bg-gray-100 text-gray-700 px-2.5 py-0.5 rounded-full">
                        {thread.matkul || 'Umum'}
                      </span>

                      <span className="text-xs text-gray-400 inline-flex flex-wrap items-center gap-1.5">
                        <span>•</span>
                        {authorInfo.avatarUrl ? (
                          <img
                            src={authorInfo.avatarUrl}
                            alt={authorInfo.displayName}
                            className="w-5 h-5 rounded-full object-cover border border-gray-200 bg-white"
                          />
                        ) : (
                          <span className="w-5 h-5 rounded-full bg-blue-100 text-blue-900 text-[9px] font-extrabold inline-flex items-center justify-center">
                            {getInitials(authorInfo.displayName)}
                          </span>
                        )}
                        <b className="text-gray-700">{authorInfo.displayName}</b>
                        {isAuthorAdmin && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] font-extrabold bg-red-100 text-red-700 px-1.5 py-0.2 rounded">
                            <ShieldCheck className="w-3 h-3" />
                            Admin
                          </span>
                        )}
                        <span>
                          •{' '}
                          {new Date(thread.created_at).toLocaleDateString('id-ID', {
                            day: 'numeric',
                            month: 'short',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </span>
                    </div>

                    {!isEditing ? (
                      <>
                        <h3 className="text-lg font-bold text-gray-900 leading-snug">
                          {thread.judul}
                        </h3>

                        <p className="text-sm text-gray-700 mt-2 whitespace-pre-line leading-relaxed">
                          {thread.konten}
                        </p>

                        {thread.link_lampiran && <MediaEmbed url={thread.link_lampiran} />}
                      </>
                    ) : (
                      <div className="mt-2 p-4 bg-gray-50 rounded-xl border border-gray-200 space-y-2.5">
                        <input
                          type="text"
                          value={editJudul}
                          onChange={(e) => setEditJudul(e.target.value)}
                          className="w-full px-3 py-1.5 bg-white border border-gray-300 rounded-xl text-sm font-bold"
                          placeholder="Judul postingan..."
                        />
                        <textarea
                          rows="3"
                          value={editKonten}
                          onChange={(e) => setEditKonten(e.target.value)}
                          className="w-full p-3 bg-white border border-gray-300 rounded-xl text-sm"
                          placeholder="Isi catatan..."
                        />
                        <input
                          type="url"
                          value={editLink}
                          onChange={(e) => setEditLink(e.target.value)}
                          className="w-full px-3 py-1.5 bg-white border border-gray-300 rounded-xl text-xs"
                          placeholder="Link lampiran (opsional)..."
                        />
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => handleSaveEditThread(thread.id)}
                            className="bg-blue-800 hover:bg-blue-900 text-white text-xs font-bold px-3.5 py-1.5 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>Simpan</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingThreadId(null)}
                            className="bg-white border border-gray-300 text-gray-700 text-xs font-bold px-3 py-1.5 rounded-lg inline-flex items-center gap-1 hover:bg-gray-100 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                            <span>Batal</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Action Bar Bawah Thread */}
                    <div className="mt-4 pt-3 border-t border-gray-100 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setExpandedThreadId(isExpanded ? null : thread.id)}
                          className="text-xs font-bold text-gray-600 hover:text-blue-800 bg-gray-100 hover:bg-blue-50 px-3 py-1.5 rounded-xl inline-flex items-center gap-1.5 transition cursor-pointer"
                        >
                          <MessageSquare className="w-3.5 h-3.5" />
                          <span>{threadComments.length} Jawaban / Komentar</span>
                        </button>

                        {(!thread.is_locked || isAdmin) && (
                          <button
                            type="button"
                            onClick={() => handleOpenCommentInput(thread)}
                            className="text-xs font-bold text-blue-700 hover:text-white bg-blue-50 hover:bg-blue-800 border border-blue-200 hover:border-blue-800 px-3 py-1.5 rounded-xl inline-flex items-center gap-1.5 transition cursor-pointer"
                          >
                            <Reply className="w-3.5 h-3.5" />
                            <span>Komentar</span>
                          </button>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {isAdmin && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleTogglePin(thread)}
                              className="text-xs font-bold text-amber-800 bg-amber-50 hover:bg-amber-100 px-2.5 py-1.5 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Pin className="w-3.5 h-3.5" />
                              <span>{thread.is_pinned ? 'Lepas Pin' : 'Pin'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleToggleLock(thread)}
                              className="text-xs font-bold text-gray-700 bg-gray-100 hover:bg-gray-200 px-2.5 py-1.5 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                            >
                              {thread.is_locked ? (
                                <>
                                  <Unlock className="w-3.5 h-3.5" />
                                  <span>Buka Kunci</span>
                                </>
                              ) : (
                                <>
                                  <Lock className="w-3.5 h-3.5" />
                                  <span>Kunci</span>
                                </>
                              )}
                            </button>
                          </>
                        )}
                        {canManage && !isEditing && (
                          <button
                            type="button"
                            onClick={() => startEditThread(thread)}
                            className="text-xs font-bold text-blue-700 hover:bg-blue-50 px-2.5 py-1.5 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>Edit</span>
                          </button>
                        )}
                        {canManage && (
                          <button
                            type="button"
                            onClick={() => handleDeleteThread(thread)}
                            className="text-xs font-bold text-red-600 hover:bg-red-50 px-2.5 py-1.5 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Hapus</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Kolom Komentar / Jawaban */}
                {isExpanded && (
                  <div className="bg-gray-50 px-5 py-4 border-t border-gray-200 space-y-3 animate-fade-in">
                    {threadComments.length === 0 ? (
                      <p className="text-xs text-gray-400 text-center py-2">
                        Belum ada jawaban atau komentar di thread ini.
                      </p>
                    ) : (
                      <div className="space-y-2.5">
                        {threadComments.map((c) => {
                          const canDelComment =
                            isAdmin ||
                            (!isGuest && c.author_email?.toLowerCase() === userEmail?.toLowerCase());
                          const isCommentAdmin = c.author_email?.toLowerCase() === ADMIN_EMAIL;
                          const commentAuthor = resolveAuthorProfile(
                            c.author_email,
                            c.author_name
                          );

                          return (
                            <div
                              key={c.id}
                              className="bg-white p-3 rounded-xl border border-gray-200 text-xs"
                            >
                              <div className="flex items-center justify-between gap-2 mb-1">
                                <span className="font-bold text-gray-800 inline-flex items-center gap-1.5">
                                  {commentAuthor.avatarUrl ? (
                                    <img
                                      src={commentAuthor.avatarUrl}
                                      alt={commentAuthor.displayName}
                                      className="w-5 h-5 rounded-full object-cover border border-gray-200 bg-white"
                                    />
                                  ) : (
                                    <span className="w-5 h-5 rounded-full bg-blue-100 text-blue-900 text-[9px] font-extrabold inline-flex items-center justify-center">
                                      {getInitials(commentAuthor.displayName)}
                                    </span>
                                  )}
                                  <span>{commentAuthor.displayName}</span>
                                  {isCommentAdmin && (
                                    <span className="inline-flex items-center gap-0.5 text-[10px] font-extrabold bg-red-100 text-red-700 px-1.5 py-0.2 rounded">
                                      <ShieldCheck className="w-3 h-3" />
                                      Admin
                                    </span>
                                  )}
                                  <span className="font-normal text-gray-400">
                                    •{' '}
                                    {new Date(c.created_at).toLocaleDateString('id-ID', {
                                      day: 'numeric',
                                      month: 'short',
                                      hour: '2-digit',
                                      minute: '2-digit',
                                    })}
                                  </span>
                                </span>
                                {canDelComment && (
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteComment(c.id)}
                                    className="text-red-500 hover:underline font-bold cursor-pointer"
                                  >
                                    Hapus
                                  </button>
                                )}
                              </div>
                              <p className="text-gray-700 whitespace-pre-line leading-relaxed">
                                {c.konten}
                              </p>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Form Tulis Komentar atau Pesan Terkunci */}
                    {isGuest ? (
                      <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-xs text-blue-900 font-semibold flex items-center justify-between gap-2">
                        <span>Login dengan akun mahasiswa untuk ikut membalas diskusi ini.</span>
                        <button
                          type="button"
                          onClick={() => requireLogin?.('forum')}
                          className="bg-blue-900 text-white px-3 py-1.5 rounded-lg font-bold shrink-0 cursor-pointer"
                        >
                          Masuk
                        </button>
                      </div>
                    ) : thread.is_locked && !isAdmin ? (
                      <div className="p-3 bg-gray-200/70 rounded-xl text-xs text-gray-600 font-semibold flex items-center justify-center gap-1.5">
                        <Lock className="w-3.5 h-3.5 text-gray-500" />
                        <span>Komentar untuk thread ini telah dikunci oleh Admin.</span>
                      </div>
                    ) : (
                      <form
                        onSubmit={(e) => handleAddComment(e, thread)}
                        className="flex gap-2 pt-1"
                      >
                        <input
                          ref={(el) => {
                            commentInputRefs.current[thread.id] = el;
                          }}
                          type="text"
                          value={commentInputs[thread.id] || ''}
                          onChange={(e) =>
                            setCommentInputs((prev) => ({
                              ...prev,
                              [thread.id]: e.target.value,
                            }))
                          }
                          placeholder={
                            thread.is_locked
                              ? 'Thread dikunci (hanya Admin yang bisa membalas)...'
                              : 'Tulis jawaban, tambahan catatan, atau komentar...'
                          }
                          className="flex-1 px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                        <button
                          type="submit"
                          disabled={sendingCommentId === thread.id}
                          className="bg-blue-800 hover:bg-blue-900 disabled:opacity-60 text-white font-bold px-4 py-2 rounded-xl text-xs inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>{sendingCommentId === thread.id ? 'Mengirim...' : 'Kirim'}</span>
                        </button>
                      </form>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}