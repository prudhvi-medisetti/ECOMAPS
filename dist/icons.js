const shapes = {
  nav: '<path d="M12 2 21 22 12 17.5 3 22Z" fill="currentColor" stroke-width="1.4"/>',
  locate: '<path d="M21 3 3 10l8 3 3 8z" fill="currentColor"/>',
  target:
    '<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/><path d="M12 2v3m10 7h-3M12 22v-3M2 12h3"/>',
  fork: '<path d="M4 3v5c0 4 6 4 6 0V3M7 3v18M19 21V3c-3 1-5 6-4 11h4"/>',
  home: '<path d="m3 10 9-8 9 8v10a1 1 0 0 1-1 1h-6v-7h-4v7H4a1 1 0 0 1-1-1z" fill="currentColor" stroke-width="1.3"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  next: '<path d="m9 5 7 7-7 7"/>',
  down: '<path d="m5 9 7 7 7-7"/>',
  edit: '<path d="M14 5l5 5M4 15 16 3a2 2 0 0 1 3 0l2 2a2 2 0 0 1 0 3L9 20l-6 1z"/>',
  turn: '<path d="M6 21V12a5 5 0 0 1 5-5h10m-5-5 5 5-5 5"/>',
  sound:
    '<path d="M3 9h4l5-5v16l-5-5H3z" fill="currentColor"/><path d="M16 8q4 4 0 8m3-11q6 7 0 14"/>',
  mute: '<path d="M3 9h4l5-5v16l-5-5H3z" fill="currentColor"/><path d="m16 9 6 6m0-6-6 6"/>',
  play: '<path d="M6 4a1.5 1.5 0 0 1 2-1l13 8a1.2 1.2 0 0 1 0 2L8 21a1.5 1.5 0 0 1-2-1z" fill="currentColor" stroke="none"/>',
  list: '<path d="M9 5h12M9 12h12M9 19h12M3 5h1M3 12h1M3 19h1"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  close: '<path d="m5 5 14 14M5 19 19 5"/>',
  pin: '<path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>',
  cube: '<path d="m12 2 9 5v10l-9 5-9-5V7zm0 20V12L3 7m9 5 9-5"/>',
  road: '<path d="M3 19h13a4 4 0 0 0 0-8H8a3 3 0 0 1 0-6h9"/><circle cx="19" cy="5" r="2"/><circle cx="4" cy="19" r="2"/>',
  plus: '<path d="M4 12h16M12 4v16"/>',
  minus: '<path d="M4 12h16"/>',
  search: '<circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
  vehicle:
    '<circle cx="5" cy="16" r="4"/><circle cx="19" cy="16" r="4"/><path d="M5 16 9 9h7l-5 7H5m6 0-4-9H4m15 9L15 5h-3"/>',
  car: '<path d="M3 18v-6l3-6h12l3 6v6zM3 12h18M5 18v2m14-2v2M6 15h2m8 0h2"/>',
  walk: '<circle cx="14" cy="4" r="2"/><path d="m7 22 4-7 1-7-6 4m6-4 3 5h4m-8 1 5 3 1 5"/>',
  bike: '<circle cx="5" cy="17" r="4"/><circle cx="19" cy="17" r="4"/><path d="M1 9h5l4 6h3l3-7 3 9m-3-9-2-4h-3M8 11h7"/>',
  fit: '<path d="M3 9V4h5m8 0h5v5m0 6v5h-5M8 20H3v-5"/><circle cx="12" cy="12" r="3"/>',
  rotate: '<path d="M4 8a9 9 0 1 1 0 8M4 3v5h5"/>',
  pause: '<path d="M8 5v14M16 5v14" stroke-width="4"/>',
};
export const icon = (n, s = 20) =>
  '<svg viewBox="0 0 24 24" width="' +
  s +
  '" height="' +
  s +
  '" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  shapes[n] +
  '</svg>';
