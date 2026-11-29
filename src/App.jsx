import { useEffect, useState } from 'react';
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

export default function App() {
  const [session, setSession] = useState(null);
  const [initializing, setInitializing] = useState(true);
  const [activeTab, setActiveTab] = useState(() => localStorage.getItem('activeTab') || 'beranda');
  const [modal, setModal] = useState(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
      setInitializing(false);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      setSession(session);
      setInitializing(false);
    });

    return () => subscription.unsubscribe();
  }, []);

  const handleTabChange = (tabId) => {
    setActiveTab(tabId);
    localStorage.setItem('activeTab', tabId);
  };

  const showAlert = (message, type = 'info') => {
    setModal({ mode: 'alert', message, type });
  };

  const showConfirm = (message, onConfirm) => {
    setModal({ mode: 'confirm', message, onConfirm });
  };

  const handleLogout = async () => {
    await supabase.auth.signOut();
    localStorage.removeItem('activeTab');
    setActiveTab('beranda');
  };

  if (initializing) {
    return (
      <div className="fixed inset-0 bg-gray-50 z-50 flex flex-col items-center justify-center">
        <div className="animate-spin rounded-full h-12 w-12 border-4 border-gray-200 border-t-blue-900 mb-4" />
        <p className="text-gray-500 font-medium animate-pulse">Menghubungkan ke Portal...</p>
      </div>
    );
  }

  if (!session) {
    return (
      <>
        <Auth showAlert={showAlert} />
        <Modal modal={modal} onClose={() => setModal(null)} />
      </>
    );
  }

  const userEmail = session.user?.email || '';
  const isAdmin = userEmail.trim().toLowerCase() === ADMIN_EMAIL;

  return (
    <div className="min-h-screen bg-gray-100">
      <Navbar
        activeTab={activeTab}
        setActiveTab={handleTabChange}
        userEmail={userEmail}
        isAdmin={isAdmin}
        onLogout={handleLogout}
      />

      <main className="max-w-7xl mx-auto py-6 px-4 sm:px-6 lg:px-8">
        {activeTab === 'beranda' && (
          <Beranda userEmail={userEmail} isAdmin={isAdmin} setActiveTab={handleTabChange} />
        )}
        {activeTab === 'jadwal' && <Jadwal />}
        {activeTab === 'matkul' && <Matkul />}
        {activeTab === 'tugas' && <Tugas userEmail={userEmail} />}
        {activeTab === 'forum' && (
          <Forum
            userEmail={userEmail}
            isAdmin={isAdmin}
            showAlert={showAlert}
            showConfirm={showConfirm}
          />
        )}
        {activeTab === 'presensi' && <Presensi userEmail={userEmail} />}
        {activeTab === 'kegiatan' && <Kegiatan />}
        {activeTab === 'kas' && <KasKelas />}
        {activeTab === 'anggota' && <Anggota />}
        {activeTab === 'randomlist' && (
          <Randomizer isAdmin={isAdmin} showAlert={showAlert} showConfirm={showConfirm} />
        )}
        {activeTab === 'profil' && (
          <Profil userEmail={userEmail} isAdmin={isAdmin} showAlert={showAlert} />
        )}
        {activeTab === 'admin-panel' && isAdmin && (
          <AdminPanel showAlert={showAlert} showConfirm={showConfirm} />
        )}
      </main>

      <Modal modal={modal} onClose={() => setModal(null)} />
    </div>
  );
}