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
      {/* The logo image already contains the word "Tudu", so it is shown on its own. */}
      <img
        src="/Tudu%20Pink%20Glow%20Logo.png"
        alt={showWordmark ? 'Tudu' : ''}
        style={{ height: styles.icon * 2.2, width: 'auto' }}
        className="shrink-0 block mix-blend-lighten"
      />
    </div>
  );
}
