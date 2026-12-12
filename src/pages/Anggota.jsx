import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import SafeAvatar from '../components/SafeAvatar';
import { usePortalData } from '../context/PortalContext';
import {
  PORTAL_EVENTS,
  copyToClipboard,
  createDebouncedFn,
  onPortalEvent,
  readSecureStorageJson,
  removeStorageKey,
  sanitizeAvatarUrl,
  sanitizePlainText,
  writeSecureStorageJson,
} from '../utils/portalUtils';
import {
  Users,
  Award,
  Search,
  X,
  CheckCircle2,
  RotateCcw,
  Copy,
  Check,
} from 'lucide-react';

const ANGGOTA_CACHE_KEY = 'sifp013_anggota_cache_v4';
const LEGACY_ANGGOTA_CACHE_KEY = 'sifp013_anggota_cache_v3';
const MAHASISWA_PUBLIC_COLUMNS =
  'id, no, nim, nama, username, nickname, avatar_url, userId';

function isInternalClassMember(row) {
  if (!row || typeof row !== 'object') return false;
  const nimStr = String(row.nim ?? '').trim().toUpperCase();
  if (nimStr.startsWith('EXT-')) return false;
  return Boolean(String(row.nama || '').trim());
}

// Minimalisasi data UU PDP: hanya simpan atribut direktori publik (tanpa email/userId mentah)
function normalizeMemberRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const nama = sanitizePlainText(row.nama || '', { maxLen: 140 });
  if (!nama) return null;

  const nim = sanitizePlainText(row.nim ?? '', { maxLen: 40 });
  const rawId = row.id ?? (nim || nama);
  const parsedNo = Number(row.no);

  return {
    id: String(rawId),
    no: Number.isFinite(parsedNo) && parsedNo > 0 ? parsedNo : null,
    nim,
    nama,
    username: sanitizePlainText(row.username || '', { maxLen: 50 }),
    nickname: sanitizePlainText(row.nickname || '', { maxLen: 50 }),
    avatar_url: sanitizeAvatarUrl(row.avatar_url),
    hasAccount: Boolean(
      typeof row.hasAccount === 'boolean' ? row.hasAccount : String(row.userId || '').trim()
    ),
  };
}

function normalizePengurusRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const nama = sanitizePlainText(row.nama || '', { maxLen: 140 });
  if (!nama) return null;
  return {
    jabatan: sanitizePlainText(row.jabatan || 'Pengurus', { maxLen: 80 }),
    nama,
  };
}

function readAnggotaCache() {
  removeStorageKey(LEGACY_ANGGOTA_CACHE_KEY);
  const parsed = readSecureStorageJson(ANGGOTA_CACHE_KEY, null);
  if (parsed && typeof parsed === 'object' && Array.isArray(parsed.mahasiswaList)) {
    return {
      mahasiswaList: parsed.mahasiswaList.map(normalizeMemberRow).filter(Boolean),
      pengurusList: Array.isArray(parsed.pengurusList)
        ? parsed.pengurusList.map(normalizePengurusRow).filter(Boolean)
        : [],
    };
  }
  return null;
}

function writeAnggotaCache(mahasiswaList, pengurusList) {
  const cleanMembers = (Array.isArray(mahasiswaList) ? mahasiswaList : [])
    .map(normalizeMemberRow)
    .filter(Boolean);
  const cleanPengurus = (Array.isArray(pengurusList) ? pengurusList : [])
    .map(normalizePengurusRow)
    .filter(Boolean);

  writeSecureStorageJson(ANGGOTA_CACHE_KEY, {
    mahasiswaList: cleanMembers,
    pengurusList: cleanPengurus,
  });
}

function getInitials(name) {
  if (!name) return 'SI';
  const parts = String(name)
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'SI';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase() || 'SI';
}

