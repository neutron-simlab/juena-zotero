// Small line icons (16 px, currentColor), so both hosts draw the same toolbar.

const PATHS = {
  plus: "M8 3v10M3 8h10",
  history: "M8 4.5V8l2.5 1.5M2.6 6.2A5.5 5.5 0 1 1 2.5 9M2.5 3.5v2.7h2.7",
  download: "M8 2.5v7.5M5 7l3 3 3-3M3 12.5h10",
  trash: "M3.5 4.5h9M6.5 4.5V3h3v1.5M5 4.5l.6 8.5h4.8l.6-8.5",
  window: "M9 3h4v4M13 3 8.5 7.5M11 9.5V13H3V5h3.5",
  gear: "M8 5.6a2.4 2.4 0 1 0 0 4.8 2.4 2.4 0 0 0 0-4.8ZM8 1.8v1.6M8 12.6v1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M1.8 8h1.6M12.6 8h1.6M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1",
  clip: "M10.5 5 6 9.5a1.4 1.4 0 0 0 2 2l5-5a2.8 2.8 0 0 0-4-4l-5 5a4.2 4.2 0 0 0 6 6l4-4",
  globe: "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2ZM2.2 8h11.6M8 2c1.7 1.6 2.5 3.6 2.5 6S9.7 12.4 8 14M8 2C6.3 3.6 5.5 5.6 5.5 8s.8 4.4 2.5 6",
  pin: "M6 2.5h4M7 2.5v4L4.5 9h7L9 6.5v-4M8 9v4.5",
  close: "M4 4l8 8M12 4l-8 8",
  at: "M10.5 8a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Zm0 0v1a1.8 1.8 0 0 0 3.5 0V8A6 6 0 1 0 11.5 13",
  index: "M3 3.5h10M3 6.5h10M3 9.5h6M3 12.5h6M11.5 10v4M9.5 12h4",
  related: "M4 3a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3ZM12 3a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3ZM8 10a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3ZM5.5 4.5h5M4.7 5.9l2.6 4.3M11.3 5.9l-2.6 4.3",
  back: "M10 3.5 5.5 8l4.5 4.5",
  note: "M4 2.5h6l2.5 2.5v8.5h-8.5ZM10 2.5V5h2.5M6 8h4M6 10.5h4",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="jz-icon"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
