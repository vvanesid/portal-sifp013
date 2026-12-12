import { memo, useMemo } from 'react';
import {
  Award,
  CheckCircle2,
  ClipboardList,
  Code2,
  Crown,
  Shield,
  ShieldCheck,
  Sparkles,
  Tent,
} from 'lucide-react';
import { normalizeEmail, sanitizePlainText } from '../utils/portalUtils';

const ENV_ADMIN_EMAIL = normalizeEmail(
  import.meta.env?.VITE_ADMIN_EMAIL || 'admin@sifp013.com'
);

const BADGE_PRESETS = {
  admin: {
    label: 'Admin',
    cls: 'bg-[#0A1326] text-[#7DD3FC] border-[#38BDF8]/50',
    Icon: Crown,
  },
  superadmin: {
    label: 'Admin',
    cls: 'bg-[#0A1326] text-[#7DD3FC] border-[#38BDF8]/50',
    Icon: Crown,
  },
  ketua_kelas: {
    label: 'Ketua Kelas',
    cls: 'bg-[#0A1326] text-[#7DD3FC] border-[#38BDF8]/45',
    Icon: Crown,
  },
  sekretaris: {
    label: 'Sekretaris',
    cls: 'bg-[#F0F9FF] text-[#0369A1] border-[#7DD3FC]',
    Icon: ClipboardList,
  },
  bendahara: {
    label: 'Bendahara',
    cls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    Icon: ShieldCheck,
  },
  panitia: {
    label: 'Panitia',
    cls: 'bg-[#E8F0F8] text-[#0B1324] border-[#B8CCE0]',
    Icon: Tent,
  },
  pengurus: {
    label: 'Pengurus',
    cls: 'bg-[#E0F2FE] text-[#0369A1] border-[#7DD3FC]',
    Icon: Shield,
  },
  moderator: {
    label: 'Moderator',
    cls: 'bg-[#E0F2FE] text-[#0369A1] border-[#7DD3FC]',
    Icon: ShieldCheck,
  },
  developer: {
    label: 'Developer',
    cls: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    Icon: Code2,
  },
  solution: {
    label: 'Solusi',
    cls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    Icon: CheckCircle2,
  },
  top_contributor: {
    label: 'Kontributor Aktif',
    cls: 'bg-amber-50 text-amber-800 border-amber-200',
    Icon: Award,
  },
  kontributor: {
    label: 'Kontributor',
    cls: 'bg-[#F0F9FF] text-[#0369A1] border-[#BAE6FD]',
    Icon: Sparkles,
  },
};

const SIZE_STYLES = {
  xs: {
    wrap: 'px-1.5 py-0.2 text-[9.5px] gap-1',
    icon: 'w-2.5 h-2.5',
  },
  sm: {
    wrap: 'px-2 py-0.5 text-[10px] gap-1',
    icon: 'w-3 h-3',
  },
  md: {
    wrap: 'px-2.5 py-1 text-[11px] gap-1.5',
    icon: 'w-3.5 h-3.5',
  },
};

function resolvePointsTier(points, isModerator) {
  if (isModerator) {
    return {
      label: 'Mod Kelas',
      cls: 'bg-rose-50 text-rose-700 border-rose-200',
      Icon: ShieldCheck,
    };
  }
  if (points >= 80) {
    return {
      label: 'Sepuh Forum',
      cls: 'bg-[#0A1326] text-[#7DD3FC] border-[#38BDF8]/55 shadow-[0_0_10px_rgba(56,189,248,0.14)]',
      Icon: Award,
    };
  }
  if (points >= 40) {
    return {
      label: 'Suhu Materi',
      cls: 'bg-[#111E38] text-white border-[#38BDF8]/30',
      Icon: Award,
    };
  }
  if (points >= 15) {
    return {
      label: 'Warga Aktif',
      cls: 'bg-[#F0F9FF] text-[#0369A1] border-[#BAE6FD]',
      Icon: Award,
    };
  }
  return {
    label: 'Warga Kelas',
    cls: 'bg-[#E8F0F8] text-[#334155] border-[#D3E1F0]',
    Icon: Award,
  };
}

const ContributorBadge = memo(function ContributorBadge({
  role,
  type,
  label,
  count,
  size = 'sm',
  showIcon = true,
  title,
  className = '',
  points,
  email = '',
  isMod = false,
  showPoints = false,
  compact = false,
}) {
  const isPointsMode =
    type === undefined &&
    role === undefined &&
    (points !== undefined || Boolean(isMod) || Boolean(email));

  const safePoints = useMemo(() => {
    const num = Number(points);
    return Number.isFinite(num) && num > 0 ? Math.min(999999, Math.floor(num)) : 0;
  }, [points]);

  const isModerator = useMemo(
    () => Boolean(isMod || (email && normalizeEmail(email) === ENV_ADMIN_EMAIL)),
    [isMod, email]
  );

  const badgeSpec = useMemo(() => {
    if (isPointsMode) {
      return resolvePointsTier(safePoints, isModerator);
    }
    const raw = sanitizePlainText(type || role || 'kontributor', { maxLen: 32 })
      .toLowerCase()
      .replace(/[\s-]+/g, '_');
    return BADGE_PRESETS[raw] || BADGE_PRESETS.kontributor;
  }, [isPointsMode, safePoints, isModerator, type, role]);

  const IconComp = badgeSpec.Icon;
  const resolvedSizeKey = compact ? 'xs' : size;
  const sizeSpec = SIZE_STYLES[resolvedSizeKey] || SIZE_STYLES.sm;

  const displayLabel = useMemo(() => {
    if (label) {
      return sanitizePlainText(label, { maxLen: 36 }) || badgeSpec.label;
    }
    return badgeSpec.label;
  }, [label, badgeSpec.label]);

  const safeTitle = useMemo(() => {
    if (title) {
      return sanitizePlainText(title, { maxLen: 80 }) || displayLabel;
    }
    if (isPointsMode) {
      return isModerator ? 'Moderator Portal' : `${displayLabel} • ${safePoints} poin`;
    }
    return displayLabel;
  }, [title, displayLabel, isPointsMode, isModerator, safePoints]);

  const safeCount =
    Number.isFinite(Number(count)) && Number(count) > 0
      ? Math.min(9999, Math.floor(Number(count)))
      : null;

  const shapeClass = isPointsMode ? 'rounded-full font-bold' : 'rounded-md font-extrabold';
  const extraClassName = typeof className === 'string' ? className : '';

  return (
    <span
      title={safeTitle}
      className={`inline-flex items-center border leading-none shrink-0 select-none ${shapeClass} ${badgeSpec.cls} ${sizeSpec.wrap} ${extraClassName}`}
    >
      {showIcon && <IconComp className={`${sizeSpec.icon} shrink-0`} />}
      <span>{displayLabel}</span>
      {isPointsMode && showPoints && !isModerator && (
        <span className="opacity-75 font-extrabold tabular-nums">• {safePoints}p</span>
      )}
      {!isPointsMode && safeCount !== null && (
        <span className="px-1 py-0.2 rounded bg-black/10 text-[9px] font-black tabular-nums">
          {safeCount}
        </span>
      )}
    </span>
  );
});

export default ContributorBadge;