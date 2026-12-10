// main.js — boots the game in the page: loading, the fixed-step loop, and all input
// (keyboard, mouse/touch on menus, on-screen driving controls, gamepads).

import { Game, STEP_HZ, STAGES_PER_PAGE, emptyKeys } from './game.js';
import { loadAssets } from './assets.js';
import { Renderer, hitButton, buttonsFor, navButtons, rectOf } from './render.js';
import { Sound } from './audio.js';
import { SoundWatcher } from './sound-events.js';
import { lerpBattle } from './battle.js';
import { validStage } from './stages.js';
import { Telemetry } from './telemetry.js';
import { VERSION } from './version.js';

const DT = 1000 / STEP_HZ;

// localStorage can be unavailable (private mode, blocked storage); never let that break the game.
const store = {
  get(k) {
    try { const v = localStorage.getItem('funkytruck.' + k); return v === null ? null : JSON.parse(v); } catch { return null; }
  },
  set(k, v) {
    try { localStorage.setItem('funkytruck.' + k, JSON.stringify(v)); } catch { /* ignore */ }
  },
};

const canvas = document.getElementById('game');
const loading = document.getElementById('loading');
const loadingBar = document.getElementById('loading-bar');
const touchUI = document.getElementById('touch');

let game, renderer;

// Anonymous play results (telemetry.js), sent to the game's own server: only from the real
// site (not a local server or a preview), with Share Play Stats on, and never with a test parameter.
const LIVE_HOST = 'funkytruck.petercdavidson.com';
const telemetry = new Telemetry({
  store,
  version: VERSION,
  uuid: () => crypto.randomUUID(),
  enabled: () => !!game?.shareStats && location.hostname === LIVE_HOST && !new URLSearchParams(location.search).has('test'),
  send: (p) => fetch('/api/play', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p), keepalive: true })
    // (turned away as bad data: don't send it again; anything else: try again later)
    .then((r) => (r.ok ? 'sent' : r.status >= 400 && r.status < 500 && r.status !== 429 ? 'rejected' : 'failed'), () => 'failed'),
});
const sound = new Sound();
const watcher = new SoundWatcher();
let engineState = { on: false };
let scrapeState = { on: false, speed: 0 };

// Browsers only start audio after the player taps or presses a key. (iOS Safari only takes the
// end of a tap as one, so listen for that too.)
for (const ev of ['pointerdown', 'pointerup', 'touchstart', 'touchend', 'click', 'keydown']) window.addEventListener(ev, () => sound.unlock(), { capture: true });

// ---------------------------------------------------------------------------------------------
// Input state. Several sources can hold the same control, so each source keeps its own keys
// and the game sees the OR of all of them.

const keyboard = emptyKeys();
const touchKeys = emptyKeys();
const padKeys = emptyKeys();

function combineKeys() {
  if (!game) return;   // (the page can come back into view, letting go of touches, while still loading)
  const k = emptyKeys();
  for (const src of [keyboard, touchKeys, padKeys]) for (const n in k) k[n] = k[n] || src[n];
  game.keys = k;
}

const KEY_MAP = {
  ArrowUp: 'up', KeyW: 'up',
  ArrowDown: 'down', KeyS: 'down',
  ArrowLeft: 'left', KeyA: 'left',
  ArrowRight: 'right', KeyD: 'right',
  KeyP: 'pause',
  KeyR: 'upright',
  KeyC: 'boost', ShiftLeft: 'boost', ShiftRight: 'boost', // Sandbox's boost (held)
  Space: ['restart', 'one'], Enter: 'restart', NumpadEnter: 'restart', ControlLeft: 'restart', ControlRight: 'restart',
};

function setTouchMode(on) {
  if (renderer.touchMode === on) return;
  renderer.touchMode = on;
  document.body.classList.toggle('touch-mode', on);
}

/** The mode picker's buttons, and moving its highlight (the arrow keys, or a gamepad) by `delta`. */
const modeButtons = () => buttonsFor('modes', renderer.tall);
function moveModeChoice(delta) {
  const list = modeButtons(), i = list.indexOf(renderer.hover);
  renderer.hover = list[i < 0 ? 0 : (i + delta + list.length) % list.length];
  renderer.padHover = true;
}
/**
 * A controller's menu highlight: move it to the nearest button in direction (dx, dy), measured
 * between button centres, preferring ones straight in line. With nothing highlighted, the first.
 */
/** Screens whose buttons are a column of options with the way out below them, off to one side. */
const OPTION_LISTS = new Set(['options', 'pauseOptions', 'cameraOptions', 'pauseCamera', 'padMap']);
function moveMenuHighlight(dx, dy) {
  const list = navButtons(game.screen, game, renderer.tall);
  if (!list.length) return;
  renderer.padHover = true;               // outlined, so it shows from across the room
  if (!list.includes(renderer.hover)) { renderer.hover = (game.screen === 'sandbox' && list.find((b) => b.action === 'sbGo')) || list[0]; return; }
  const c = (b) => { const R = rectOf(b, game); return [R.x + R.w / 2, R.y + R.h / 2]; };
  const [x0, y0] = c(renderer.hover);
  let best = null, bestScore = Infinity;
  for (const b of list) {
    if (b === renderer.hover) continue;
    const [x, y] = c(b);
    const along = (x - x0) * dx + (y - y0) * dy, across = Math.abs((x - x0) * dy - (y - y0) * dx);
    if (along <= 2) continue;
    const score = along + 2.5 * across;
    if (score < bestScore) { bestScore = score; best = b; }
  }
  // Sandbox's settings: up off the top goes to Go!
  if (!best && dy < 0 && game.screen === 'sandbox') best = list.find((b) => b.action === 'sbGo') || null;
  if (!best) {
    // Off the edge: wrap round to the furthest button the other way, in line if there's one (on a
    // list of options, up or down, the furthest whether it's in line or not: up from the top goes
    // to the way out at the bottom).
    const inLine = dy && OPTION_LISTS.has(game.screen) ? 0.1 : 2.5;
    for (const b of list) {
      const [x, y] = c(b);
      const along = (x - x0) * dx + (y - y0) * dy, across = Math.abs((x - x0) * dy - (y - y0) * dx);
      const score = along + inLine * across;
      if (along < -2 && score < bestScore) { bestScore = score; best = b; }
    }
  }
  if (best) renderer.hover = best;
}

