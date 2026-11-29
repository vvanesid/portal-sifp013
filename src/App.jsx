import { useEffect, useRef, useState } from 'react';
import { Lock } from 'lucide-react';
import { supabase } from './lib/supabase';
import Navbar from './components/Navbar';
import Modal from './components/Modal';
import Auth from './pages/Auth';
import Beranda from './pages/Beranda';
import Jadwal from './pages/Jadwal';
import Matkul from './pages/Matkul';
import Tugas from './pages/Tugas';
import Forum from './pages/Forum';
import Presensi from './pages/Presensi';
import Kegiatan from './pages/Kegiatan';
import KasKelas from './pages/KasKelas';
import Anggota from './pages/Anggota';
import Randomizer from './pages/Randomizer';
import Profil from './pages/Profil';
import AdminPanel from './pages/AdminPanel';

const ADMIN_EMAIL = 'admin@sifp013.com';

const VALID_TABS = [
  'beranda',
  'jadwal',
  'matkul',
  'tugas',
  'forum',
  'presensi',
  'kegiatan',
  'kas',
  'anggota',
  'randomlist',
  'profil',
  'admin-panel',
];

const HISTORY_TABS = [...VALID_TABS, 'login'];

const getInitialTab = () => {
  const hashTab = window.location.hash.replace('#', '');
  if (VALID_TABS.includes(hashTab)) return hashTab;
  const savedTab = localStorage.getItem('activeTab');
  return VALID_TABS.includes(savedTab) ? savedTab : 'beranda';
};

