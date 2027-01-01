// The icons of the launcher's apps: lines on a grid of 24, like the others in index.html.

const LINES = {
  camera: '<path d="M4 8h3.2L9 5h6l1.8 3H20a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.2" r="3.4"/>',
  microphone: '<rect x="9" y="2.5" width="6" height="11.5" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5v4"/>',
  speaker: '<path d="M3.5 9.5v5H7l5 4.5V5L7 9.5z"/><path d="M15.5 9.2a4 4 0 0 1 0 5.6M18.3 6.5a8 8 0 0 1 0 11"/>',
  screen: '<rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M9.5 8h5M9.5 12h5M9.5 16h2"/>',
  flashlight: '<path d="M7 3h10v4l-2.5 3.5V21h-5V10.5L7 7zM7 7h10M12 13.5v2"/>',
  vibration: '<rect x="8" y="4" width="8" height="16" rx="2"/><path d="M4.5 8.5v7M1.5 10.5v3M19.5 8.5v7M22.5 10.5v3"/>',
  motion: '<rect x="8.5" y="6.5" width="7" height="11" rx="1.5" transform="rotate(28 12 12)"/><path d="M3 10a9.2 9.2 0 0 1 7.5-7.1L8.2 1M21 14a9.2 9.2 0 0 1-7.5 7.1l2.3 1.9"/>',
  location: '<path d="M12 21.5s7-6.3 7-11.7a7 7 0 1 0-14 0c0 5.4 7 11.7 7 11.7z"/><circle cx="12" cy="9.8" r="2.5"/>',
  scanner: '<path d="M3 8V5a2 2 0 0 1 2-2h3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3M3 12h18"/>',
  nfc: '<path d="M6 9a6 6 0 0 1 0 6M10.5 6.5a11 11 0 0 1 0 11M15 4a16 16 0 0 1 0 16"/>',
  report: '<path d="M8 4H6a1 1 0 0 0-1 1v15a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1h-2"/><rect x="8" y="2.5" width="8" height="4" rx="1"/><path d="m8.5 13.5 2.5 2.5 4.5-5"/>',
  call: '<rect x="2.5" y="6" width="12.5" height="12" rx="2.5"/><path d="m15 10.8 6-3.6v9.6l-6-3.6"/>',
  present: '<rect x="2.5" y="4" width="19" height="12.5" rx="2"/><path d="M8.5 20.5h7M12 13.2V7.8M9.4 10.2 12 7.6l2.6 2.6"/>',
  hangup: '<path d="M2.8 14.6c5-5.4 13.4-5.4 18.4 0l-2.3 2.6-3.6-1.5v-2.6a11 11 0 0 0-6.6 0v2.6l-3.6 1.5z"/>',
  muted: '<path d="M15 9.5V5.8a3 3 0 0 0-5.8-1M9 9.5V11a3 3 0 0 0 4.6 2.5M5.5 11a6.5 6.5 0 0 0 10.3 5.3M18.3 12.6c.1-.5.2-1 .2-1.6M12 17.5v4M3.5 3.5l17 17"/>',
  nocamera: '<path d="M9 5h6l1.8 3H20a1 1 0 0 1 1 1v8.5M17.5 19H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1h2.5M9.6 10.8a3.4 3.4 0 0 0 4.7 4.8M3.5 3.5l17 17"/>',
  chat: '<path d="M4 4.5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-8l-5 4v-4H4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z"/>',
  draw: '<path d="m4 20 1-4.2L16.2 4.6a2.2 2.2 0 0 1 3.2 3.2L8.2 19zM14 6.8 17.2 10"/>',
  open: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7.5a4 4 0 0 1 7.7-1.5M12 15v2"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7.5a4 4 0 0 1 8 0V11M12 15v2"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  forward: '<path d="m9 5 7 7-7 7"/>',
  parts: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.8"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.8"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.8"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.8"/>',
  phone: '<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M10.5 18.5h3"/>',
  tablet: '<rect x="4" y="2.5" width="16" height="19" rx="2.5"/><path d="M10.5 18.5h3"/>',
  computer: '<rect x="3" y="4" width="18" height="12.5" rx="2"/><path d="M8.5 20.5h7M12 16.5v4"/>',
  hub: '<rect x="3" y="4.5" width="18" height="6" rx="1.8"/><rect x="3" y="13.5" width="18" height="6" rx="1.8"/><path d="M7 7.5h.01M7 16.5h.01M11 7.5h6M11 16.5h6"/>',
  group: '<circle cx="8.5" cy="8" r="3.2"/><path d="M2.5 19.5c0-3.4 2.6-5.6 6-5.6s6 2.2 6 5.6M15.5 5.2a3.2 3.2 0 0 1 0 5.7M17.3 14.3c2.5.6 4.2 2.6 4.2 5.2"/>',
  games: '<rect x="3.5" y="3.5" width="17" height="17" rx="4"/><path d="M8.2 8.2h.01M15.8 15.8h.01M12 12h.01M15.8 8.2h.01M8.2 15.8h.01" stroke-width="2.6"/>',
  relay: '<circle cx="12" cy="5.5" r="3"/><path d="M12 8.5v3M4.5 19l4-4M19.5 19l-4-4"/><rect x="8" y="11.5" width="8" height="5" rx="1.5"/><circle cx="4" cy="20" r="1.2" fill="currentColor"/><circle cx="20" cy="20" r="1.2" fill="currentColor"/>',
  files: '<path d="M13.5 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5z"/><path d="M13.5 3v5.5H19M12 17.5v-6M9.5 14l2.5-2.5 2.5 2.5"/>',
  photo: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="8.8" cy="9.6" r="1.6"/><path d="m4 17 5-4.5 3.5 3 3-2.5 4.5 4"/>',
  distance: '<path d="M3 12h18M3 12l3.5-3.5M3 12l3.5 3.5M21 12l-3.5-3.5M21 12l-3.5 3.5"/><path d="M12 8V5M12 19v-3"/>',
  dice: '<rect x="3.5" y="3.5" width="17" height="17" rx="4"/><path d="M8.2 8.2h.01M15.8 15.8h.01M12 12h.01" stroke-width="2.6"/>',
  four: '<circle cx="7.5" cy="7.5" r="3.4" fill="currentColor"/><circle cx="16.5" cy="7.5" r="3.4"/><circle cx="7.5" cy="16.5" r="3.4"/><circle cx="16.5" cy="16.5" r="3.4" fill="currentColor"/>',
  ships: '<path d="M4 15.5h16l-2.2 4.2H6.2zM12 15.5v-11l5.5 7.5H12M9 7v5H6.5z"/>',
  hockey: '<rect x="5" y="2.5" width="14" height="19" rx="2.5"/><path d="M5 12h14"/><circle cx="12" cy="17" r="1.8"/><circle cx="9.5" cy="7" r=".9" fill="currentColor"/>',
  print: '<path d="M7 8V3.5h10V8M7 16.5H5a1.5 1.5 0 0 1-1.5-1.5V9.5A1.5 1.5 0 0 1 5 8h14a1.5 1.5 0 0 1 1.5 1.5V15a1.5 1.5 0 0 1-1.5 1.5h-2"/><rect x="7" y="13" width="10" height="7.5" rx="1"/>',
  picked: '<circle cx="12" cy="12" r="9" fill="currentColor"/><path d="m8 12.3 2.8 2.7L16 9.5" stroke="#fff"/>',
  unpicked: '<circle cx="12" cy="12" r="9"/>',
  turn: '<path d="M11 19H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5M13 5h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-5"/><circle cx="12" cy="12" r="3"/><path d="m18 22-3-3 3-3M6 2l3 3-3 3"/>',
};

export function icon(name, size = 24) {
  const holder = document.createElement('template');
  holder.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${LINES[name]}</svg>`;
  return holder.content.firstChild;
}
