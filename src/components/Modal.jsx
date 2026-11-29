import { CheckCircle2, XCircle, Info, AlertTriangle } from 'lucide-react';

export default function Modal({ modal, onClose }) {
  if (!modal) return null;

  const isConfirm = modal.mode === 'confirm';
  const tipe = modal.type || 'info';

  const iconConfig = {
    sukses: {
      bg: 'bg-green-100 text-green-600',
      titleColor: 'text-green-600',
      title: 'Berhasil!',
      icon: <CheckCircle2 className="w-8 h-8" />,
    },
    error: {
      bg: 'bg-red-100 text-red-600',
      titleColor: 'text-red-600',
      title: 'Terjadi Kesalahan',
      icon: <XCircle className="w-8 h-8" />,
    },
    info: {
      bg: 'bg-blue-100 text-blue-600',
      titleColor: 'text-blue-600',
      title: 'Informasi Sistem',
      icon: <Info className="w-8 h-8" />,
    },
  };

  const current = iconConfig[tipe] || iconConfig.info;

  return (
    <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center backdrop-blur-sm p-4 animate-fade-in">
      <div className="bg-white rounded-2xl shadow-2xl p-6 max-w-sm w-full border border-gray-100 text-center">
        {isConfirm ? (
          <>
            <div className="mx-auto flex items-center justify-center h-14 w-14 rounded-full bg-red-100 text-red-600 mb-4">
              <AlertTriangle className="w-8 h-8" />
            </div>
            <h3 className="text-xl font-bold text-gray-900 mb-2">Konfirmasi Aksi</h3>
            <p className="text-sm text-gray-500 mb-6 leading-relaxed whitespace-pre-line">
              {modal.message}
            </p>
            <div className="flex gap-3">
              <button
                onClick={onClose}
                className="w-full py-2.5 px-4 rounded-xl bg-gray-100 border border-gray-200 text-sm font-bold text-gray-700 hover:bg-gray-200 transition cursor-pointer"
              >
                Batal
              </button>
              <button
                onClick={() => {
                  onClose();
                  if (modal.onConfirm) modal.onConfirm();
                }}
                className="w-full py-2.5 px-4 rounded-xl bg-red-600 text-sm font-bold text-white hover:bg-red-700 transition cursor-pointer"
              >
                Ya, Lanjutkan
              </button>
            </div>
          </>
        ) : (
          <>
            <div className={`mx-auto flex items-center justify-center h-14 w-14 rounded-full mb-4 ${current.bg}`}>
              {current.icon}
            </div>
            <h3 className={`text-xl font-bold mb-2 ${current.titleColor}`}>{current.title}</h3>
            <p className="text-sm text-gray-500 mb-6 leading-relaxed whitespace-pre-line">
              {modal.message}
            </p>
            <button
              onClick={onClose}
              className="w-full py-2.5 px-4 rounded-xl bg-blue-700 text-sm font-bold text-white hover:bg-blue-800 transition cursor-pointer"
            >
              Tutup
            </button>
          </>
        )}
      </div>
    </div>
  );
}