/** Start the mode highlighted in the mode picker (Classic if none is). */
function chooseMode() {
  const b = modeButtons().includes(renderer.hover) ? renderer.hover : null;
  doAction(b ? b.action : 'classicSelect');
}

/**
 * Esc: while driving, pause (and resume); otherwise back a level as usual. (The easter egg, a
 * truck wrecked on the spot, is Delete or Backspace: `wreckKey`.)
 */
function escape() {
  if (game.screen === 'playing' || game.screen === 'paused') { game.togglePause(); return; }
  if (game.screen === 'classicSelect') { doAction('play'); return; }
  if (game.screen === 'padMap') { if (game.padListen) game.padListen = null; else doAction('options'); return; }
  if (game.sandboxPick || game.sandboxInfo) { doAction('sbPickClose'); return; }
  if (game.screen === 'pauseOptions') { doAction('pauseBack'); return; }
  if (game.screen === 'cameraOptions' || game.screen === 'pauseCamera') { game.closeCamera(); return; }
  if (game.screen === 'sandboxTweaks') { doAction('tweaksBack'); return; }
  if ((game.screen === 'stats' || game.screen === 'sandboxStats') && game.resetConfirm) { doAction('resetNo'); return; }
  if (game.screen === 'sandboxStats') { doAction('sandbox'); return; }
  if (game.screen !== 'title') goMenu();
}

/** Sandbox's presses: a missile, and the jump. */
const PRESS_KEYS = { KeyX: 'fire', KeyZ: 'jump' };

// Whether the menus are being worked with a controller or the arrow keys (rather than a mouse or
// a finger): then each new menu starts with its first button highlighted.
let navInput = false;
// Enter / Space while they're still held after pressing a highlighted button (so they don't go on
// to restart a run on the screen that button opened).
const keysSwallowed = new Set();

function onKey(e, down) {
  // With Cmd or Ctrl held (Cmd-Shift-4 for a screenshot, say), Shift is part of a shortcut, not boost.
  if (down && (e.metaKey || e.ctrlKey) && (e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'MetaLeft' || e.code === 'MetaRight')) {
    keyboard.boost = false; combineKeys();
    return;
  }
  const name = KEY_MAP[e.code];
  const wreckKey = (e.code === 'Delete' || e.code === 'Backspace') && game?.screen === 'playing';
  if (name || e.code === 'Escape' || PRESS_KEYS[e.code] || wreckKey) e.preventDefault();
  if (down) { setTouchMode(false); renderer.padMode = false; }
  if (down && !e.repeat) {
    if (e.code === 'Escape') { escape(); return; }
    // the easter egg: outside 2006 Mode, the truck being driven is wrecked on the spot (in Classic
    // and Time Trial it can't finish the stage after)
    if (wreckKey) { if (game.selfWreck()) sound.play('wreck'); return; }
    if (e.code === 'KeyF') { toggleFullscreen(); return; }
    if (e.code === 'KeyM') { doAction('sound'); return; }
    if (PRESS_KEYS[e.code]) { game.press(PRESS_KEYS[e.code]); return; }
    if (e.code.startsWith('Arrow')) navInput = true;   // (the arrow keys: menus highlight their first button)
    const lit = renderer.padHover && navButtons(game.screen, game, renderer.tall).includes(renderer.hover);
    if (game.screen === 'title' && !lit && (e.code === 'Space' || e.code === 'Enter')) { doAction('play'); moveModeChoice(0); return; }
    if (game.screen === 'modes') {
      if (name === 'up' || name === 'down') { moveModeChoice(name === 'up' ? -1 : 1); return; }
      if (e.code === 'Space' || e.code === 'Enter' || e.code === 'NumpadEnter') { chooseMode(); return; }
    }
    if (game.screen === 'classicSelect' && !renderer.padHover && (e.code === 'Space' || e.code === 'Enter' || e.code === 'NumpadEnter')) { doAction('classic'); return; }
  }
  // Menus: the arrow keys move a highlight as a controller's stick does, and Enter or Space
  // presses it (held down, it presses nothing more until it's let go).
  if (down && game.screen !== 'playing' && game.screen !== 'modes' && !game.padListen) {
    const dir = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.code];
    if (dir) { navInput = true; moveMenuHighlight(...dir); return; }
    if (e.code === 'Space' || e.code === 'Enter' || e.code === 'NumpadEnter') {
      if (keysSwallowed.has(e.code)) return;
      const hl = renderer.padHover && navButtons(game.screen, game, renderer.tall).includes(renderer.hover) ? renderer.hover : null;
      if (hl) { keysSwallowed.add(e.code); doAction(hl.action); return; }
    }
  }
  if (!down && keysSwallowed.delete(e.code)) return;
  if (down && keysSwallowed.has(e.code)) return;
  if (name) { for (const n of [name].flat()) keyboard[n] = down; combineKeys(); }
}

window.addEventListener('keydown', (e) => onKey(e, true));
window.addEventListener('keyup', (e) => onKey(e, false));
document.addEventListener('visibilitychange', () => {
  if (!game) return;
  if (document.hidden) game.saveStats();
  // A run under way is kept aside while the page is hidden, in case it's never come back to.
  if (document.hidden) telemetry.hold(game.runInfo('close')); else telemetry.unhold();
});
window.addEventListener('blur', () => {
  window.releaseTouches?.();
  for (const src of [keyboard, touchKeys, padKeys]) Object.assign(src, emptyKeys());
  combineKeys();
  if (game?.screen === 'playing') game.togglePause();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && game?.screen === 'playing') game.togglePause();
  sound.suspend(document.hidden);
  if (!document.hidden) resumePage();
});
/**
 * Back on the page (from another app, or the home screen): let go of every finger, put the page
 * back at the top (iOS can come back with it scrolled a little, so touches land below where they
 * look as if they should, and the pause button is off the top), and lay it out again.
 */
function resumePage() {
  window.releaseTouches?.();
  for (const src of [keyboard, touchKeys, padKeys]) Object.assign(src, emptyKeys());
  if (game) combineKeys();
  if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
  if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
  // (measured again at the next frame, not now: a menu tap read in between would miss)
  viewKey = ''; refit = true;
}
let refit = false;
window.addEventListener('pageshow', (e) => { if (e.persisted) resumePage(); });
window.addEventListener('orientationchange', () => setTimeout(resumePage, 300));
window.visualViewport?.addEventListener('resize', () => { viewKey = ''; refit = true; });
window.visualViewport?.addEventListener('scroll', () => { if (window.visualViewport.offsetTop || window.scrollY) window.scrollTo(0, 0); });

