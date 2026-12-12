import { useCallback, useEffect, useRef, useState } from 'react';
import {
  readStorageJson,
  sanitizePlainText,
  writeStorageJson,
} from '../utils/portalUtils';

const REMINDER_ENABLED_KEY = 'sifp013_reminder_enabled';
const REMINDER_SENT_KEY = 'sifp013_reminder_sent_v1';
const CHECK_INTERVAL_MS = 60000;
const DAY_MS = 24 * 60 * 60 * 1000;

function formatLocalDateKey(dateObj) {
  const year = dateObj.getFullYear();
  const month = String(dateObj.getMonth() + 1).padStart(2, '0');
  const day = String(dateObj.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getLocalDayDiff(nowDate, targetDate) {
  const startNow = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate()
  ).getTime();
  const startTarget = new Date(
    targetDate.getFullYear(),
    targetDate.getMonth(),
    targetDate.getDate()
  ).getTime();
  return Math.round((startTarget - startNow) / DAY_MS);
}

function parseStartMinutes(jamStr) {
  if (!jamStr) return null;
  const startPart = String(jamStr).split('-')[0]?.trim();
  if (!startPart) return null;
  const match = startPart.match(/(\d{1,2})[:.](\d{2})/);
  if (!match) return null;
  const hour = parseInt(match[1], 10);
  const minute = parseInt(match[2], 10);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

function createWindowNotification(title, body, tag) {
  try {
    // Beberapa browser mobile PWA melempar TypeError untuk konstruktor Notification langsung
    const notif = new Notification(title, { body, tag });
    notif.onclick = () => {
      try {
        window.focus();
        notif.close();
      } catch {
        // Abaikan jika browser membatasi fokus jendela
      }
    };
  } catch {
    // Abaikan jika browser mewajibkan notifikasi lewat Service Worker
  }
}

function sendBrowserNotif(rawTitle, rawBody, rawTag = '') {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;

  const title = sanitizePlainText(rawTitle, { maxLen: 90, preserveNewlines: false });
  const body = sanitizePlainText(rawBody, { maxLen: 160, preserveNewlines: false });
  const tag =
    sanitizePlainText(rawTag || title, { maxLen: 80, preserveNewlines: false }) ||
    'sifp013-reminder';
  if (!title) return;

  if ('serviceWorker' in navigator) {
    if (navigator.serviceWorker.controller) {
      navigator.serviceWorker.ready
        .then((reg) => reg.showNotification(title, { body, tag }))
        .catch(() => createWindowNotification(title, body, tag));
      return;
    }

    if (typeof navigator.serviceWorker.getRegistration === 'function') {
      navigator.serviceWorker
        .getRegistration()
        .then((reg) => {
          if (reg && typeof reg.showNotification === 'function') {
            return reg.showNotification(title, { body, tag });
          }
          createWindowNotification(title, body, tag);
          return undefined;
        })
        .catch(() => createWindowNotification(title, body, tag));
      return;
    }
  }

  createWindowNotification(title, body, tag);
}

function pruneSentMap(rawMap, todayKey) {
  const cleaned = {};
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return cleaned;

  for (const [key, val] of Object.entries(rawMap)) {
    if (key.includes(`_${todayKey}_`) && val === true) {
      cleaned[key] = true;
    }
  }
  return cleaned;
}

function readEffectiveEnabledState() {
  if (typeof window === 'undefined' || !('Notification' in window)) return false;
  return (
    Notification.permission === 'granted' &&
    readStorageJson(REMINDER_ENABLED_KEY, false) === true
  );
}

export function useLocalReminder({ jadwalToday = [], upcomingTugas = [] } = {}) {
  const [enabled, setEnabled] = useState(() => readEffectiveEnabledState());

  const isMountedRef = useRef(true);
  const jadwalRef = useRef(jadwalToday);
  const tugasRef = useRef(upcomingTugas);
  const requestingPermRef = useRef(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    jadwalRef.current = jadwalToday;
    tugasRef.current = upcomingTugas;
  }, [jadwalToday, upcomingTugas]);

  const runReminderCheck = useCallback(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (Notification.permission !== 'granted') {
      if (isMountedRef.current) setEnabled(false);
      writeStorageJson(REMINDER_ENABLED_KEY, false);
      return;
    }

    const now = new Date();
    const todayKey = formatLocalDateKey(now);
    const currentMinutes = now.getHours() * 60 + now.getMinutes();

    const rawSentMap = readStorageJson(REMINDER_SENT_KEY, {});
    const sentMap = pruneSentMap(rawSentMap, todayKey);
    let changed = Object.keys(sentMap).length !== Object.keys(rawSentMap || {}).length;

    const jadwalList = Array.isArray(jadwalRef.current) ? jadwalRef.current : [];
    jadwalList.forEach((item) => {
      if (!item || item.status_kelas === 'Diliburkan') return;
      const startMin = parseStartMinutes(item.jam);
      if (startMin === null) return;

      const diff = startMin - currentMinutes;
      const itemId = sanitizePlainText(String(item.id ?? item.matkul ?? ''), {
        maxLen: 64,
        preserveNewlines: false,
      });
      if (!itemId) return;

      const notifId = `jadwal_${todayKey}_${itemId}`;
      if (diff > 0 && diff <= 30 && !sentMap[notifId]) {
        const matkul = sanitizePlainText(item.matkul || 'Mata Kuliah', {
          maxLen: 70,
          preserveNewlines: false,
        });
        const ruang = sanitizePlainText(item.ruang || '-', {
          maxLen: 30,
          preserveNewlines: false,
        });
        const jam = sanitizePlainText(item.jam || '', {
          maxLen: 30,
          preserveNewlines: false,
        });
        sendBrowserNotif(
          `Kuliah ${diff}m Lagi`,
          `${matkul} • Ruang ${ruang}${jam ? ` (${jam})` : ''}`,
          notifId
        );
        sentMap[notifId] = true;
        changed = true;
      }
    });

    const tugasList = Array.isArray(tugasRef.current) ? tugasRef.current : [];
    tugasList.forEach((t) => {
      if (!t || t.done || t.isDone || !t.deadline) return;
      const deadlineDate = new Date(t.deadline);
      if (Number.isNaN(deadlineDate.getTime())) return;

      const diffMs = deadlineDate.getTime() - now.getTime();
      if (diffMs <= 0) return;

      const dayDiff = getLocalDayDiff(now, deadlineDate);
      const taskId = sanitizePlainText(String(t.rawId ?? t.id ?? t.judul ?? ''), {
        maxLen: 64,
        preserveNewlines: false,
      });
      if (!taskId) return;

      const notifId = `tugas_${todayKey}_${taskId}`;
      if ((dayDiff === 0 || dayDiff === 1) && !sentMap[notifId]) {
        const matkul = sanitizePlainText(t.matkul || t.mata_kuliah || 'Tugas', {
          maxLen: 60,
          preserveNewlines: false,
        });
        const judul = sanitizePlainText(t.judul || '', {
          maxLen: 80,
          preserveNewlines: false,
        });
        sendBrowserNotif(
          dayDiff === 0 ? 'Tenggat Hari Ini' : 'Tenggat Besok',
          judul ? `${matkul} — ${judul}` : matkul,
          notifId
        );
        sentMap[notifId] = true;
        changed = true;
      }
    });

    if (changed) {
      writeStorageJson(REMINDER_SENT_KEY, sentMap);
    }
  }, []);

  const toggleReminder = useCallback(async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) return false;

    if (enabled) {
      setEnabled(false);
      writeStorageJson(REMINDER_ENABLED_KEY, false);
      return false;
    }

    if (requestingPermRef.current) return false;
    requestingPermRef.current = true;

    try {
      let perm = Notification.permission;
      if (perm === 'default') {
        perm = await Notification.requestPermission();
      }

      if (!isMountedRef.current) return false;

      if (perm === 'granted') {
        setEnabled(true);
        writeStorageJson(REMINDER_ENABLED_KEY, true);
        sendBrowserNotif(
          'Pengingat Aktif',
          'Aktif: H-30m kuliah & H-1 tugas.',
          'sifp013-reminder-status'
        );
        runReminderCheck();
        return true;
      }

      setEnabled(false);
      writeStorageJson(REMINDER_ENABLED_KEY, false);
      return false;
    } catch {
      return false;
    } finally {
      requestingPermRef.current = false;
    }
  }, [enabled, runReminderCheck]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const handleStorageSync = (e) => {
      if (e.key === REMINDER_ENABLED_KEY && isMountedRef.current) {
        setEnabled(readEffectiveEnabledState());
      }
    };

    window.addEventListener('storage', handleStorageSync);
    return () => window.removeEventListener('storage', handleStorageSync);
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;

    const initialTimer = window.setTimeout(runReminderCheck, 0);
    const interval = window.setInterval(runReminderCheck, CHECK_INTERVAL_MS);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        runReminderCheck();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [enabled, jadwalToday, upcomingTugas, runReminderCheck]);

  return { reminderEnabled: enabled, toggleReminder };
}