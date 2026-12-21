/** App-only texts (the jam UI itself uses the extension's lib/i18n.ts). */
const en = {
  jam: 'Jam',
  ytmusic: 'YouTube Music',
  spotify: 'Spotify',
  open: 'Open',
  back: 'Back',
  home: 'Home',
  ytHint: 'Log in to YouTube Music here (a free account works). The jam plays in this player, also when the app is in the background.',
  spAppHint: 'The jam plays in your own Spotify app. Keep it open and logged in on this device.',
  spLocalOn: 'Spotify app found: the app controls it directly (a free account works).',
  spLocalOff: 'Spotify app not running. Start it and the app picks it up by itself.',
  openSpotifyApp: 'Open Spotify',
  noPlayers: 'The players only work in the desktop and Android app. Here you only see the jam screen.',
  jamRunning: 'Jam running',
};
type Dict = typeof en;
const nl: Dict = {
  jam: 'Jam',
  ytmusic: 'YouTube Music',
  spotify: 'Spotify',
  open: 'Openen',
  back: 'Terug',
  home: 'Start',
  ytHint: 'Log hier in bij YouTube Music (een gratis account werkt). De jam speelt in deze speler, ook als de app op de achtergrond staat.',
  spAppHint: 'De jam speelt in je eigen Spotify-app. Houd die open en ingelogd op dit toestel.',
  spLocalOn: 'Spotify-app gevonden: de app bestuurt die rechtstreeks (een gratis account werkt).',
  spLocalOff: 'De Spotify-app draait niet. Start hem en de app vindt hem vanzelf.',
  openSpotifyApp: 'Open Spotify',
  noPlayers: 'De spelers werken alleen in de desktop- en Android-app. Hier zie je enkel het jamscherm.',
  jamRunning: 'Jam bezig',
};
const dict = navigator.language.toLowerCase().startsWith('nl') ? nl : en;
export const at = (k: keyof Dict) => dict[k];