export default function Anggota({ showAlert }) {
  const portalCtx = usePortalData();
  const aktifSmt = Number(portalCtx?.aktifSmt) || 3;
  const kodeKelas = `${String(aktifSmt).padStart(2, '0')}SIFP013`;

  const initialCache = useMemo(() => readAnggotaCache(), []);
  const [mahasiswaList, setMahasiswaList] = useState(() => initialCache?.mahasiswaList || []);
  const [pengurusList, setPengurusList] = useState(() => initialCache?.pengurusList || []);
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [statusFilter, setStatusFilter] = useState('all');
  const [loading, setLoading] = useState(() => !initialCache && isSupabaseConfigured);
  const [copiedKey, setCopiedKey] = useState('');

  const isMountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const lastFetchRef = useRef(0);
  const pengurusRef = useRef(pengurusList);
  const copyTimerRef = useRef(null);

  useEffect(() => {
    pengurusRef.current = pengurusList;
  }, [pengurusList]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const fetchAnggota = useCallback(async () => {
    if (!isSupabaseConfigured) {
      if (isMountedRef.current) setLoading(false);
      return;
    }

    const seq = ++fetchSeqRef.current;
    lastFetchRef.current = Date.now();

    try {
      const [mhsRes, pengurusRes] = await Promise.all([
        supabase
          .from('mahasiswa')
          .select(MAHASISWA_PUBLIC_COLUMNS)
          .order('no', { ascending: true }),
        supabase
          .from('pengaturan')
          .select('data')
          .eq('id', 'pengurus_kelas')
          .maybeSingle(),
      ]);

      if (!isMountedRef.current || seq !== fetchSeqRef.current) return;

      const internalOnly =
        !mhsRes.error && Array.isArray(mhsRes.data)
          ? mhsRes.data
              .filter(isInternalClassMember)
              .map(normalizeMemberRow)
              .filter(Boolean)
              .sort((a, b) => {
                if (a.no !== null && b.no !== null) return a.no - b.no;
                if (a.no !== null) return -1;
                if (b.no !== null) return 1;
                return a.nama.localeCompare(b.nama, 'id');
              })
          : null;

      const pengurusItems =
        !pengurusRes.error && pengurusRes.data
          ? Array.isArray(pengurusRes.data.data?.items)
            ? pengurusRes.data.data.items.map(normalizePengurusRow).filter(Boolean)
            : []
          : null;

      if (internalOnly) {
        setMahasiswaList(internalOnly);
      }
      if (pengurusItems) {
        setPengurusList(pengurusItems);
      }
      if (internalOnly) {
        writeAnggotaCache(internalOnly, pengurusItems ?? pengurusRef.current);
      }
    } catch {
      // Pertahankan cache terakhir jika terjadi gangguan jaringan
    } finally {
      if (isMountedRef.current && seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    fetchAnggota();

    const debouncedFetch = createDebouncedFn(fetchAnggota, 300);

    const setupChannel = () => {
      if (!isSupabaseConfigured) return null;
      return supabase
        .channel(`public-anggota-realtime-${Date.now()}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'mahasiswa' },
          debouncedFetch
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'pengaturan', filter: 'id=eq.pengurus_kelas' },
          debouncedFetch
        )
        .subscribe();
    };

    let channel = setupChannel();

    const unsubAnggota = onPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED, debouncedFetch);
    const unsubProfil = onPortalEvent(PORTAL_EVENTS.PROFILE_UPDATED, debouncedFetch);

    const handleResume = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastFetchRef.current > 15000) {
        fetchAnggota();
        if (channel) {
          supabase.removeChannel(channel);
          channel = setupChannel();
        }
      }
    };

    const handleStorageSync = (e) => {
      if (e.key === ANGGOTA_CACHE_KEY) {
        const synced = readAnggotaCache();
        if (synced && isMountedRef.current) {
          setMahasiswaList(synced.mahasiswaList);
          setPengurusList(synced.pengurusList);
        }
      }
    };

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('pageshow', handleResume);
    window.addEventListener('storage', handleStorageSync);
    window.addEventListener('sifp013-roster-updated', debouncedFetch);
    window.addEventListener('profil-updated', debouncedFetch);

    return () => {
      debouncedFetch.cancel();
      unsubAnggota();
      unsubProfil();
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('storage', handleStorageSync);
      window.removeEventListener('sifp013-roster-updated', debouncedFetch);
      window.removeEventListener('profil-updated', debouncedFetch);
      if (channel) {
        supabase.removeChannel(channel);
      }
    };
  }, [fetchAnggota]);

  const triggerCopyFeedback = useCallback(
    async (key, text) => {
      if (!text) return;
      const ok = await copyToClipboard(text);
      if (!ok) {
        showAlert?.('Gagal menyalin.', 'error');
        return;
      }

      setCopiedKey(key);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        if (isMountedRef.current) setCopiedKey('');
      }, 1800);
    },
    [showAlert]
  );

  const mhsByNamaMap = useMemo(() => {
    const map = new Map();
    mahasiswaList.forEach((m) => {
      const key = m.nama?.trim().toLowerCase();
      if (key) map.set(key, m);
    });
    return map;
  }, [mahasiswaList]);

  const jabatanByNamaMap = useMemo(() => {
    const map = new Map();
    pengurusList.forEach((p) => {
      const key = p.nama?.trim().toLowerCase();
      if (key && !map.has(key)) {
        map.set(key, p.jabatan);
      }
    });
    return map;
  }, [pengurusList]);

  const pengurusEnriched = useMemo(
    () =>
      pengurusList.map((p) => {
        const matchedMhs = mhsByNamaMap.get(p.nama?.trim().toLowerCase() || '');
        return {
          ...p,
          avatarUrl: sanitizeAvatarUrl(matchedMhs?.avatar_url),
          nim: matchedMhs?.nim || null,
        };
      }),
    [pengurusList, mhsByNamaMap]
  );

  const activeAccountCount = useMemo(
    () => mahasiswaList.filter((m) => Boolean(m.hasAccount)).length,
    [mahasiswaList]
  );

  const filteredMhs = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return mahasiswaList.filter((m) => {
      if (statusFilter === 'active' && !m.hasAccount) return false;
      if (statusFilter === 'unclaimed' && m.hasAccount) return false;
      if (!q) return true;
      return (
        (m.nama || '').toLowerCase().includes(q) ||
        String(m.nim || '')
          .toLowerCase()
          .includes(q) ||
        (m.username || '').toLowerCase().includes(q) ||
        (m.nickname || '').toLowerCase().includes(q)
      );
    });
  }, [mahasiswaList, deferredSearch, statusFilter]);

  const handleCopyDirectory = useCallback(() => {
    if (filteredMhs.length === 0) return;
    const lines = [
      `*DIREKTORI MAHASISWA KELAS ${kodeKelas} (${filteredMhs.length} Anggota)*`,
      '',
      ...filteredMhs.map((m, idx) => {
        const jabatan = jabatanByNamaMap.get(m.nama?.trim().toLowerCase() || '');
        return `${idx + 1}. ${m.nama} (${m.nim || '-'})${jabatan ? ` — [${jabatan}]` : ''}`;
      }),
    ];
    triggerCopyFeedback('directory', lines.join('\n'));
  }, [filteredMhs, kodeKelas, jabatanByNamaMap, triggerCopyFeedback]);

  const hasActiveFilter = Boolean(search.trim()) || statusFilter !== 'all';

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Struktur Pengurus Kelas */}
      {pengurusEnriched.length > 0 && (
        <div className="card-elevated rounded-2xl p-5 sm:p-6">
          <div className="flex items-center gap-2.5 mb-4">
            <div className="p-2 rounded-xl bg-[#EFECE6] text-[#C28B34] border border-[#E2DFD7]">
              <Award className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-extrabold text-[#181C24]">
                Pengurus Kelas {kodeKelas}
              </h2>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {pengurusEnriched.map((p, idx) => (
              <div
                key={`${p.jabatan}-${p.nama}-${idx}`}
                style={{ animationDelay: `${Math.min(idx, 7) * 35}ms` }}
                className="animate-card-enter p-4 rounded-xl bg-gradient-to-br from-[#F7F6F2] to-[#EFECE6]/80 border border-[#E2DFD7] hover:border-[#C28B34]/60 hover:-translate-y-0.5 transition-all duration-200 flex items-center gap-3"
              >
                <SafeAvatar
                  src={p.avatarUrl}
                  alt={p.nama}
                  className="w-10 h-10 rounded-xl object-cover border border-[#C28B34]/50 shrink-0 bg-white shadow-xs"
                  fallback={
                    <div className="w-10 h-10 rounded-xl unpam-blue text-[#E8C584] font-extrabold text-xs flex items-center justify-center shrink-0 shadow-xs">
                      {getInitials(p.nama)}
                    </div>
                  }
                />
                <div className="min-w-0">
                  <span className="text-[10px] font-extrabold uppercase tracking-wider text-[#8A5E1B] block truncate">
                    {p.jabatan}
                  </span>
                  <p className="font-bold text-[#181C24] text-sm truncate mt-0.5">{p.nama}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Direktori Mahasiswa */}
      <div className="card-elevated rounded-2xl p-5 sm:p-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="p-2 rounded-xl bg-[#EFECE6] text-[#C28B34] border border-[#E2DFD7]">
              <Users className="w-5 h-5" />
            </div>
            <h2 className="text-base sm:text-lg font-extrabold text-[#181C24]">
              Direktori Mahasiswa
            </h2>
            <span className="text-xs font-extrabold bg-[#EFECE6] text-[#181C24] border border-[#E2DFD7] px-2.5 py-0.5 rounded-full tabular-nums">
              {mahasiswaList.length} Anggota
            </span>
            {mahasiswaList.length > 0 && (
              <span className="text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 px-2.5 py-0.5 rounded-full inline-flex items-center gap-1 tabular-nums">
                <CheckCircle2 className="w-3 h-3" />
                {activeAccountCount} Aktif
              </span>
            )}
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
            <div className="scroll-fade-x inline-flex p-1 rounded-xl bg-[#EFECE6] border border-[#E2DFD7] text-[11px] font-bold overflow-x-auto no-scrollbar">
              {[
                { id: 'all', label: 'Semua' },
                { id: 'active', label: 'Akun Aktif' },
                { id: 'unclaimed', label: 'Belum Aktivasi' },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={statusFilter === tab.id}
                  onClick={() => setStatusFilter(tab.id)}
                  className={`px-2.5 py-1 rounded-lg whitespace-nowrap transition-all duration-200 active:scale-[0.97] cursor-pointer ${
                    statusFilter === tab.id
                      ? 'bg-[#181C24] text-[#E8C584] shadow-2xs'
                      : 'text-[#4A505C] hover:text-[#181C24]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-60">
              <Search className="w-4 h-4 text-[#767C89] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                maxLength={80}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari nama, username, NIM..."
                aria-label="Cari mahasiswa berdasarkan nama, username, atau NIM"
                className="w-full pl-9 pr-8 py-2 bg-[#F7F6F2] border border-[#CFCBC0] rounded-xl text-xs font-medium text-[#181C24] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#C28B34]/40 focus:border-[#C28B34] transition-all"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="text-[#767C89] hover:text-[#181C24] absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer"
                  aria-label="Hapus pencarian"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {filteredMhs.length > 0 && (
              <button
                type="button"
                onClick={handleCopyDirectory}
                className="px-3 py-2 rounded-xl bg-[#EFECE6] hover:bg-[#181C24] text-[#181C24] hover:text-white border border-[#CFCBC0] text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-all active:scale-[0.98] cursor-pointer shrink-0"
              >
                {copiedKey === 'directory' ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Tersalin</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5 text-[#C28B34]" />
                    <span>Salin Daftar</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>

        {hasActiveFilter && !loading && (
          <div className="flex items-center justify-between gap-2 mb-3 text-xs text-[#4A505C]">
            <span>
              <b className="text-[#181C24]">{filteredMhs.length}</b> dari {mahasiswaList.length}{' '}
              anggota
            </span>
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setStatusFilter('all');
              }}
              className="inline-flex items-center gap-1 font-bold text-[#8A5E1B] hover:text-[#181C24] cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Reset</span>
            </button>
          </div>
        )}

        {loading ? (
          <div className="space-y-2.5" aria-hidden="true">
            {[1, 2, 3, 4, 5].map((n) => (
              <div
                key={n}
                className="h-14 rounded-xl bg-[#EFECE6]/70 border border-[#E2DFD7] animate-pulse"
              />
            ))}
          </div>
        ) : filteredMhs.length === 0 ? (
          <div className="p-8 bg-[#F7F6F2] border-2 border-dashed border-[#CFCBC0] rounded-2xl text-center space-y-3">
            <p className="text-xs font-bold text-[#4A505C]">Anggota tidak ditemukan.</p>
            {hasActiveFilter && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setStatusFilter('all');
                }}
                className="px-3.5 py-1.5 rounded-xl bg-[#EFECE6] hover:bg-[#181C24] text-[#181C24] hover:text-white border border-[#CFCBC0] text-xs font-bold transition-all cursor-pointer"
              >
                Reset Filter
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto border rounded-xl border-[#E2DFD7]">
            <table className="min-w-full divide-y divide-[#E2DFD7]">
              <thead className="bg-[#EFECE6]/85">
                <tr>
                  <th className="px-4 py-3 text-left text-[11px] font-extrabold text-[#4A505C] uppercase w-14">
                    No
                  </th>
                  <th className="px-4 py-3 text-left text-[11px] font-extrabold text-[#4A505C] uppercase">
                    NIM
                  </th>
                  <th className="px-4 py-3 text-left text-[11px] font-extrabold text-[#4A505C] uppercase">
                    Nama Mahasiswa
                  </th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-[#E2DFD7]">
                {filteredMhs.map((m, idx) => {
                  const jabatan = jabatanByNamaMap.get(m.nama?.trim().toLowerCase() || '');
                  const displayHandle = m.nickname || m.username;
                  const nimCopyId = `nim-${m.id || idx}`;

                  return (
                    <tr
                      key={m.id || idx}
                      style={{ animationDelay: `${Math.min(idx, 10) * 20}ms` }}
                      className="animate-card-enter hover:bg-[#EFECE6]/55 transition-colors"
                    >
                      <td className="px-4 py-3 whitespace-nowrap text-xs font-medium text-[#767C89] tabular-nums">
                        {m.no ?? idx + 1}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-xs font-mono text-[#4A505C]">
                        <button
                          type="button"
                          onClick={() => triggerCopyFeedback(nimCopyId, String(m.nim || ''))}
                          title="Salin NIM"
                          aria-label={`Salin NIM ${m.nama}`}
                          className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-[#EFECE6] text-[#4A505C] hover:text-[#181C24] transition cursor-pointer"
                        >
                          <span>{m.nim || '-'}</span>
                          {copiedKey === nimCopyId ? (
                            <Check className="w-3 h-3 text-emerald-600" />
                          ) : (
                            <Copy className="w-3 h-3 opacity-50" />
                          )}
                        </button>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-sm font-bold text-[#181C24]">
                        <div className="flex items-center gap-2.5">
                          <SafeAvatar
                            src={m.avatar_url}
                            alt={m.nama}
                            className="w-8 h-8 rounded-full object-cover border border-[#E2DFD7] shrink-0 bg-white"
                            fallback={
                              <div className="w-8 h-8 rounded-full bg-[#EFECE6] border border-[#E2DFD7] text-[#181C24] text-xs font-extrabold flex items-center justify-center shrink-0">
                                {getInitials(displayHandle || m.nama)}
                              </div>
                            }
                          />

                          <div className="flex flex-wrap items-center gap-1.5">
                            <span>{m.nama}</span>
                            {displayHandle && (
                              <span className="text-[11px] bg-[#EFECE6] text-[#4A505C] border border-[#E2DFD7] px-2 py-0.5 rounded-full font-semibold">
                                @{displayHandle}
                              </span>
                            )}
                            {jabatan && (
                              <span className="text-[10px] bg-[#FDF8EE] text-[#8A5E1B] border border-[#E8D4AE] px-2 py-0.5 rounded-full font-extrabold">
                                {jabatan}
                              </span>
                            )}
                            {m.hasAccount && (
                              <span
                                title="Akun aktif"
                                aria-label="Akun aktif"
                                className="w-2 h-2 rounded-full bg-emerald-500 inline-block"
                              />
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}