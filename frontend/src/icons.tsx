const P = {
  sparkle: 'M8 1.5l1.6 4.9 4.9 1.6-4.9 1.6L8 14.5l-1.6-4.9L1.5 8l4.9-1.6z',
  comment: 'M2.5 3h11v7.5h-6L4 13.5v-3H2.5z',
  reflow: 'M2 3h3v4H2zM2 9h3v4H2zM11 6h3v4h-3zM5 5h3v6H5M8 8h3',
  refresh: 'M13 8a5 5 0 1 1-1.5-3.6M13 2.5v3h-3',
  moon: 'M13 9.5A5.5 5.5 0 1 1 6.5 3a4.5 4.5 0 0 0 6.5 6.5z',
  sun: 'M8 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM8 1v2M8 13v2M1 8h2M13 8h2M3 3l1.4 1.4M11.6 11.6L13 13M3 13l1.4-1.4M11.6 4.4L13 3',
  help: 'M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM6.2 6.2a1.9 1.9 0 1 1 2.6 1.8c-.5.2-.8.6-.8 1.1v.4M8 11.3v.2',
  check: 'M3 8.5l3 3 7-7',
  undo: 'M5 4L2 7l3 3M2 7h8a4 4 0 0 1 0 8H7',
  split: 'M2 3h12v10H2zM8 3v10',
  inline: 'M2 3h12v10H2zM2 8h12',
  copy: 'M5 5h8v9H5zM3 11V2h8',
  chevron: 'M4 6l4 4 4-4',
  map: 'M2 4l4-2 4 2 4-2v10l-4 2-4-2-4 2zM6 2v10M10 4v10',
  close: 'M4 4l8 8M12 4l-8 8',
  plus: 'M8 3v10M3 8h10',
  minus: 'M3 8h10',
  fit: 'M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4',
  trash: 'M3 4h10M6 4V2.5h4V4M4.5 4l.7 10h5.6l.7-10',
  pencil: 'M10.5 2.5l3 3L6 13H3v-3z',
  eye: 'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM8 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4z',
  next: 'M4 3l5 5-5 5M11 3v10',
  search: 'M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zM14 14l-3.5-3.5',
}

export type IconName = keyof typeof P

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
      <path d={P[name]} />
    </svg>
  )
}

export function Logo({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="7" fill="#1e1e1e" />
      <path d="M12 9C15 9 14 16 16.5 16M12 23C15 23 14 16 16.5 16" fill="none" stroke="#8b8b8b" strokeWidth="1.8" />
      <rect x="3" y="6" width="9" height="6" rx="1.5" fill="#3794ff" />
      <rect x="3" y="20" width="9" height="6" rx="1.5" fill="#3794ff" />
      <circle cx="23" cy="16" r="7" fill="#3fb950" />
      <path d="M19.6 16.2l2.3 2.3 4.5-4.7" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
