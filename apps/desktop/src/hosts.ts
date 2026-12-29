/**
 * Sites that may load inside the player: YouTube and Google, logins included. There is no address bar there, so nobody would
 * notice another site: that opens in the browser. The same list is in LtNativePlugin.java (Android): change them together,
 * the test compares them.
 */

/** The country domains of Google. `google.<anything>` would also be google.example.com, which can be anybody's. */
export const GOOGLE_DOMAINS =
  'com ad ae al am as at az ba be bf bg bi bj bs bt by ca cat cd cg ch ci cl cm cn cv cz de dj dk dm dz ee es fi fm fr ge gg gl gm gr gy hn hr ht hu ie im iq is it je jo kg ki kz la li lk lt lu lv md me mg mk mn mu mv mw ne nl no nr nu pl pn ps pt ro rs ru rw sc se sh si sk sm sn so sr st td tg tl tm tn to tt vu ws ' +
  'co.ao co.bw co.ck co.cr co.id co.il co.in co.jp co.ke co.kr co.ls co.ma co.mz co.nz co.th co.tz co.ug co.uk co.uz co.ve co.vi co.za co.zm co.zw ' +
  'com.af com.ag com.ar com.au com.bd com.bh com.bn com.bo com.br com.bz com.co com.cu com.cy com.do com.ec com.eg com.et com.fj com.gh com.gi com.gt com.hk com.jm com.kh com.kw com.lb com.ly com.mm com.mt com.mx com.my com.na com.ng com.ni com.np com.om com.pa com.pe com.pg com.ph com.pk com.pr com.py com.qa com.sa com.sb com.sg com.sl com.sv com.tj com.tr com.tw com.ua com.uy com.vc com.vn';

const PLAYER_HOSTS = new RegExp(`(^|\\.)(youtube\\.com|gstatic\\.com|google\\.(${GOOGLE_DOMAINS.replace(/\./g, '\\.').replace(/ /g, '|')}))$`);

export function hostAllowed(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && PLAYER_HOSTS.test(u.hostname);
  } catch {
    return false;
  }
}