function toggleFullscreen() {
  const el = document.documentElement;
  if (document.fullscreenElement) document.exitFullscreen?.();
  else el.requestFullscreen?.().catch(() => {});
}

// ---- menus (mouse and touch)

/** Back a level: from a run, to its stage list (Practice, Time Trial) or the title; else the title. */
function goMenu() {
  const inRun = game.screen === 'playing' || game.screen === 'paused' || game.screen === 'gameOver';
  game.showMenu(inRun ? game.quitScreen : 'title');
}

function doAction(a) {
  const screen0 = game.screen, pick0 = game.sandboxPick, info0 = game.sandboxInfo, held = renderer.padHover ? renderer.hover : null;
  if (a === 'sound') {
    game.toggle('soundOn');
    sound.setEnabled(game.soundOn);
    sound.play('start');
    return;
  }
  sound.play('click');
  if (['oneButton', 'classicTricks', 'classicRetro', 'practiceDamage', 'customDamage', 'customRetro', 'dynamicCamera', 'crashCam', 'ghostOn', 'showFps', 'imperial'].includes(a)) { game.toggle(a); return; }
  if (a === 'shareStats') { game.toggle(a); if (game.shareStats) telemetry.flush(); else telemetry.clear(); return; }
  if (a === 'play') game.showMenu('modes');
  else if (a === 'back') game.showMenu('title');
  else if (a === 'stats') game.showMenu('stats');
  else if (a === 'pauseOptions') game.openPauseOptions();
  else if (a === 'pauseBack') game.closePauseOptions();
  else if (a === 'cameraOptions') game.openCamera();
  else if (a === 'viewWidth') game.cycleViewWidth();
  else if (a === 'lookReset') game.resetLook();
  else if (a === 'resetAsk') game.askReset();
  else if (a === 'resetNo') game.cancelReset();
  else if (a === 'resetYes') game.resetScores();
  else if (a === 'classicSelect') game.showMenu('classicSelect');
  else if (a === 'classic') game.startCampaign();
  else if (a === 'endless') game.startEndless();
  else if (a === 'sandbox') game.showMenu('sandbox');
  else if (a === 'stageEditor') game.showMenu('stageEditor');
  else if (a === 'stageLoad') game.openStageLoad();
  else if (a === 'openEditor') window.open('editor/', 'funkytruck-editor');
  else if (a === 'stageFile') stageFile.click();
  else if (a.startsWith('stage:')) game.pickStage(game.stagePage * STAGES_PER_PAGE + Number(a.slice(6)));
  else if (a.startsWith('stageDel:')) game.deleteStage(game.stagePage * STAGES_PER_PAGE + Number(a.slice(9)));
  else if (a === 'stagePrev') game.turnStagePage(-1);
  else if (a === 'stageNext') game.turnStagePage(1);
  else if (a === 'stagePlay') game.startCustom();
  else if (a === 'sbGo') game.startSandbox();
  else if (a === 'sbStats') game.showMenu('sandboxStats');
  else if (a === 'sbReset') game.resetSandbox();
  else if (a.startsWith('sb:')) { const [, key, d] = a.split(':'); game.stepSandbox(key, Number(d)); }
  else if (a.startsWith('sbPick:')) game.pickSandbox(a.slice(7));
  else if (a.startsWith('sbSet:')) game.setSandbox(game.sandboxPick, Number(a.slice(6)));
  else if (a === 'sbPickClose') { game.pickSandbox(null); game.infoSandbox(null); }
  else if (a.startsWith('sbInfo:')) game.infoSandbox(a.slice(7));
  else if (a === 'tweaks') game.openTweaks();
  else if (a === 'tweaksBack') game.closeTweaks();
  else if (a === 'endRun') game.endRun();
  else if (a === 'trial') game.showMenu('trialSelect');
  else if (a === 'options') { if (game.screen === 'cameraOptions') game.closeCamera(); else game.showMenu('options'); }
  else if (a === 'padMap') game.showMenu('padMap');
  else if (a.startsWith('padSet:')) game.padListen = game.padListen === a.slice(7) ? null : a.slice(7);
  else if (a === 'padReset') game.setPad(null);
  else if (/^trial\d+$/.test(a)) game.startTrial(Number(a.slice(5)));
  else if (a === 'garage') game.showMenu('garage');
  else if (a === 'help') game.showMenu('help');
  else if (a === 'menu') goMenu();
  else if (a === 'quitTitle') game.showMenu('title');
  else if (a === 'again') game.restart();
  else if (a === 'nextStage') { if (game.mode === 'trial') game.nextTrial(); else game.nextPractice(); }
  else if (a === 'resume') game.togglePause();
  else {
    const m = /^(body|paint|tyre|hub)([+-]1)$/.exec(a);
    if (m) game.cycleLook(m[1], Number(m[2]));
  }
  renderer.hover = null;
  // A controller's highlight stays where it was on a screen you press again and again (the
  // Garage's arrows, Sandbox's settings); opening a list of choices goes to the one chosen, and
  // closing it goes back to the setting it was opened from.
  if (held && game.screen === screen0) {
    const nav = navButtons(game.screen, game, renderer.tall), find = (act) => nav.find((b) => b.action === act);
    if (game.sandboxInfo) renderer.hover = find('sbPickClose') || null;
    else if (info0) renderer.hover = find(`sbInfo:${info0}`) || null;
    else if (game.sandboxPick === pick0) renderer.hover = nav.includes(held) ? held : null;
    else if (game.sandboxPick) renderer.hover = find(`sbSet:${game.sandbox[game.sandboxPick]}`) || null;
    else renderer.hover = find(`sbPick:${pick0}`) || null;
  }
  canvas.style.cursor = '';
}

function stagePoint(e) {
  // (laid out for the screen as it is now: it may have changed, or the window resized, since the last frame)
  renderer.layout(game);
  const rect = canvas.getBoundingClientRect();
  return renderer.toMenu(e.clientX - rect.left, e.clientY - rect.top);
}

/** Whether the point (x, y) in menu coordinates is on the title screen's truck. */
function onTitleTruck(x, y) {
  return game.screen === 'title' && game.garageTruck.hits(...renderer.toTitleTruck(x, y));
}