export default function App() {
  const [session, setSession] = useState(null);
  const [initializing, setInitializing] = useState(true);
  const [activeTab, setActiveTab] = useState(getInitialTab);
  const [pendingTab, setPendingTab] = useState(null);
  const [userRoles, setUserRoles] = useState([]);
  const [focusedThreadId, setFocusedThreadId] = useState(null);
  const [modal, setModal] = useState(null);

  const pendingTabRef = useRef(null);
  const sessionRef = useRef(null);

  useEffect(() => {
    pendingTabRef.current = pendingTab;
  }, [pendingTab]);

  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  useEffect(() => {
    const initial = getInitialTab();
    window.history.replaceState({ tab: initial }, '', `#${initial}`);

    const handlePopState = (event) => {
      const hashTab = window.location.hash.replace('#', '');
      let targetTab =
        event.state?.tab || (HISTORY_TABS.includes(hashTab) ? hashTab : 'beranda');

      if (targetTab === 'login' && sessionRef.current) {
        targetTab = 'beranda';
        window.history.replaceState({ tab: 'beranda' }, '', '#beranda');
      }

      setActiveTab(targetTab);
      if (targetTab !== 'login') {
        localStorage.setItem('activeTab', targetTab);
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
      setInitializing(false);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setInitializing(false);
      if (nextSession) {
        setActiveTab((prev) => {
          if (prev === 'login') {
            const target = pendingTabRef.current || 'beranda';
            localStorage.setItem('activeTab', target);
            window.history.replaceState({ tab: target }, '', `#${target}`);
            return target;
          }
          return prev;
        });
        setPendingTab(null);
      }
    });

    return () => subscription.unsubscribe();
  }, []);

  const userEmail = session?.user?.email || '';
  const userId = session?.user?.id || null;
  const isAdmin = userEmail.trim().toLowerCase() === ADMIN_EMAIL;

  useEffect(() => {
    if (!session || isAdmin || !userEmail) {
      setUserRoles([]);
      return;
    }

    let isMounted = true;
    const fetchUserRoles = async () => {
      const { data: mhs } = await supabase
        .from('mahasiswa')
        .select('email')
        .eq('userId', session.user.id)
        .maybeSingle();

      const candidateEmails = Array.from(
        new Set([userEmail.trim().toLowerCase(), mhs?.email?.trim().toLowerCase()].filter(Boolean))
      );

      if (candidateEmails.length === 0) return;

      const { data: rolesData } = await supabase
        .from('user_roles')
        .select('id, role, kegiatan_id, kegiatan ( id, nama )')
        .in('user_email', candidateEmails);

      if (isMounted && rolesData) {
        setUserRoles(
          rolesData.map((r) => ({
            id: r.id,
            role: r.role,
            kegiatan_id: r.kegiatan_id || null,
            kegiatan_nama: r.kegiatan?.nama || null,
          }))
        );
      }
    };

    fetchUserRoles();
    return () => {
      isMounted = false;
    };
  }, [session, isAdmin, userEmail]);

  const handleTabChange = (tabId) => {
    if (tabId === activeTab) return;
    setActiveTab(tabId);
    if (tabId !== 'login') {
      localStorage.setItem('activeTab', tabId);
    }
    window.history.pushState({ tab: tabId }, '', `#${tabId}`);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const requireLogin = (targetTab = activeTab, customMessage) => {
    setPendingTab(targetTab);
    if (customMessage) {
      showAlert(customMessage, 'info');
    }
    handleTabChange('login');
  };

  const handleOpenForumThread = (threadId) => {
    setFocusedThreadId(threadId);
    handleTabChange('forum');
  };

  const showAlert = (message, type = 'info') => {
    setModal({ mode: 'alert', message, type });
  };

  const showConfirm = (message, onConfirm) => {
    setModal({ mode: 'confirm', message, onConfirm });
  };

  const handleLogout = async () => {
    await supabase.auth.signOut();
    setUserRoles([]);
    localStorage.removeItem('activeTab');
    setActiveTab('beranda');
    window.history.replaceState({ tab: 'beranda' }, '', '#beranda');
  };

  const handleForceRelogin = async (message) => {
    await supabase.auth.signOut();
    setUserRoles([]);
    setPendingTab('beranda');
    localStorage.removeItem('activeTab');
    setActiveTab('login');
    window.history.replaceState({ tab: 'login' }, '', '#login');
    if (message) {
      showAlert(message, 'sukses');
    }
  };

  if (initializing) {
    return (
      <div className="fixed inset-0 bg-gray-50 z-50 flex flex-col items-center justify-center">
        <div className="animate-spin rounded-full h-12 w-12 border-4 border-gray-200 border-t-blue-900 mb-4" />
        <p className="text-gray-500 font-medium animate-pulse">Menghubungkan ke Portal...</p>
      </div>
    );
  }

  if (activeTab === 'login' && !session) {
    return (
      <>
        <div className="bg-blue-950 text-white px-4 py-2.5 text-xs flex items-center justify-between">
          <span>Mode Tamu aktif — Anda tetap bisa melihat informasi kelas tanpa login.</span>
          <button
            type="button"
            onClick={() => handleTabChange('beranda')}
            className="bg-white/15 hover:bg-white/25 px-3 py-1 rounded-lg font-bold transition cursor-pointer"
          >
            ← Kembali ke Beranda
          </button>
        </div>
        <Auth showAlert={showAlert} />
        <Modal modal={modal} onClose={() => setModal(null)} />
      </>
    );
  }

  const hasAdminAccess = isAdmin || userRoles.length > 0;

  const renderLoginRequiredCard = (title, desc, targetTab) => (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-10 text-center max-w-lg mx-auto my-8 space-y-4">
      <div className="w-12 h-12 rounded-2xl bg-blue-50 text-blue-900 flex items-center justify-center mx-auto">
        <Lock className="w-6 h-6" />
      </div>
      <h3 className="text-lg font-bold text-gray-800">{title}</h3>
      <p className="text-xs text-gray-500 leading-relaxed">{desc}</p>
      <button
        type="button"
        onClick={() => requireLogin(targetTab)}
        className="bg-blue-900 hover:bg-blue-950 text-white font-bold px-5 py-2.5 rounded-xl text-xs transition cursor-pointer"
      >
        Masuk dengan Akun Mahasiswa
      </button>
    </div>
  );

  return (
    <div className="min-h-screen bg-gray-100">
      <Navbar
        activeTab={activeTab}
        setActiveTab={handleTabChange}
        userEmail={userEmail}
        userId={userId}
        isAdmin={isAdmin}
        userRoles={userRoles}
        hasAdminAccess={hasAdminAccess}
        onOpenLogin={() => requireLogin(activeTab)}
        onLogout={handleLogout}
      />

      {!session && (
        <div className="bg-amber-50 border-b border-amber-200 px-4 py-2 text-xs text-amber-900">
          <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2">
            <span>
              Anda sedang mengakses portal dalam <b>Mode Tamu (Baca Saja)</b>. Login untuk
              berdiskusi di forum, cek kas, dan sinkronisasi presensi.
            </span>
            <button
              type="button"
              onClick={() => requireLogin(activeTab)}
              className="bg-blue-900 hover:bg-blue-950 text-white font-bold px-3 py-1 rounded-lg transition cursor-pointer"
            >
              Masuk / Aktivasi Akun
            </button>
          </div>
        </div>
      )}

      <main className="max-w-7xl mx-auto py-6 px-4 sm:px-6 lg:px-8">
        {activeTab === 'beranda' && (
          <Beranda
            userEmail={userEmail}
            userId={userId}
            isAdmin={isAdmin}
            setActiveTab={handleTabChange}
            onOpenThread={handleOpenForumThread}
          />
        )}
        {activeTab === 'jadwal' && <Jadwal />}
        {activeTab === 'matkul' && <Matkul />}
        {activeTab === 'tugas' && (
          <Tugas userEmail={userEmail} userId={userId} requireLogin={requireLogin} />
        )}
        {activeTab === 'forum' && (
          <Forum
            userEmail={userEmail}
            isAdmin={isAdmin}
            showAlert={showAlert}
            showConfirm={showConfirm}
            requireLogin={requireLogin}
            focusedThreadId={focusedThreadId}
            onClearFocusedThread={() => setFocusedThreadId(null)}
          />
        )}
        {activeTab === 'presensi' && (
          <Presensi userEmail={userEmail} userId={userId} requireLogin={requireLogin} />
        )}
        {activeTab === 'kegiatan' && <Kegiatan />}
        {activeTab === 'kas' &&
          (session ? (
            <KasKelas />
          ) : (
            renderLoginRequiredCard(
              'Informasi Kas Khusus Anggota Kelas',
              'Data iuran dan mutasi kas kelas SIFP013 hanya dapat diakses oleh mahasiswa yang sudah login.',
              'kas'
            )
          ))}
        {activeTab === 'anggota' && <Anggota />}
        {activeTab === 'randomlist' && (
          <Randomizer isAdmin={isAdmin} showAlert={showAlert} showConfirm={showConfirm} />
        )}
        {activeTab === 'profil' &&
          (session ? (
            <Profil
              userEmail={userEmail}
              isAdmin={isAdmin}
              showAlert={showAlert}
              onPasswordChanged={handleForceRelogin}
            />
          ) : (
            renderLoginRequiredCard(
              'Profil Mahasiswa',
              'Silakan login terlebih dahulu untuk melihat dan memperbarui data profil Anda.',
              'profil'
            )
          ))}
        {activeTab === 'admin-panel' &&
          (hasAdminAccess ? (
            <AdminPanel
              isAdmin={isAdmin}
              userRoles={userRoles}
              showAlert={showAlert}
              showConfirm={showConfirm}
            />
          ) : !session ? (
            renderLoginRequiredCard(
              'Akses Admin & Pengurus',
              'Silakan login terlebih dahulu untuk mengakses panel pengelolaan kelas.',
              'admin-panel'
            )
          ) : null)}
      </main>

      <Modal modal={modal} onClose={() => setModal(null)} />
    </div>
  );
}