/** @type {import('tailwindcss').Config} */
export default {
  darkMode: ['class'],
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        background: 'hsl(var(--background))', foreground: 'hsl(var(--foreground))',
        card: 'hsl(var(--card))', 'card-foreground': 'hsl(var(--card-foreground))',
        muted: 'hsl(var(--muted))', 'muted-foreground': 'hsl(var(--muted-foreground))',
        border: 'hsl(var(--border))', input: 'hsl(var(--input))', ring: 'hsl(var(--ring))',
        primary: 'hsl(var(--primary))', 'primary-foreground': 'hsl(var(--primary-foreground))',
        accent: 'hsl(var(--accent))',
      },
      borderRadius: { lg: 'var(--radius)', md: 'calc(var(--radius) - 2px)', sm: 'calc(var(--radius) - 4px)' },
      fontFamily: { sans: ['Geist', 'ui-sans-system', 'system-ui', 'sans-serif'], mono: ['"Geist Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'] },
      keyframes: {
        'fade-up': { from: { opacity: '0', transform: 'translateY(14px)' }, to: { opacity: '1', transform: 'translateY(0)' } },
        'fade-in': { from: { opacity: '0' }, to: { opacity: '1' } },
        pulseDot: { '0%,100%': { opacity: '1' }, '50%': { opacity: '.35' } },
      },
      animation: { 'fade-up': 'fade-up .6s cubic-bezier(.22,1,.36,1) both', 'fade-in': 'fade-in .4s ease both', 'pulse-dot': 'pulseDot 2s ease-in-out infinite' },
    },
  },
  plugins: [],
};
