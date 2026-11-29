import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { supabase } from '../lib/supabase';
import {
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
  CheckCircle2,
  Play,
  ChevronRight,
  CornerDownRight,
  UserCheck,
  RotateCcw,
} from 'lucide-react';

const ADMIN_EMAIL = 'admin@sifp013.com';
const KATEGORI_FORUM = ['Semua', 'Kisi-Kisi', 'Catatan Materi', 'Tanya Tugas', 'Diskusi'];
const DRAFT_STORAGE_KEY = 'sifp013_forum_draft_v1';
const LOCAL_AGREES_KEY = 'sifp013_forum_agrees_v2';
const EDIT_WINDOW_MS = 10 * 60 * 1000; // 10 menit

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

function formatTimeShort(dateStr) {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec < 60) return 'Baru saja';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m lalu`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}j lalu`;
  return date.toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'short',
  });
}

function validateThirdPartyMediaUrl(rawUrl) {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return { valid: true, url: null };

  if (/^(data:|blob:|file:)/i.test(trimmed)) {
    return {
      valid: false,
      error:
        'Upload file langsung tidak diizinkan. Unggah ke Pixeldrain, Catbox, Google Drive, atau YouTube lalu tempel link-nya.',
    };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Format tautan lampiran tidak valid! Pastikan diawali https://' };
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return { valid: false, error: 'Tautan lampiran wajib menggunakan protokol http:// atau https://.' };
  }

  if (parsed.hostname.endsWith('.supabase.co') && parsed.pathname.includes('/storage')) {
    return {
      valid: false,
      error:
        'Tautan Supabase Storage tidak diizinkan. Gunakan layanan pihak ke-3 (Pixeldrain, Catbox, Drive, YouTube).',
    };
  }

  return { valid: true, url: trimmed };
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
      thumbUrl: `https://img.youtube.com/vi/${ytMatch[1]}/mqdefault.jpg`,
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
    return { type: 'image', embedUrl: directUrl, thumbUrl: directUrl, originalUrl: url };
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
    return {
      type: 'pixeldrain-auto',
      embedUrl: directUrl,
      thumbUrl: `https://pixeldrain.com/api/file/${pdMatch[1]}/thumbnail`,
      originalUrl: url,
    };
  }

  return { type: 'link', embedUrl: url, originalUrl: url };
}

// Auto-linkify URL, Highlight @nickname, & lipat teks panjang jadi "selengkapnya...."
function FormattedText({ text, maxChars = 280 }) {
  const [expanded, setExpanded] = useState(false);

  if (!text) return null;

  const lines = text.split('\n');
  const isTooLong = text.length > maxChars || lines.length > 5;

  let displayText = text;
  if (isTooLong && !expanded) {
    if (lines.length > 5) {
      displayText = lines.slice(0, 5).join('\n').slice(0, maxChars).trimEnd();
    } else {
      displayText = text.slice(0, maxChars).trimEnd();
    }
  }

  const urlRegex = /(https?:\/\/[^\s<>"')]+)/g;
  const mentionRegex = /(@[a-zA-Z0-9_.-]{2,25})/g;
  const segments = displayText.split(urlRegex);

  return (
    <>
      {segments.map((seg, idx) => {
        if (/^https?:\/\//i.test(seg)) {
          return (
            <a
              key={`url-${idx}`}
              href={seg}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="inline-flex items-center gap-1 text-blue-700 hover:text-blue-900 bg-blue-50 hover:bg-blue-100 border border-blue-200/80 px-1.5 py-0.2 rounded-md font-semibold break-all transition mx-0.5"
            >
              <span>{seg}</span>
              <ExternalLink className="w-3 h-3 shrink-0 inline" />
            </a>
          );
        }

        const subParts = seg.split(mentionRegex);
        return subParts.map((part, subIdx) => {
          if (/^@[a-zA-Z0-9_.-]{2,25}$/.test(part)) {
            return (
              <span
                key={`mention-${idx}-${subIdx}`}
                className="inline-block bg-indigo-50 text-indigo-800 border border-indigo-200/80 font-bold px-1.5 py-0.2 rounded-md mx-0.5"
              >
                {part}
              </span>
            );
          }
          return <span key={`txt-${idx}-${subIdx}`}>{part}</span>;
        });
      })}

      {isTooLong && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setExpanded((prev) => !prev);
          }}
          className="ml-1.5 inline-flex items-center font-bold text-blue-700 hover:text-blue-900 hover:underline cursor-pointer"
        >
          {expanded ? 'sembunyikan' : 'selengkapnya....'}
        </button>
      )}
    </>
  );
}

function CardMediaThumbnail({ url }) {
  const info = useMemo(() => parseMediaInfo(url), [url]);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [url]);

  if (!info) return null;

  if (info.thumbUrl && !imgFailed) {
    return (
      <div className="relative w-14 h-14 sm:w-16 sm:h-16 rounded-lg overflow-hidden border border-gray-200 bg-gray-100 shrink-0">
        <img
          src={info.thumbUrl}
          alt="Preview lampiran"
          className="w-full h-full object-cover"
          onError={() => setImgFailed(true)}
        />
        {info.type === 'youtube' && (
          <div className="absolute inset-0 bg-black/35 flex items-center justify-center">
            <div className="w-6 h-6 rounded-full bg-red-600 text-white flex items-center justify-center shadow">
              <Play className="w-3 h-3 fill-white ml-0.5" />
            </div>
          </div>
        )}
      </div>
    );
  }

  const isVideo = info.type === 'video';
  const isDoc = info.type === 'gdrive' || info.type === 'pdf' || info.type === 'office';

  return (
    <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-lg border border-gray-200 bg-slate-50 flex flex-col items-center justify-center gap-0.5 shrink-0 text-center p-1.5">
      {isVideo ? (
        <>
          <Film className="w-5 h-5 text-purple-600" />
          <span className="text-[9px] font-bold text-gray-600 leading-tight">Video</span>
        </>
      ) : isDoc ? (
        <>
          <FileText className="w-5 h-5 text-blue-600" />
          <span className="text-[9px] font-bold text-gray-600 leading-tight">Dokumen</span>
        </>
      ) : (
        <>
          <ExternalLink className="w-5 h-5 text-teal-600" />
          <span className="text-[9px] font-bold text-gray-600 leading-tight">Link</span>
        </>
      )}
    </div>
  );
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
              className="w-full max-h-80 object-contain bg-gray-900/5 hover:opacity-95 transition"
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
            className="w-full max-h-80"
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
              className="px-2.5 py-1 rounded-lg bg-white hover:bg-blue-50 text-blue-700 border border-blue-200 font-bold inline-flex items-center gap-1 shadow-2xs transition cursor-pointer"
            >
              <span>Buka Tab Baru</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
          <iframe
            src={info.embedUrl}
            title="Document Preview"
            className="w-full h-72 bg-white"
            loading="lazy"
          />
        </div>
      )}

      <div>
        <a
          href={info.originalUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 text-xs font-bold bg-blue-50 hover:bg-blue-100 text-blue-700 px-3 py-1.5 rounded-xl border border-blue-200 transition cursor-pointer"
        >
          <ExternalLink className="w-3.5 h-3.5" />
          <span>Buka Tautan Lampiran</span>
        </a>
      </div>
    </div>
  );
}

