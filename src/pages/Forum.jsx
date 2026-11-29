import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import {
  ArrowBigUp,
  MessageSquare,
  Pin,
  Plus,
  Search,
  Send,
  Trash2,
  ExternalLink,
  X,
  Flame,
  Clock,
} from 'lucide-react';

const KATEGORI_FORUM = ['Semua', 'Kisi-Kisi', 'Catatan Materi', 'Tanya Tugas', 'Diskusi'];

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

export default function Forum({ userEmail, isAdmin, showAlert, showConfirm }) {
  const [threads, setThreads] = useState([]);
  const [comments, setComments] = useState([]);
  const [matkulList, setMatkulList] = useState([]);
  const [currentUserName, setCurrentUserName] = useState('');
  const [loading, setLoading] = useState(true);

  // Filter & Sort
  const [filterKategori, setFilterKategori] = useState('Semua');
  const [filterMatkul, setFilterMatkul] = useState('Semua');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState('terbaru'); // 'terbaru' | 'populer'

  // Form Buat Thread Baru
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newKategori, setNewKategori] = useState('Kisi-Kisi');
  const [newMatkul, setNewMatkul] = useState('Umum');
  const [newJudul, setNewJudul] = useState('');
  const [newKonten, setNewKonten] = useState('');
  const [newLink, setNewLink] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // State Komentar Aktif
  const [expandedThreadId, setExpandedThreadId] = useState(null);
  const [commentInputs, setCommentInputs] = useState({});

  const fetchForumData = async () => {
    const [mhsRes, matkulRes, threadRes, commentRes] = await Promise.all([
      isAdmin
        ? Promise.resolve({ data: null })
        : supabase.from('mahasiswa').select('nama').ilike('email', userEmail.trim()).maybeSingle(),
      supabase.from('matkul').select('nama, semester').order('semester', { ascending: false }),
      supabase.from('forum_threads').select('*').order('created_at', { ascending: false }),
      supabase.from('forum_comments').select('*').order('created_at', { ascending: true }),
    ]);

    if (isAdmin) {
      setCurrentUserName('Admin SIFP013');
    } else if (mhsRes.data?.nama) {
      setCurrentUserName(mhsRes.data.nama);
    } else {
      setCurrentUserName(userEmail.split('@')[0]);
    }

    if (matkulRes.data) {
      const uniqueNames = Array.from(new Set(matkulRes.data.map((m) => m.nama)));
      setMatkulList(uniqueNames);
    }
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
        .subscribe();

    let channel = setupChannel();

    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        fetchForumData();
        supabase.removeChannel(channel);
        channel = setupChannel();
      }
    };

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('pageshow', handleResume);

    return () => {
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
      supabase.removeChannel(channel);
    };
  }, [userEmail, isAdmin]);

  const handleCreateThread = async (e) => {
    e.preventDefault();
    if (!newJudul.trim() || !newKonten.trim()) {
      return showAlert('Judul dan isi postingan wajib diisi!', 'error');
    }

    setSubmitting(true);
    const { error } = await supabase.from('forum_threads').insert([
      {
        author_email: userEmail,
        author_name: currentUserName || userEmail.split('@')[0],
        kategori: newKategori,
        matkul: newMatkul || 'Umum',
        judul: newJudul.trim(),
        konten: newKonten.trim(),
        link_lampiran: newLink.trim() || null,
        upvotes: [userEmail],
      },
    ]);
    setSubmitting(false);

    if (error) return showAlert('Gagal membuat postingan: ' + error.message, 'error');

    setNewJudul('');
    setNewKonten('');
    setNewLink('');
    setShowCreateForm(false);
    fetchForumData();
    showAlert('Postingan berhasil diterbitkan ke forum kelas!', 'sukses');
  };

  const handleToggleUpvote = async (thread) => {
    const currentUpvotes = Array.isArray(thread.upvotes) ? thread.upvotes : [];
    const hasVoted = currentUpvotes.includes(userEmail);
    const nextUpvotes = hasVoted
      ? currentUpvotes.filter((e) => e !== userEmail)
      : [...currentUpvotes, userEmail];

    // Optimistic update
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

  const handleDeleteThread = (thread) => {
    showConfirm(`Yakin ingin menghapus thread "${thread.judul}"?`, async () => {
      await supabase.from('forum_threads').delete().eq('id', thread.id);
      fetchForumData();
    });
  };

  const handleAddComment = async (e, threadId) => {
    e.preventDefault();
    const text = (commentInputs[threadId] || '').trim();
    if (!text) return;

    const { error } = await supabase.from('forum_comments').insert([
      {
        thread_id: threadId,
        author_email: userEmail,
        author_name: currentUserName || userEmail.split('@')[0],
        konten: text,
      },
    ]);

    if (error) return showAlert('Gagal mengirim balasan: ' + error.message, 'error');
    setCommentInputs((prev) => ({ ...prev, [threadId]: '' }));
    fetchForumData();
  };

  const handleDeleteComment = async (commentId) => {
    await supabase.from('forum_comments').delete().eq('id', commentId);
    fetchForumData();
  };

  const filteredThreads = threads
    .filter((t) => {
      const matchKat = filterKategori === 'Semua' || t.kategori === filterKategori;
      const matchMatkul = filterMatkul === 'Semua' || t.matkul === filterMatkul;
      const q = searchQuery.trim().toLowerCase();
      const matchSearch =
        !q ||
        t.judul.toLowerCase().includes(q) ||
        t.konten.toLowerCase().includes(q) ||
        (t.matkul || '').toLowerCase().includes(q) ||
        (t.author_name || '').toLowerCase().includes(q);
      return matchKat && matchMatkul && matchSearch;
    })
    .sort((a, b) => {
      // Thread yang di-pin Admin selalu paling atas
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
              Forum Kisi-Kisi & Catatan Kelas
            </h2>
            <p className="text-xs text-gray-500 mt-1 pl-4">
              Berbagi rangkuman materi, kisi-kisi UTS/UAS, dan tanya jawab antar mahasiswa SIFP013.
            </p>
          </div>

          <button
            onClick={() => setShowCreateForm((prev) => !prev)}
            className="bg-blue-900 hover:bg-blue-950 text-white font-bold px-4 py-2.5 rounded-xl text-xs inline-flex items-center justify-center gap-1.5 shadow-sm transition cursor-pointer w-fit"
          >
            {showCreateForm ? <X className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
            <span>{showCreateForm ? 'Tutup Form' : 'Buat Thread Baru'}</span>
          </button>
        </div>

        {/* Form Buat Thread Baru */}
        {showCreateForm && (
          <form
            onSubmit={handleCreateThread}
            className="mt-5 p-5 bg-gray-50 rounded-2xl border border-gray-200 space-y-3.5 animate-fade-in"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
                <label className="block text-xs font-bold text-gray-700 mb-1">Mata Kuliah</label>
                <select
                  value={newMatkul}
                  onChange={(e) => setNewMatkul(e.target.value)}
                  className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm font-medium"
                >
                  <option value="Umum">Umum / Lintas Matkul</option>
                  {matkulList.map((m) => (
                    <option key={m} value={m}>
                      {m}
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

            <div>
              <label className="block text-xs font-bold text-gray-700 mb-1">
                Link Lampiran GDrive / Docs / PDF (Opsional)
              </label>
              <input
                type="url"
                value={newLink}
                onChange={(e) => setNewLink(e.target.value)}
                placeholder="https://drive.google.com/..."
                className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
              />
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
              value={filterMatkul}
              onChange={(e) => setFilterMatkul(e.target.value)}
              className="px-3 py-1.5 bg-gray-50 border border-gray-200 rounded-xl text-xs font-bold text-gray-700 max-w-[180px]"
            >
              <option value="Semua">Semua Matkul</option>
              <option value="Umum">Umum</option>
              {matkulList.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>

            <div className="flex bg-gray-100 p-1 rounded-xl">
              <button
                onClick={() => setSortBy('terbaru')}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold inline-flex items-center gap-1 cursor-pointer ${
                  sortBy === 'terbaru' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500'
                }`}
              >
                <Clock className="w-3 h-3" />
                <span>Terbaru</span>
              </button>
              <button
                onClick={() => setSortBy('populer')}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold inline-flex items-center gap-1 cursor-pointer ${
                  sortBy === 'populer' ? 'bg-white text-orange-600 shadow-sm' : 'text-gray-500'
                }`}
              >
                <Flame className="w-3 h-3" />
                <span>Populer</span>
              </button>
            </div>

            <div className="relative flex-1 sm:w-52">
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
            const isUpvoted = upvoteList.includes(userEmail);
            const threadComments = comments.filter((c) => c.thread_id === thread.id);
            const isExpanded = expandedThreadId === thread.id;
            const canDelete =
              isAdmin || thread.author_email?.toLowerCase() === userEmail?.toLowerCase();

            return (
              <div
                key={thread.id}
                className={`bg-white rounded-2xl shadow-sm border transition overflow-hidden ${
                  thread.is_pinned ? 'border-amber-300 ring-1 ring-amber-200' : 'border-gray-100'
                }`}
              >
                <div className="p-5 flex gap-4">
                  {/* Kolom Upvote Ala Reddit */}
                  <div className="flex flex-col items-center shrink-0">
                    <button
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
                    <div className="flex flex-wrap items-center gap-2 mb-1.5">
                      {thread.is_pinned && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-extrabold bg-amber-100 text-amber-900 px-2 py-0.5 rounded-full">
                          <Pin className="w-3 h-3" />
                          Disematkan
                        </span>
                      )}
                      <span
                        className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${getKategoriStyle(
                          thread.kategori
                        )}`}
                      >
                        {thread.kategori}
                      </span>
                      <span className="text-[11px] font-bold bg-gray-100 text-gray-700 px-2.5 py-0.5 rounded-full">
                        {thread.matkul || 'Umum'}
                      </span>
                      <span className="text-xs text-gray-400">
                        • Diposting oleh <b className="text-gray-600">{thread.author_name}</b> •{' '}
                        {new Date(thread.created_at).toLocaleDateString('id-ID', {
                          day: 'numeric',
                          month: 'short',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>

                    <h3 className="text-lg font-bold text-gray-900 leading-snug">
                      {thread.judul}
                    </h3>

                    <p className="text-sm text-gray-700 mt-2 whitespace-pre-line leading-relaxed">
                      {thread.konten}
                    </p>

                    {thread.link_lampiran && (
                      <a
                        href={thread.link_lampiran}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-3 inline-flex items-center gap-1.5 text-xs font-bold bg-blue-50 hover:bg-blue-100 text-blue-700 px-3 py-1.5 rounded-xl border border-blue-200 transition"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>Buka Dokumen / Lampiran</span>
                      </a>
                    )}

                    {/* Action Bar Bawah Thread */}
                    <div className="mt-4 pt-3 border-t border-gray-100 flex flex-wrap items-center justify-between gap-2">
                      <button
                        onClick={() =>
                          setExpandedThreadId(isExpanded ? null : thread.id)
                        }
                        className="text-xs font-bold text-gray-600 hover:text-blue-800 bg-gray-100 hover:bg-blue-50 px-3 py-1.5 rounded-xl inline-flex items-center gap-1.5 transition cursor-pointer"
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                        <span>
                          {threadComments.length} Jawaban / Komentar
                        </span>
                      </button>

                      <div className="flex items-center gap-2">
                        {isAdmin && (
                          <button
                            onClick={() => handleTogglePin(thread)}
                            className="text-xs font-bold text-amber-800 bg-amber-50 hover:bg-amber-100 px-2.5 py-1.5 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Pin className="w-3.5 h-3.5" />
                            <span>{thread.is_pinned ? 'Lepas Pin' : 'Pin'}</span>
                          </button>
                        )}
                        {canDelete && (
                          <button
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

                {/* Kolom Komentar / Jawaban (Expandable) */}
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
                            c.author_email?.toLowerCase() === userEmail?.toLowerCase();

                          return (
                            <div
                              key={c.id}
                              className="bg-white p-3 rounded-xl border border-gray-200 text-xs"
                            >
                              <div className="flex items-center justify-between gap-2 mb-1">
                                <span className="font-bold text-gray-800">
                                  {c.author_name}{' '}
                                  <span className="font-normal text-gray-400 ml-1">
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

                    {/* Form Tulis Komentar */}
                    <form
                      onSubmit={(e) => handleAddComment(e, thread.id)}
                      className="flex gap-2 pt-1"
                    >
                      <input
                        type="text"
                        value={commentInputs[thread.id] || ''}
                        onChange={(e) =>
                          setCommentInputs((prev) => ({
                            ...prev,
                            [thread.id]: e.target.value,
                          }))
                        }
                        placeholder="Tulis jawaban, tambahan catatan, atau komentar..."
                        className="flex-1 px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
                      />
                      <button
                        type="submit"
                        className="bg-blue-800 hover:bg-blue-900 text-white font-bold px-4 py-2 rounded-xl text-xs inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>Kirim</span>
                      </button>
                    </form>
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