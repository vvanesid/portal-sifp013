import { memo, useMemo } from 'react';
import {
  Award,
  BookOpen,
  CheckCircle2,
  ClipboardList,
  Code2,
  Compass,
  Crown,
  EyeOff,
  Flame,
  GraduationCap,
  Lock,
  MessageCircle,
  Shield,
  ShieldCheck,
  Sparkles,
  Sprout,
  Tent,
  User,
} from 'lucide-react';
import { PORTAL_IDENTITY, sanitizePlainText } from '../utils/portalUtils';
import {
  getContributorProgress,
  isModeratorEmail,
} from '../utils/contributorUtils';

const TIER_ICON_MAP = {
  user: User,
  compass: Compass,
  sprout: Sprout,
  message: MessageCircle,
  book: BookOpen,
  flame: Flame,
  graduation: GraduationCap,
  crown: Crown,
};

const BADGE_PRESETS = {
  admin: {
    label: 'Admin',
    cls: 'bg-[#0F172A] text-[#38BDF8] border-[#154C73] dark:bg-[#0C2538] dark:text-[#7DD3FC] dark:border-[#1E6091]',
    Icon: Crown,
  },
  superadmin: {
    label: 'Admin',
    cls: 'bg-[#0F172A] text-[#38BDF8] border-[#154C73] dark:bg-[#0C2538] dark:text-[#7DD3FC] dark:border-[#1E6091]',
    Icon: Crown,
  },
  ketua_kelas: {
    label: 'Ketua Kelas',
    cls: 'bg-[#0F172A] text-[#38BDF8] border-[#154C73] dark:bg-[#0C2538] dark:text-[#7DD3FC] dark:border-[#1E6091]',
    Icon: Crown,
  },
  sekretaris: {
    label: 'Sekretaris',
    cls: 'badge-info',
    Icon: ClipboardList,
  },
  bendahara: {
    label: 'Bendahara',
    cls: 'badge-success',
    Icon: ShieldCheck,
  },
  panitia: {
    label: 'Panitia',
    cls: 'bg-[var(--surface-2)] text-[var(--text-primary)] border-[var(--border-strong)]',
    Icon: Tent,
  },
  pengurus: {
    label: 'Pengurus',
    cls: 'badge-info',
    Icon: Shield,
  },
  moderator: {
    label: 'Mod Kelas',
    cls: 'badge-danger',
    Icon: ShieldCheck,
  },
  developer: {
    label: 'Developer',
    cls: 'badge-indigo',
    Icon: Code2,
  },
  solution: {
    label: 'Solusi',
    cls: 'badge-success',
    Icon: CheckCircle2,
  },
  top_contributor: {
    label: 'Kontributor Aktif',
    cls: 'badge-warning',
    Icon: Award,
  },
  kontributor: {
    label: 'Kontributor',
    cls: 'badge-royal',
    Icon: Sparkles,
  },
  anonim: {
    label: 'Anonim',
    cls: 'bg-[var(--bg-muted)] text-[var(--text-secondary)] border-[var(--border-strong)]',
    Icon: EyeOff,
  },
  private_mention: {
    label: 'Khusus Mention',
    cls: 'badge-indigo',
    Icon: Lock,
  },
};

const SIZE_STYLES = {
  xs: {
    wrap: 'px-1.5 py-0.5 text-[10px] gap-1',
    icon: 'w-2.5 h-2.5',
  },
  sm: {
    wrap: 'px-2 py-0.5 text-[10.5px] gap-1',
    icon: 'w-3 h-3',
  },
  md: {
    wrap: 'px-2.5 py-1 text-[11px] gap-1.5',
    icon: 'w-3.5 h-3.5',
  },
};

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
  isAnonymous = false,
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
    () => Boolean(!isAnonymous && (isMod || isModeratorEmail(email))),
    [isAnonymous, isMod, email]
  );

  const progress = useMemo(
    () => (isPointsMode && !isModerator && !isAnonymous ? getContributorProgress(safePoints) : null),
    [isPointsMode, isModerator, isAnonymous, safePoints]
  );

  const badgeSpec = useMemo(() => {
    if (isPointsMode) {
      if (isModerator) {
        return {
          label: 'Mod Kelas',
          cls: 'badge-danger',
          Icon: ShieldCheck,
          isTierBadge: false,
        };
      }
      if (!progress) return null;
      const tier = progress.tier;
      return {
        label: tier.label,
        cls: tier.badgeClass,
        Icon: TIER_ICON_MAP[tier.iconKey] || Award,
        isTierBadge: true,
      };
    }

    const raw = sanitizePlainText(type || role || 'kontributor', {
      maxLen: 32,
      preserveNewlines: false,
    })
      .toLowerCase()
      .replace(/[\s-]+/g, '_');
    const preset = BADGE_PRESETS[raw] || BADGE_PRESETS.kontributor;
    return { ...preset, isTierBadge: false };
  }, [isPointsMode, isModerator, progress, type, role]);

  const displayLabel = useMemo(() => {
    if (!badgeSpec) return '';
    if (label) {
      return sanitizePlainText(label, { maxLen: 36, preserveNewlines: false }) || badgeSpec.label;
    }
    return badgeSpec.label;
  }, [label, badgeSpec]);

  const safeTitle = useMemo(() => {
    if (!badgeSpec) return '';
    if (title) {
      return sanitizePlainText(title, { maxLen: 120, preserveNewlines: false }) || displayLabel;
    }
    if (isPointsMode) {
      if (isModerator) return `Moderator Portal ${PORTAL_IDENTITY.classCode}`;
      if (progress?.nextTier) {
        return `${displayLabel} • ${safePoints}p (+${progress.remainingPoints}p ke ${progress.nextTier.label})`;
      }
      return `${displayLabel} • ${safePoints}p (Level maksimal)`;
    }
    return displayLabel;
  }, [badgeSpec, title, displayLabel, isPointsMode, isModerator, progress, safePoints]);

  // Jangan pernah tampilkan badge tier/poin asli pada konten anonim
  if (isAnonymous && isPointsMode) return null;
  if (!badgeSpec) return null;

  const IconComp = badgeSpec.Icon;
  const resolvedSizeKey = compact ? 'xs' : size;
  const sizeSpec = SIZE_STYLES[resolvedSizeKey] || SIZE_STYLES.sm;

  const safeCount =
    Number.isFinite(Number(count)) && Number(count) > 0
      ? Math.min(9999, Math.floor(Number(count)))
      : null;

  const shapeClass = isPointsMode ? 'rounded-full font-bold' : 'rounded-md font-extrabold';
  const clayClass = badgeSpec.isTierBadge ? 'clay-badge' : '';
  const extraClassName = typeof className === 'string' ? className : '';

  return (
    <span
      title={safeTitle}
      className={`inline-flex items-center border leading-none shrink-0 select-none transition-colors duration-200 ${shapeClass} ${clayClass} ${badgeSpec.cls} ${sizeSpec.wrap} ${extraClassName}`}
    >
      {showIcon && <IconComp className={`${sizeSpec.icon} shrink-0`} />}
      <span>{displayLabel}</span>
      {isPointsMode && showPoints && !isModerator && (
        <span className="font-extrabold tabular-nums">· {safePoints}p</span>
      )}
      {!isPointsMode && safeCount !== null && (
        <span className="px-1 py-0.2 rounded bg-[var(--surface-1)] text-[var(--text-primary)] border border-[var(--border-solid)] text-[9px] font-black tabular-nums">
          {safeCount}
        </span>
      )}
    </span>
  );
});

export default ContributorBadge;