canvas.addEventListener('pointerdown', (e) => {
  setTouchMode(e.pointerType === 'touch');
  const [x, y] = stagePoint(e);
  // The title's truck is drawn over everything, so it's hit first: tap it to knock it up.
  if (onTitleTruck(x, y)) { e.preventDefault(); game.kickTitleTruck(...renderer.toTitleTruck(x, y)); sound.play('boing'); return; }
  const b = hitButton(game.screen, x, y, game, renderer.tall);
  // From File opens the file picker, which a page may only do on a finger's release on iOS (on
  // the press, Safari quietly ignores it; before 1.25.0 it did nothing on an iPhone).
  if (b?.action === 'stageFile' && e.pointerType !== 'mouse') { e.preventDefault(); fileTap = e.pointerId; return; }
  if (b) { e.preventDefault(); doAction(b.action); }
  // A tap away from the mode picker's buttons closes it.
  else if (game.screen === 'modes') { e.preventDefault(); doAction('back'); }
});
let fileTap = null;
canvas.addEventListener('pointerup', (e) => {
  if (fileTap !== e.pointerId) return;
  fileTap = null;
  const b = hitButton(game.screen, ...stagePoint(e), game, renderer.tall);
  if (b?.action === 'stageFile') { e.preventDefault(); doAction('stageFile'); }
});
canvas.addEventListener('pointercancel', () => { fileTap = null; });

canvas.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch') return;
  const [x, y] = stagePoint(e);
  const b = hitButton(game.screen, x, y, game, renderer.tall);
  renderer.hover = b;
  renderer.padHover = false;
  navInput = false;
  canvas.style.cursor = b || onTitleTruck(x, y) ? 'pointer' : '';
});

canvas.addEventListener('pointerleave', () => { renderer.hover = null; });

// ---- on-screen driving controls (multi-touch)
//
// One handler for the whole page, not one per button: each finger presses whichever control it's
// over now, so a finger can come down anywhere and slide onto a button (or from one to another,
// across the screen), and a missile or jump button fires when a finger slides onto it too. Where a
// finger is is tested against the buttons' boxes here (a few px bigger all round), not by the
// browser's own hit-testing. With one-button controls, a finger on no button is the one button.
// (Since 1.25.0; before, each button only saw fingers that came down on it.)
{
  const fingers = new Map();             // pointer id -> the control it's on (an element, or null)
  const SLOP = 6;                        // px around a button that still count as on it
  const controls = () => [...touchUI.querySelectorAll('[data-key], [data-press]')];
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.display === 'none' || cs.visibility === 'hidden') return null;
    }
    return r;
  };
  /** The control under (x, y): the one whose box (with SLOP) it's in, nearest its middle. */
  const controlAt = (x, y) => {
    let best = null, bestD = Infinity;
    for (const el of controls()) {
      const r = shown(el);
      if (!r || x < r.left - SLOP || x > r.right + SLOP || y < r.top - SLOP || y > r.bottom + SLOP) continue;
      const d = Math.hypot(x - (r.left + r.right) / 2, y - (r.top + r.bottom) / 2);
      if (d < bestD) { best = el; bestD = d; }
    }
    return best;
  };
  const driving = () => game && (game.screen === 'playing' || game.screen === 'paused') && renderer?.touchMode;
  const update = () => {
    const held = new Set(fingers.values());
    for (const el of controls()) {
      if (el.dataset.key) { touchKeys[el.dataset.key] = held.has(el); el.classList.toggle('held', held.has(el)); }
    }
    touchKeys.one = !!game?.oneButtonActive && [...fingers.values()].some((c) => c === null);
    combineKeys();
  };
  const press = (el) => {
    if (!el?.dataset.press) return;
    game.press(el.dataset.press);
    el.classList.add('held');
    setTimeout(() => el.classList.remove('held'), 120);
  };
  // (The pause, flip and sound buttons keep their own handlers: a finger that comes down on one
  // isn't a driving finger.)
  const own = (e) => e.target instanceof Element && e.target.closest('#corner, #sound-button');
  document.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch' || own(e)) return;
    setTouchMode(true);
    if (!driving()) return;
    const el = controlAt(e.clientX, e.clientY);
    // (every finger is followed, so one that comes down off the buttons can slide onto one; the
    // canvas still sees those)
    if (el || game.oneButtonActive) e.preventDefault();
    fingers.set(e.pointerId, el);
    press(el);
    update();
  }, { capture: true });
  document.addEventListener('pointermove', (e) => {
    if (!fingers.has(e.pointerId)) return;
    const el = controlAt(e.clientX, e.clientY);
    if (el === fingers.get(e.pointerId)) return;
    fingers.set(e.pointerId, el);
    press(el);
    update();
  }, { capture: true });
  for (const ev of ['pointerup', 'pointercancel']) {
    document.addEventListener(ev, (e) => { if (fingers.delete(e.pointerId)) update(); }, { capture: true });
  }
  // Every finger let go, as when the page is left: iOS doesn't always send the ends of touches
  // that were down when you switched away, and a finger it never ends would hold its button.
  window.releaseTouches = () => { fingers.clear(); for (const el of controls()) el.classList.remove('held'); update(); };
}

// Load Stage's From File: a level saved from the Stage Editor (or anywhere), brought into the game.
const stageFile = document.getElementById('stage-file');
stageFile.addEventListener('change', async () => {
  const f = stageFile.files[0];
  stageFile.value = '';
  if (!f) return;
  const text = await f.text().catch(() => '');
  // A cloud folder's online-only file (Dropbox, iCloud) can reach the page with nothing in it.
  if (!text.trim()) { window.alert("That file is empty. If it's in Dropbox, iCloud or another cloud folder, it may not be downloaded yet: make it available offline (or copy it out of that folder) and try again."); return; }
  let v = null;
  try { v = JSON.parse(text); } catch { /* not JSON */ }
  if (v && !v.name) v.name = f.name.replace(/\.json$/i, '');
  if (!game.bringInStage(v)) window.alert("That file isn't a stage the game can play.");
});

// (On the pointer's release, not 'click': the page cancels touches' default actions to stop
// Safari's magnifier, and on iOS that means taps never turn into clicks.)
document.getElementById('sound-button').addEventListener('pointerup', (e) => {
  e.preventDefault();
  e.stopPropagation();
  doAction('sound');
});
document.getElementById('sound-button').addEventListener('pointerdown', (e) => e.stopPropagation());

