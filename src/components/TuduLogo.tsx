interface TuduLogoProps {
  size?: 'sm' | 'md' | 'lg';
  showWordmark?: boolean;
  className?: string;
}

const SIZE_STYLES = {
  sm: {
    icon: 26,
    text: 'text-base',
    gap: 'gap-2',
  },
  md: {
    icon: 32,
    text: 'text-xl',
    gap: 'gap-2.5',
  },
  lg: {
    icon: 40,
    text: 'text-2xl',
    gap: 'gap-3',
  },
} as const;

export function TuduLogo({
  size = 'md',
  showWordmark = true,
  className = '',
}: TuduLogoProps) {
  const styles = SIZE_STYLES[size];

  return (
    <div
      className={`inline-flex items-center select-none ${styles.gap} ${className}`}
      aria-label="Tudu"
    >
      <img
        src="/tudu-logo.png"
        alt=""
        width={styles.icon}
        height={styles.icon}
        className="shrink-0 block rounded-[22%]"
        aria-hidden="true"
      />

      {showWordmark && (
        <span
          className={`font-display font-semibold tracking-[-0.035em] text-white leading-none ${styles.text}`}
        >
          Tudu
        </span>
      )}
    </div>
  );
}
