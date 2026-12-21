/**
 * Replaces the extension's lib/i18n.ts in the app (see vite.config.ts): the
 * same texts, except where the extension talks about browser tabs or the
 * Spotify web player. In the app YouTube Music plays in its own tab of the
 * app, and Spotify plays in the user's real Spotify app.
 */
import { errorText as extErrorText, t as extT } from '../../extension/lib/i18n';
import { native } from './native';

type Texts = Record<string, string>;

const nl = (navigator.language ?? '').toLowerCase().startsWith('nl');

/** The app drives the Spotify app on this computer directly (Linux, MPRIS): no Premium needed. */
function localSpotify(): boolean {
  try {
    return native().os === 'linux';
  } catch {
    return false;
  }
}

function overrides(): Texts {
  const local = localSpotify();
  if (nl) {
    return {
      st_noPlayer_ytmusic: 'Open het tabblad YouTube Music om de jam te horen.',
      st_noPlayer_spotify: local
        ? 'Open de Spotify-app op deze computer om de jam te horen (een gratis account werkt).'
        : 'Open de Spotify-app en koppel Spotify bij Instellingen (Premium) om de jam te horen.',
      'err_spotify-no-tab': 'Open de Spotify-app.',
      'err_spotify-web-load-failed': 'Spotify startte het nummer niet. Is de Spotify-app open en ingelogd?',
      'err_spotify-local-load-failed': 'Spotify startte het nummer niet. Is de Spotify-app open en ingelogd?',
      'err_spotify-local-no-search': 'Koppel Spotify bij Instellingen om in Spotify te zoeken.',
      'err_spotify-web-no-token': 'Koppel Spotify bij Instellingen om in Spotify te zoeken.',
      'err_ytmusic-no-tab': 'Open het tabblad YouTube Music.',
      spOptional: local
        ? 'Nodig om in Spotify te zoeken. De jam speelt in je eigen Spotify-app; op deze computer werkt dat ook met een gratis account.'
        : 'De jam speelt in je eigen Spotify-app. De app bestuurt die via Spotify, en daarvoor is Spotify Premium nodig.',
      spStep1: 'Maak een gratis app aan op het Spotify-dashboard: kies een naam, vink "Web API" aan en voeg de redirect-URI van "Handmatig instellen" hieronder toe.',
      spStep2Hint: 'Plak hier de Client ID (of de link van je app).',
      spHomeHint: 'De jam speelt in je eigen Spotify-app.',
      spNoPremium: local
        ? 'Geen Premium: geen probleem op deze computer, de app bestuurt Spotify hier rechtstreeks.'
        : 'Geen Premium: Spotify laat alleen Premium-accounts besturen, dus meeluisteren via Spotify lukt hier niet.',
      ytSetup: 'YouTube Music werkt met elk account (gratis of Premium). Het speelt in het tabblad YouTube Music van de app.',
    };
  }
  return {
    st_noPlayer_ytmusic: 'Open the YouTube Music tab to hear the jam.',
    st_noPlayer_spotify: local
      ? 'Open the Spotify app on this computer to hear the jam (a free account works).'
      : 'Open the Spotify app and connect Spotify in Settings (Premium) to hear the jam.',
    'err_spotify-no-tab': 'Open the Spotify app.',
    'err_spotify-web-load-failed': 'Spotify did not start the song. Is the Spotify app open and logged in?',
    'err_spotify-local-load-failed': 'Spotify did not start the song. Is the Spotify app open and logged in?',
    'err_spotify-local-no-search': 'Connect Spotify in Settings to search Spotify.',
    'err_spotify-web-no-token': 'Connect Spotify in Settings to search Spotify.',
    'err_ytmusic-no-tab': 'Open the YouTube Music tab.',
    spOptional: local
      ? 'Needed to search Spotify. The jam plays in your own Spotify app; on this computer a free account works too.'
      : 'The jam plays in your own Spotify app. The app controls it through Spotify, which needs Spotify Premium.',
    spStep1: 'Create a free app on the Spotify dashboard: pick a name, tick "Web API" and add the redirect URI from "Manual setup" below.',
    spStep2Hint: 'Paste the Client ID (or the link of your app) here.',
    spHomeHint: 'The jam plays in your own Spotify app.',
    spNoPremium: local
      ? 'No Premium: fine on this computer, the app controls Spotify here directly.'
      : 'No Premium: Spotify only lets Premium accounts be controlled, so listening along via Spotify does not work here.',
    ytSetup: 'YouTube Music works with any account (free or Premium). It plays in the app\'s YouTube Music tab.',
  };
}

export function t(key: string): string {
  return overrides()[key] ?? extT(key);
}

export function errorText(code: string): string {
  return overrides()[`err_${code}`] ?? extErrorText(code);
}