// Normalisasi daftar email yang klik Setuju pada satu komentar
function normalizeAgreeEmails(comment, localAgreesMap) {
  const set = new Set();

  if (Array.isArray(comment?.agrees)) {
    comment.agrees.forEach((em) => {
      if (typeof em === 'string' && em.trim()) {
        set.add(em.trim().toLowerCase());
      }
    });
  }

  const localEntry = localAgreesMap?.[String(comment?.thread_id)];
  if (localEntry && Array.isArray(localEntry.emails)) {
    localEntry.emails.forEach((em) => {
      const lowerEm = em.trim().toLowerCase();
      if (String(localEntry.commentId) === String(comment.id)) {
        set.add(lowerEm);
      } else {
        set.delete(lowerEm);
      }
    });
  }

  return Array.from(set);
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
  const normalizedUserEmail = (userEmail || '').trim().toLowerCase();
  const [threads, setThreads] = useState([]);
  const [comments, setComments] = useState([]);
  const [matkulList, setMatkulList] = useState([]);
  const [mahasiswaMap, setMahasiswaMap] = useState({});
  const [daftarSemester, setDaftarSemester] = useState([1, 2, 3]);
  const [aktifSmt, setAktifSmt] = useState(3);
  const [currentUserName, setCurrentUserName] = useState('');
  const [loading, setLoading] = useState(true);
  const [nowTs, setNowTs] = useState(() => Date.now());
  const [votingThreadId, setVotingThreadId] = useState(null);

  // Pop-up notif simple yang otomatis menghilang sendiri
  const [autoToast, setAutoToast] = useState('');

  // Konfirmasi hapus komentar sederhana (untuk pemilik komentar & admin)
  const [commentToDelete, setCommentToDelete] = useState(null);
  const [deletingComment, setDeletingComment] = useState(false);

  // Cadangan lokal per thread: { [threadId]: { commentId, emails: [userEmail] } }
  const [localAgrees, setLocalAgrees] = useState(() => {
    try {
      const raw = localStorage.getItem(LOCAL_AGREES_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });

  // Filter & Sort
  const [filterKategori, setFilterKategori] = useState('Semua');
  const [filterSemester, setFilterSemester] = useState('Semua');
  const [filterMatkul, setFilterMatkul] = useState('Semua');
  const [onlyMyThreads, setOnlyMyThreads] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState('terbaru');

  // Form Buat Thread Baru (Muat draft otomatis dari localStorage)
  const initialDraft = useMemo(() => {
    try {
      const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }, []);

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newKategori, setNewKategori] = useState(initialDraft?.kategori || 'Kisi-Kisi');
  const [newSemester, setNewSemester] = useState(initialDraft?.semester || 3);
  const [newMatkul, setNewMatkul] = useState(initialDraft?.matkul || 'Umum');
  const [newJudul, setNewJudul] = useState(initialDraft?.judul || '');
  const [newKonten, setNewKonten] = useState(initialDraft?.konten || '');
  const [newLink, setNewLink] = useState(initialDraft?.link || '');
  const [submitting, setSubmitting] = useState(false);

  // State Edit Thread
  const [editingThreadId, setEditingThreadId] = useState(null);
  const [editJudul, setEditJudul] = useState('');
  const [editKonten, setEditKonten] = useState('');
  const [editLink, setEditLink] = useState('');

  // State Edit Komentar Sendiri (<=10 menit edit penuh; >10 menit tambah dengan "[edit] : ")
  const [editingCommentId, setEditingCommentId] = useState(null);
  const [editCommentMode, setEditCommentMode] = useState('full');
  const [editCommentText, setEditCommentText] = useState('');
  const [savingCommentEdit, setSavingCommentEdit] = useState(false);

  // State Modal Detail Thread & Reply Antar Komentar
  const [activeThreadId, setActiveThreadId] = useState(null);
  const [commentInputs, setCommentInputs] = useState({});
  const [replyToComment, setReplyToComment] = useState(null);
  const [highlightedCommentId, setHighlightedCommentId] = useState(null);
  const [sendingCommentId, setSendingCommentId] = useState(null);
  const modalCommentInputRef = useRef(null);
  const commentRefs = useRef({});

  const hasDraft = Boolean(newJudul.trim() || newKonten.trim() || newLink.trim());

  const triggerAutoToast = (msg) => {
    setAutoToast(msg);
  };

  // Auto-dismiss pop-up notifikasi setelah 2.5 detik
  useEffect(() => {
    if (!autoToast) return;
    const timer = setTimeout(() => {
      setAutoToast('');
    }, 2500);
    return () => clearTimeout(timer);
  }, [autoToast]);

  // Perbarui jam setiap 15 detik agar batas edit 10 menit komentar berjalan real-time
  useEffect(() => {
    const timer = setInterval(() => setNowTs(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);

  // Paksa Service Worker PWA memeriksa update terbaru
  useEffect(() => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker
        .getRegistrations()
        .then((regs) => {
          regs.forEach((reg) => reg.update().catch(() => {}));
        })
        .catch(() => {});
    }
  }, []);

  // Hitung pemenang "Paling Pas" berdasarkan total user yang klik Setuju terbanyak per thread
  const topCommentIdByThread = useMemo(() => {
    const grouped = {};
    comments.forEach((c) => {
      const tid = String(c.thread_id);
      if (!grouped[tid]) grouped[tid] = [];
      grouped[tid].push(c);
    });

    const winners = {};
    Object.entries(grouped).forEach(([tid, list]) => {
      let bestId = null;
      let bestScore = 0;

      const sortedChrono = [...list].sort(
        (a, b) => new Date(a.created_at) - new Date(b.created_at)
      );

      sortedChrono.forEach((c) => {
        const count = normalizeAgreeEmails(c, localAgrees).length;
        if (count > bestScore) {
          bestScore = count;
          bestId = c.id;
        }
      });

      if (bestScore > 0 && bestId !== null) {
        winners[tid] = bestId;
      }
    });

    return winners;
  }, [comments, localAgrees]);

  // Auto-save draft ke localStorage setiap kali input form berubah
  useEffect(() => {
    try {
      if (newJudul.trim() || newKonten.trim() || newLink.trim()) {
        localStorage.setItem(
          DRAFT_STORAGE_KEY,
          JSON.stringify({
            kategori: newKategori,
            semester: newSemester,
            matkul: newMatkul,
            judul: newJudul,
            konten: newKonten,
            link: newLink,
          })
        );
      } else {
        localStorage.removeItem(DRAFT_STORAGE_KEY);
      }
    } catch {
      // Abaikan jika storage penuh/diblokir
    }
  }, [newKategori, newSemester, newMatkul, newJudul, newKonten, newLink]);

  const handleClearDraft = () => {
    setNewJudul('');
    setNewKonten('');
    setNewLink('');
    setNewMatkul('Umum');
    setNewSemester(aktifSmt);
    localStorage.removeItem(DRAFT_STORAGE_KEY);
  };

  const closeThreadModal = () => {
    setActiveThreadId(null);
    setEditingThreadId(null);
    setEditingCommentId(null);
    setEditCommentText('');
    setReplyToComment(null);
    setHighlightedCommentId(null);
    setCommentToDelete(null);
  };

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
      if (!initialDraft?.semester) {
        setNewSemester((prev) => (list.includes(Number(prev)) ? prev : aktif));
      }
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

  // Buka otomatis modal thread yang diklik dari widget Beranda
  useEffect(() => {
    if (!focusedThreadId || loading) return;
    setActiveThreadId(focusedThreadId);
    setEditingThreadId(null);
    setEditingCommentId(null);
    setReplyToComment(null);
    if (onClearFocusedThread) onClearFocusedThread();
  }, [focusedThreadId, loading]);

  // Tutup pop-up/modal dengan tombol Escape
  useEffect(() => {
    if (!activeThreadId && !commentToDelete) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (commentToDelete) {
          setCommentToDelete(null);
        } else if (editingCommentId) {
          setEditingCommentId(null);
          setEditCommentText('');
        } else if (replyToComment) {
          setReplyToComment(null);
        } else {
          closeThreadModal();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeThreadId, replyToComment, editingCommentId, commentToDelete]);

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

  const myThreadsCount = useMemo(() => {
    if (isGuest) return 0;
    return threads.filter((t) => t.author_email?.trim().toLowerCase() === normalizedUserEmail).length;
  }, [threads, normalizedUserEmail, isGuest]);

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

    const linkCheck = validateThirdPartyMediaUrl(newLink);
    if (!linkCheck.valid) {
      return showAlert(linkCheck.error, 'error');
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
        link_lampiran: linkCheck.url,
        upvotes: [userEmail],
        is_locked: false,
      },
    ]);
    setSubmitting(false);

    if (error) return showAlert('Gagal membuat postingan: ' + error.message, 'error');

    handleClearDraft();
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

    const linkCheck = validateThirdPartyMediaUrl(editLink);
    if (!linkCheck.valid) {
      return showAlert(linkCheck.error, 'error');
    }

    const { error } = await supabase
      .from('forum_threads')
      .update({
        judul: editJudul.trim(),
        konten: editKonten.trim(),
        link_lampiran: linkCheck.url,
      })
      .eq('id', threadId);

    if (error) return showAlert('Gagal memperbarui thread: ' + error.message, 'error');
    setEditingThreadId(null);
    fetchForumData();
    showAlert('Perubahan postingan berhasil disimpan!', 'sukses');
  };

  const handleToggleUpvote = async (e, thread) => {
    e?.stopPropagation();
    if (isGuest) {
      return requireLogin?.('forum', 'Silakan login untuk memberikan upvote pada thread.');
    }

    const currentUpvotes = Array.isArray(thread.upvotes) ? thread.upvotes : [];
    const hasVoted = currentUpvotes.includes(userEmail);
    const nextUpvotes = hasVoted
      ? currentUpvotes.filter((em) => em !== userEmail)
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
      if (activeThreadId === thread.id) {
        closeThreadModal();
      }
      fetchForumData();
    });
  };

  const handleOpenThreadModal = (thread, autoFocusReply = false) => {
    setActiveThreadId(thread.id);
    setEditingThreadId(null);
    setEditingCommentId(null);
    setEditCommentText('');
    setReplyToComment(null);
    if (autoFocusReply) {
      if (isGuest) {
        closeThreadModal();
        return requireLogin?.('forum', 'Silakan login terlebih dahulu untuk menulis komentar.');
      }
      setTimeout(() => {
        modalCommentInputRef.current?.focus();
      }, 80);
    }
  };

  const handleSelectReplyComment = (comment) => {
    if (isGuest) {
      closeThreadModal();
      return requireLogin?.('forum', 'Silakan login terlebih dahulu untuk membalas komentar.');
    }
    setReplyToComment(comment);
    setTimeout(() => {
      modalCommentInputRef.current?.focus();
    }, 50);
  };

  const handleJumpToComment = (commentId) => {
    const el = commentRefs.current[commentId];
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightedCommentId(commentId);
    setTimeout(() => {
      setHighlightedCommentId((prev) => (prev === commentId ? null : prev));
    }, 1600);
  };

  // Voting Setuju: 1 user hanya bisa pilih 1 opini per thread + anti spam click
  const handleToggleAgree = async (e, targetComment, thread) => {
    e?.stopPropagation();
    if (isGuest) {
      closeThreadModal();
      return requireLogin?.('forum', 'Silakan login untuk menyetujui opini ini.');
    }

    if (votingThreadId === thread.id) return;
    setVotingThreadId(thread.id);

    try {
      const targetAgrees = normalizeAgreeEmails(targetComment, localAgrees);
      const alreadyAgreedHere = targetAgrees.includes(normalizedUserEmail);
      const nextSelectedId = alreadyAgreedHere ? null : targetComment.id;

      setLocalAgrees((prev) => {
        const updated = { ...prev };
        if (nextSelectedId !== null) {
          updated[String(thread.id)] = {
            commentId: nextSelectedId,
            emails: [normalizedUserEmail],
          };
        } else {
          delete updated[String(thread.id)];
        }
        try {
          localStorage.setItem(LOCAL_AGREES_KEY, JSON.stringify(updated));
        } catch {
          // Abaikan jika storage diblokir
        }
        return updated;
      });

      const threadCommentsList = comments.filter((c) => c.thread_id === thread.id);
      const updatesToPersist = [];

      const nextCommentsState = comments.map((c) => {
        if (c.thread_id !== thread.id) return c;
        const currentList = normalizeAgreeEmails(c, localAgrees);
        const withoutMe = currentList.filter((em) => em !== normalizedUserEmail);
        const updatedList =
          c.id === nextSelectedId ? [...withoutMe, normalizedUserEmail] : withoutMe;

        if (
          updatedList.length !== currentList.length ||
          updatedList.some((v, idx) => v !== currentList[idx])
        ) {
          updatesToPersist.push({ id: c.id, agrees: updatedList });
        }

        return { ...c, agrees: updatedList };
      });

      setComments(nextCommentsState);

      let hasDbError = false;
      for (const item of updatesToPersist) {
        const { error } = await supabase
          .from('forum_comments')
          .update({ agrees: item.agrees })
          .eq('id', item.id);
        if (error) {
          hasDbError = true;
        }
      }

      if (!hasDbError && threadCommentsList.length > 0) {
        await fetchForumData();
      }
    } finally {
      setVotingThreadId(null);
    }
  };

  // Mulai edit penuh (<= 10 menit) atau tambah catatan "[edit] : " (> 10 menit)
  const startEditComment = (comment) => {
    const createdTime = new Date(comment.created_at).getTime();
    const isWithin10Min = Date.now() - createdTime <= EDIT_WINDOW_MS;

    setEditingCommentId(comment.id);
    if (isWithin10Min) {
      setEditCommentMode('full');
      setEditCommentText(comment.konten || '');
    } else {
      setEditCommentMode('append');
      setEditCommentText('');
    }
  };

  const cancelEditComment = () => {
    setEditingCommentId(null);
    setEditCommentText('');
  };

  const handleSaveEditComment = async (comment) => {
    const trimmed = editCommentText.trim();
    if (!trimmed) {
      return showAlert('Teks komentar tidak boleh kosong!', 'error');
    }

    const createdTime = new Date(comment.created_at).getTime();
    const stillWithin10Min = Date.now() - createdTime <= EDIT_WINDOW_MS;

    let finalContent = trimmed;
    if (editCommentMode === 'append' || !stillWithin10Min) {
      finalContent = `${comment.konten}\n[edit] : ${trimmed}`;
    }

    setSavingCommentEdit(true);
    const { error } = await supabase
      .from('forum_comments')
      .update({ konten: finalContent })
      .eq('id', comment.id);
    setSavingCommentEdit(false);

    if (error) {
      return showAlert('Gagal menyimpan komentar: ' + error.message, 'error');
    }

    setComments((prev) =>
      prev.map((c) => (c.id === comment.id ? { ...c, konten: finalContent } : c))
    );
    cancelEditComment();
    fetchForumData();
    triggerAutoToast('Komentar berhasil diedit');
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
        parent_id: replyToComment?.id || null,
        author_email: userEmail,
        author_name: currentUserName || userEmail.split('@')[0],
        konten: text,
        agrees: [],
      },
    ]);
    setSendingCommentId(null);

    if (error) return showAlert('Gagal mengirim balasan: ' + error.message, 'error');
    setCommentInputs((prev) => ({ ...prev, [thread.id]: '' }));
    setReplyToComment(null);
    fetchForumData();
  };

  // Buka pop-up konfirmasi hapus komentar
  const handleRequestDeleteComment = (comment) => {
    setCommentToDelete(comment);
  };

  // Eksekusi hapus komentar setelah dikonfirmasi
  const handleConfirmDeleteComment = async () => {
    if (!commentToDelete || deletingComment) return;
    const targetId = commentToDelete.id;

    setDeletingComment(true);
    const { error } = await supabase.from('forum_comments').delete().eq('id', targetId);
    setDeletingComment(false);

    if (error) {
      setCommentToDelete(null);
      return showAlert('Gagal menghapus komentar: ' + error.message, 'error');
    }

    setComments((prev) => prev.filter((c) => c.id !== targetId));
    if (replyToComment?.id === targetId) {
      setReplyToComment(null);
    }
    if (editingCommentId === targetId) {
      cancelEditComment();
    }
    setCommentToDelete(null);
    fetchForumData();
    triggerAutoToast('Komentar dihapus');
  };

  const filteredThreads = threads
    .filter((t) => {
      if (onlyMyThreads && !isGuest) {
        if (t.author_email?.trim().toLowerCase() !== normalizedUserEmail) {
          return false;
        }
      }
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

  const activeThread = useMemo(
    () => threads.find((t) => t.id === activeThreadId) || null,
    [threads, activeThreadId]
  );

  // Urutkan komentar: Opini dengan suara Setuju terbanyak ("Paling Pas") di atas, lalu urutan waktu
  const activeThreadComments = useMemo(() => {
    if (!activeThread) return [];
    const winnerId = topCommentIdByThread[String(activeThread.id)] || null;

    return comments
      .filter((c) => c.thread_id === activeThread.id)
      .sort((a, b) => {
        const aIsTop = winnerId !== null && a.id === winnerId;
        const bIsTop = winnerId !== null && b.id === winnerId;
        if (aIsTop !== bIsTop) return aIsTop ? -1 : 1;

        const aCount = normalizeAgreeEmails(a, localAgrees).length;
        const bCount = normalizeAgreeEmails(b, localAgrees).length;
        if (bCount !== aCount) return bCount - aCount;

        return new Date(a.created_at) - new Date(b.created_at);
      });
  }, [comments, activeThread, topCommentIdByThread, localAgrees]);

  const activeCommentMap = useMemo(() => {
    const map = {};
    activeThreadComments.forEach((c) => {
      map[c.id] = c;
    });
    return map;
  }, [activeThreadComments]);

  // Pop-up konfirmasi hapus komentar sederhana (pemilik komentar & admin)
  const deleteCommentPopup =
    commentToDelete &&
    createPortal(
      <div
        onClick={() => !deletingComment && setCommentToDelete(null)}
        className="fixed inset-0 z-[10000] bg-black/50 flex items-center justify-center p-4 animate-fade-in"
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="bg-white rounded-2xl shadow-xl border border-gray-200 w-full max-w-sm p-5 space-y-4"
        >
          <div className="space-y-1.5">
            <h4 className="text-sm font-extrabold text-gray-900">Hapus Komentar?</h4>
            <p className="text-xs text-gray-500 line-clamp-2 bg-gray-50 p-2.5 rounded-xl border border-gray-100">
              "{commentToDelete.konten}"
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={deletingComment}
              onClick={() => setCommentToDelete(null)}
              className="px-3.5 py-1.5 rounded-xl text-xs font-bold bg-gray-100 hover:bg-gray-200 text-gray-700 transition cursor-pointer"
            >
              Batal
            </button>
            <button
              type="button"
              disabled={deletingComment}
              onClick={handleConfirmDeleteComment}
              className="px-3.5 py-1.5 rounded-xl text-xs font-bold bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white transition cursor-pointer"
            >
              {deletingComment ? 'Menghapus...' : 'Hapus'}
            </button>
          </div>
        </div>
      </div>,
      document.body
    );

  // Pop-up notifikasi simple yang otomatis menghilang sendiri
  const toastPopup =
    autoToast &&
    createPortal(
      <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[10001] pointer-events-none animate-fade-in">
        <div className="bg-gray-900 text-white text-xs font-bold px-4 py-2 rounded-full shadow-lg inline-flex items-center gap-1.5">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span>{autoToast}</span>
        </div>
      </div>,
      document.body
    );

  // Render Modal Detail Thread via Portal agar tidak tertindih Navbar atas
  const threadModal =
    activeThread &&
    (() => {
      const upvoteList = Array.isArray(activeThread.upvotes) ? activeThread.upvotes : [];
      const isUpvoted = !isGuest && upvoteList.includes(userEmail);
      const isAuthor =
        !isGuest && activeThread.author_email?.toLowerCase() === normalizedUserEmail;
      const isAuthorAdmin = activeThread.author_email?.toLowerCase() === ADMIN_EMAIL;
      const canManage = isAdmin || isAuthor;
      const isEditing = editingThreadId === activeThread.id;
      const winnerCommentId = topCommentIdByThread[String(activeThread.id)] || null;
      const isVotingLocked = votingThreadId === activeThread.id;
      const authorInfo = resolveAuthorProfile(
        activeThread.author_email,
        activeThread.author_name
      );

      const replyTargetAuthor = replyToComment
        ? resolveAuthorProfile(replyToComment.author_email, replyToComment.author_name)
        : null;

      return createPortal(
        <div
          onClick={closeThreadModal}
          className="fixed inset-0 z-[9999] bg-black/60 backdrop-blur-xs flex items-center justify-center p-2.5 sm:p-6 overflow-y-auto animate-fade-in"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-2xl shadow-2xl border border-gray-200 w-full max-w-2xl max-h-[86vh] flex flex-col overflow-hidden my-auto"
          >
            {/* Top Bar Modal */}
            <div className="px-4 sm:px-5 py-3 bg-gray-50 border-b border-gray-200 flex items-center justify-between gap-2 shrink-0">
              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                {activeThread.is_pinned && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-extrabold bg-amber-100 text-amber-900 px-2 py-0.5 rounded-full">
                    <Pin className="w-3 h-3" />
                    Disematkan
                  </span>
                )}
                {activeThread.is_locked && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-extrabold bg-gray-200 text-gray-800 px-2 py-0.5 rounded-full">
                    <Lock className="w-3 h-3" />
                    Dikunci
                  </span>
                )}
                <span
                  className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${getKategoriStyle(
                    activeThread.kategori
                  )}`}
                >
                  {activeThread.kategori}
                </span>
                <span className="text-[11px] font-extrabold bg-indigo-100 text-indigo-800 px-2.5 py-0.5 rounded-full">
                  SMT {activeThread.semester || 3}
                </span>
                <span className="text-[11px] font-bold bg-gray-200/80 text-gray-700 px-2.5 py-0.5 rounded-full truncate max-w-[140px] sm:max-w-[180px]">
                  {activeThread.matkul || 'Umum'}
                </span>
              </div>

              <button
                type="button"
                onClick={closeThreadModal}
                title="Tutup Modal (Esc)"
                className="px-2.5 py-1.5 rounded-xl bg-white hover:bg-gray-200/70 text-gray-600 hover:text-gray-900 border border-gray-200 text-xs font-bold inline-flex items-center gap-1 transition cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
                <span>Tutup</span>
              </button>
            </div>

            {/* Area Konten Thread + Feed Komentar (Scrollable) */}
            <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
              {/* Postingan Pembuka (OP) */}
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2.5 mb-3">
                  <div className="flex items-center gap-2.5">
                    {authorInfo.avatarUrl ? (
                      <img
                        src={authorInfo.avatarUrl}
                        alt={authorInfo.displayName}
                        className="w-8 h-8 rounded-full object-cover border border-gray-200 shrink-0 bg-white"
                      />
                    ) : (
                      <span className="w-8 h-8 rounded-full bg-blue-100 text-blue-900 text-xs font-extrabold inline-flex items-center justify-center shrink-0">
                        {getInitials(authorInfo.displayName)}
                      </span>
                    )}
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm font-bold text-gray-900">
                          {authorInfo.displayName}
                        </span>
                        {isAuthorAdmin && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] font-extrabold bg-red-100 text-red-700 px-1.5 py-0.2 rounded">
                            <ShieldCheck className="w-3 h-3" />
                            Admin
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] text-gray-400 block">
                        {new Date(activeThread.created_at).toLocaleDateString('id-ID', {
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                  </div>

                  {/* Tombol Aksi Moderasi Admin & Pembuat Thread */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {isAdmin && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleTogglePin(activeThread)}
                          className="text-xs font-bold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 px-2.5 py-1 rounded-lg inline-flex items-center gap-1 transition cursor-pointer"
                        >
                          <Pin className="w-3.5 h-3.5" />
                          <span>{activeThread.is_pinned ? 'Lepas Pin' : 'Pin'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleToggleLock(activeThread)}
                          className="text-xs font-bold text-gray-700 bg-gray-100 hover:bg-gray-200 border border-gray-200 px-2.5 py-1 rounded-lg inline-flex items-center gap-1 transition cursor-pointer"
                        >
                          {activeThread.is_locked ? (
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
                        onClick={() => startEditThread(activeThread)}
                        className="text-xs font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 px-2.5 py-1 rounded-lg inline-flex items-center gap-1 transition cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>Edit</span>
                      </button>
                    )}
                    {canManage && (
                      <button
                        type="button"
                        onClick={() => handleDeleteThread(activeThread)}
                        className="text-xs font-bold text-red-600 bg-red-50 hover:bg-red-100 border border-red-200 px-2.5 py-1 rounded-lg inline-flex items-center gap-1 transition cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Hapus</span>
                      </button>
                    )}
                  </div>
                </div>

                {!isEditing ? (
                  <>
                    <h2 className="text-lg sm:text-xl font-extrabold text-gray-900 leading-snug">
                      {activeThread.judul}
                    </h2>
                    <div className="text-sm text-gray-700 mt-2 whitespace-pre-line leading-relaxed">
                      <FormattedText text={activeThread.konten} maxChars={450} />
                    </div>
                    {activeThread.link_lampiran && <MediaEmbed url={activeThread.link_lampiran} />}
                  </>
                ) : (
                  <div className="mt-2 p-3.5 bg-gray-50 rounded-xl border border-gray-200 space-y-2.5">
                    <input
                      type="text"
                      value={editJudul}
                      onChange={(e) => setEditJudul(e.target.value)}
                      className="w-full px-3 py-1.5 bg-white border border-gray-300 rounded-xl text-sm font-bold"
                      placeholder="Judul postingan..."
                    />
                    <textarea
                      rows="4"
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
                      placeholder="Link lampiran pihak ke-3 (opsional)..."
                    />
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => handleSaveEditThread(activeThread.id)}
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

                {/* Reaction Bar Bawah Postingan Utama (Ikon Api) */}
                <div className="mt-3.5 pt-2.5 border-t border-gray-100 flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={(e) => handleToggleUpvote(e, activeThread)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-extrabold border transition cursor-pointer ${
                      isUpvoted
                        ? 'bg-orange-50 border-orange-300 text-orange-600'
                        : 'bg-gray-50 border-gray-200 text-gray-600 hover:bg-gray-100'
                    }`}
                  >
                    <Flame className={`w-4 h-4 ${isUpvoted ? 'fill-orange-500 text-orange-600' : ''}`} />
                    <span>{upvoteList.length} Menyala</span>
                  </button>

                  <span className="text-xs font-bold text-gray-500 inline-flex items-center gap-1.5 px-2 py-1">
                    <MessageSquare className="w-4 h-4" />
                    <span>{activeThreadComments.length} Komentar</span>
                  </span>
                </div>
              </div>

              {/* Daftar Balasan Ala Discord Chat */}
              <div className="pt-3.5 border-t border-gray-200 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-[11px] font-extrabold uppercase tracking-wider text-gray-500">
                    Diskusi & Balasan ({activeThreadComments.length})
                  </h4>
                  {!isGuest && activeThreadComments.length > 0 && (
                    <span className="text-[10px] text-gray-400">
                      Pilih 1 opini terbaikmu dengan klik Setuju
                    </span>
                  )}
                </div>

                {activeThreadComments.length === 0 ? (
                  <div className="p-4 rounded-xl bg-gray-50 border border-dashed border-gray-200 text-center text-xs text-gray-400">
                    Belum ada jawaban atau komentar di thread ini.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {activeThreadComments.map((c) => {
                      const isCommentOwner =
                        !isGuest && c.author_email?.toLowerCase() === normalizedUserEmail;
                      const canDelComment = isAdmin || isCommentOwner;
                      const isCommentAdmin = c.author_email?.toLowerCase() === ADMIN_EMAIL;
                      const commentAuthor = resolveAuthorProfile(c.author_email, c.author_name);
                      const canReplyComment = !activeThread.is_locked || isAdmin;
                      const isBeingReplied = replyToComment?.id === c.id;
                      const isHighlighted = highlightedCommentId === c.id;
                      const isEditingThisComment = editingCommentId === c.id;

                      const agreeList = normalizeAgreeEmails(c, localAgrees);
                      const agreeCount = agreeList.length;
                      const userAgreedThis = !isGuest && agreeList.includes(normalizedUserEmail);
                      const isTopWinner = winnerCommentId !== null && c.id === winnerCommentId;

                      const elapsedMs = nowTs - new Date(c.created_at).getTime();
                      const isWithinEditWindow = elapsedMs <= EDIT_WINDOW_MS;
                      const remainingMins = Math.max(
                        1,
                        Math.ceil((EDIT_WINDOW_MS - elapsedMs) / 60000)
                      );

                      const parentComment = c.parent_id ? activeCommentMap[c.parent_id] : null;
                      const parentAuthor = parentComment
                        ? resolveAuthorProfile(
                            parentComment.author_email,
                            parentComment.author_name
                          )
                        : null;

                      return (
                        <div
                          key={c.id}
                          ref={(el) => {
                            commentRefs.current[c.id] = el;
                          }}
                          className={`p-3 rounded-xl border transition-all duration-300 text-xs ${
                            isBeingReplied
                              ? 'bg-blue-50/70 border-blue-300 ring-1 ring-blue-200'
                              : isHighlighted
                              ? 'bg-amber-50 border-amber-300 ring-2 ring-amber-200'
                              : isTopWinner
                              ? 'bg-emerald-50/80 border-emerald-300 ring-1 ring-emerald-200'
                              : 'bg-gray-50 hover:bg-gray-100/80 border-gray-200/70'
                          }`}
                        >
                          {/* Badge Paling Pas (Berdasarkan Total User Klik Setuju Terbanyak) */}
                          {isTopWinner && (
                            <div className="mb-2 inline-flex items-center gap-1.5 text-[11px] font-extrabold bg-emerald-600 text-white px-2.5 py-0.5 rounded-md shadow-2xs">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>Paling Pas ({agreeCount} Setuju)</span>
                            </div>
                          )}

                          {/* Kutipan Komentar yang Dibalas (Ala Discord Reply) */}
                          {c.parent_id && (
                            <div className="mb-2 pl-1 flex items-center gap-1.5 text-[11px] text-gray-500">
                              <CornerDownRight className="w-3.5 h-3.5 text-gray-400 shrink-0" />
                              {parentComment ? (
                                <button
                                  type="button"
                                  onClick={() => handleJumpToComment(parentComment.id)}
                                  title="Lihat komentar yang dibalas"
                                  className="px-2 py-0.5 rounded-lg bg-white hover:bg-blue-50 border border-gray-200/90 inline-flex items-center gap-1.5 min-w-0 text-left hover:text-blue-800 transition cursor-pointer"
                                >
                                  {parentAuthor?.avatarUrl ? (
                                    <img
                                      src={parentAuthor.avatarUrl}
                                      alt={parentAuthor.displayName}
                                      className="w-4 h-4 rounded-full object-cover border border-gray-200 shrink-0"
                                    />
                                  ) : (
                                    <span className="w-4 h-4 rounded-full bg-gray-200 text-gray-700 text-[8px] font-extrabold inline-flex items-center justify-center shrink-0">
                                      {getInitials(parentAuthor?.displayName)}
                                    </span>
                                  )}
                                  <span className="font-bold text-gray-700 shrink-0">
                                    @{parentAuthor?.displayName}
                                  </span>
                                  <span className="truncate text-gray-500">
                                    {parentComment.konten}
                                  </span>
                                </button>
                              ) : (
                                <span className="italic text-gray-400">
                                  Komentar asli telah dihapus
                                </span>
                              )}
                            </div>
                          )}

                          <div className="flex items-start gap-2.5">
                            {commentAuthor.avatarUrl ? (
                              <img
                                src={commentAuthor.avatarUrl}
                                alt={commentAuthor.displayName}
                                className="w-7 h-7 rounded-full object-cover border border-gray-200 shrink-0 mt-0.5 bg-white"
                              />
                            ) : (
                              <span className="w-7 h-7 rounded-full bg-blue-100 text-blue-900 text-[10px] font-extrabold inline-flex items-center justify-center shrink-0 mt-0.5">
                                {getInitials(commentAuthor.displayName)}
                              </span>
                            )}

                            <div className="flex-1 min-w-0">
                              {/* Header Pengirim Komentar */}
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-bold text-gray-800">
                                  {commentAuthor.displayName}
                                </span>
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
                              </div>

                              {/* Isi Komentar atau Form Edit */}
                              {!isEditingThisComment ? (
                                <div className="text-gray-700 mt-1 whitespace-pre-line leading-relaxed break-words">
                                  <FormattedText text={c.konten} maxChars={240} />
                                </div>
                              ) : (
                                <div className="mt-2 p-2.5 bg-white rounded-xl border border-blue-200 space-y-2">
                                  {editCommentMode === 'append' && (
                                    <div className="p-2 rounded-lg bg-gray-50 border border-gray-200 text-[11px] text-gray-500 whitespace-pre-line">
                                      <span className="font-bold text-gray-700 block mb-0.5">
                                        Komentar awal:
                                      </span>
                                      {c.konten}
                                    </div>
                                  )}

                                  <textarea
                                    rows="3"
                                    value={editCommentText}
                                    onChange={(e) => setEditCommentText(e.target.value)}
                                    placeholder={
                                      editCommentMode === 'full'
                                        ? 'Edit isi komentarmu...'
                                        : 'Tulis editanmu (otomatis ditambahkan sebagai [edit] : )...'
                                    }
                                    className="w-full p-2.5 bg-gray-50 focus:bg-white border border-gray-300 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
                                  />

                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="text-[10px] text-gray-500">
                                      {editCommentMode === 'full'
                                        ? `Edit penuh (${remainingMins} menit tersisa)`
                                        : 'Akan ditambahkan dengan format [edit] : '}
                                    </span>
                                    <div className="flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        disabled={savingCommentEdit}
                                        onClick={() => handleSaveEditComment(c)}
                                        className="px-2.5 py-1 rounded-lg bg-blue-800 hover:bg-blue-900 disabled:opacity-60 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                                      >
                                        <Check className="w-3 h-3" />
                                        <span>{savingCommentEdit ? 'Menyimpan...' : 'Simpan'}</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={cancelEditComment}
                                        className="px-2.5 py-1 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                                      >
                                        <X className="w-3 h-3" />
                                        <span>Batal</span>
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              )}

                              {/* Baris Tombol Aksi di Bawah Komentar (Responsif untuk Mobile & PWA) */}
                              {!isEditingThisComment && (
                                <div className="mt-2.5 pt-2 border-t border-gray-200/60 flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={isVotingLocked}
                                    onClick={(e) => handleToggleAgree(e, c, activeThread)}
                                    title={
                                      userAgreedThis
                                        ? 'Batalkan persetujuanmu pada opini ini'
                                        : 'Setujui opini ini (1 pilihan per thread)'
                                    }
                                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 border transition cursor-pointer shrink-0 disabled:opacity-60 disabled:cursor-not-allowed ${
                                      userAgreedThis
                                        ? 'bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700 shadow-2xs'
                                        : 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                                    }`}
                                  >
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    <span>
                                      {userAgreedThis ? 'Disetujui' : 'Setuju'} ({agreeCount})
                                    </span>
                                  </button>

                                  {canReplyComment && (
                                    <button
                                      type="button"
                                      onClick={() => handleSelectReplyComment(c)}
                                      className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 inline-flex items-center gap-1 transition cursor-pointer shrink-0"
                                    >
                                      <Reply className="w-3.5 h-3.5" />
                                      <span>Balas</span>
                                    </button>
                                  )}

                                  {isCommentOwner && (
                                    <button
                                      type="button"
                                      onClick={() => startEditComment(c)}
                                      title={
                                        isWithinEditWindow
                                          ? `Edit komentar (sisa ${remainingMins} menit)`
                                          : 'Edit komentar (ditambahkan sebagai [edit] : )'
                                      }
                                      className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 inline-flex items-center gap-1 transition cursor-pointer shrink-0"
                                    >
                                      <Edit3 className="w-3.5 h-3.5" />
                                      <span>
                                        {isWithinEditWindow ? `Edit (${remainingMins}m)` : 'Edit'}
                                      </span>
                                    </button>
                                  )}

                                  {canDelComment && (
                                    <button
                                      type="button"
                                      onClick={() => handleRequestDeleteComment(c)}
                                      className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 inline-flex items-center gap-1 transition cursor-pointer shrink-0"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                      <span>Hapus</span>
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* Sticky Input Balasan di Bagian Bawah Modal */}
            <div className="px-4 sm:px-5 py-3 bg-gray-50 border-t border-gray-200 shrink-0">
              {isGuest ? (
                <div className="p-2.5 bg-blue-50 border border-blue-200 rounded-xl text-xs text-blue-900 font-semibold flex items-center justify-between gap-2">
                  <span>Login dengan akun mahasiswa untuk ikut membalas diskusi ini.</span>
                  <button
                    type="button"
                    onClick={() => {
                      closeThreadModal();
                      requireLogin?.('forum');
                    }}
                    className="bg-blue-900 hover:bg-blue-950 text-white px-3.5 py-1.5 rounded-lg font-bold shrink-0 transition cursor-pointer"
                  >
                    Masuk
                  </button>
                </div>
              ) : activeThread.is_locked && !isAdmin ? (
                <div className="p-2 bg-gray-200/70 rounded-xl text-xs text-gray-600 font-semibold flex items-center justify-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-gray-500" />
                  <span>Komentar untuk thread ini telah dikunci oleh Admin.</span>
                </div>
              ) : (
                <div className="space-y-2">
                  {/* Banner Target Reply Komentar (Ala Discord) */}
                  {replyToComment && (
                    <div className="px-3 py-1.5 bg-blue-50 border border-blue-200 rounded-xl flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-1.5 min-w-0 text-blue-900">
                        <CornerDownRight className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                        <span className="shrink-0">
                          Membalas <b>@{replyTargetAuthor?.displayName}</b>:
                        </span>
                        <span className="truncate text-blue-700/80">{replyToComment.konten}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setReplyToComment(null)}
                        title="Batalkan balasan komentar"
                        className="px-2 py-0.5 rounded-lg bg-white hover:bg-blue-100 text-blue-700 border border-blue-200 font-bold inline-flex items-center gap-1 transition cursor-pointer shrink-0"
                      >
                        <X className="w-3 h-3" />
                        <span>Batal</span>
                      </button>
                    </div>
                  )}

                  <form onSubmit={(e) => handleAddComment(e, activeThread)} className="flex gap-2">
                    <input
                      ref={modalCommentInputRef}
                      type="text"
                      value={commentInputs[activeThread.id] || ''}
                      onChange={(e) =>
                        setCommentInputs((prev) => ({
                          ...prev,
                          [activeThread.id]: e.target.value,
                        }))
                      }
                      placeholder={
                        replyToComment
                          ? `Tulis balasan untuk @${replyTargetAuthor?.displayName}...`
                          : activeThread.is_locked
                          ? 'Thread dikunci (hanya Admin yang bisa membalas)...'
                          : 'Tulis jawaban, catatan, atau @nickname...'
                      }
                      className="flex-1 min-w-0 px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    <button
                      type="submit"
                      disabled={sendingCommentId === activeThread.id}
                      className="bg-blue-800 hover:bg-blue-900 disabled:opacity-60 text-white font-bold px-3.5 sm:px-4 py-2 rounded-xl text-xs inline-flex items-center gap-1.5 transition cursor-pointer shrink-0"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>{sendingCommentId === activeThread.id ? 'Mengirim...' : 'Kirim'}</span>
                    </button>
                  </form>
                </div>
              )}
            </div>
          </div>
        </div>,
        document.body
      );
    })();

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Header & Tombol Buat Postingan */}
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5 sm:p-6">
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
            <span>
              {showCreateForm
                ? 'Tutup Form'
                : hasDraft && !isGuest
                ? 'Lanjutkan Draft Thread'
                : 'Buat Thread Baru'}
            </span>
          </button>
        </div>

        {/* Form Buat Thread Baru */}
        {showCreateForm && !isGuest && (
          <form
            onSubmit={handleCreateThread}
            className="mt-5 p-5 bg-gray-50 rounded-2xl border border-gray-200 space-y-4 animate-fade-in"
          >
            {/* Indikator Draft Otomatis */}
            {hasDraft && (
              <div className="px-3.5 py-2 bg-amber-50 border border-amber-200 rounded-xl flex items-center justify-between gap-2 text-xs">
                <span className="text-amber-900 font-semibold">
                  Draft otomatis tersimpan di perangkatmu.
                </span>
                <button
                  type="button"
                  onClick={handleClearDraft}
                  className="px-2.5 py-1 rounded-lg bg-white hover:bg-amber-100 text-amber-900 border border-amber-300 font-bold inline-flex items-center gap-1 transition cursor-pointer shrink-0"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Reset Draft</span>
                </button>
              </div>
            )}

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
                placeholder="Tulis poin-poin kisi-kisi, rangkuman, atau pertanyaanmu di sini... (tautan https:// dan @nickname otomatis terdeteksi)"
                className="w-full p-3.5 bg-white border border-gray-300 rounded-xl text-sm"
              />
            </div>

            {/* Lampiran Media Pihak Ke-3 (Tanpa Upload ke Supabase) */}
            <div className="p-4 bg-white rounded-xl border border-gray-200 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-bold text-gray-800 flex items-center gap-1.5">
                  <UploadCloud className="w-4 h-4 text-blue-700" />
                  <span>Lampiran Foto, Video, atau Dokumen Eksternal (Opsional)</span>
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
                  File tidak disimpan di server portal. Upload dulu ke salah satu platform pihak
                  ke-3 di bawah, lalu tempel link-nya:
                </p>
                <div className="flex flex-wrap gap-2">
                  {UPLOAD_PLATFORMS.map((plat) => (
                    <a
                      key={plat.name}
                      href={plat.url}
                      target="_blank"
                      rel="noreferrer"
                      className={`px-3 py-1.5 rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer ${plat.badgeCls}`}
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

              {newLink.trim() && validateThirdPartyMediaUrl(newLink).valid && (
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
        <div className="mt-4 pt-3.5 border-t border-gray-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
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

            {!isGuest && (
              <button
                type="button"
                onClick={() => setOnlyMyThreads((prev) => !prev)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 border transition cursor-pointer ${
                  onlyMyThreads
                    ? 'bg-indigo-700 text-white border-indigo-700 shadow-sm'
                    : 'bg-indigo-50 text-indigo-800 border-indigo-200 hover:bg-indigo-100'
                }`}
              >
                <UserCheck className="w-3.5 h-3.5" />
                <span>Thread Saya ({myThreadsCount})</span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={filterSemester}
              onChange={(e) => {
                setFilterSemester(e.target.value);
                setFilterMatkul('Semua');
              }}
              className="px-3 py-1.5 bg-gray-50 border border-gray-200 rounded-xl text-xs font-bold text-indigo-900 cursor-pointer"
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
              className="px-3 py-1.5 bg-gray-50 border border-gray-200 rounded-xl text-xs font-bold text-gray-700 max-w-[175px] cursor-pointer"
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

            <div className="relative flex-1 sm:w-44">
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

      {/* GRID KARTU THREAD RINGKAS ALA DISCORD FORUM */}
      {loading ? (
        <div className="bg-white rounded-2xl p-8 text-center text-sm text-gray-400">
          Memuat diskusi kelas...
        </div>
      ) : filteredThreads.length === 0 ? (
        <div className="bg-white rounded-2xl p-10 text-center border-2 border-dashed border-gray-200 text-sm text-gray-500">
          Belum ada postingan untuk filter ini. Jadilah yang pertama berbagi catatan atau kisi-kisi!
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {filteredThreads.map((thread) => {
            const upvoteList = Array.isArray(thread.upvotes) ? thread.upvotes : [];
            const isUpvoted = !isGuest && upvoteList.includes(userEmail);
            const threadComments = comments.filter((c) => c.thread_id === thread.id);
            const hasPicked = Boolean(topCommentIdByThread[String(thread.id)]);
            const isAuthorAdmin = thread.author_email?.toLowerCase() === ADMIN_EMAIL;
            const authorInfo = resolveAuthorProfile(thread.author_email, thread.author_name);

            const isLongCardText = thread.konten.length > 95 || thread.konten.split('\n').length > 2;
            const cardSnippet = isLongCardText
              ? thread.konten.split('\n').slice(0, 2).join(' ').slice(0, 95).trimEnd()
              : thread.konten;

            return (
              <div
                key={thread.id}
                onClick={() => handleOpenThreadModal(thread, false)}
                className={`group bg-white rounded-xl border p-3.5 flex flex-col justify-between transition-all duration-150 cursor-pointer hover:-translate-y-0.5 hover:shadow-md ${
                  thread.is_pinned
                    ? 'border-amber-300 ring-1 ring-amber-200/80 hover:border-amber-400'
                    : 'border-gray-200/90 hover:border-blue-400'
                }`}
              >
                <div>
                  {/* Baris Tag / Forum Pills Compact */}
                  <div className="flex flex-wrap items-center gap-1 mb-2">
                    {thread.is_pinned && (
                      <span className="inline-flex items-center gap-0.5 text-[10px] font-extrabold bg-amber-100 text-amber-900 px-1.5 py-0.5 rounded">
                        <Pin className="w-2.5 h-2.5" />
                        Pin
                      </span>
                    )}
                    {hasPicked && (
                      <span className="inline-flex items-center gap-0.5 text-[10px] font-extrabold bg-emerald-100 text-emerald-800 border border-emerald-200 px-1.5 py-0.5 rounded">
                        <CheckCircle2 className="w-2.5 h-2.5" />
                        Paling Pas
                      </span>
                    )}
                    {thread.is_locked && (
                      <span className="inline-flex items-center gap-0.5 text-[10px] font-extrabold bg-gray-200 text-gray-700 px-1.5 py-0.5 rounded">
                        <Lock className="w-2.5 h-2.5" />
                        Kunci
                      </span>
                    )}
                    <span
                      className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${getKategoriStyle(
                        thread.kategori
                      )}`}
                    >
                      {thread.kategori}
                    </span>
                    <span className="text-[10px] font-extrabold bg-indigo-50 text-indigo-800 border border-indigo-200 px-1.5 py-0.5 rounded">
                      SMT {thread.semester || 3}
                    </span>
                    <span className="text-[10px] font-bold bg-gray-100 text-gray-700 px-1.5 py-0.5 rounded truncate max-w-[115px]">
                      {thread.matkul || 'Umum'}
                    </span>
                  </div>

                  {/* Isi Utama Kartu + Thumbnail Media Kanan */}
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="min-w-0 flex-1">
                      <h3 className="text-sm font-extrabold text-gray-900 group-hover:text-blue-900 transition line-clamp-2 leading-snug">
                        {thread.judul}
                      </h3>

                      {/* Info Pembuat Thread */}
                      <div className="flex items-center gap-1.5 mt-1.5">
                        {authorInfo.avatarUrl ? (
                          <img
                            src={authorInfo.avatarUrl}
                            alt={authorInfo.displayName}
                            className="w-4 h-4 rounded-full object-cover border border-gray-200 shrink-0 bg-white"
                          />
                        ) : (
                          <span className="w-4 h-4 rounded-full bg-blue-100 text-blue-900 text-[8px] font-extrabold inline-flex items-center justify-center shrink-0">
                            {getInitials(authorInfo.displayName)}
                          </span>
                        )}
                        <span className="text-[11px] font-bold text-gray-700 truncate">
                          {authorInfo.displayName}
                        </span>
                        {isAuthorAdmin && (
                          <ShieldCheck
                            className="w-3 h-3 text-red-600 shrink-0"
                            title="Admin SIFP013"
                          />
                        )}
                        <span className="text-[10px] text-gray-400 shrink-0">
                          • {formatTimeShort(thread.created_at)}
                        </span>
                      </div>

                      {/* Cuplikan Konten Ringkas dengan "selengkapnya...." */}
                      <p className="text-[11px] text-gray-600 mt-1.5 leading-relaxed">
                        {cardSnippet}
                        {isLongCardText && (
                          <span className="ml-1 font-bold text-blue-700 group-hover:underline">
                            selengkapnya....
                          </span>
                        )}
                      </p>
                    </div>

                    {/* Thumbnail Preview Media Mini */}
                    {thread.link_lampiran && <CardMediaThumbnail url={thread.link_lampiran} />}
                  </div>
                </div>

                {/* Footer Kartu: Reaction Api + Komentar + Tombol Balas & Buka */}
                <div className="mt-3 pt-2.5 border-t border-gray-100 flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={(e) => handleToggleUpvote(e, thread)}
                      title="Menyala / Upvote"
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-extrabold border transition cursor-pointer ${
                        isUpvoted
                          ? 'bg-orange-50 border-orange-300 text-orange-600'
                          : 'bg-gray-50 border-gray-200 text-gray-600 hover:bg-gray-100'
                      }`}
                    >
                      <Flame
                        className={`w-3.5 h-3.5 ${
                          isUpvoted ? 'fill-orange-500 text-orange-600' : ''
                        }`}
                      />
                      <span>{upvoteList.length}</span>
                    </button>

                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-bold bg-gray-50 text-gray-600 border border-gray-200/80">
                      <MessageSquare className="w-3 h-3 text-gray-500" />
                      <span>{threadComments.length}</span>
                    </span>
                  </div>

                  <div className="flex items-center gap-1">
                    {(!thread.is_locked || isAdmin) && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenThreadModal(thread, true);
                        }}
                        className="text-[11px] font-bold text-blue-700 hover:text-white bg-blue-50 hover:bg-blue-800 border border-blue-200 hover:border-blue-800 px-2 py-0.5 rounded-lg inline-flex items-center gap-1 transition cursor-pointer"
                      >
                        <Reply className="w-3 h-3" />
                        <span>Balas</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenThreadModal(thread, false);
                      }}
                      className="text-[11px] font-bold text-gray-700 hover:text-blue-900 bg-gray-100 hover:bg-gray-200/80 border border-gray-200 px-2 py-0.5 rounded-lg inline-flex items-center gap-0.5 transition cursor-pointer"
                    >
                      <span>Buka</span>
                      <ChevronRight className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modal Detail Thread, Konfirmasi Hapus, & Toast Otomatis */}
      {threadModal}
      {deleteCommentPopup}
      {toastPopup}
    </div>
  );
}