document.getElementById('pause-button').addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  game.togglePause();
});

document.getElementById('upright-button').addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  if (game.upright()) sound.play('click');
});

// Stop long-press menus and double-tap zoom from getting in the way on phones.
document.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('dblclick', (e) => e.preventDefault());
// iOS Safari takes a double tap then a hold as selecting text, and pops up its magnifier.
// Cancelling the touch's default action stops that (and any other selection or zoom gesture);
// the game's own controls use pointer events, which still arrive.
for (const ev of ['touchstart', 'touchend']) {
  document.addEventListener(ev, (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
}
// Four fingers down at once while driving: the wreck easter egg (where it applies).
document.addEventListener('touchstart', (e) => {
  if (e.touches.length >= 4 && game?.screen === 'playing' && game.selfWreck()) sound.play('wreck');
}, { passive: true });

// ---- gamepads

let padPauseWasDown = false;
let padStartWasDown = false;
let padUpWasDown = false, padDownWasDown = false;
let padFireWasDown = false, padJumpWasDown = false, padTopWasDown = false, padWreckWasDown = false;
let padTitleWas = '';   // the title truck's last controller nudge held ('jump', 'back', 'forwards' or '')
let padSelectWasDown = false, padBackWasDown = false;
let padDir = '', padDirNext = 0;
let padSwallowA = false;                  // A pressed a menu button: it restarts nothing until let go
let padHeld = new Set();                  // the buttons held at the last look (the Controller screen)          // the stick / d-pad direction held in menus, and when it repeats

function pollGamepads() {
  const pads = navigator.getGamepads ? [...navigator.getGamepads()].filter(Boolean) : [];
  game.padConnected = pads.length > 0;     // the Options screen shows Controller Mappings
  Object.assign(padKeys, emptyKeys());
  let pauseDown = false, startDown = false, upDown = false, downDown = false, fireDown = false, jumpDown = false;
  let leftDown = false, rightDown = false, selectDown = false, backDown = false, topDown = false, wreckDown = false;
  let titleNudge = '';
  const M = game.padMap || {};
  // The Controller screen, waiting for a button: the first one pressed (not one already held).
  if (game.screen === 'padMap' && game.padListen) {
    const now = new Set();
    for (const p of pads) p.buttons.forEach((x, i) => { if (x?.pressed) now.add(i); });
    const fresh = [...now].find((i) => !padHeld.has(i));
    padHeld = now;
    if (fresh !== undefined) { sound.unlock(); game.setPad(game.padListen, fresh); sound.play('click'); }
    // (and nothing else this time: the press is used up)
    padSelectWasDown = padBackWasDown = padStartWasDown = true;
    return;
  }
  const wasHeld = padHeld;
  padHeld = new Set();
  for (const p of pads) p.buttons.forEach((x, i) => { if (x?.pressed) padHeld.add(i); });
  // A fresh button press: try to start the sound (browsers that count it as a gesture allow it).
  if ([...padHeld].some((i) => !wasHeld.has(i))) sound.unlock();
  for (const p of pads) {
    const b = (i) => !!p.buttons[i]?.pressed;
    const ax = p.axes[0] || 0;
    // (driving: the buttons as set on the Controller screen, game.padMap; the d-pad and stick too)
    const on = (action) => (M[action] || []).some(b);
    padKeys.up ||= on('gas') || b(12);
    padKeys.down ||= on('brake') || b(13);
    padKeys.left ||= b(14) || ax < -0.4;
    padKeys.right ||= b(15) || ax > 0.4;
    padKeys.restart ||= b(0) || b(9);
    padKeys.one ||= on('gas');
    padKeys.boost ||= on('boost');                 // Sandbox: boost (RB),
    fireDown ||= on('fire');                       // fire a missile (X),
    jumpDown ||= on('jump');                       // jump (LB);
    topDown ||= on('top');                         // jump, or flip upright when you can (Y);
    wreckDown ||= on('wreck');                     // wreck the truck (the right stick clicked in)
    pauseDown ||= on('pause');                     // Start
    startDown ||= b(0) || b(9);
    upDown ||= b(12) || (p.axes[1] || 0) < -0.5;
    downDown ||= b(13) || (p.axes[1] || 0) > 0.5;
    leftDown ||= b(14) || ax < -0.5;
    rightDown ||= b(15) || ax > 0.5;
    selectDown ||= b(0);
    backDown ||= b(1) || b(8);                     // B, or Back / Select
    // The title screen's truck: jump it (Y or LB, the jump buttons), or tip it back or forwards
    // (LT / RT, or the right stick left / right).
    const rx = p.axes[2] || 0;
    titleNudge ||= on('top') || on('jump') ? 'jump' : b(6) || rx < -0.5 ? 'back' : b(7) || rx > 0.5 ? 'forwards' : '';
  }
  if (padHeld.size || Object.values(padKeys).some(Boolean)) renderer.padMode = true;
  if (pads.length) {
    if (startDown || selectDown || backDown || upDown || downDown || leftDown || rightDown || pauseDown) navInput = true;
    const inMenu = game.screen !== 'playing';
    if (pauseDown && !padPauseWasDown && (game.screen === 'playing' || game.screen === 'paused')) game.togglePause();
    else if (startDown && !padStartWasDown && game.screen === 'title' && !navButtons('title', game, renderer.tall).includes(renderer.hover)) { doAction('play'); moveModeChoice(0); }
    else if (game.screen === 'modes' && startDown && !padStartWasDown && !renderer.hover) chooseMode();
    else if (inMenu) {
      // Menus: the stick or d-pad moves the highlight (repeating while held), A presses it, B goes back.
      const dir = upDown ? 'up' : downDown ? 'down' : leftDown ? 'left' : rightDown ? 'right' : '';
      const now = performance.now();
      if (dir && (dir !== padDir || now >= padDirNext)) {
        padDirNext = now + (dir !== padDir ? 380 : 140);
        const [dx, dy] = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[dir];
        moveMenuHighlight(dx, dy);
      }
      padDir = dir;
      const hl = navButtons(game.screen, game, renderer.tall).includes(renderer.hover) ? renderer.hover : null;
      if (hl) padKeys.restart = false;    // A presses the highlighted button rather than Play Again
      if (selectDown && !padSelectWasDown && hl) { padSwallowA = true; doAction(hl.action); }
      else if (backDown && !padBackWasDown && game.screen !== 'paused' && game.screen !== 'gameOver') escape();
    }
    if (!inMenu) padDir = '';
    if (fireDown && !padFireWasDown) game.press('fire');
    if (jumpDown && !padJumpWasDown) game.press('jump');
    // Y: flip upright when that's on offer (on your roof, stuck), else jump.
    if (topDown && game.screen === 'playing') {
      if (game.canUpright || game.righting > 0) padKeys.upright = true;
      else if (!padTopWasDown) game.press('jump');
    }
    if (wreckDown && !padWreckWasDown && game.screen === 'playing' && game.selfWreck()) sound.play('wreck');
    if (titleNudge && titleNudge !== padTitleWas && game.nudgeTitleTruck(titleNudge)) sound.play('boing');
    if (padSwallowA && !startDown) padSwallowA = false;
    padKeys.restart = padKeys.restart && game.screen === 'gameOver' && !padSwallowA;
    combineKeys();
  }
  padPauseWasDown = pauseDown;
  padStartWasDown = startDown;
  padUpWasDown = upDown;
  padDownWasDown = downDown;
  padFireWasDown = fireDown;
  padJumpWasDown = jumpDown;
  padTopWasDown = topDown;
  padWreckWasDown = wreckDown;
  padTitleWas = titleNudge;
  padSelectWasDown = selectDown;
  padBackWasDown = backDown;
}

// ---------------------------------------------------------------------------------------------
// Fixed 70 Hz simulation with interpolated rendering, so motion is smooth at any refresh rate.

function snapshot() {
  const t = game.truck, g = game.garageTruck;
  return {
    T: t.T.slice(), camX: game.camX, camY: game.camY, zoom: game.zoom, rr: t.rearWheelRot, fr: t.frontWheelRot,
    G: game.ghostT && game.screen !== 'title' ? game.ghostT.slice() : null,
    gT: g.T.slice(), grr: g.rearWheelRot, gfr: g.frontWheelRot,
    W: game.wreck ? game.wreck.T.slice() : null,
    B: game.battle ? game.battle.snapshot() : null,
  };
}

function lerpView(a, b, t) {
  const L = (x, y) => x + (y - x) * t;
  return {
    T: a.T.map((x, i) => L(x, b.T[i])), camX: L(a.camX, b.camX), camY: L(a.camY, b.camY), zoom: L(a.zoom, b.zoom),
    rr: L(a.rr, b.rr), fr: L(a.fr, b.fr),
    gT: a.gT.map((x, i) => L(x, b.gT[i])), grr: L(a.grr, b.grr), gfr: L(a.gfr, b.gfr),
    W: a.W && b.W && a.W.length === b.W.length ? a.W.map((x, i) => L(x, b.W[i])) : b.W,
    G: a.G && b.G ? a.G.map((x, i) => L(x, b.G[i])) : b.G,
    B: b.B && lerpBattle(a.B, b.B, t),
    t,
  };
}

let last = 0, acc = 0, prev = null, seenTeleport = -1, seenShift = 0;
let botRun = null;   // ?test=bot: the stage bot's run being played back ({ run, n: steps so far })

/** The screen's safe-area insets (CSS px), read from an element padded by them. */
const safeProbe = document.createElement('div');
safeProbe.style.cssText = 'position:fixed;inset:0;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
document.body.appendChild(safeProbe);
function safeInsets() {
  const cs = getComputedStyle(safeProbe), n = (v) => parseFloat(v) || 0;
  return { t: n(cs.paddingTop), r: n(cs.paddingRight), b: n(cs.paddingBottom), l: n(cs.paddingLeft) };
}

/** Tell the page where the game view is, so the pause and flip buttons sit inside it. */
let viewKey = '';
function placeView() {
  const rect = canvas.getBoundingClientRect(), k = renderer.cssPerDevice;
  const x = rect.left + renderer.offX * k, y = rect.top + renderer.offY * k, w = renderer.viewW * renderer.scale * k;
  const key = `${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${renderer.viewH.toFixed(1)}`;
  if (key === viewKey) return;
  viewKey = key;
  // The screen's safe area (clear of rounded corners and a notch) inside the game view, in stage
  // units, for the HUD.
  const sa = safeInsets(), u = 1 / (renderer.scale * k), h = renderer.viewH * renderer.scale * k;
  renderer.safe = {
    l: Math.max(0, sa.l - x) * u, r: Math.max(0, sa.r - (window.innerWidth - x - w)) * u,
    t: Math.max(0, sa.t - y) * u, b: Math.max(0, sa.b - (window.innerHeight - y - h)) * u,
  };
  const st = document.documentElement.style;
  st.setProperty('--view-x', `${x}px`); st.setProperty('--view-y', `${y}px`); st.setProperty('--view-w', `${w}px`);
  st.setProperty('--view-h', `${renderer.viewH * renderer.scale * k}px`);
}

/** 2006 Mode: where the pause button is, in stage units, for the renderer to draw it in big pixels. */
const pauseButton = document.getElementById('pause-button');
function retroPausePlace() {
  const b = pauseButton.getBoundingClientRect(), c = canvas.getBoundingClientRect();
  const k = renderer.cssPerDevice, f = 1 / (renderer.scale * k);   // stage units per CSS pixel
  if (!b.width) { renderer.retroPause = null; return; }
  renderer.retroPause = { x: ((b.left - c.left) / k - renderer.offX) / renderer.scale, y: ((b.top - c.top) / k - renderer.offY) / renderer.scale, w: b.width * f, h: b.height * f, f };
}

/** 2006 Mode draws the game at most this often (frames a second), with no smoothing between steps. */
const RETRO_FPS = 30;
const RETRO_SCREENS = new Set(['playing', 'paused', 'pauseOptions', 'pauseCamera', 'gameOver']);
let retroDrawn = -Infinity, drawnScreen = '';

// The frame rate (an option): frames drawn over the last half second, shown in the corner.
const fpsBox = document.getElementById('fps');
let fpsFrames = 0, fpsSince = 0;
let fpsKey = '';
/**
 * Where the frame rate goes in the menus (the page's CSS: --fps-line, the line it's on): level
 * with the title's version, or, where a button's in the way there, just under it.
 */
function placeFps() {
  if (!game.showFps) return;
  const line = renderer.versionLine, key = `${game.screen},${line.toFixed(1)},${viewKey},${fpsBox.textContent.length}`;
  if (key === fpsKey) return;
  fpsKey = key;
  const top = canvas.getBoundingClientRect().top, box = fpsBox.getBoundingClientRect();
  let y = line;
  for (const b of navButtons(game.screen, game, renderer.tall)) {
    const R = rectOf(b, game), [x0, y0] = renderer.fromMenu(R.x, R.y), [x1, y1] = renderer.fromMenu(R.x + R.w, R.y + R.h);
    if (x0 < box.right + 2 && x1 > box.left - 2 && y0 < y + 4 && y1 > y - 12) y = Math.min(y1 + 14, canvas.clientHeight - 16);
  }
  document.documentElement.style.setProperty('--fps-line', `${Math.round(top + y)}px`);
}
function countFrame(now) {
  fpsBox.hidden = !game.showFps;
  if (!game.showFps) { fpsFrames = 0; fpsSince = now; return; }
  fpsFrames++;
  if (now - fpsSince >= 500) {
    fpsBox.textContent = `${Math.round(fpsFrames * 1000 / (now - fpsSince))} fps`;
    fpsFrames = 0; fpsSince = now;
  }
}

/** With a controller or the arrow keys in use, a menu just opened has its first button highlighted. */
let navScreen = '', navPick = null;
function highlightNewMenu() {
  if (game.screen === navScreen && (game.sandboxPick || game.sandboxInfo) === navPick) return;
  navScreen = game.screen; navPick = game.sandboxPick || game.sandboxInfo;
  if (!navInput || game.screen === 'playing') return;
  const list = navButtons(game.screen, game, renderer.tall);
  if (list.includes(renderer.hover)) { renderer.padHover = true; return; }
  // Sandbox's settings start on Go!, everything else on its first button.
  const first = (game.screen === 'sandbox' && !game.sandboxPick && list.find((b) => b.action === 'sbGo')) || list[0];
  if (first) { renderer.hover = first; renderer.padHover = true; }
}

/**
 * The site's icon (the tab's, and the home screen's) shows your truck as you've built it in the
 * garage: made again whenever its look changes (Renderer.truckIcon).
 */
let iconLook = '';
function updateIcon() {
  const L = game.look, key = `${L.body},${L.paint},${L.tyre},${L.hub}`;
  if (key === iconLook || !renderer) return;
  iconLook = key;
  try {
    for (const [rel, size] of [['icon', 64], ['apple-touch-icon', 256]]) {
      const link = document.querySelector(`link[rel="${rel}"]`);
      if (link) link.href = renderer.truckIcon(L, size).toDataURL('image/png');
    }
  } catch { /* (the page's own icons stay) */ }
}

function frame(now) {
  requestAnimationFrame(frame);
  updateIcon();
  if (!last) last = now;
  // Sandbox's slow motion runs fewer steps a second (each step is the same as ever).
  const slow = game.mode === 'sandbox' && game.screen === 'playing' ? game.slowMotion : 1;
  acc += Math.min(now - last, 250) * slow;
  last = now;
  pollGamepads();
  const before = game.screen;
  let steps = 0;
  while (acc >= DT && steps < 8) {
    prev = snapshot();
    if (botRun && game.screen === 'playing') {
      // (an input every 7 steps: gas * 3 + lean, as tools/stage-bot.mjs has it)
      const a = Number(botRun.run[Math.floor(botRun.n++ / 7)] ?? 0), gas = Math.floor(a / 3), lean = a % 3;
      Object.assign(game.keys, { up: gas === 1, down: gas === 2, left: lean === 1, right: lean === 2 });
    }
    game.step();
    if (game.shiftCount !== seenShift) {
      // Endless Mode scrolled the world left, or a looping track jumped back a repeat; move the
      // previous frame with it.
      seenShift = game.shiftCount;
      for (let i = 0; i < 10; i += 2) { prev.T[i] -= game.lastShift; prev.T[i + 1] -= game.lastShiftY; }
      prev.camX -= game.lastShift; prev.camY -= game.lastShiftY;
      prev.W = null; prev.B = null;
    }
    const heard = watcher.observe(game);
    for (const e of heard.events) sound.play(e.type, e);
    engineState = heard.engine;
    scrapeState = heard.scrape;
    acc -= DT;
    steps++;
    if (game.screen !== before) break;
  }
  if (steps === 8 || game.screen !== before) acc = 0;
  if (game.teleportCount !== seenTeleport) { seenTeleport = game.teleportCount; prev = null; }
  if (game.screen !== 'playing') { engineState = { on: false }; scrapeState = { on: false, speed: 0 }; }
  sound.updateEngine(engineState);
  sound.updateScrape(scrapeState);
  sound.updateBoost({ on: game.screen === 'playing' && !!game.battle?.boosting, speed: Math.min(1, game.speedKmh / 300) });
  highlightNewMenu();
  // Tell the page which screen this is before drawing, so the on-screen controls always match it.
  const ds = document.body.dataset;
  if (ds.screen !== game.screen) ds.screen = game.screen;
  game.soundBlocked = game.soundOn && !sound.ready && !document.hidden && game.padConnected;
  const snd = game.soundOn ? '1' : '0';
  if (ds.sound !== snd) ds.sound = snd;
  const retroOn = game.rules?.retro ? '1' : '0';
  if (ds.retro !== retroOn) ds.retro = retroOn;
  // 2006 Mode: a frame every 1/30 s (a few ms early is fine: the screen's own frames are what
  // it waits on), showing the latest step as it is.
  const retro = !!game.rules.retro && RETRO_SCREENS.has(game.screen);
  const draw = !retro || game.screen !== drawnScreen || now - retroDrawn >= 1000 / RETRO_FPS - 4;
  if (refit && renderer) { refit = false; fit(); }
  if (draw) {
    if (retro) retroDrawn = now;
    drawnScreen = game.screen;
    if (retro) retroPausePlace();
    const cur = snapshot();
    const t = !retro && ['playing', 'title', 'modes', 'garage'].includes(game.screen) ? Math.min(acc / DT, 1) : 1;
    renderer.draw(game, prev ? lerpView(prev, cur, t) : { ...cur, B: cur.B && lerpBattle(null, cur.B, 1) });
    placeView();
    placeFps();
    countFrame(now);
  }
  const one = game.oneButtonActive ? '1' : '0', up = game.canUpright && game.screen === 'playing' ? '1' : '0';
  if (ds.onebutton !== one) ds.onebutton = one;
  if (ds.upright !== up) ds.upright = up;
  if (ds.mode !== game.mode) ds.mode = game.mode;
  if (game.battle?.opts.weapons) showCounts(game.battle);
}

/** Sandbox: what's left (always ∞), on the touch buttons. */
const fireCount = document.getElementById('fire-count'), jumpCount = document.getElementById('jump-count');
function showCounts(b) {
  const U = b.tune.unlimited, f = U ? '∞' : String(b.missilesLeft), j = U ? '∞' : String(b.jumps);
  if (fireCount.textContent !== f) { fireCount.textContent = f; fireCount.parentElement.classList.toggle('empty', !U && b.missilesLeft === 0); }
  if (jumpCount.textContent !== j) { jumpCount.textContent = j; jumpCount.parentElement.classList.toggle('empty', !U && b.jumps === 0); }
}

function fit() {
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const rect = canvas.getBoundingClientRect();
  renderer.resize(rect.width, rect.height, dpr, game);
}

/**
 * Test hook for automated screenshots, e.g. ?test=play&stage=5&frames=400&touch=1
 *   test   = title | modes | classicSelect | stats | options | garage | help | practice | trials | sandboxSetup
 *            | play | classic | trial | endless | sandbox | paused | gameover
 *            | bot (a Stages run of `stage` driven by the stage bot's run, tests/fixtures/stage-runs.json)
 *            (trial: a Time Trial of `stage`, 9 for All Nine; classic: Classic from `stage`)
 *   stage  = stage index for play (0-8), frames = steps to simulate with the gas held
 *   retro  = 1 for 2006 Mode (play, classic, trial, custom), tricks = 0 for Classic with tricks off
 *   seed   = for endless: a number, so the same course comes up every time
 *   test=custom plays the level being edited in the Stage Editor, editor/ (damage=0 for no damage)
 *   look   = body,tyre,hub[,paint] (e.g. 3,2,4,0), touch = 1 to show the touch controls
 * Nothing is saved to storage while this is active.
 */
function applyTestParams() {
  const q = new URLSearchParams(location.search);
  const test = q.get('test');
  if (!test) return;
  // The Stage Editor (editor/) leaves the level being edited here.
  const custom = test === 'custom' ? validStage(store.get('editorLevel'), game.data.collision.length) : null;
  game.store = { get: () => null, set: () => {} };
  if (q.get('touch') === '1') setTouchMode(true);
  if (q.get('look')) {
    const [body, tyre, hub, paint] = q.get('look').split(',').map(Number);
    Object.assign(game.look, { body, tyre, hub, paint: Number.isInteger(paint) ? paint : body });
  }
  const frames = Number(q.get('frames')) || 0;
  if (q.get('pad') === '1') { game.padConnected = true; navigator.getGamepads = () => [{ buttons: [], axes: [] }]; }
  const screens = { garage: 'garage', help: 'help', classicSelect: 'classicSelect', practice: 'trialSelect', trials: 'trialSelect', sandboxSetup: 'sandbox', sandboxStats: 'sandboxStats', title: 'title', modes: 'modes', stats: 'stats', options: 'options' };
  if (screens[test]) {
    game.showMenu(screens[test]);
    for (let i = 0; i < 300; i++) game.step();
    return;
  }
  if (test === 'bot') {
    // The stage bot's run (tools/stage-bot.mjs) played back as a Stages run, at the game's own pace.
    const stage = Number(q.get('stage')) || 0;
    game.practiceDamage = true; game.ghostOn = false;
    game.showMenu('title');
    fetch('tests/fixtures/stage-runs.json').then((r) => r.json()).then((f) => {
      const run = f.runs[stage + 1];
      if (!run) return;
      game.startTrial(stage);
      botRun = { run, n: 0 };
    }).catch(() => {});
    return;
  }
  if (test === 'endless') {
    let s = Number(q.get('seed')) || 1;
    game.random = () => (s = (s * 16807) % 2147483647) / 2147483647;
    game.startEndless();
  } else if (test === 'sandbox') {
    game.sandbox.course = Number(q.get('course')) || 0; // 0 Endless, 1-9 the stages, then the stunt tracks
    game.startSandbox();
  } else if (test === 'trial') {
    if (q.get('damage') === '0') game.practiceDamage = false;
    game.startTrial(Number(q.get('stage')) || 0);
  } else if (test === 'classic') {
    game.startCampaign({ tricks: q.get('tricks') !== '0', retro: q.get('retro') === '1' });
    const stage = Number(q.get('stage')) || 0;
    if (stage) { game.level = stage; game.startStage(); }
  } else if (test === 'custom') {
    // The editor's Play: its finish line if it has one (Restart in the pause menu).
    if (!custom) { game.showMenu('title'); return; }
    game.customDamage = q.get('damage') !== '0';
    game.customRetro = q.get('retro') === '1';
    game.startCustom(-1, custom);
  } else {
    if (q.get('retro') === '1') game.trialRetro = true;
    if (q.get('damage') === '0') game.practiceDamage = false;
    game.startPractice(Number(q.get('stage')) || 0);
  }
  game.keys.up = true;
  for (let i = 0; i < frames && game.screen === 'playing'; i++) {
    game.keys.right = game.truck.bodyRot < -25; game.keys.left = game.truck.bodyRot > 25;
    game.step();
  }
  game.keys = emptyKeys();
  if (test === 'paused') game.togglePause();
  if (test === 'gameover') { game.damage = 1000; for (let i = 0; i < 400 && game.screen === 'playing'; i++) game.step(); }
}

async function boot() {
  try {
    const assets = await loadAssets('assets/', (p) => { loadingBar.style.width = `${Math.round(p * 100)}%`; });
    game = new Game(assets.levels, { store });
    game.onRunEnd = (run) => { telemetry.report(run)?.catch(() => {}); };
    telemetry.resume().catch(() => {});   // anything left from last time
    sound.setEnabled(game.soundOn);
    renderer = new Renderer(canvas, assets);
    window.__funkyTruck = { game, renderer }; // handy for debugging in the console
    setTouchMode(window.matchMedia('(pointer: coarse)').matches);
    new ResizeObserver(fit).observe(canvas);
    fit();
    loading.hidden = true;
    applyTestParams();
    requestAnimationFrame(frame);
  } catch (err) {
    loading.textContent = `Couldn't start the game: ${err.message}`;
    throw err;
  }
}

boot();
