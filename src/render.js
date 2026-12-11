// render.js — draws the game onto a 2D canvas.
//
// All drawing uses the original 576x448 stage coordinates (y down, clockwise rotation), scaled to
// the canvas. Tiles are drawn in device pixels with snapped edges so they never show seams.

import { TILE, STAGE_W, STAGE_H, STEP_HZ, RESET_WAIT, STAGES_PER_PAGE, METRES_PER_TILE, VIEW_WIDTHS } from './game.js';
import { HUD_FONT, TITLE_FONT, BODY_PAINTS, tileImage } from './assets.js';
import { TRICK } from './tricks.js';
import { VERSION, BUILD } from './version.js';
import { Wreck } from './wreck.js';
import { damagedFrame, hitFrame, damageStage, Smoke, enginePoint, wispShare, strutBend, rattle, damagedTyre, damagedHub, damagedBar } from './render-damage.js';
import { EXTRA_SHAPES } from './extra-shapes.js';
import { RecordingContext } from './record-ctx.js';
import { TRIAL_ALL, TRIAL_STUNTS, formatTime, formatGap } from './trial.js';
import { battleBack, battleFront, battleHud } from './render-battle.js';
import { circles } from './battle.js';
import { PAD_ACTIONS, padName } from './pad.js';
import { cloudsNear, CRITTERS, truckCircles, wreckCircles, skyAt, SKY, hash2, moonPhase, moonShadow } from './critters.js';

/**
 * Sandbox's layers of clouds, farthest first: each moves past at `depth` of the world's speed
 * (from 1/1000 for the farthest to 1/10 for the nearest, evenly spread in between by ratio),
 * and the farther off, the smaller, fainter and softer (`blur`, in stage px).
 */
/** Cloud sprites kept (see `cloudSprite`), and how many new ones a frame may make ahead of time. */
const CLOUD_CACHE = 160, CLOUD_WARM = 4;
const CLOUD_LAYERS = [
  { depth: 0.001, size: 0.4, alpha: 0.3, blur: 5 },
  { depth: 0.0025, size: 0.5, alpha: 0.4, blur: 4.5 },
  { depth: 0.0063, size: 0.62, alpha: 0.52, blur: 4 },
  { depth: 0.016, size: 0.76, alpha: 0.66, blur: 3.5 },
  { depth: 0.04, size: 0.88, alpha: 0.8, blur: 3 },
  { depth: 0.1, size: 1, alpha: 0.92, blur: 2.5 },
];
import { SANDBOX_ROWS, SANDBOX_ROW, sandboxValue } from './sandbox.js';
import { formatSpeed, formatDistance, formatHeight, formatMach, speedoShare } from './units.js';

const DEG = Math.PI / 180;
/** Where the tumbleweed art's round hitbox (50 px across) is centred in assets/tumbleweed.png. */
const WEED_CENTRE = [30.5, 32.5];
const FILL_SCREENS = new Set(['playing', 'paused', 'pauseOptions', 'pauseCamera', 'sandboxTweaks', 'gameOver']);
const MENU_SCREENS = new Set(['title', 'modes', 'stats', 'options', 'cameraOptions', 'padMap', 'help', 'garage', 'classicSelect', 'trialSelect', 'sandbox', 'sandboxStats', 'stageEditor', 'stageLoad']);
// Drawn over the world through Renderer.overlayLayer; the paused ones aren't drawn again until something on them changes.
const OVERLAY_SCREENS = new Set(['paused', 'pauseOptions', 'pauseCamera', 'sandboxTweaks']);
const PAUSED_SCREENS = OVERLAY_SCREENS; // (all of them: Tweaks is opened from the pause menu)
const AHEAD = '#8ff0a4', BEHIND = '#ffb0a0'; // Time Trial gaps: ahead of / behind your best
const FILL_TILE = 1;   // solid dirt
const BUTTON_FILL = 'rgba(107, 74, 64, 0.92)';
const BOX_FILL = 'rgba(140,97,79,0.96)', BOX_EDGE = 'rgba(255,255,255,0.6)'; // the game-over box and the mode picker
const MILESTONE_GOLD = '#ffe27a';
/**
 * How the backdrop moves up and down outside 2006 Mode: the share of the camera's height above the
 * start it moves down (stage units), easing smoothly towards the most it moves up (up) or down
 * (down) rather than stopping dead at them.
 */
const BACKDROP = { y: 0.06, up: 80, down: 420 };
const TRUCK_SHADE = 0.6;
/** The red flash as the truck takes damage (Renderer.hitFlash): the least it flashes for any damage, the damage that adds a full flash, how fast it fades (a second), and how red the truck goes. */
const HIT = { least: 0.55, full: 150, fade: 1.8, tint: 0.28, red: [255, 40, 30] };
/** The truck's points at rest, as the garage truck settles (for the site's icon, Renderer.truckIcon). */
const ICON_POSE = [288, 172, 252, 170, 324, 170, 263, 147, 313, 147];
/** The smoke's resolution: device pixels to a world pixel (Renderer.smoke). */
const SMOKE_RES = 1.25;
/** How far round the truck (world px) `shaded` works. */
const SHADE_PAD = 70;
/** A rounded box bigger than this (device px) is drawn once and copied (Renderer.boxImage). */
const BIG_BOX = 120000;
const MOON = { rise: SKY.find(([, , a]) => a >= 1)[0], depth: 1 / 4800, r: 240 };   // the moon (see Renderer.moon)   // how far the truck darkens toward the sky's colour as it goes black (at the sky's darkest)
/** The HUD in a tall view: how much bigger, how far down from the top (stage units), and where the middle's news goes (a share of the view's height). */
const HUD_TALL = { k: 1.5, top: 12, middle: 0.2 };

// ---------------------------------------------------------------------------------------------
// Clickable areas per screen. `label` buttons are drawn by us; the rest are hotspots over the
// original art. `show(game)` hides a button when it returns false. Actions are handled in main.js.
//
// Each screen has two layouts. BUTTONS is the usual one, on the original 576x448 stage, with the
// options as small on/off switches down the right-hand side. TALL_BUTTONS is for windows at least
// as tall as they are wide (a phone held upright): a narrower page, TALL_W across and TALL_H[screen]
// down, that is scaled up to fill the width, with everything in one column.

const r = (x, y, w, h) => ({ x, y, w, h });
const onOff = (v) => (v ? 'On' : 'Off');
const option = (y, label, action) => ({ rect: r(428, y, 132, 20), label, action, small: true });

/** The controls in use, by the names the player sees. */
const controlsName = (g, r) => (g.oneButton ? 'One Button' : r?.touchMode ? 'Pedals' : 'Standard');
/** What the controls in use do. */
function controlsAbout(g, r) {
  if (g.oneButton) return r?.touchMode ? 'Hold anywhere on the screen to drive, and to tilt back in the air' : 'Space (or the up arrow) drives, and tilts back in the air';
  return r?.touchMode ? 'Pedals on the right drive and reverse; the left buttons tilt' : 'The arrow keys drive and tilt';
}
const notRetro = (g) => !g.rules.retro;

/**
 * The Options screen: [name, action, what it does, applies(game), its setting]. Each row is the
 * name and what it does as text, with the setting in a button that changes it. The pause menu's
 * Options shows only those that apply to the run (the cameras and units aren't 2006 Mode's).
 */
const OPTIONS = [
  ['♪ Sound', 'sound', () => 'Engine, landings, tricks and crashes', null, (g) => onOff(g.soundOn)],
  ['Controls', 'oneButton', controlsAbout, null, (g, r) => controlsName(g, r)],
  ['Camera', 'cameraOptions', () => 'How much you see, and how the camera pulls back', notRetro, () => 'Set ›'],
  ['Units', 'imperial', (g) => (g.imperial ? 'Speeds in mph, heights in feet and miles' : 'Speeds in km/h, heights in metres and kilometres'), notRetro, (g) => (g.imperial ? 'Imperial' : 'Metric')],
  ['Show Frame Rate', 'showFps', () => 'Frames per second, in the bottom left corner', null, (g) => onOff(g.showFps)],
  // (on the Options screen only: not one to change in the pause menu)
  ['Share Play Stats', 'shareStats', () => 'Share anonymous play stats with the developer', () => false, (g) => onOff(g.shareStats)],
];
/** The Camera screen (from Options, and the pause menu's Options), laid out as Options is. */
const CAMERA_OPTIONS = [
  ['View Width', 'viewWidth', (g) => `${Math.round(VIEW_WIDTHS[g.viewWidth][1] * 100)}% of the usual view, everything smaller`, null, (g) => VIEW_WIDTHS[g.viewWidth][0]],
  ['Dynamic Camera', 'dynamicCamera', () => 'Pulls back to show more when you go fast or fly high', null, (g) => onOff(g.dynamicCamera)],
  ['Dynamic Crash Cam', 'crashCam', () => 'Pulls back to keep every piece of a wrecked truck in view', null, (g) => onOff(g.crashCam)],
];
/** Option row i: where its name goes (x, y) and its button (rect). */
const optionLine = (i, tall) => (tall ? { x: 22, y: 84 + 70 * i, w: 196, rect: r(232, 84 + 70 * i, 108, 40) }
  : { x: 78, y: 58 + 46 * i, w: 290, rect: r(386, 58 + 46 * i, 110, 28) });
const optionRow = (i, tall) => optionLine(i, tall).rect;
/** The Options screen's rows: the options, with Controller Mappings after Controls when a gamepad is connected. */
const optionRows = (g) => OPTIONS.flatMap((o) => (o[1] === 'oneButton' && g.padConnected ? [o, ['Controller Mappings', 'padMap', () => 'Which gamepad button does what', null, () => 'Set']] : [o]));
const optionIndex = (g, action) => optionRows(g).findIndex((o) => o[1] === action);

/** The pause menu's Options: the options that apply, in 2006 Mode or not, then Back. */
function pauseOptionButtons(tall, extra = {}) {
  return [true, false].flatMap((retro) => {
    const when = (g) => !!g.rules?.retro === retro;
    const list = OPTIONS.filter((o) => !o[3] || o[3]({ rules: { retro } }));
    return [
      ...list.map(([name, action, , , value], i) => ({ rect: optionRow(i, tall), label: value, action, name, line: i, show: when, ...extra })),
      { rect: tall ? r(80, 560, 200, 38) : r(229, 400, 120, 25), label: 'Back', action: 'pauseBack', show: when, ...extra },
    ];
  });
}
/** The Camera screen's buttons (from Options, or over a paused run): a row per option, then Back. */
function cameraButtons(tall, back, extra = {}) {
  return [
    ...CAMERA_OPTIONS.map(([name, action, , , value], i) => ({ rect: optionRow(i, tall), label: value, action, name, line: i, ...extra })),
    { rect: tall ? r(80, 560, 200, 38) : r(229, 400, 120, 25), label: 'Back', action: back, ...extra },
  ];
}
/** Which rows of options a screen of them shows. */
const optionsOn = (screen, g) => (screen === 'options' ? optionRows(g) : screen === 'pauseOptions' ? OPTIONS.filter((o) => !o[3] || o[3](g)) : CAMERA_OPTIONS);
/** The Options screen's buttons: a row per option (placed by where it is in optionRows), then Menu. */
function optionButtons(tall, extra = {}) {
  const rows = [...OPTIONS.slice(0, 2), ['Controller Mappings', 'padMap', null, null, () => 'Set'], ...OPTIONS.slice(2)];
  return [
    ...rows.map(([name, action, , , value]) => ({ rect: (g) => optionRow(optionIndex(g, action), tall), label: value, action, name,
      line: (g) => optionIndex(g, action), show: action === 'padMap' ? (g) => !!g.padConnected : undefined, ...extra })),
    { rect: tall ? r(80, 600, 200, 38) : r(229, 404, 120, 25), label: 'Menu', action: 'menu', ...extra },
  ];
}

/**
 * The Controller screen: a row per action, laid out as Options is: the action's name as text, and
 * its buttons in a button (tap it, then press the gamepad button for it); then Reset and Back.
 */
const padLine = (i, tall) => (tall ? { x: 22, y: 84 + 54 * i, rect: r(200, 84 + 54 * i - 4, 140, 40) }
  : { x: 110, y: 62 + 36 * i, rect: r(330, 62 + 36 * i - 2, 140, 26) });
const padRow = (i, tall) => padLine(i, tall).rect;
function padMapButtons(tall) {
  const B = tall ? T_BIG : {};
  return [
    ...PAD_ACTIONS.map(([action, name], i) => ({ rect: padRow(i, tall), action: `padSet:${action}`, name, line: i,
      label: (g) => (g.padListen === action ? 'Press a button…' : (g.padMap[action] || []).map(padName).join(' or ') || '—'),
      ...B })),
    { rect: tall ? r(30, 84 + 54 * PAD_ACTIONS.length + 40, 145, 40) : r(160, 400, 120, 25), label: 'Reset', action: 'padReset', ...B },
    { rect: tall ? r(185, 84 + 54 * PAD_ACTIONS.length + 40, 145, 40) : r(296, 400, 120, 25), label: 'Back', action: 'options', ...B },
  ];
}

/** High Scores: Reset and Menu, or while a reset is being confirmed, Yes (once it may) and No. */
/** High Scores' buttons, or (`sandbox`) Sandbox Stats': Reset (asked, then confirmed) and the way out. */
function statsButtons(tall, extra = {}, sandbox = false) {
  const asking = (g) => !!g.resetConfirm, idle = (g) => !g.resetConfirm;
  const left = (g) => Math.ceil(Math.max(0, RESET_WAIT - (g.resetConfirm?.steps ?? 0)) / STEP_HZ);
  const y = tall ? TALL_H[sandbox ? 'sandboxStats' : 'stats'] - 58 : 0;   // (TALL_H isn't there yet for the usual page's buttons)
  return [
    { rect: tall ? r(30, y, 145, 38) : r(160, 412, 120, 25), label: 'Reset', action: 'resetAsk', show: idle, ...extra },
    { rect: tall ? r(185, y, 145, 38) : r(296, 412, 120, 25), label: sandbox ? 'Back' : 'Menu', action: sandbox ? 'sandbox' : 'menu', show: idle, ...extra },
    { rect: tall ? r(50, 404, 125, 44) : r(168, 254, 115, 28), label: (g) => (g.resetReady ? 'Yes, Reset' : `Yes (${left(g)})`), action: 'resetYes',
      show: asking, disabled: (g) => !g.resetReady, ...extra },
    { rect: tall ? r(185, 404, 125, 44) : r(293, 254, 115, 28), label: 'No', action: 'resetNo', show: asking, ...extra },
  ];
}
/** The title's Redux!, in a bright version of your truck's paint (by paint: yellow, red, green, blue, white, sage, pink). */
const REDUX_COLOURS = ['#d8c770', '#e19279', '#b4d469', '#64c6d3', '#d8eaec', '#9cb08d', '#f08cc4'];
/** The title's drop shadow colour. */
const TITLE_SHADOW = '#7d5545';
/** The title screen's buttons. Play opens the mode picker (the 'modes' screen) over it. */
const MENU = [['Play', 'play'], ['Change Truck', 'garage'], ['High Scores', 'stats'], ['Options', 'options'], ['How to Play', 'help']];
/** The game modes, in the mode picker: [label, action, what it is]. */
export const MODES = [
  ['Classic', 'classicSelect', 'The nine stages as the original game had them, with or without tricks'],
  ['Endless', 'endless', 'A course that goes on for ever: how far can you get?'],
  ['Stages', 'trial', 'Any stage: race the clock and your ghost, practise, or play the stunt tracks'],
  ['Sandbox', 'sandbox', 'Any track, with the physics as you like'],
  ['Stage Editor', 'stageEditor', 'Build your own stages, and play them'],
];
const modeRow = (i, tall) => (tall ? r(40, 96 + 66 * i, 280, 38) : r(112, 100 + 30 * i, 120, 25));
/** Where the mode picker's Back button goes, under the last mode (the box ends below it). */
const modesBack = (tall) => (tall ? r(80, 96 + 66 * MODES.length + 20, 200, 36) : r(228, 100 + 30 * MODES.length + 14, 120, 24));
/** The Stage Editor's stages: whether row i of this page has one, and its name. */
const stageAt = (g, i) => g.stages?.[(g.stagePage || 0) * STAGES_PER_PAGE + i];
const CUSTOM_OPTIONS = [
  [(g) => `Damage: ${onOff(g.customDamage)}`, 'customDamage'],
  [(g) => `2006 Mode: ${onOff(g.customRetro)}`, 'customRetro'],
];
/** The Load Stage screen's buttons. */
function stageLoadButtons(tall) {
  const B = tall ? T_BIG : {};
  const many = (g) => (g.stages?.length || 0) > STAGES_PER_PAGE;
  return [
    { rect: tall ? r(80, 60, 200, 38) : r(208, 46, 160, 25), label: 'From File…', action: 'stageFile', ...B },
    ...Array.from({ length: STAGES_PER_PAGE }, (_, i) => [
      { rect: tall ? r(20, 112 + 46 * i, 268, 38) : r(128, 84 + 30 * i, 272, 25), label: (g) => stageAt(g, i)?.name ?? '', action: `stage:${i}`, show: (g) => !!stageAt(g, i), ...(tall ? { size: 14 } : {}) },
      { rect: tall ? r(296, 112 + 46 * i, 44, 38) : r(406, 84 + 30 * i, 26, 25), label: '×', action: `stageDel:${i}`, show: (g) => !!stageAt(g, i), small: true, ...(tall ? { size: 16 } : { size: 13 }) },
    ]).flat(),
    { rect: tall ? r(20, 392, 80, 32) : r(128, 268, 60, 22), label: '◀', action: 'stagePrev', show: many, small: true },
    { rect: tall ? r(260, 392, 80, 32) : r(340, 268, 60, 22), label: '▶', action: 'stageNext', show: many, small: true },
    ...CUSTOM_OPTIONS.map(([label, action], i) => (tall ? { rect: r(95, 440 + 36 * i, 170, 28), label, action, ...T_SMALL } : option(300 + 24 * i, label, action))),
    { rect: tall ? r(30, 560, 145, 38) : r(160, 400, 120, 25), label: 'Play', action: 'stagePlay', disabled: (g) => g.stagePick < 0, ...B },
    { rect: tall ? r(185, 560, 145, 38) : r(296, 400, 120, 25), label: 'Back', action: 'stageEditor', ...B },
  ];
}
function stageEditorButtons(tall) {
  const B = tall ? T_BIG : {};
  return [
    { rect: tall ? r(60, 150, 240, 42) : r(208, 140, 160, 30), label: 'Load Stage', action: 'stageLoad', ...B },
    { rect: tall ? r(60, 206, 240, 42) : r(208, 182, 160, 30), label: 'Open Editor', action: 'openEditor', ...B },
    { rect: tall ? r(80, 420, 200, 38) : r(228, 400, 120, 25), label: 'Back', action: 'play', ...B },
  ];
}

const LOOK_PARTS = ['body', 'paint', 'tyre', 'hub'];
/**
 * Time Trial's screen (Practice is part of it): the nine stages' cards in a 3x3 grid, All Nine,
 * then the stunt tracks' cards, and the switches. Where each goes, on the usual page and the tall.
 */
const trialCard = (i) => r(112 + 100 * (i % 3), 58 + 56 * Math.floor(i / 3), 92, 50);
const tallTrialCard = (i) => r(20 + 110 * (i % 3), 70 + 74 * Math.floor(i / 3), 100, 66);
const TRIAL_ALL_CARD = r(112, 228, 292, 34), TALL_TRIAL_ALL_CARD = r(20, 292, 320, 44);
const stuntCard = (i) => r(112 + 100 * i, 290, 92, 50);
const tallStuntCard = (i) => r(20 + 110 * i, 372, 100, 62);
/** Time Trial's switches: [label, action]. Practice Mode is damage off (`practiceDamage` false). */
const TRIAL_OPTIONS = [
  [(g) => `Practice Mode: ${onOff(!g.practiceDamage)}`, 'practiceDamage'],
  [(g) => `Ghost: ${onOff(g.ghostOn)}`, 'ghostOn'],
];
/** What Practice Mode does, or that runs are recorded (for the Stages screen). */
const trialNote = (g) => (!g.practiceDamage ? 'Practice Mode: no damage, and no times or scores recorded' : 'Times and scores are recorded');
/**
 * Classic's switches, as checkboxes: [label, action, checked, greyed out, why]. Tricks and 2006 Mode
 * don't go together, so while one is ticked the other is greyed out, with a note saying why.
 */
const CLASSIC_OPTIONS = [
  ['Tricks', 'classicTricks', (g) => g.classicTricks && !g.classicRetro, (g) => g.classicRetro, 'Tricks are disabled in 2006 Mode'],
  ['2006 Mode', 'classicRetro', (g) => g.classicRetro, (g) => g.classicTricks && !g.classicRetro, '2006 Mode requires tricks disabled'],
];
/** What Classic's switches, as set, make of it. */
const classicAbout = (g) => (g.classicRetro ? 'The original game as it looked in 2006: 576x448 at 30 fps, no tricks'
  : g.classicTricks ? 'The original game, with tricks scored in chains' : 'The original game, with the new look and extras');
/** Where Classic's checkbox i goes. */
const classicCheck = (i, tall) => (tall ? r(60, 372 + 62 * i, 240, 34) : r(198, 282 + 42 * i, 180, 24));
/** Classic's screen: Start, its two checkboxes and Back (from the mode picker). */
function classicButtons(tall) {
  return [
    { rect: tall ? r(60, 300, 240, 48) : r(208, 236, 160, 34), label: 'Start', action: 'classic', size: tall ? 17 : 14 },
    ...CLASSIC_OPTIONS.map(([label, action, check, disabled], i) => ({ rect: classicCheck(i, tall), label, action, check, disabled,
      ...(tall ? { size: 14 } : { small: true, size: 12 }) })),
    { rect: tall ? r(80, 520, 200, 38) : r(228, 400, 120, 25), label: 'Back', action: 'play', ...(tall ? T_BIG : {}) },
  ];
}
/** How many stunt tracks Time Trial's screen has room for. */
const STUNTS = 3;
/** The garage's note that the truck's look is only a look. */
const COSMETIC = 'Looks only: every truck drives exactly the same';

/**
 * The pause menu's buttons, placed by `place(i)`. Each kind of run gets its own column: Endless
 * can end the run, and Practice and Time Trial can restart. Options opens the options that apply.
 */
function pauseButtons(place) {
  const kinds = [
    ['endless', (g) => g.mode === 'endless'],
    ['campaign', (g) => g.mode === 'campaign'],
    ['practice', (g) => g.mode === 'practice'],
    ['trial', (g) => g.mode === 'trial'],
    ['sandbox', (g) => g.mode === 'sandbox'],
    ['custom', (g) => g.mode === 'custom'],
  ];
  return kinds.flatMap(([kind, when]) => [
    { label: 'Resume', action: 'resume' },
    kind === 'endless' && { label: 'End Run', action: 'endRun' },
    // Practice and Time Trial can start the run again (the stunt tracks have no end)
    ['practice', 'trial', 'sandbox', 'custom'].includes(kind) && { label: 'Restart', action: 'again' },
    // Sandbox's settings, during the run
    kind === 'sandbox' && { label: 'Tweaks', action: 'tweaks' },
    { label: 'Options', action: 'pauseOptions' },
    // Quitting is always the bottom one. Practice and Time Trial go back to their list of stages;
    // Sandbox has its settings (Sandbox Menu) and, at the bottom, Quit to Menu, back to the title.
    kind === 'sandbox' && { label: 'Sandbox Menu', action: 'menu' },
    kind === 'sandbox' ? { label: 'Quit to Menu', action: 'quitTitle' }
      : { label: (g) => (g.quitScreen === 'trialSelect' || g.quitScreen === 'stageLoad' ? 'Quit to Stages' : 'Quit to Menu'), action: 'menu' },
  ].filter(Boolean).map((b, i) => ({ ...b, rect: place(i), show: when })));
}

/**
 * The game-over buttons. Practice and Time Trial get a grid (placed by `grid(i)`): the same stage
 * again and the next stage (if there is one), then their list of stages across both columns.
 * Other runs get Play Again and Menu in a column (placed by `column(i)`).
 */
function gameOverButtons(column, grid) {
  const practice = (g) => g.mode === 'practice', trial = (g) => g.mode === 'trial';
  const gridded = (g) => practice(g) || trial(g), other = (g) => !gridded(g);
  const hasNext = (g) => (practice(g) && g.hasNextPractice) || (trial(g) && g.hasNextTrial);
  return [
    { label: 'Play Again', action: 'again', rect: column(0), show: other },
    { label: (g) => (g.mode === 'sandbox' ? 'Sandbox Menu' : g.mode === 'custom' ? 'Stages' : 'Menu'), action: 'menu', rect: column(1), show: other },
    // the same stage again: beside Next, or across both columns when there's no next stage
    { label: (g) => (trial(g) ? 'Retry' : 'Again'), action: 'again', rect: grid(0), show: (g) => gridded(g) && hasNext(g) },
    { label: (g) => (trial(g) ? 'Retry' : 'Again'), action: 'again', rect: { ...grid(0), w: grid(1).x + grid(1).w - grid(0).x }, show: (g) => gridded(g) && !hasNext(g) },
    { label: 'Next', action: 'nextStage', rect: grid(1), show: hasNext },
    // back to the list of stages, across the width of both columns
    { label: 'Stages', action: 'menu', rect: { ...grid(2), w: grid(3).x + grid(3).w - grid(2).x }, show: gridded },
  ];
}

/** The most choices a Sandbox setting has (its tracks: 13, and up to 40 custom stages). */
const PICK_MAX = 60;
/** How many choices setting `key` has, and the name of choice i. */
const choiceCount = (g, key) => (!key ? 0 : key === 'course' ? g.sandboxCourses : SANDBOX_ROW[key].choices.length);
const choiceLabel = (g, key, i) => (!key ? '' : key === 'course' ? g.sandboxCourseName(i) : SANDBOX_ROW[key].choices[i]?.[1] ?? '');
/** The open list of choices: its box, and where choice i goes (a column, or two for a long list). */
function pickBox(g, tall, screen) {
  const n = choiceCount(g, g.sandboxPick);
  const h = tall ? 34 : 24, gap = tall ? 8 : 5, pad = 12, head = tall ? 36 : 28;
  const W = tall ? TALL_W : STAGE_W, H = tall ? TALL_H[screen] : STAGE_H;
  // A column, two for a long list, and more (narrower) once two would run off the screen.
  const fit = Math.floor((H - 16 - 2 * pad - head + gap) / (h + gap));
  const cols = Math.max(n > 7 ? 2 : 1, Math.ceil(n / fit)), rows = Math.ceil(n / cols);
  const w = Math.min(tall ? 150 : 140, (W - 16 - 2 * pad - (cols - 1) * gap) / cols);
  const bw = cols * w + (cols - 1) * gap + 2 * pad, bh = rows * (h + gap) - gap + 2 * pad + head;
  return { x: (W - bw) / 2, y: Math.max(8, (H - bh) / 2), w: bw, h: bh, pad, head, rows, cw: w, ch: h, gap };
}
function pickRect(g, i, tall, screen) {
  const B = pickBox(g, tall, screen), col = Math.floor(i / B.rows), row = i % B.rows;
  return r(B.x + B.pad + col * (B.cw + B.gap), B.y + B.pad + B.head + row * (B.ch + B.gap), B.cw, B.ch);
}

/** Sandbox's settings (all of them before a run, those that can change during one in Tweaks). */
const sandboxRows = (tweaks) => SANDBOX_ROWS.filter((row) => !tweaks || row.live !== false);
/** Where setting row i goes: its label on the left, then a - button, the value and a + button. */
const SB_PER_COL = 9, SB_TALL = 36;
const sbRow = (i, tall) => (tall ? { x: 20, y: 70 + SB_TALL * i, w: 320, h: 32, lw: 136, bw: 38 }
  : { x: i < SB_PER_COL ? 28 : 302, y: 64 + 29.5 * (i % SB_PER_COL), w: 246, h: 25.5, lw: 104, bw: 26 });
/** A setting row's (i) button, at the right of its label (the settings with an `info` note). */
// (a tall screen's is drawn smaller than it is to tap: big enough for a finger)
const sbInfo = (R, tall) => { const d = tall ? 30 : 18; return r(R.x + R.lw - d - (tall ? 4 : 5), R.y + (R.h - d) / 2, d, d); };
/** The box of an open (i) note, and its OK button. */
const sbInfoBox = (tall) => (tall ? r(20, 180, 320, 320) : r(88, 110, 400, 196));
const sbInfoOk = (tall) => { const B = sbInfoBox(tall); return tall ? r(110, B.y + B.h - 54, 140, 40) : r(228, B.y + B.h - 36, 120, 26); };
/** A setting row's value box, between its - and + buttons. */
const sbValue = (R) => r(R.x + R.lw + R.bw + 3, R.y, R.w - R.lw - 2 * R.bw - 6, R.h);
function sandboxButtons(tall, tweaks, extra = {}) {
  const rows = sandboxRows(tweaks);
  const steppers = rows.flatMap((row, i) => {
    const R = sbRow(i, tall);
    return [
      { rect: r(R.x + R.lw, R.y, R.bw, R.h), label: '−', action: `sb:${row.key}:-1`, ...extra },
      { rect: sbValue(R), action: `sbPick:${row.key}` }, // the value: opens the list of choices
      { rect: r(R.x + R.w - R.bw, R.y, R.bw, R.h), label: '+', action: `sb:${row.key}:1`, ...extra },
      ...(row.info ? [{ rect: sbInfo(R, tall), action: `sbInfo:${row.key}`, info: true }] : []),
    ];
  });
  const screen = tweaks ? 'sandboxTweaks' : 'sandbox';
  // The open list of choices (over everything else), then anywhere else closes it.
  const picks = Array.from({ length: PICK_MAX }, (_, i) => ({
    rect: (g) => pickRect(g, i, tall, screen), label: (g) => choiceLabel(g, g.sandboxPick, i), action: `sbSet:${i}`,
    show: (g) => i < choiceCount(g, g.sandboxPick), picker: true, ...(tall ? { size: 14 } : {}),
  }));
  // An open (i) note's OK
  picks.push({ rect: sbInfoOk(tall), label: 'OK', action: 'sbPickClose', picker: true, show: (g) => !!g.sandboxInfo, ...(tall ? T_BIG : {}) });
  picks.push({ rect: r(0, 0, tall ? TALL_W : STAGE_W, 1000), action: 'sbPickClose', picker: true, noHover: true });
  const y = tall ? 70 + SB_TALL * rows.length + 8 : 336;
  const big = tall ? T_BIG : {};
  const bottom = tweaks
    ? [{ rect: tall ? r(30, y, 145, 40) : r(170, y, 110, 26), label: 'Reset', action: 'sbReset', ...big },
      { rect: tall ? r(185, y, 145, 40) : r(296, y, 110, 26), label: 'Back', action: 'tweaksBack', ...big }]
    : [{ rect: tall ? r(14, y, 77, 40) : r(67, y + 2, 100, 26), label: 'Reset', action: 'sbReset', ...big },
      { rect: tall ? r(99, y, 77, 40) : r(181, y + 2, 100, 26), label: 'Stats', action: 'sbStats', ...big },
      { rect: tall ? r(184, y, 77, 40) : r(295, y - 2, 100, 34), label: 'Go!', action: 'sbGo', ...(tall ? T_BIG : { size: 15 }) },
      { rect: tall ? r(269, y, 77, 40) : r(409, y + 2, 100, 26), label: 'Back', action: 'play', ...big }];
  return [...steppers, ...bottom, ...picks];
}

export const BUTTONS = {
  title: MENU.map(([label, action], i) => ({ rect: r(223, 248 + 29 * i, 130, 25), label, action })),
  modes: [
    ...MODES.map(([label, action], i) => ({ rect: modeRow(i, false), label, action })),
    { rect: modesBack(false), label: 'Back', action: 'back' },
  ],
  stats: statsButtons(false),
  options: optionButtons(false),
  padMap: padMapButtons(false),
  pauseOptions: pauseOptionButtons(false),
  cameraOptions: cameraButtons(false, 'options'),
  pauseCamera: cameraButtons(false, 'pauseOptions'),
  help: [{ rect: r(229, 386, 120, 25), label: 'Menu', action: 'menu' }],
  garage: [
    { rect: r(160, 413, 120, 25), label: 'Reset Truck', action: 'lookReset' },
    { rect: r(296, 413, 120, 25), label: 'Menu', action: 'menu' },
    ...LOOK_PARTS.flatMap((part, i) => [
      { rect: r(200, 226 + 34 * i, 32, 32), action: `${part}-1` },
      { rect: r(344, 226 + 34 * i, 32, 32), action: `${part}+1` },
    ]),
  ],
  classicSelect: classicButtons(false),
  trialSelect: [
    ...Array.from({ length: 9 }, (_, i) => ({ rect: trialCard(i), action: `trial${i}` })),
    { rect: TRIAL_ALL_CARD, action: `trial${TRIAL_ALL}` },
    ...Array.from({ length: STUNTS }, (_, i) => ({ rect: stuntCard(i), action: `trial${TRIAL_STUNTS + i}`, show: (g) => (g.stunts?.length ?? 0) > i })),
    { rect: r(198, 404, 120, 25), label: 'Menu', action: 'menu' },
    ...TRIAL_OPTIONS.map(([label, action], i) => option(96 + 26 * i, label, action)),
  ],
  sandbox: sandboxButtons(false, false),
  sandboxStats: statsButtons(false, {}, true),
  stageEditor: stageEditorButtons(false),
  stageLoad: stageLoadButtons(false),
  sandboxTweaks: sandboxButtons(false, true),
  gameOver: gameOverButtons((i) => r(229, 250 + 31 * i, 120, 25), (i) => r(165 + 126 * (i % 2), 250 + 31 * Math.floor(i / 2), 120, 25)),
  paused: pauseButtons((i) => r(213, 250 + 31 * i, 150, 25)),
  playing: [],
};

export const TALL_W = 360;
export const TALL_H = { title: 680, modes: 680, classicSelect: 600, stats: 800, options: 670, padMap: 640, pauseOptions: 620, cameraOptions: 620, pauseCamera: 620, help: 560, garage: 580, trialSelect: 620, sandbox: 800, sandboxStats: 680, sandboxTweaks: 764, stageEditor: 480, stageLoad: 620, paused: 460, gameOver: 330 };
/** The tall layouts are used once the view is at least this tall (in stage units, 576 across). */
export const TALL_FROM = 576;
const T_BIG = { size: 15 }, T_SMALL = { small: true, size: 12.5 };

export const TALL_BUTTONS = {
  title: MENU.map(([label, action], i) => ({ rect: r(60, 262 + 54 * i, 240, 42), label, action, ...T_BIG })),
  modes: [
    ...MODES.map(([label, action], i) => ({ rect: modeRow(i, true), label, action, ...T_BIG })),
    { rect: modesBack(true), label: 'Back', action: 'back', ...T_BIG },
  ],
  stats: statsButtons(true, T_BIG),
  options: optionButtons(true, T_BIG),
  padMap: padMapButtons(true),
  pauseOptions: pauseOptionButtons(true, T_BIG),
  cameraOptions: cameraButtons(true, 'options', T_BIG),
  pauseCamera: cameraButtons(true, 'pauseOptions', T_BIG),
  help: [{ rect: r(80, 500, 200, 38), label: 'Menu', action: 'menu', ...T_BIG }],
  garage: [
    { rect: r(30, 532, 145, 38), label: 'Reset Truck', action: 'lookReset', ...T_BIG },
    { rect: r(185, 532, 145, 38), label: 'Menu', action: 'menu', ...T_BIG },
    ...LOOK_PARTS.flatMap((part, i) => [
      { rect: r(30, 268 + 56 * i, 48, 48), action: `${part}-1` },
      { rect: r(282, 268 + 56 * i, 48, 48), action: `${part}+1` },
    ]),
  ],
  classicSelect: classicButtons(true),
  trialSelect: [
    ...Array.from({ length: 9 }, (_, i) => ({ rect: tallTrialCard(i), action: `trial${i}` })),
    { rect: TALL_TRIAL_ALL_CARD, action: `trial${TRIAL_ALL}` },
    ...Array.from({ length: STUNTS }, (_, i) => ({ rect: tallStuntCard(i), action: `trial${TRIAL_STUNTS + i}`, show: (g) => (g.stunts?.length ?? 0) > i })),
    ...TRIAL_OPTIONS.map(([label, action], i) => ({ rect: r(20 + 165 * (i % 2), 450 + 36 * Math.floor(i / 2), 155, 28), label, action, ...T_SMALL })),
    { rect: r(80, 560, 200, 38), label: 'Menu', action: 'menu', ...T_BIG },
  ],
  sandbox: sandboxButtons(true, false),
  stageEditor: stageEditorButtons(true),
  stageLoad: stageLoadButtons(true),
  sandboxTweaks: sandboxButtons(true, true),
  sandboxStats: statsButtons(true, T_BIG, true),
  gameOver: gameOverButtons((i) => ({ ...r(60, 200 + 50 * i, 240, 40), ...T_BIG }),
    (i) => ({ ...r(60 + 125 * (i % 2), 200 + 50 * Math.floor(i / 2), 115, 40), ...T_BIG })),
  paused: pauseButtons((i) => ({ ...r(60, 160 + 48 * i, 240, 40), ...T_BIG })),
  playing: [],
};
// pauseButtons and gameOverButtons put the extra fields in the rect for the tall layout; move
// them onto the button.
for (const b of [...TALL_BUTTONS.paused, ...TALL_BUTTONS.gameOver]) { const { x, y, w, h, ...rest } = b.rect; Object.assign(b, rest); b.rect = { x, y, w, h }; }

/** The buttons a screen shows in the usual or the tall layout. */
export function buttonsFor(screen, tall = false) {
  return ((tall ? TALL_BUTTONS : BUTTONS)[screen]) || [];
}

/** Which run this is, for the pause screen: "Play  ·  Stage Three", "Endless  ·  420 m", ... */
export function runName(game) {
  if (game.mode === 'endless') return `Endless  ·  ${game.metres} m`;
  if (game.mode === 'sandbox') return `Sandbox  ·  ${game.onCourse ? `${game.courseName}  ·  ${game.metres} m` : game.sandboxCustom ? game.customLevel.name : game.stageName(game.level)}`;
  const R = game.rules, retro = R.retro && '2006 Mode', noDamage = !R.damage && 'no damage';
  const with_ = (name, rules) => (rules.filter(Boolean).length ? `${name}  (${rules.filter(Boolean).join(', ')})` : name);
  if (game.mode === 'trial') return with_(`Stages  ·  ${trialName(game, game.track)}`, [!R.damage && 'Practice Mode']);
  if (game.mode === 'custom') return with_(game.customLevel.name, [retro, noDamage]);
  const stage = game.stageName(game.level);
  if (game.mode === 'campaign') return `${classicName(game)}  ·  ${stage}`;
  return with_(`Practice  ·  ${stage}`, [retro, noDamage]);
}

/**
 * For the game-over box: where the run got to. A wreck in Classic says how far through the
 * nine stages it got; Practice names its stage. Endless already shows its distance.
 */
export function reachedLine(game) {
  if (game.mode === 'endless' || game.onCourse) return '';
  if (game.mode === 'custom') return game.customLevel.name;
  const stage = game.stageName(game.level);
  const n = game.data.levels.length;
  const allNine = game.mode === 'campaign' || (game.mode === 'trial' && game.track === TRIAL_ALL);
  if (allNine) return game.wrecked ? `Got to stage ${game.level + 1} of ${n}` : `All ${n} stages`;
  return stage;
}

/** What a Classic run is called: Classic, Classic with Tricks, or Classic in 2006 Mode. */
export function classicName(game) {
  return game.rules.retro ? 'Classic  ·  2006 Mode' : game.rules.flipBonus ? 'Classic' : 'Classic with Tricks';
}

/** A Time Trial track's name: a stage's, or All Nine. */
export function trialName(game, track) { return track === TRIAL_ALL ? 'All Nine' : track >= TRIAL_STUNTS ? game.stageName(9 + track - TRIAL_STUNTS) : game.stageName(track); }

/** A button's rect (some, like Sandbox's list of choices, depend on the game). */
export const rectOf = (b, game) => (typeof b.rect === 'function' ? b.rect(game) : b.rect);
/** Whether button b is showing: while Sandbox's list of choices is open, only its buttons are. */
const overlay = (game) => !!(game?.sandboxPick || game?.sandboxInfo);
const showing = (b, game, picker = overlay(game)) => (!b.show || b.show(game)) && !!b.picker === picker;

/** The button at (x, y) in menu coordinates (see Renderer.toMenu), or null. */
/** The buttons a controller can move between on a screen: showing, not greyed out, not the picker's backdrop. */
export function navButtons(screen, game, tall = false) {
  return buttonsFor(screen, tall).filter((b) => showing(b, game) && !b.noHover && !b.disabled?.(game));
}

export function hitButton(screen, x, y, game, tall = false) {
  return buttonsFor(screen, tall).find((b) => {
    if (!showing(b, game)) return false;
    const R = rectOf(b, game);
    return x >= R.x && x < R.x + R.w && y >= R.y && y < R.y + R.h;
  }) || null;
}

/** Sandbox's own records (its Stats screen, from the Sandbox menu): [heading] or [label, value] rows, in two columns. */
export function sandboxStatColumns(game) {
  const S = game.realStats || game.stats, n = (v) => Math.round(v).toLocaleString('en-US');
  const or = (v, f) => (v > 0 ? f(v) : '—');
  const secs = (steps) => `${(steps / STEP_HZ).toFixed(1)} s`;
  return [[
    ['Records'],
    ['Top speed', or(S.sbTopSpeed, (v) => formatSpeed(v, game.imperial))],
    ['Highest climb', or(S.sbHighest, (v) => formatHeight(v, game.imperial))],
    ['Longest airtime', or(S.sbMaxAir, secs)],
    ['Most flips in one jump', or(S.sbMostFlips, n)],
    ['Distance driven', formatDistance(S.sbDistance, game.imperial)],
    ['Distance boosted', formatDistance(S.sbBoosted, game.imperial)],
    ['Birds and Tumbleweeds'],
    ['Birds whacked', n(S.sbBirds)],
    ['Birds shot', n(S.sbBirdsShot)],
    ['Tumbleweeds tumbled', n(S.sbWeeds)],
    ['Tumbleweeds exploded', n(S.sbWeedsBlown)],
  ], [
    ['Missiles'],
    ['Missiles fired', n(S.sbFired)],
    ['On target', n(S.sbOnTarget)],
    ['Accuracy', S.sbFired > 0 ? `${Math.round(100 * Math.min(1, S.sbOnTarget / S.sbFired))}%` : '—'],
    ['Enemy missiles shot down', n(S.sbIntercepts)],
    ['Enemy Cars'],
    ['Taken down', n(S.sbTakedowns)],
    ['Best takedown combo', or(S.sbBestCombo, (v) => `x${n(v)}`)],
    ['Stomps', n(S.sbStomps)],
    ['Got past you', n(S.sbPassed)],
  ]];
}

/** The High Scores screen: [heading] or [label, value] rows, in two columns. */
export function statsColumns(game) {
  const S = game.stats, n = (v) => Math.round(v).toLocaleString('en-US');
  const secs = (steps) => `${(steps / STEP_HZ).toFixed(1)} s`;
  const none = '—', or = (v, f) => (v > 0 ? f(v) : none);
  const dist = (m) => formatDistance(m, game.imperial);
  const mins = Math.floor(S.driveSteps / STEP_HZ / 60);
  const time = mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h ${mins % 60} min`;
  const T = S.tricks;
  return [[
    ['Best Scores'],
    ['Classic', or(game.best, n)],
    ['Classic with Tricks', or(game.bestPlay, n)],
    ['Highest stage beat in Classic', or(S.classicStage, n)],
    ['Endless', or(game.bestEndless, (v) => `${n(v)} m`)],
    ['All Nine Stages (time)', game.trialBests[TRIAL_ALL] ? formatTime(game.trialBests[TRIAL_ALL]) : none],
    ['Records'],
    ['Longest airtime', or(S.maxAir, secs)],
    ['Top speed', or(S.topSpeed, (v) => formatSpeed(v, game.imperial))],
    ['Most flips in one jump', or(S.mostFlips, n)],
    ['Longest wheelie', or(S.longestWheelie, secs)],
    ['Best trick chain', or(S.bestChain, (v) => `${n(v)} pts`)],
    ['Longest trick chain', or(S.longestChain, (v) => `${n(v)} tricks`)],
  ], [
    ['Totals'],
    ['Distance driven', dist(S.distance)],
    ['Time driving', time],
    ['Runs', n(S.runs)],
    ['Flips', n(S.backflips + S.frontflips)],
    ['Backflips', n(S.backflips)],
    ['Frontflips', n(S.frontflips)],
    ['Big Airs', n(T['Big Air'])],
    ['Huge Airs', n(T['Huge Air'])],
    ['Wheelies', n(T.Wheelie)],
    ['Nose Wheelies', n(T['Nose Wheelie'])],
    ['Clean landings', n(T.Clean)],
    ['Bails', n(S.bails)],
    ['Wrecks', n(S.wrecks)],
    // the wreck easter egg (Delete / Backspace): only listed once it's been found
    ...(S.selfWrecks > 0 ? [['Wrecked on purpose', n(S.selfWrecks)]] : []),
  ]];
}

/** Where the title screen's truck is drawn: its resting point (288, 170) goes to (x, y), scaled by k. */
/** The title screen's version: the top of its line, and its size. */
const VERSION_AT = { wide: { y: 430, size: 12 }, tall: { y: 656, size: 14 } };
export const TITLE_TRUCK = { wide: { x: STAGE_W / 2, y: 218, k: 1 }, tall: { x: TALL_W / 2, y: 212, k: 1.15 } };

// ---------------------------------------------------------------------------------------------

export class Renderer {
  constructor(canvas, assets) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    // (a canvas whose graphics memory was lost comes back blank: draw the next frame in full)
    canvas.addEventListener?.('contextrestored', () => { this.stillKey = null; });
    this.a = assets;
    this.scale = 1;      // device pixels per stage unit
    this.offX = 0; this.offY = 0;
    this.hover = null;
    this.touchMode = false;
    this.padMode = false;    // driving with a controller (no keyboard reminders)
    this.confetti = [];      // Endless milestones' confetti: { x, y, vx, vy, rot, spin, color, life }
    this.confettiFor = 0;    // the milestone it was thrown for
    this.lastDraw = 0;
  }

  /** A point in menu coordinates, in the title truck's own coordinates (as Truck.T has them). */
  toTitleTruck(x, y) {
    const p = this.tall ? TITLE_TRUCK.tall : TITLE_TRUCK.wide;
    return [(x - p.x) / p.k + STAGE_W / 2, (y - p.y) / p.k + 170];
  }

  resize(cssW, cssH, dpr, game = null) {
    this.canvas.width = Math.round(cssW * dpr);
    this.canvas.height = Math.round(cssH * dpr);
    this.stillKey = null; // (setting the size clears the canvas, even to the size it was: draw the next frame)
    this.cssPerDevice = 1 / dpr;
    // (laid out for the screen showing, so a tap before the next frame lands where it looks: before
    // 1.25.0 it was laid out for the title screen until then)
    this.layout(game);
  }

  /**
   * Work out how the view fits the canvas. Driving in 2006 Mode shows the original 576x448 stage,
   * letterboxed (`retro`: drawn at 576x448 and scaled up, see draw). Everything else fills the
   * window: it never shows less than the original's 576x448,
   * and shows more one way to match the window's shape (more sky and ground in a tall window,
   * more to each side in a wide one). Menus are drawn on a page centred in that view: the original
   * 576x448 stage, or in a view at least as tall as it is wide, the screen's tall layout (TALL_W
   * across), scaled up to fill the width. Sets game.viewW and viewH so the camera knows.
   */
  layout(game) {
    const W = this.canvas.width, H = this.canvas.height;
    const screen = game ? game.screen : 'title';
    const letterbox = !!game && !!game.rules.retro && FILL_SCREENS.has(screen);
    this.retro = letterbox;
    const fill = Math.min(W / STAGE_W, H / STAGE_H);
    this.scale = fill;
    if (!letterbox) {
      this.viewW = W / fill;
      this.viewH = H / fill;
      this.offX = 0; this.offY = 0;
    } else {
      this.viewW = STAGE_W;
      this.viewH = STAGE_H;
      this.offX = Math.round((W - STAGE_W * this.scale) / 2);
      this.offY = Math.round((H - STAGE_H * this.scale) / 2);
    }
    this.tall = this.viewH >= TALL_FROM && screen in TALL_H;
    this.page = this.tall ? { w: TALL_W, h: TALL_H[screen] } : { w: STAGE_W, h: STAGE_H };
    // The page is as big as fits.
    this.menuK = Math.min(this.viewW / this.page.w, this.viewH / this.page.h);
    // The camera always knows the filled view's size (2006 Mode uses 576x448 regardless), so a
    // stage started from a menu begins with its camera in the right place.
    // (A canvas with no size, while the window is hidden or resizing, would make them NaN, and the
    // camera would never recover.)
    if (game && W > 0 && H > 0) { game.viewW = W / fill; game.viewH = H / fill; }
  }

  /** Convert a point in canvas CSS pixels to menu (page) coordinates. */
  toMenu(cssX, cssY) {
    const dx = cssX / this.cssPerDevice, dy = cssY / this.cssPerDevice;
    const x = (dx - this.offX) / this.scale, y = (dy - this.offY) / this.scale;
    const k = this.menuK, P = this.page;
    return [(x - this.viewW / 2) / k + P.w / 2, (y - this.viewH / 2) / k + P.h / 2];
  }

  /** The inverse of toMenu: a point in menu coordinates to canvas CSS pixels. */
  fromMenu(x, y) {
    const k = this.menuK, P = this.page;
    const sx = (x - P.w / 2) * k + this.viewW / 2, sy = (y - P.h / 2) * k + this.viewH / 2;
    return [(sx * this.scale + this.offX) * this.cssPerDevice, (sy * this.scale + this.offY) * this.cssPerDevice];
  }

  /**
   * The line the title screen's version is on: its baseline, in canvas CSS px down (whichever
   * screen this is). The frame rate in the menus is no lower, clear of a phone's rounded corners.
   */
  get versionLine() {
    const tall = this.viewH >= TALL_FROM, w = tall ? TALL_W : STAGE_W, h = tall ? TALL_H.title : STAGE_H;
    const k = Math.min(this.viewW / w, this.viewH / h), V = tall ? VERSION_AT.tall : VERSION_AT.wide;
    return (((V.y + V.size * 0.72) - h / 2) * k + this.viewH / 2) * this.scale * this.cssPerDevice;
  }

  /** Where the button for `action` on the current screen is, in canvas CSS pixels (for tests). */
  buttonCentre(screen, action, game) {
    const b = buttonsFor(screen, this.tall).find((x) => x.action === action && showing(x, game));
    const R = b && rectOf(b, game);
    return R ? this.fromMenu(R.x + R.w / 2, R.y + R.h / 2) : null;
  }

  /** Switch to menu coordinates: the page, centred (and scaled to fit) in the view. */
  menuTransform() {
    const ctx = this.ctx, k = this.menuK, P = this.page;
    ctx.translate(this.viewW / 2, this.viewH / 2);
    ctx.scale(k, k);
    ctx.translate(-P.w / 2, -P.h / 2);
  }

  stageTransform() {
    this.ctx.setTransform(this.scale, 0, 0, this.scale, this.offX, this.offY);
  }

  // ---- drawing helpers (stage space)

  /** Draw a sprite frame the way Flash places a bitmap in a symbol: top-left at (tx, ty). */
  frame(key, i, f = this.a.sprites[key][i]) {
    const ctx = this.ctx;
    if (f.sx !== 1 || f.sy !== 1) {
      ctx.save();
      ctx.scale(f.sx, f.sy);
      ctx.drawImage(f.img, f.tx / f.sx, f.ty / f.sy);
      ctx.restore();
    } else {
      ctx.drawImage(f.img, f.tx, f.ty);
    }
  }

  text(str, x, y, { size = 13, font = TITLE_FONT, weight = '800', color = '#fff', align = 'center', shadow = null, baseline = 'top' } = {}) {
    const ctx = this.ctx;
    ctx.font = `${weight} ${size}px ${font}`;
    ctx.textAlign = align;
    ctx.textBaseline = baseline;
    if (shadow) {
      ctx.fillStyle = shadow;
      ctx.fillText(str, x + size * 0.05, y + size * 0.05);
    }
    ctx.fillStyle = color;
    ctx.fillText(str, x, y);
  }

  roundRect(x, y, w, h, rad, fill, stroke = null, lineWidth = 2) {
    const ctx = this.ctx, M = ctx.getTransform();
    // A big box (the game-over box, the menus' panels) is drawn once and copied after: filling a
    // big rounded shape every frame is slow where the canvas isn't drawn by the graphics card
    // (a plain copy isn't).
    if (w * h * M.a * M.d > BIG_BOX && !M.b && !M.c && M.a > 0) { this.boxImage(x, y, w, h, rad, fill, stroke, lineWidth, M); return; }
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, rad);
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lineWidth; ctx.stroke(); }
  }

  /** roundRect() for a big box: drawn on a canvas of its own (kept for its size and colours) and copied in. */
  boxImage(x, y, w, h, rad, fill, stroke, lineWidth, M) {
    const W = w * M.a, H = h * M.d, pad = Math.ceil((stroke ? lineWidth * M.a / 2 : 0) + 1);
    const key = [W, H, rad * M.a, lineWidth * M.a].map((n) => n.toFixed(1)).join() + fill + stroke;
    const boxes = (this.boxes ||= new Map());
    let c = boxes.get(key);
    if (!c) {
      if (boxes.size > 24) boxes.clear();
      c = document.createElement('canvas');
      c.width = Math.ceil(W) + pad * 2; c.height = Math.ceil(H) + pad * 2;
      const g = c.getContext('2d');
      g.beginPath();
      g.roundRect(pad, pad, W, H, rad * M.a);
      g.fillStyle = fill;
      g.fill();
      if (stroke) { g.strokeStyle = stroke; g.lineWidth = lineWidth * M.a; g.stroke(); }
      boxes.set(key, c);
    }
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(c, Math.round(M.e + x * M.a) - pad, Math.round(M.f + y * M.d) - pad);
    ctx.restore();
  }

  /** Like text(), but shrinks the font until the line is no wider than maxW. */
  fitText(str, x, y, maxW, opts = {}) {
    const ctx = this.ctx, o = { size: 13, font: TITLE_FONT, weight: '800', ...opts };
    ctx.font = `${o.weight} ${o.size}px ${o.font}`;
    const w = ctx.measureText(str).width;
    this.text(str, x, y, w > maxW ? { ...o, size: o.size * maxW / w } : o);
  }

  /**
   * A line of text centred on (cx, cy) both ways, by the ink of its letters (not the font's line
   * box, whose space above and below differs between fonts), shrunk to fit maxW.
   */
  centredLabel(str, cx, cy, maxW, { size = 13, font = TITLE_FONT, weight = '800', color = '#fff' } = {}) {
    const ctx = this.ctx;
    ctx.font = `${weight} ${size}px ${font}`;
    const w = ctx.measureText(str).width;
    if (w > maxW) { size *= maxW / w; ctx.font = `${weight} ${size}px ${font}`; }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    const m = ctx.measureText(str);
    ctx.fillStyle = color;
    ctx.fillText(str, cx, cy + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2);
  }

  /** Centred text wrapped to lines no wider than maxW; returns the y below the last line. */
  wrapText(str, x, y, maxW, opts = {}, lineH = (opts.size || 13) * 1.3) {
    const ctx = this.ctx, o = { size: 13, font: TITLE_FONT, weight: '800', ...opts };
    ctx.font = `${o.weight} ${o.size}px ${o.font}`;
    // Break at the "  ·  " separators where there are any, otherwise between words.
    const parts = str.includes('  ·  ') ? str.split('  ·  ') : str.split(' ');
    const join = str.includes('  ·  ') ? '  ·  ' : ' ';
    let line = '';
    for (const p of parts) {
      const next = line ? line + join + p : p;
      if (line && ctx.measureText(next).width > maxW) { this.text(line, x, y, o); y += lineH; line = p; } else line = next;
    }
    if (line) { this.text(line, x, y, o); y += lineH; }
    return y;
  }

  image(name) { this.ctx.drawImage(this.a.images[name], 0, 0); }

  /** Copy part of an image (stage pixels) to the same place, or to a new rect. */
  piece(name, sx, sy, sw, sh, dx = sx, dy = sy, dw = sw, dh = sh) {
    this.ctx.drawImage(this.a.images[name], sx, sy, sw, sh, dx, dy, dw, dh);
  }

  /**
   * A box from the original art, stretched to (x, y, w, h) without its contents: the left and
   * right ends are copied as they are, and a plain slice just inside the left end fills the middle.
   */
  box(name, sx, sy, sw, sh, x, y, w, h, end = 8) {
    this.piece(name, sx, sy, end, sh, x, y, end, h);
    this.piece(name, sx + end - 2, sy, 2, sh, x + end, y, w - 2 * end, h);
    this.piece(name, sx + sw - end, sy, end, sh, x + w - end, y, end, h);
  }

  /** Draw a screen's buttons (`picker`: Sandbox's open list of choices, or the rest). */
  /** A checkbox button's face: a box, ticked or not, then its label. */
  checkLabel(label, on, x, y, w, h, size) {
    const ctx = this.ctx, box = Math.round(h * 0.6), bx = x + Math.round(h * 0.3), by = y + (h - box) / 2;
    ctx.save();
    ctx.lineWidth = this.tall ? 2.5 : 2;
    ctx.strokeStyle = '#fff';
    ctx.fillStyle = on ? MILESTONE_GOLD : 'rgba(0,0,0,0.25)';
    ctx.fillRect(bx, by, box, box);
    ctx.strokeRect(bx, by, box, box);
    if (on) {
      ctx.strokeStyle = '#3a2418';
      ctx.lineWidth = this.tall ? 3.5 : 2.5;
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(bx + box * 0.2, by + box * 0.52);
      ctx.lineTo(bx + box * 0.42, by + box * 0.76);
      ctx.lineTo(bx + box * 0.8, by + box * 0.26);
      ctx.stroke();
    }
    ctx.restore();
    const left = bx + box + h * 0.3;
    this.centredLabel(label.toUpperCase(), (left + x + w - 6) / 2, y + h / 2, x + w - 6 - left, { size, weight: '800' });
  }

  buttons(screen, game, picker = overlay(game)) {
    for (const b of buttonsFor(screen, this.tall)) {
      if (!showing(b, game, picker)) continue;
      const { x, y, w, h } = rectOf(b, game);
      const off = b.disabled?.(game);
      if (off) { this.ctx.save(); this.ctx.globalAlpha = 0.5; }
      if (b.label) {
        const label = typeof b.label === 'function' ? b.label(game, this) : b.label;
        const size = b.size || (b.small ? 10 : 11.5);
        this.roundRect(x, y, w, h, this.tall ? 6 : 4, b.small ? 'rgba(107, 74, 64, 0.7)' : BUTTON_FILL);
        if (b.check) this.checkLabel(label, b.check(game), x, y, w, h, size);
        else this.centredLabel(label.toUpperCase(), x + w / 2, y + h / 2, w - 8, { size, weight: '800' });
      }
      if (off) this.ctx.restore();
      else if (this.hover === b && !b.noHover) this.roundRect(x, y, w, h, this.tall ? 6 : 4, 'rgba(255,255,255,0.16)', this.padHover ? '#fff' : null, this.tall ? 3 : 2);
    }
  }

  // ---- truck (s46B2 / V5195)

  /**
   * The truck. With damage (`stage` of marks, render-damage.js) its body is marked, its struts
   * bent and marked, its tyres and hubs scuffed; `shake` (degrees) rattles the struts.
   */
  truck(T, rearRot, frontRot, look, stage = 0, shake = 0, hits = null) {
    const ctx = this.ctx;
    // J5735, k6835 (darker frame), then H3535, i4635: bars from the centre to each point.
    const bars = [[6, 1], [8, 1], [2, 0], [4, 0]];
    const t = shake ? performance.now() / 1000 : 0;
    bars.forEach(([p, fr], i) => {
      // (a rattle: two quick wobbles of the strut's kink, each strut out of step with the others)
      const wobble = shake ? shake * (0.6 * Math.sin(t * 57 + i * 1.9) + 0.4 * Math.sin(t * 91 + i * 4.3)) : 0;
      this.bar(T[0], T[1], T[p], T[p + 1], fr, strutBend(i, stage) + wobble, damagedBar(this.a.sprites.bar[fr], i, stage));
    });
    ctx.save();
    ctx.translate(T[6], T[7]);
    const ang = Math.atan2(T[9] - T[7], T[8] - T[6]);
    ctx.rotate(ang);
    ctx.scale(0.7, 0.7);
    this.body(look, stage, hits);
    ctx.restore();
    this.engineAt = enginePoint(this.a.paints[look.body][look.paint], T[6], T[7], ang, 0.7);
    this.wheel(T[2], T[3], rearRot, look, stage, 0);
    this.wheel(T[4], T[5], frontRot, look, stage, 1);
  }

  /** A wheel at (x, y), turned `rot` degrees, worn by damage `stage` (`which`: 0 rear, 1 front). */
  wheel(x, y, rot, look, stage, which) {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot * DEG);
    ctx.scale(45 / 72, 45 / 72);
    this.frame('tyre', look.tyre, damagedTyre(this.a.sprites.tyre[look.tyre], which, stage));
    this.frame('hub', look.hub, damagedHub(this.a.sprites.hub[look.hub], which, stage));
    ctx.restore();
  }

  /** The truck's body in its paint, with the marks of damage `stage` (render-damage.js). */
  body(look, stage = 0, hits = null) {
    const f = this.a.paints[look.body][look.paint], base = this.a.paints[look.body][0];
    this.frame('body', look.body, hits ? hitFrame(f, look.body, stage, hits, base) : damagedFrame(f, look.body, stage, base));
  }

  /**
   * A suspension bar from point (ax, ay) to (bx, by). Bent `bend` degrees: kinked in the middle,
   * each half turned by half of it about its own end, so both ends stay where they were.
   */
  bar(ax, ay, bx, by, fr, bend = 0, f = this.a.sprites.bar[fr]) {
    const ctx = this.ctx;
    const dx = bx - ax, dy = by - ay;
    ctx.save();
    ctx.translate(ax, ay);
    ctx.rotate(Math.atan2(dy, dx));
    const s = Math.sqrt(dx * dx + dy * dy) / 64;
    ctx.scale(s, s);
    // (the bar runs from 0 to 64 along x here; _inner is placed with a = -1 at (68, -8))
    ctx.translate(68, -8);
    ctx.scale(-1, 1);
    if (Math.abs(bend) < 0.05) this.frame('bar', fr, f);
    else {
      // Each half drawn from its own part of the art (the middle, x 32 along the bar, is the art's
      // x 36), overlapping a little so there's no seam. (Not with a clip: clipping each strut cost
      // a lot more.)
      const img = f.img, h = bend * DEG / 2, mid = 36 - f.tx;
      const half = (from, to) => ctx.drawImage(img, from, 0, to - from, img.height, f.tx + from, f.ty, to - from, img.height);
      ctx.save(); ctx.translate(68, 8); ctx.rotate(h); ctx.translate(-68, -8); half(mid - 0.5, img.width); ctx.restore();
      ctx.save(); ctx.translate(4, 8); ctx.rotate(-h); ctx.translate(-4, -8); half(0, mid + 0.5); ctx.restore();
    }
    ctx.restore();
  }

  /** A wrecked truck's loose pieces. W holds the (interpolated) points of game.wreck. */
  wreck(wreck, W, look, stage = 0, hits = null) {
    const ctx = this.ctx;
    wreck.bars.forEach((b, i) => this.bar(W[b.a * 2], W[b.a * 2 + 1], W[b.b * 2], W[b.b * 2 + 1], b.frame, strutBend(i, stage), damagedBar(this.a.sprites.bar[b.frame], i, stage)));
    const pose = Wreck.bodyPose(W, wreck.body, wreck.shape);
    ctx.save();
    ctx.translate(pose.x, pose.y);
    ctx.rotate(pose.ang);
    ctx.scale(0.7, 0.7);
    this.body(look, stage, hits);
    ctx.restore();
    this.engineAt = enginePoint(this.a.paints[look.body][look.paint], pose.x, pose.y, pose.ang, 0.7);
    wreck.wheels.forEach((w, i) => this.wheel(W[w.p * 2], W[w.p * 2 + 1], w.rot, look, stage, i));
  }

  // ---- world

  /**
   * `zoom` is the dynamic camera's pull-back: the view shows `zoom` times as much of the world.
   * With `extend` (custom stages), whatever is at each edge of the level goes on for ever past
   * it: the end columns repeat to each side, and solid ground in the top or bottom row carries on
   * up or down (sky stays sky), so the view is covered however far the camera pulls back.
   */
  tiles(level, camX, camY, zoom = 1, extend = false) {
    // Draw in device pixels with edges snapped to whole pixels so adjacent tiles meet exactly.
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.save();
    ctx.beginPath();
    ctx.rect(this.offX, this.offY, Math.round(this.viewW * this.scale), Math.round(this.viewH * this.scale));
    ctx.clip();
    const s = this.scale / zoom;
    const tx0 = Math.floor(camX / TILE), ty0 = Math.floor(camY / TILE);
    const edgeX = (gx) => Math.round((gx * TILE - camX) * s) + this.offX;
    const edgeY = (gy) => Math.round((gy * TILE - camY) * s) + this.offY;
    const rows = Math.ceil(this.viewH * zoom / TILE) + 1;
    const cols = Math.ceil(this.viewW * zoom / TILE) + 1;
    const H = level.height;
    for (let c = 0; c < cols; c++) {
      const gx = tx0 + c;
      const sx = extend ? Math.min(Math.max(gx, 0), level.width - 1) : gx; // the column shown here
      if (sx < 0 || sx >= level.width) continue;
      const x0 = edgeX(gx), x1 = edgeX(gx + 1);
      // The stages only have ground tiles as deep as the original 448-high view could see. A
      // taller view can look further down, so below a column's last tile, if that tile is solid
      // dirt, keep drawing dirt. (A custom stage: only if its bottom row is solid dirt.)
      let last = H - 1;
      while (!extend && last >= 0 && level.tiles[last][sx] === 0) last--;
      const fillFrom = last >= 0 && level.tiles[last][sx] === FILL_TILE ? last + 1 : Infinity;
      const fillAbove = extend && level.tiles[0][sx] === FILL_TILE;
      for (let r = 0; r < rows; r++) {
        const gy = ty0 + r;
        if (gy < 0 && !fillAbove) continue;
        const id = gy < 0 || gy >= fillFrom ? FILL_TILE : gy < H ? level.tiles[gy][sx] : 0;
        if (id === 0) continue; // tile 0 is empty sky
        const y0 = edgeY(gy), y1 = edgeY(gy + 1);
        ctx.drawImage(this.a.tiles[id] || tileImage(this.a, id), x0, y0, x1 - x0, y1 - y0);
      }
    }
    ctx.restore();
    this.stageTransform();
  }

  /**
   * The backdrop, scaled up evenly to cover a taller or wider view, and centred. Scaling the photo
   * over the whole window with high-quality smoothing every frame was the heaviest thing the game
   * drew (it halved the frame rate on a big Retina screen), so it is scaled once, into a canvas
   * the size of the screen, and that is copied unscaled each frame.
   *
   * Outside 2006 Mode it moves as you go. Sideways only on a course with an end, and only when the
   * picture is wider than the view (a tall screen): it shows its left side at the start of the
   * course and its right side at the end, never repeating. And down as the camera rises above where
   * the stage starts (`BACKDROP`), so the mountains sink away below a truck flying high, easing
   * smoothly into its limits. Above and below the picture its top and bottom rows carry on.
   */
  backdrop(game, v) {
    const c = this.canvas, key = `${c.width}x${c.height}:${this.scale}:${this.offX},${this.offY}:${this.viewW}x${this.viewH}`;
    const bg = this.a.images['bg.jpg'], k = Math.max(1, this.viewH / STAGE_H, this.viewW / STAGE_W);
    if (this.bgKey !== key) {
      this.bgKey = key;
      this.bgCache ||= document.createElement('canvas');
      const b = this.bgCache, w = Math.ceil(STAGE_W * k * this.scale), h = Math.ceil(STAGE_H * k * this.scale);
      b.width = w; b.height = h;
      const bctx = b.getContext('2d');
      bctx.imageSmoothingEnabled = true;
      bctx.imageSmoothingQuality = 'high';
      bctx.drawImage(bg, 0, 0, w, h);
      this.bgW = w; this.bgH = h;
    }
    const ctx = this.ctx, b = this.bgCache, W = this.bgW, H = this.bgH, sc = this.scale;
    // where the picture goes when it doesn't move: centred in the view
    const room = (STAGE_W * k - this.viewW) * sc; // how much wider than the view the picture is
    let x = this.offX - room / 2, y = this.offY + (this.viewH - STAGE_H * k) / 2 * sc;
    const moving = game && v && !game.rules.retro && FILL_SCREENS.has(game.screen);
    if (moving) {
      const z = v.zoom || 1, B = BACKDROP;
      const span = game.levelData.width * TILE - this.viewW * z;
      if (room > 0 && !game.onCourse && !game.levelData.loop && span > 0) {
        x = this.offX - room * Math.min(1, Math.max(0, v.camX / span));
      }
      const above = (game.levelData.start[1] - (game.shiftTotal?.[1] || 0)) - (v.camY + this.viewH * z / 2);
      const d = above * B.y, lim = d < 0 ? B.up : B.down;
      y += lim * Math.tanh(d / lim) * sc;
    }
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    x = Math.round(x); y = Math.round(y);
    ctx.drawImage(b, x, y);
    if (y > 0) ctx.drawImage(b, 0, 0, W, 1, x, 0, W, y + 1);                 // the sky carries on up
    if (y + H < c.height) ctx.drawImage(b, 0, H - 1, W, 1, x, y + H - 1, W, c.height - y - H + 1); // the desert down
    ctx.restore();
  }

  /**
   * The menus' backdrop, stretched over the whole window: as with `backdrop`, scaled once into a
   * canvas the size of the screen and copied from there (scaling it smoothly every frame was most
   * of what a menu cost to draw).
   */
  menuBackdrop() {
    const { width: w, height: h } = this.canvas, c = (this.menuBg ||= document.createElement('canvas'));
    if (!w || !h) return;
    if (c.width !== w || c.height !== h) {
      c.width = w; c.height = h;
      const g = c.getContext('2d');
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.drawImage(this.a.images['screen_plain.png'], 0, 0, w, h);
    }
    this.ctx.drawImage(c, 0, 0);
  }

  world(game, v) {
    const ctx = this.ctx;
    this.backdrop(game, v);
    const zoom = game.rules.retro ? 1 : v.zoom || 1;
    const sky = game.rules.retro ? null : this.space(game, v);
    // (Sandbox's clouds: none from the ground; they come in as you climb, and stop at the top of the weather)
    const cloudFade = game.mode === 'sandbox' && !game.rules.retro ? skyAt((game.height || 0) / 1000).clouds : 0;
    if (cloudFade > 0) this.clouds(game, v, zoom, cloudFade);
    const inWorld = () => {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, this.viewW, this.viewH);
      ctx.clip();
      ctx.scale(1 / zoom, 1 / zoom);
      ctx.translate(-v.camX, -v.camY);
    };
    // (rocks and rooted plants stand behind the ground, so it covers their feet, and uprooted ones
    // fall down behind it)
    if (game.extras) { inWorld(); this.standing(game, v, zoom); this.uprooted(game, v); ctx.restore(); }
    this.tiles(game.levelData, v.camX, v.camY, zoom, game.mode === 'custom' || !!game.sandboxCustom);
    inWorld();
    for (const d of game.dirt) {
      if (d.life === 0) continue;
      const f = this.a.sprites.dirt[d.frame];
      ctx.globalAlpha = d.alpha;
      ctx.drawImage(f.img, d.x + f.tx * d.scale, d.y + f.ty * d.scale, f.img.width * d.scale, f.img.height * d.scale);
    }
    ctx.globalAlpha = 1;
    // high up the truck darkens with the sky, so it sits in it (`shaded`)
    const shade = sky ? { color: sky.color, alpha: sky.alpha * TRUCK_SHADE } : null;
    if (v.G) {
      // Time Trial's ghost: your best run, see-through, its wheels turning as it goes.
      const rot = v.G[2] / game.truck.wheelRadius * 180 / Math.PI;
      ctx.save();
      ctx.globalAlpha = 0.38;
      this.shaded(shade, () => this.truck(v.G, rot, rot, game.look));
      ctx.restore();
    }
    if (game.critters) this.critters(game.critters, v.t ?? 1);
    if (game.battle) battleBack(this, game, v);
    // (damage shows on the truck, it smokes near and after a wreck, and it flashes red as it takes
    // damage; not in 2006 Mode)
    const marks = !game.rules.retro;
    const flash = this.hitFlash(game, marks);
    const shades = [shade, flash > 0.01 && { color: HIT.red, alpha: flash * HIT.tint }];
    this.engineAt = null;
    if (game.wreck && v.W) this.shaded(shades, () => this.wreck(game.wreck, v.W, game.look, marks ? damageStage(game.damage, true) : 0, marks && game.hits), v.W);
    else {
      const stage = marks ? damageStage(game.damage) : 0;
      // (the struts rattle as it goes along, more the faster it goes)
      const shake = game.screen === 'playing' ? rattle(stage) * Math.min(1, game.speedKmh / 60) : 0;
      this.shaded(shades, () => this.truck(v.T, v.rr, v.fr, game.look, stage, shake, marks && game.hits), v.T);
    }
    if (marks) this.smoke(game);
    if (game.battle) battleFront(this, game, v);
    if (game.mode === 'sandbox' && sandboxValue(game.sandbox, 'hitboxes')) this.hitboxes(game, v);
    ctx.restore();
    if (!game.rules.flipBonus && !game.wreck) this.flipCount(game, v, zoom);
    this.hud(game);
  }

  /**
   * How strongly the truck flashes red for damage just taken (0..1): straight up when the damage
   * goes up, more for more, then fading. Real time, held while paused. Nothing with `on` false.
   */
  hitFlash(game, on) {
    const now = performance.now() / 1000, dt = Math.min(0.1, now - (this.hitT ?? now));
    this.hitT = now;
    const d = game.damage, before = this.hitDamage ?? d;
    this.hitDamage = d;
    if (!on || !game.rules.damage || d < before) return (this.flash = 0);
    if (game.screen === 'playing' || game.screen === 'gameOver') this.flash = Math.max(0, (this.flash || 0) - dt * HIT.fade);
    if (d > before) this.flash = Math.min(1, Math.max(this.flash || 0, HIT.least) + (d - before) / HIT.full);
    return this.flash || 0;
  }

  /**
   * The smoke (render-damage.js), from the engine (`engineAt`, set by truck() and wreck()): now and
   * then a wisp from a badly damaged truck, and a wreck's thick smoke. Timed by the clock while the
   * run is going (not while paused); cleared for a new run.
   *
   * Drawn on a canvas of its own at low resolution (about one pixel to the world's), then scaled
   * up: soft smoke looks the same, and its big overlapping puffs at full resolution (on a large
   * screen, millions of pixels a frame) were what slowed the game-over box down.
   */
  smoke(game) {
    const sm = (this.smokeFx ||= new Smoke());
    const now = performance.now() / 1000, gap = now - (this.smokeT ?? now), dt = Math.min(0.1, gap);
    this.smokeT = now;
    const shift = game.shiftTotal || [0, 0];
    // a new run (the damage went down, the wreck's gone, or the world wasn't drawn for a while)
    const d = game.damage;
    if (d < (this.smokeDamage ?? d) || (this.smokeWreck && !game.wreck) || gap > 0.5) sm.clear();
    this.smokeDamage = d;
    if (game.wreck && !this.smokeWreck) { sm.time = 0; sm.wait = 0; }
    this.smokeWreck = !!game.wreck;
    if (game.screen === 'playing' || game.screen === 'gameOver') {
      const at = this.engineAt && [this.engineAt[0] + shift[0], this.engineAt[1] + shift[1]];
      if (game.wreck) sm.step(dt, at);
      else sm.wisp(dt, at, game.rules.damage ? wispShare(d) : 0);
    }
    if (!sm.puffs.length) return;
    const ctx = this.ctx, c = this.canvas, M = ctx.getTransform();
    const r = Math.min(1, SMOKE_RES / Math.hypot(M.a, M.b));
    const bw = Math.max(1, Math.ceil(c.width * r)), bh = Math.max(1, Math.ceil(c.height * r));
    const buf = (this.smokeCanvas ||= document.createElement('canvas'));
    if (buf.width !== bw || buf.height !== bh) { buf.width = bw; buf.height = bh; }
    // (only the patch the puffs cover is cleared and copied: scaling up the whole canvas every
    // frame cost as much as the puffs had)
    let lx = Infinity, ly = Infinity, hx = -Infinity, hy = -Infinity;
    const k = Math.hypot(M.a, M.b) * r;
    for (const p of sm.puffs) {
      const wx = p.x - shift[0], wy = p.y - shift[1];
      const x = (M.a * wx + M.c * wy + M.e) * r, y = (M.b * wx + M.d * wy + M.f) * r, e = p.r * k + 2;
      lx = Math.min(lx, x - e); hx = Math.max(hx, x + e); ly = Math.min(ly, y - e); hy = Math.max(hy, y + e);
    }
    const x0 = Math.max(0, Math.floor(lx)), y0 = Math.max(0, Math.floor(ly));
    const x1 = Math.min(bw, Math.ceil(hx)), y1 = Math.min(bh, Math.ceil(hy));
    if (x1 <= x0 || y1 <= y0) return;
    const b = buf.getContext('2d');
    b.setTransform(1, 0, 0, 1, 0, 0);
    b.clearRect(x0, y0, x1 - x0, y1 - y0);
    b.setTransform(M.a * r, M.b * r, M.c * r, M.d * r, M.e * r, M.f * r);
    sm.draw(b, shift);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0); // (the view's clip stays)
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(buf, x0, y0, x1 - x0, y1 - y0, x0 / r, y0 / r, (x1 - x0) / r, (y1 - y0) / r);
    ctx.restore();
  }

  /**
   * Draw with `draw` (which draws through this.ctx, under its transform), shaded toward `shade`'s
   * colour by its alpha: drawn on a canvas of its own, coloured over where it drew, then copied in.
   * (Not with a canvas filter: Safari's canvas has none.)
   */
  shaded(shade, draw, pts = null) {
    const list = [].concat(shade || []).filter((x) => x && x.alpha >= 0.01);
    if (!list.length) { draw(); return; }
    const main = this.ctx, c = this.canvas, M = main.getTransform();
    this.shadeCanvas ||= document.createElement('canvas');
    const o = this.shadeCanvas;
    if (o.width !== c.width || o.height !== c.height) { o.width = c.width; o.height = c.height; }
    // Only round the points drawn (`pts`, world x, y pairs), well out past them: the whole canvas
    // otherwise.
    let x0 = 0, y0 = 0, x1 = o.width, y1 = o.height;
    if (pts) {
      const pad = SHADE_PAD * Math.hypot(M.a, M.b);
      let lx = Infinity, ly = Infinity, hx = -Infinity, hy = -Infinity;
      for (let i = 0; i + 1 < pts.length; i += 2) {
        const x = M.a * pts[i] + M.c * pts[i + 1] + M.e, y = M.b * pts[i] + M.d * pts[i + 1] + M.f;
        lx = Math.min(lx, x); hx = Math.max(hx, x); ly = Math.min(ly, y); hy = Math.max(hy, y);
      }
      x0 = Math.max(0, Math.floor(lx - pad)); y0 = Math.max(0, Math.floor(ly - pad));
      x1 = Math.min(o.width, Math.ceil(hx + pad)); y1 = Math.min(o.height, Math.ceil(hy + pad));
      if (!(x1 > x0 && y1 > y0)) return;
    }
    const w = x1 - x0, h = y1 - y0;
    const octx = o.getContext('2d');
    octx.save();
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.globalAlpha = 1; octx.globalCompositeOperation = 'source-over';
    octx.clearRect(x0, y0, w, h);
    octx.beginPath(); octx.rect(x0, y0, w, h); octx.clip();
    octx.setTransform(M);
    octx.globalAlpha = main.globalAlpha;
    this.ctx = octx;
    try { draw(); } finally { this.ctx = main; }
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.globalCompositeOperation = 'source-atop';
    for (const sh of list) {
      octx.globalAlpha = sh.alpha;
      octx.fillStyle = `rgb(${sh.color.join(',')})`;
      octx.fillRect(x0, y0, w, h);
    }
    octx.restore();
    main.save();
    main.setTransform(1, 0, 0, 1, 0, 0);
    main.globalAlpha = 1;
    main.drawImage(o, x0, y0, w, h, x0, y0, w, h);
    main.restore();
  }

  /**
   * High up, the sky darkens over the backdrop into black space (`skyAt`: real colours at real
   * heights: the truck's `height`), and the stars come out, all in one plane very far off (moving
   * past at 1/24000 of the world's speed), and way up, the moon (`moon`). Returns the sky (for the clouds' fade and the truck's
   * shade), or null down low.
   */
  space(game, v) {
    const [sx, sy] = game.shiftTotal || [0, 0];
    const km = (game.height || 0) / 1000;
    if (km <= 6) return null;
    const sky = skyAt(km), ctx = this.ctx, c = this.canvas;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = sky.alpha;
    ctx.fillStyle = `rgb(${sky.color.join(',')})`;
    ctx.fillRect(0, 0, c.width, c.height);
    if (sky.stars > 0) {
      const sc = this.scale, CELL = 70, W = c.width / sc, H = c.height / sc;
      ctx.fillStyle = '#fff';
      for (const [depth, seed, size] of [[1 / 24000, 3, 1.4]]) {
        // the view's top left in this layer's star space (stage px)
        const ox = (v.camX + sx) * depth - this.offX / sc, oy = (v.camY + sy) * depth - this.offY / sc;
        for (let cy = Math.floor(oy / CELL); cy <= Math.floor((oy + H) / CELL); cy++) {
          for (let cx = Math.floor(ox / CELL); cx <= Math.floor((ox + W) / CELL); cx++) {
            if (hash2(cx, cy, 40 + seed) > 0.8) continue;
            const x = (cx + hash2(cx, cy, 41 + seed)) * CELL - ox, y = (cy + hash2(cx, cy, 42 + seed)) * CELL - oy;
            const b = hash2(cx, cy, 43 + seed) ** 2, r = size * (0.5 + 0.8 * b) * sc;
            ctx.globalAlpha = sky.stars * (0.35 + 0.65 * b);
            ctx.fillRect(Math.round(x * sc - r / 2), Math.round(y * sc - r / 2), Math.max(1, r), Math.max(1, r));
          }
        }
      }
    }
    ctx.restore();
    this.moon(game, v);
    return sky;
  }

  /**
   * The moon (assets/moon.png), big, in today's phase (`moonPicture`). It never fades: it moves past
   * at `MOON.depth` of the world's speed, coming down into view over the top edge as the view's top
   * climbs past `MOON.rise` km above the stage's start (where the sky has gone black, `SKY`) (in any shape of view); sideways there's always
   * one across the view.
   */
  moon(game, v) {
    const img = this.moonPicture();
    if (!img) return;
    const [sx, sy] = game.shiftTotal || [0, 0], z = v.zoom || 1;
    const mx = (v.camX + sx + this.viewW * z / 2) * MOON.depth;
    // (one comes round every view's width and a bit: always one across the view, as one goes off
    // one side the next comes in at the other)
    const every = this.viewW + MOON.r * 2 + 60;
    let dx = (every * 0.2 - mx) % every;   // (right of the middle, above the stage's start)
    if (dx < -every / 2) dx += every; else if (dx >= every / 2) dx -= every;
    const r = MOON.r, h = r * img.height / img.width, x = this.viewW / 2 + dx;
    const rise = game.levelData.start[1] - sy - MOON.rise * 1000 / METRES_PER_TILE * TILE;   // (world y)
    const y = -h + (rise - v.camY) * MOON.depth;
    if (x < -r || x > this.viewW + r || y < -h || y > this.viewH + h) return;
    const ctx = this.ctx, sc = this.scale;
    ctx.save();
    ctx.setTransform(sc, 0, 0, sc, this.offX, this.offY);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(img, x - r, y - h, r * 2, h * 2);
    ctx.restore();
  }

  /**
   * The moon in its phase right now (`moonPhase`, from the date and time): the picture with the part
   * the sun isn't lighting in shadow (`moonShadow`), a little earthshine left in it. Made again only
   * when the phase has moved on a bit (about every 20 minutes).
   */
  moonPicture() {
    const img = this.moonImage();
    if (!img) return null;
    const phase = moonPhase(Date.now());
    if (this.moonShade && Math.abs(phase - this.moonShade.phase) < 0.0005) return this.moonShade.c;
    const c = this.moonShade?.c || document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const x = c.getContext('2d');
    x.clearRect(0, 0, c.width, c.height);
    x.drawImage(img, 0, 0);
    const pts = moonShadow(phase);
    if (pts) {
      // (the disc is the picture's middle; a little bigger, so the tyre's treads are covered too)
      const cx = c.width / 2, cy = c.height / 2, r = Math.max(c.width, c.height) / 2 * 1.02;
      x.globalCompositeOperation = 'source-atop';
      x.fillStyle = 'rgba(6, 8, 16, 0.9)';
      x.beginPath();
      pts.forEach(([px, py], i) => (i ? x.lineTo : x.moveTo).call(x, cx + px * r, cy + py * r));
      x.closePath();
      x.fill();
    }
    this.moonShade = { phase, c };
    return c;
  }

  /** The moon's picture, loaded the first time it's wanted (null until it's in, and if it can't be). */
  moonImage() {
    if (this.moonImg === undefined) {
      this.moonImg = null;
      const img = new Image();
      img.onload = () => { this.moonImg = img; };
      img.src = 'assets/moon.png';
    }
    return this.moonImg;
  }

  /**
   * Sandbox's clouds: layers of them far off behind the world (`CLOUD_LAYERS`), each moving past
   * slower than it does (its `depth` of the world's speed) and zooming out less, and fixed in its
   * own far sky (in cloud space: the world with the course's scrolling taken out, times the
   * depth), so you can see which way you're going with no ground in sight.
   */
  clouds(game, v, zoom, fade = 1) {
    const ctx = this.ctx, [sx, sy] = game.shiftTotal;
    // Each cloud is drawn from a sprite, its puffs filled and blurred once (`cloudSprite`), not
    // filled and blurred again every frame: canvas blur filters are slow. New sprites are made
    // for clouds on screen at once, and up to CLOUD_WARM a frame for ones a screen or so off
    // in any direction, so climbing fast doesn't hitch as they come in.
    let warm = CLOUD_WARM;
    CLOUD_LAYERS.forEach(({ depth: p, size, alpha, blur }, layer) => {
      const cz = zoom ** p, w = this.viewW * cz, h = this.viewH * cz;
      // the view's middle in this layer's cloud space
      const mx = (v.camX + sx + this.viewW * zoom / 2) * p, my = (v.camY + sy + this.viewH * zoom / 2) * p;
      const x0 = mx - w / 2, y0 = my - h / 2;
      ctx.save();
      ctx.scale(1 / cz, 1 / cz);
      ctx.translate(-x0, -y0);
      for (const c of cloudsNear(x0 - 300, y0 - 200, x0 + w + 300, y0 + h + 200, 0, layer, 0.45, p)) {
        const s = this.cloudSprite(c, layer, size, blur);
        ctx.globalAlpha = c.alpha * 0.85 * alpha * fade;
        ctx.drawImage(s.canvas, c.x + s.ox, c.y + s.oy, s.w, s.h);
      }
      if (warm > 0) {
        for (const c of cloudsNear(x0 - 300 - w, y0 - 200 - h * 1.5, x0 + 2 * w + 300, y0 + 2.5 * h + 200, 0, layer, 0.45, p)) {
          if (warm <= 0) break;
          if (!this.cloudCache?.has(layer + ':' + c.id)) { this.cloudSprite(c, layer, size, blur); warm--; }
        }
      }
      ctx.restore();
    });
  }

  /**
   * A cloud's sprite: its puffs filled white as one shape and softened with a canvas blur where
   * the browser has one (as they were drawn before sprites), at a resolution its blur doesn't need
   * more than. `ox`, `oy`, `w`, `h`: where it goes about the
   * cloud's x, y, in cloud space. Kept (the most recently used CLOUD_CACHE) per layer and cell.
   */
  cloudSprite(c, layer, size, blur) {
    const cache = (this.cloudCache ||= new Map()), key = layer + ':' + c.id;
    let s = cache.get(key);
    if (s) { cache.delete(key); cache.set(key, s); return s; }
    const canBlur = this.cloudBlur ??= 'filter' in (document.createElement('canvas').getContext('2d') || {});
    // sprite px per cloud-space unit: blurred, a blur of about 2 px is plenty; without a blur
    // (hard edges, as before sprites), near the screen's own, up to 2
    const res = Math.min(this.scale, canBlur ? 2 / blur : 2), pad = canBlur ? blur * 3 : 1;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [dx, dy, r] of c.puffs) {
      x0 = Math.min(x0, (dx - r) * size); x1 = Math.max(x1, (dx + r) * size);
      y0 = Math.min(y0, (dy - r) * size); y1 = Math.max(y1, (dy + r) * size);
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil((x1 - x0 + 2 * pad) * res));
    canvas.height = Math.max(1, Math.ceil((y1 - y0 + 2 * pad) * res));
    const g = canvas.getContext('2d');
    g.scale(res, res);
    g.translate(pad - x0, pad - y0);
    if (canBlur) g.filter = `blur(${(blur * res).toFixed(2)}px)`;
    g.fillStyle = '#fff';
    g.beginPath();
    for (const [dx, dy, r] of c.puffs) {
      const px = dx * size, py = dy * size, R = r * size;
      g.moveTo(px + R, py); g.arc(px, py, R, 0, Math.PI * 2);
    }
    g.fill();
    s = { canvas, ox: x0 - pad, oy: y0 - pad, w: canvas.width / res, h: canvas.height / res };
    cache.set(key, s);
    while (cache.size > CLOUD_CACHE) cache.delete(cache.keys().next().value);
    return s;
  }

  /**
   * A knocked-out bird lying on the ground (`lie`: the ground's slope), in one of four poses picked
   * by `pose` (on its back with its legs up, on its side with a wing up, face down with its wings
   * spread, crumpled), either way round and tipped a little. Drawn about its middle, ground below.
   */
  deadBird(lie, pose) {
    const ctx = this.ctx, kind = pose % 4, flip = (pose >> 2) % 2 ? -1 : 1, tip = (((pose >> 3) % 7) - 3) * 0.06;
    const legs = (pts) => {
      ctx.save(); ctx.strokeStyle = '#f3e9d2'; ctx.lineWidth = 1; ctx.beginPath();
      for (const [x0, y0, x1, y1] of pts) { ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); }
      ctx.stroke(); ctx.restore();
    };
    const line = (...p) => { ctx.beginPath(); ctx.moveTo(p[0], p[1]); for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]); ctx.stroke(); };
    ctx.rotate(lie + tip);
    ctx.scale(flip, 1);
    ctx.lineWidth = 2;
    if (kind === 0) {
      // on its back, legs in the air (as before 1.25.0)
      ctx.rotate(Math.PI * 0.9);
      ctx.beginPath(); ctx.ellipse(0, 0, 5, 3, 0, 0, Math.PI * 2); ctx.fill();
      line(-2, -1, -8, -5); line(2, -1, 7, -6);
      legs([[-2, 2, -1, 4], [2, 2, 3, 4]]);
    } else if (kind === 1) {
      // on its side: one wing flopped up, the other under it along the ground
      ctx.beginPath(); ctx.ellipse(0, 0.5, 5.5, 2.8, -0.15, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(5, -0.5, 2, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.moveTo(-1, -1); ctx.quadraticCurveTo(-3, -7, -7, -9); ctx.stroke();
      line(1, 2.5, 6, 3, 10, 2.5);
      legs([[-4, 0.5, -7.5, -0.5], [-4, 1.5, -7.5, 2]]);
    } else if (kind === 2) {
      // face down, wings spread flat out either side
      ctx.beginPath(); ctx.ellipse(0, 1, 4.5, 2.4, 0, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(4.5, 1.5, 1.8, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.moveTo(-1, 0.5); ctx.quadraticCurveTo(-6, -1, -12, 1.5); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(1, 0.5); ctx.quadraticCurveTo(6, -1.5, 11, 0); ctx.stroke();
    } else {
      // crumpled in a heap, wings folded, one leg sticking up bent
      ctx.beginPath(); ctx.ellipse(0, 0.5, 4.5, 3.2, 0.3, 0, Math.PI * 2); ctx.fill();
      line(-3, -1, -6, -3, -5, 1); line(2, -1.5, 5, -3.5);
      legs([[-0.5, -2.5, -1, -6], [-1, -6, 1, -7.5], [1.5, -2.5, 2.5, -5.5]]);
    }
  }

  /** One of Sandbox's terrain extras, its foot at (x, y), turned by `ang`. */
  extra({ kind, size, flip }, x, y, ang) {
    const ctx = this.ctx, img = this.a.images[`extra_${kind}.png`], { w, h } = EXTRA_SHAPES[kind];
    if (!img) return;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(ang);
    ctx.scale(flip ? -size : size, size);
    ctx.drawImage(img, -w / 2, -h, w, h);
    ctx.restore();
  }

  /** Sandbox's rocks and rooted plants in view (a plant that's been hit leans and sways). */
  standing(game, v, zoom) {
    const x0 = v.camX - 80, x1 = v.camX + this.viewW * zoom + 80;
    for (const e of game.extras.standing) if (e.x > x0 && e.x < x1) this.extra(e, e.x, e.y, e.ang + e.lean);
  }

  /** Sandbox's uprooted plants, flying and falling, between their last two steps. */
  uprooted(game, v) {
    const t = v.t ?? 1, L = (a, b) => a + (b - a) * t;
    for (const l of game.extras.loose) {
      const ang = L(l.pang, l.ang);
      // (from its middle down to its foot)
      this.extra(l, L(l.px, l.x) - Math.sin(ang) * l.half, L(l.py, l.y) + Math.cos(ang) * l.half, ang);
    }
  }

  /** Sandbox's birds (flapping, or knocked tumbling), tumbleweeds and loose feathers. */
  critters(C, t = 1) {
    const ctx = this.ctx;
    // (drawn between their last two steps, as the truck is, so they move smoothly)
    const at = (o) => [o.px == null ? o.x : o.px + (o.x - o.px) * t, o.py == null ? o.y : o.py + (o.y - o.py) * t];
    ctx.save();
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const w of C.weeds) {
      ctx.save();
      ctx.translate(...at(w));
      ctx.rotate(w.rot);
      // the art's 50 px circle (its hitbox) is centred at WEED_CENTRE in the picture
      const img = this.a.images['tumbleweed.png'], k = CRITTERS.weedRadius / 25;
      if (img) ctx.drawImage(img, -WEED_CENTRE[0] * k, -WEED_CENTRE[1] * k, img.width * k, img.height * k);
      ctx.restore();
    }
    for (const b of C.birds) {
      ctx.save();
      ctx.translate(...at(b));
      ctx.strokeStyle = '#3b2b25';
      ctx.fillStyle = '#3b2b25';
      if (!b.hit) {
        // a gull's M: wings up and down as it flaps
        // facing the way it flies (flipping round the moment it starts back the other way)
        ctx.scale(Math.sign(b.vx) || b.dir, 1);
        const f = Math.sin(b.flap) * 6;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(-11, -f); ctx.quadraticCurveTo(-5, -f * 0.3 - 3, 0, 1); ctx.quadraticCurveTo(5, -f * 0.3 - 3, 11, -f);
        ctx.stroke();
        ctx.beginPath(); ctx.ellipse(1, 1.5, 3.5, 2, 0, 0, Math.PI * 2); ctx.fill();
      } else {
        // knocked out: tumbling, wings folded; lying on the ground once it's down (and fading)
        ctx.globalAlpha = b.rest > 300 ? Math.max(0, 1 - (b.rest - 300) / 100) : 1;
        if (b.rest) this.deadBird(b.lie ?? 0, b.pose ?? 0);
        else {
          ctx.rotate(b.rot);
          ctx.lineWidth = 2;
          ctx.beginPath(); ctx.ellipse(0, 0, 5, 3, 0, 0, Math.PI * 2); ctx.fill();
          ctx.beginPath(); ctx.moveTo(-2, -1); ctx.lineTo(-8, -5); ctx.moveTo(2, -1); ctx.lineTo(7, -6); ctx.stroke();
        }
      }
      ctx.restore();
    }
    for (const f of C.feathers) {
      ctx.save();
      ctx.globalAlpha = Math.min(1, f.life / 40);
      ctx.translate(...at(f)); ctx.rotate(f.rot);
      ctx.fillStyle = '#111';
      ctx.beginPath(); ctx.ellipse(0, 0, 4, 1.4, 0, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  /** A flip's turns counted out in the air (+1, +2...), popping up over the truck. */
  flipCount(game, v, zoom) {
    const pop = game.tricks.flipPop;
    if (!pop || game.screen !== 'playing') return;
    const ctx = this.ctx, T = v.T;
    const x = (T[0] + T[2] + T[4] + T[6] + T[8]) / 5, y = (T[1] + T[3] + T[5] + T[7] + T[9]) / 5;
    const age = TRICK.popFor - pop.timer;
    const sx = (x - v.camX) / zoom, sy = (y - v.camY) / zoom - 62 / zoom - age * 0.5;
    const k = 1 + 0.6 * Math.max(0, 1 - age / 8) ** 2;
    ctx.save();
    ctx.globalAlpha = Math.min(1, pop.timer / 15);
    ctx.translate(sx, sy);
    ctx.scale(k, k);
    this.text(`+${pop.turns}`, 0, -12, { size: 24, font: HUD_FONT, weight: '900' });
    ctx.restore();
  }

  /** Endless milestones: the news in big gold letters, popping in, with a burst of confetti. */
  milestone(game) {
    const m = game.milestone, ctx = this.ctx;
    const now = performance.now(), dt = Math.min(0.05, (now - (this.lastDraw || now)) / 1000);
    this.lastDraw = now;
    if (this.confettiRun !== game.teleportCount) { this.confettiRun = game.teleportCount; this.confetti = []; } // a new run
    if (m && m.n !== this.confettiFor && game.screen === 'playing') {
      this.confettiFor = m.n;
      const colors = BODY_PAINTS; // the trucks' own paints
      // (Battle's waves come in without confetti)
      for (let i = 0; i < (m.confetti === false ? 0 : 70); i++) {
        const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.4, sp = 120 + Math.random() * 260;
        this.confetti.push({ x: this.hudW / 2 + (Math.random() - 0.5) * 60, y: 168 + this.hudDrop, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
          rot: Math.random() * 6, spin: (Math.random() - 0.5) * 14, color: colors[i % colors.length], life: 1.6 + Math.random() * 0.8 });
      }
    }
    if (this.confetti.length && game.screen === 'playing') {
      for (const c of this.confetti) { c.vy += 420 * dt; c.vx *= 1 - 1.2 * dt; c.x += c.vx * dt; c.y += c.vy * dt; c.rot += c.spin * dt; c.life -= dt; }
      this.confetti = this.confetti.filter((c) => c.life > 0 && c.y < this.hudH + 20);
    }
    for (const c of this.confetti) {
      ctx.save();
      ctx.globalAlpha = Math.min(1, c.life * 2);
      ctx.translate(c.x, c.y);
      ctx.rotate(c.rot);
      ctx.fillStyle = c.color;
      ctx.fillRect(-3.5, -2, 7, 4);
      ctx.restore();
    }
    if (!m || game.screen !== 'playing') return;
    // (It simply appears and disappears: no animation in or out.)
    this.fitText(m.text, this.hudW / 2, 144 + this.hudDrop, this.hudW - 16, { size: 30, font: HUD_FONT, weight: '900', color: MILESTONE_GOLD });
  }

  /** A HUD meter in the original damage bar's style: a label, a bar filled to `share`, and optionally a reading just right of the bar. */
  meter(name, share, y, reading = '', under = '', flash = 0) {
    const ctx = this.ctx;
    // The label's left edge lines up with the bar's.
    // Placed by their baselines, not the tops of their lines: where a line's top is above the
    // letters differs between fonts (on iPhones the label dropped onto the bar).
    const label = { size: 15, font: HUD_FONT, weight: '800', align: 'left', baseline: 'alphabetic' };
    ctx.font = `${label.weight} ${label.size}px ${label.font}`;
    ctx.textAlign = 'left'; // the measurement below depends on it
    this.text(name, 13.1 + ctx.measureText(name).actualBoundingBoxLeft, y + 13, label);
    // (In a narrow view the reading goes under the bar, leaving the top middle clear for the pause button.)
    // (`under` is a second reading, a line below the first)
    const small = { size: 12.85, font: HUD_FONT, weight: '800', align: 'left', baseline: 'alphabetic', color: 'rgba(255,255,255,0.9)' };
    const [rx, ry] = this.hudW < 420 ? [13.1, y + 41] : [99.5, y + 27.5];
    if (reading) this.text(reading, rx, ry, small);
    if (under) this.text(under, rx, ry + 14, small);
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.fillRect(13.1, y + 17.5, 80, 10);
    // (the damage bar flashes red as the truck takes damage: hitFlash; only the bar's own colour
    // changes, nothing is drawn round it)
    ctx.fillStyle = flash > 0.01 ? `rgba(255,${Math.round(255 - 215 * flash)},${Math.round(255 - 225 * flash)},${0.8 + 0.2 * flash})` : 'rgba(255,255,255,0.8)';
    ctx.fillRect(13.1, y + 17.5, 80 * Math.max(0, Math.min(1, share)), 10);
    // the end bars either side, as the original's damage bar had
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    ctx.fillRect(13.1 - 3.2, y + 17.5, 1.7, 10);
    ctx.fillRect(13.1 + 80 + 1.5, y + 17.5, 1.7, 10);
  }

  /**
   * The HUD. In a tall view (a phone held upright) it's drawn bigger, by HUD_TALL.k, a little
   * further from the top, and the news in the middle (the stage's name, tricks, milestones) is
   * lower down, nearer the truck: `hudW` is the width it has, `hudDrop` how far the middle's
   * lines move down.
   */
  hud(game) {
    const ctx = this.ctx, tall = this.viewH > this.viewW * 1.15;
    const k = tall ? HUD_TALL.k : 1, top = tall ? HUD_TALL.top : 0;
    if (game.battle?.opts.weapons) battleHud(this, game);
    // Clear of the screen's rounded corners and notch (the safe area, in stage units: main.js
    // keeps it up to date; nothing on a screen without them).
    const S = this.safe || { l: 0, r: 0, t: 0, b: 0 };
    ctx.save();
    ctx.translate(S.l, top + S.t);
    ctx.scale(k, k);
    this.hudW = (this.viewW - S.l - S.r) / k;
    this.hudH = (this.viewH - top - S.t) / k;
    this.hudDrop = tall ? Math.max(0, (this.viewH * HUD_TALL.middle - top) / k - 82) : 0;
    try { this.hudInner(game); } finally { ctx.restore(); }
  }

  hudInner(game) { // Symbol 305 / X3323
    // The right-hand readouts keep to the view's right edge, however wide it is.
    const R = this.hudW - 10;
    let y = 7.5;
    if (game.rules.damage) { this.meter('damage', game.damage / 1000, y, '', '', game.rules.retro ? 0 : this.flash || 0); y += 34; }
    // Outside 2006 Mode: the speedometer (the bar's scale squeezes high speeds: units.js).
    if (!game.rules.retro) {
      // (past the speed of sound, the Mach number too)
      // (on its own line under the speed, so it doesn't jump about as the speed's digits change)
      const mach = formatMach(game.speedKmh, game.height);
      this.meter('speed', speedoShare(game.speedKmh), y, formatSpeed(game.speedKmh, game.imperial), mach);
    }
    // ...and the altimeter, while the ground under the truck is out of sight below.
    // (paused too, and in the pause menu's own menus)
    if (game.altitude != null && game.screen !== 'gameOver') {
      const ya = y + (this.hudW < 420 ? 50 + (!game.rules.retro && formatMach(game.speedKmh, game.height) ? 14 : 0) : 36);
      this.text('altitude', 13.1, ya + 13, { size: 15, font: HUD_FONT, weight: '800', align: 'left', baseline: 'alphabetic' });
      this.text(`▼ ${formatHeight(game.altitude, game.imperial)}`, 13.1, ya + 29, { size: 12.85, font: HUD_FONT, weight: '800', align: 'left', baseline: 'alphabetic', color: 'rgba(255,255,255,0.9)' });
    }
    const hud = { size: 12.85, font: HUD_FONT, weight: '800', align: 'right' };
    // (Time Trial's stunt tracks have no clock: their HUD is the score, as anywhere else)
    if (game.mode === 'trial' && !game.isStunt) { this.trialHud(game, R, hud); return; }
    // (the same size as the speedometer's label, its baseline level with it)
    this.text('score', R + 0.5, 20.5, { size: 15, font: HUD_FONT, weight: '800', align: 'right', baseline: 'alphabetic' });
    this.text(String(game.score), R, 22, hud);
    let y2 = 34;
    if (game.onCourse) { this.text(`${game.metres} m`, R, y2, { ...hud, color: 'rgba(255,255,255,0.9)' }); y2 += 12; }
    else if (game.mode !== 'sandbox') { this.text(`+${game.bonus}`, R, y2, { ...hud, color: 'rgba(255,255,255,0.9)' }); y2 += 12; }
    // Sandbox: the time since you first landed
    if (game.mode === 'sandbox') { this.text(formatTime(game.clock), R, y2, { ...hud, color: 'rgba(255,255,255,0.9)' }); y2 += 12; }
    const chain = game.tricks.chain;
    if (game.rules.flipBonus) {
      if (game.flipBonusTimer > 0) this.text(`+${game.flipBonus}`, R, y2, { ...hud, color: 'rgba(255,255,255,0.9)' });
    } else if (chain.length && game.screen !== 'gameOver') {
      const m = game.tricks.multiplier;
      this.text(`+${game.tricks.chainPoints}${m > 1 ? `  x${m}` : ''}`, R, y2, { ...hud, color: 'rgba(255,255,255,0.6)' });
    } else if (game.flipBonusTimer > 0) this.text(`+${game.flipBonus}`, R, y2, { ...hud, color: 'rgba(255,255,255,0.9)' });
    if (!game.rules.flipBonus) this.trickNames(game);
    if (game.onCourse) this.milestone(game);
    if (game.tickerTimer > 0 && game.screen !== 'gameOver') {
      this.text(game.ticker, this.hudW / 2, 82 + this.hudDrop, { size: 15, font: HUD_FONT, weight: '800' });
    }
  }

  /** Time Trial's HUD at the top right: the race clock, the gap to the ghost, and the best time. */
  trialHud(game, R, hud) {
    this.text('time', R + 0.5, 20.5, { ...hud, size: 15, baseline: 'alphabetic' });
    this.text(formatTime(game.clock), R, 22, { ...hud, size: 20 });
    if (game.split !== null && game.ghost && game.screen === 'playing') {
      this.text(formatGap(game.split), R, 45, { ...hud, size: 14, color: game.split <= 0 ? AHEAD : BEHIND });
    }
    const best = game.trialBests[game.track];
    if (best) this.text(`best ${formatTime(best)}`, R, 62, { ...hud, size: 11, color: 'rgba(255,255,255,0.85)' });
    // with tricks on, their score (and a chain being built) under it
    if (game.rules.tricks !== false && !game.rules.flipBonus) {
      let y = best ? 76 : 62;
      if (game.score > 0) { this.text(`${game.score.toLocaleString('en-US')} pts`, R, y, { ...hud, size: 11, color: 'rgba(255,255,255,0.85)' }); y += 13; }
      const chain = game.tricks.chain;
      if (chain.length && game.screen !== 'gameOver') {
        const m = game.tricks.multiplier;
        this.text(`+${game.tricks.chainPoints}${m > 1 ? `  x${m}` : ''}`, R, y, { ...hud, size: 11, color: 'rgba(255,255,255,0.6)' });
      }
    }
    this.trickNames(game);
    if (game.tickerTimer > 0 && game.screen !== 'gameOver') this.text(game.ticker, this.hudW / 2, 82 + this.hudDrop, { size: 15, font: HUD_FONT, weight: '800' });
  }

  /** The name of the trick just done, popping in under the ticker and fading out. */
  trickNames(game) {
    const show = game.tricks.show, bail = game.tricks.bail;
    if (game.screen === 'gameOver') return;
    const ctx = this.ctx;
    if (bail) {
      // A bail ends the chain: a muted note under the trick names, not another trick.
      this.text('bail', this.hudW / 2, 126 + this.hudDrop, { size: 14, font: HUD_FONT, weight: 'italic 700', color: 'rgba(228,228,228,0.75)' });
    }
    if (!show) return;
    // (They simply appear and disappear: no animation in or out.)
    this.fitText(show.names.join('  +  '), this.hudW / 2, 103 + this.hudDrop, this.hudW - 16, { size: 17, font: HUD_FONT, weight: '800' });
  }

  // ---- screens
  //
  // Menu screens draw in page coordinates (see layout): the 576x448 stage, or in the tall layout
  // a page TALL_W across. `this.tall` says which. The menu screens were bitmaps with their text
  // baked in; they are now drawn from the plain backdrop plus the original art's keycaps and
  // boxes, with the words as live text.

  /**
   * The site's icon (main.js puts it on the page whenever the truck's look changes): your truck,
   * its body, paint, tyres and hubs (never its damage), at rest (ICON_POSE), on the old icon's sky
   * and dirt. A square canvas `size` px across.
   */
  truckIcon(look, size) {
    const pose = ICON_POSE;
    // The truck drawn big on a scratch canvas, then cut to its own outline (found from its pixels)
    // and fitted into the icon.
    const W = 360, H = 260, scratch = document.createElement('canvas');
    scratch.width = W; scratch.height = H;
    const saved = this.ctx;
    this.ctx = scratch.getContext('2d', { willReadFrequently: true });
    try {
      const cx = (pose[2] + pose[4]) / 2, cy = (pose[3] + pose[5]) / 2;
      this.ctx.translate(W / 2 - cx, H * 0.62 - cy);
      this.truck(pose, 0, 0, look);
    } finally { this.ctx = saved; }
    const px = scratch.getContext('2d').getImageData(0, 0, W, H).data;
    let x0 = W, y0 = H, x1 = 0, y1 = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (px[(y * W + x) * 4 + 3] > 24) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    }
    const icon = document.createElement('canvas');
    icon.width = icon.height = size;
    const c = icon.getContext('2d');
    const sky = c.createLinearGradient(0, 0, 0, size);
    sky.addColorStop(0, '#7fb6e3'); sky.addColorStop(0.75, '#d6e8f2');
    c.fillStyle = sky; c.fillRect(0, 0, size, size);
    // the dirt along the bottom, a little bumpy, as on the old icon
    const ground = size * 0.8;
    c.fillStyle = '#8a5a35';
    c.beginPath(); c.moveTo(0, size);
    for (let i = 0; i <= 8; i++) c.lineTo((size * i) / 8, ground + size * 0.02 * Math.sin(i * 2.3));
    c.lineTo(size, size); c.fill();
    c.fillStyle = '#6e4428'; c.fillRect(0, size * 0.9, size, size * 0.1);
    if (x1 > x0) {
      // as big as fits, its tyres on the dirt
      const w = x1 - x0 + 1, h = y1 - y0 + 1, k = Math.min((size * 0.94) / w, (size * 0.86) / h);
      c.imageSmoothingQuality = 'high';
      c.drawImage(scratch, x0, y0, w, h, (size - w * k) / 2, ground + size * 0.03 - h * k, w * k, h * k);
    }
    return icon;
  }

  /** The garage truck, with its resting point (288, 170) moved to (x, y) and scaled by k. */
  showTruck(game, v, x, y, k = 1) {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(k, k);
    ctx.translate(-STAGE_W / 2, -170);
    this.truck(v.gT, v.grr, v.gfr, game.look);
    ctx.restore();
  }

  /** The title screen. Its truck is drawn last, so knocked up high it goes in front of the words. */
  title(game, v) {
    const shadow = TITLE_SHADOW;
    const version = `v${VERSION}${BUILD === 'dev' ? '' : `  ·  ${BUILD}`}`;
    const small = { size: 12, weight: '700', color: 'rgba(255,255,255,0.8)', align: 'right', shadow: 'rgba(38,38,38,0.5)' };
    const P = this.tall ? TITLE_TRUCK.tall : TITLE_TRUCK.wide;
    const big = { weight: '900', color: '#f5f5f5', shadow };
    // Redux!, tilted, in the paint of the truck you've chosen
    const redux = (x, y, size) => {
      const ctx = this.ctx;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(-14 * Math.PI / 180);
      this.text('Redux!', 0, 0, { size, weight: '900', color: REDUX_COLOURS[game.look?.paint] || REDUX_COLOURS[0], shadow });
      ctx.restore();
    };
    if (this.tall) {
      const cx = TALL_W / 2;
      this.fitText('funky truck', cx, 40, 340, { size: 54, ...big });
      this.text('ARIZONA', 336, 98, { size: 34, ...big, align: 'right' });
      redux(306, 140, 26);
      this.buttons('title', game);
      this.text(version, TALL_W - 8, VERSION_AT.tall.y, { ...small, size: VERSION_AT.tall.size });
    } else {
      this.text('funky truck', STAGE_W / 2, 18, { size: 62, ...big });
      this.text('ARIZONA', 486, 88, { size: 38, ...big, align: 'right' });
      redux(476, 130, 28);
      this.buttons('title', game);
      this.text(version, STAGE_W - 8, VERSION_AT.wide.y, { ...small, size: VERSION_AT.wide.size });
    }
    this.showTruck(game, v, P.x, P.y, P.k);
  }

  /** The mode picker: the title screen, dimmed, with a box of the modes over it. */
  modes(game, v) {
    this.title(game, v);
    this.overlayDim(0.5);
    const tall = this.tall, cx = (tall ? TALL_W : STAGE_W) / 2;
    const about = { weight: '600', color: 'rgba(255,255,255,0.85)' };
    if (tall) {
      const b = modesBack(true);
      this.roundRect(16, 36, TALL_W - 32, b.y + b.h + 16 - 36, 12, BOX_FILL, BOX_EDGE);
      this.text('Choose a Mode', cx, 50, { size: 26, weight: '900' });
    } else {
      const b = modesBack(false);
      this.roundRect(96, 60, 384, b.y + b.h + 12 - 60, 10, BOX_FILL, BOX_EDGE);
      this.text('Choose a Mode', cx, 70, { size: 20, weight: '900' });
    }
    MODES.forEach(([, , text], i) => {
      const b = modeRow(i, tall);
      if (tall) this.fitText(text, cx, b.y + b.h + 7, 290, { ...about, size: 13 });
      else this.fitText(text, b.x + b.w + 12, b.y + b.h / 2 - 6.5, 220, { ...about, size: 11.5, align: 'left' });
    });
    this.buttons('modes', game);
  }

  /** High Scores and stats, or Sandbox's (`sandboxStats`): two columns on the usual page, one on the tall page. */
  stats(game, screen = 'stats') {
    const tall = this.tall, cx = (tall ? TALL_W : STAGE_W) / 2, sandbox = screen === 'sandboxStats';
    const cols = sandbox ? sandboxStatColumns(game) : statsColumns(game);
    const title = sandbox ? 'Sandbox Stats' : 'High Scores';
    const clears = sandbox ? 'This clears Sandbox\'s stats. It can\'t be undone.'
      : 'This clears every best score, best time, ghost and stat (Sandbox\'s stats have their own Reset). It can\'t be undone.';
    const head = { weight: '800', align: 'left', color: MILESTONE_GOLD, shadow: 'rgba(38,38,38,0.5)' };
    const label = { weight: '600', align: 'left', color: 'rgba(255,255,255,0.9)' };
    const value = { weight: '800', align: 'right' };
    // (rows shrink to fit the room above the buttons: a heading counts as a row and a half)
    const units = (rows) => rows.reduce((u, [, val]) => u + (val === undefined ? 1.45 : 1), 0);
    const fit = (rows, rowH, size, room) => { const h = Math.min(rowH, room / units(rows)); return [h, size * Math.min(1, (h / rowH) ** 0.6)]; };
    const column = (rows, x0, x1, y, rowH, size) => {
      for (const [name, val] of rows) {
        if (val === undefined) { if (y > 70) y += rowH * 0.35; this.text(name, x0, y, { ...head, size: size + 1.5 }); y += rowH * 1.1; continue; }
        this.text(name, x0, y, { ...label, size });
        this.text(val, x1, y, { ...value, size });
        y += rowH;
      }
      return y;
    };
    if (tall) {
      this.text(title, cx, 18, { size: 26, weight: '900' });
      const [h, size] = fit([...cols[0], ...cols[1]], 21, 14, TALL_H[screen] - 70 - 62);
      const y = column(cols[0], 30, 330, 62, h, size);
      column(cols[1], 30, 330, y, h, size);
    } else {
      this.text(title, cx, 12, { size: 22, weight: '900' });
      const [h, size] = fit(units(cols[0]) > units(cols[1]) ? cols[0] : cols[1], 19.5, 12.5, 402 - 50);
      column(cols[0], 34, 262, 50, h, size);
      column(cols[1], 314, 542, 50, h, size);
    }
    if (game.resetConfirm) {
      // Are you sure? (Yes waits five seconds.)
      this.overlayDim(0.45);
      const note = { weight: '600', color: 'rgba(255,255,255,0.9)' };
      if (tall) {
        this.roundRect(30, 250, 300, 220, 12, BOX_FILL, BOX_EDGE);
        this.text('Are you sure?', cx, 272, { size: 26, weight: '900' });
        this.wrapText(clears, cx, 316, 260, { ...note, size: 14 }, 19);
      } else {
        this.roundRect(148, 140, 280, 160, 10, BOX_FILL, BOX_EDGE);
        this.text('Are you sure?', cx, 154, { size: 22, weight: '900' });
        this.wrapText(clears, cx, 192, 250, { ...note, size: 12 }, 16);
      }
    }
    this.buttons(screen, game);
  }

  /** How to Play: only the control scheme that's chosen (the arrow keys, or One Button). */
  help(game) {
    const tricks = 'Chain tricks together for a multiplier.';
    if (game.oneButton) {
      const hold = this.touchMode ? 'Hold anywhere on the screen' : 'Hold Space or the up arrow';
      const lines = [`${hold} to drive, and to tilt back in the air.`, 'Your truck is four-wheel drive.', tricks];
      const tall = this.tall, cx = (tall ? TALL_W : STAGE_W) / 2, w = tall ? 320 : 480;
      this.text('One Button', cx, tall ? 40 : 40, { size: tall ? 28 : 24, weight: '900' });
      let y = this.wrapText('Press P to Pause', cx, tall ? 100 : 92, w, { size: 16, weight: '600' }) + 22;
      for (const line of lines) y = this.wrapText(line, cx, y, w, { size: tall ? 16 : 15, weight: '600' }, tall ? 21 : 19) + 14;
      this.buttons('help', game);
      return;
    }
    const keys = ['Forwards', 'Reverse', 'Tilt Back', 'Tilt Forwards'];
    const lines = ['Your truck is four-wheel drive.',
      'To climb steep hills, tilt forwards so that your front wheel stays on the ground.',
      tricks];
    if (this.tall) {
      const k = 1.25, x0 = 72, y0 = 36;
      this.piece('screen_help.png', 205, 45, 62, 145, x0, y0, 62 * k, 145 * k); // the four arrow keycaps
      keys.forEach((name, i) => this.text(name, x0 + 64 * k + 6, y0 + (20 + i * 29.7) * k, { size: 17, weight: '600', align: 'left' }));
      let y = this.wrapText('Press P to Pause', TALL_W / 2, 250, 320, { size: 16, weight: '600' });
      y += 18;
      for (const line of lines) y = this.wrapText(line, TALL_W / 2, y, 320, { size: 16, weight: '600' }, 21) + 14;
      this.buttons('help', game);
      return;
    }
    this.piece('screen_help.png', 205, 45, 62, 145); // the four arrow keycaps
    keys.forEach((name, i) => this.text(name, 269, 65 + i * 29.7, { size: 14, weight: '600', align: 'left' }));
    const line = { size: 14, weight: '600' };
    this.text('Press P to Pause', STAGE_W / 2, 202, line);
    let y = 250;
    for (const l of lines) y = this.wrapText(l, STAGE_W / 2, y, 540, { ...line, size: 13.5 }, 17) + 10;
    this.buttons('help', game);
  }

  garage(game, v) {
    const names = ['Body', 'Paint', 'Tyres', 'Wheels'];
    if (this.tall) {
      this.box('screen_garage.png', 10, 10, 556, 25, 10, 10, TALL_W - 20, 32, 12); // title bar
      this.text('Your Truck', TALL_W / 2, 17, { size: 17, weight: '700' });
      this.showTruck(game, v, TALL_W / 2, 200, 1.45);
      names.forEach((name, i) => {
        const y = 268 + 56 * i;
        // The arrow buttons, from the original art's first row (it only had three rows).
        this.piece('screen_garage.png', 200, 226, 32, 32, 30, y, 48, 48);
        this.piece('screen_garage.png', 344, 226, 32, 32, 282, y, 48, 48);
        this.text(name, TALL_W / 2, y + 14, { size: 19, weight: '700' });
      });
      this.text(COSMETIC, TALL_W / 2, 498, { size: 13, weight: '600', color: 'rgba(255,255,255,0.78)' });
      this.buttons('garage', game);
      return;
    }
    this.box('screen_garage.png', 10, 10, 556, 25, 10, 10, 556, 25, 12); // title bar
    this.text('Your Truck', STAGE_W / 2, 15.5, { size: 14, weight: '700' });
    this.showTruck(game, v, STAGE_W / 2, 170);
    names.forEach((name, i) => {
      const y = 226 + i * 34;
      // The arrow buttons, from the original art's first row (it only had three rows).
      this.piece('screen_garage.png', 200, 226, 32, 32, 200, y);
      this.piece('screen_garage.png', 344, 226, 32, 32, 344, y);
      this.text(name, STAGE_W / 2, y + 8, { size: 14, weight: '700' });
    });
    this.text(COSMETIC, STAGE_W / 2, 378, { size: 12, weight: '600', color: 'rgba(255,255,255,0.78)' });
    this.buttons('garage', game);
  }

  /** The Options screen: each option as a button, with a line on what it does. */
  options(game, screen = 'options') {
    const tall = this.tall, cx = (tall ? TALL_W : STAGE_W) / 2;
    const camera = screen === 'cameraOptions' || screen === 'pauseCamera';
    this.text(camera ? 'Camera' : 'Options', cx, tall ? 28 : 18, { size: tall ? 26 : 22, weight: '800' });
    // Each option's name and what it does, as text beside its button.
    const rows = optionsOn(screen, game);
    for (const b of buttonsFor(screen, tall)) {
      if (b.name === undefined || (b.show && !b.show(game))) continue;
      const i = typeof b.line === 'function' ? b.line(game) : b.line, L = optionLine(i, tall);
      const about = rows[i]?.[2];
      this.text(b.name, L.x, L.y - (tall ? 1 : 2), { size: tall ? 16 : 14, weight: '800', align: 'left' });
      if (about) this.wrapText(about(game, this), L.x, L.y + (tall ? 20 : 16), L.w, { size: tall ? 12 : 10.5, weight: '600', color: 'rgba(255,255,255,0.8)', align: 'left' }, tall ? 15 : 12.5);
    }
    this.buttons(screen, game);
  }

  /** The Controller screen: which gamepad button does what while driving. */
  padMap(game) {
    const tall = this.tall, cx = (tall ? TALL_W : STAGE_W) / 2;
    this.text('Controller', cx, tall ? 22 : 14, { size: tall ? 26 : 22, weight: '800' });
    const note = game.padListen ? 'Press the gamepad button for it (Esc to stop)' : 'Tap an action, then press the gamepad button for it. The menus always use A and B.';
    this.fitText(note, cx, tall ? 56 : 42, tall ? 330 : 520, { size: tall ? 12.5 : 11, weight: '600', color: 'rgba(255,255,255,0.85)' });
    // Each action's name as text beside its button, as on Options.
    for (const b of buttonsFor('padMap', tall)) {
      if (b.name === undefined) continue;
      const L = padLine(b.line, tall);
      this.text(b.name, L.x, L.y + (tall ? 11 : 6.5), { size: tall ? 16 : 14, weight: '800', align: 'left' });
    }
    this.buttons('padMap', game);
    if (game.padListen) {
      const i = PAD_ACTIONS.findIndex(([a]) => a === game.padListen), R = padRow(i, tall);
      this.ctx.strokeStyle = MILESTONE_GOLD; this.ctx.lineWidth = 2;
      this.ctx.beginPath(); this.ctx.roundRect?.(R.x - 1, R.y - 1, R.w + 2, R.h + 2, 5); this.ctx.stroke();
    }
  }

  /** The pause menu's Options (or its Camera screen), over the dimmed game. */
  pauseOptions(game, screen = 'pauseOptions') {
    this.overlayDim(0.55);
    this.options(game, screen);
  }

  /**
   * Time Trial's screen: a card per stage with its best time, all nine in a row, then the stunt
   * tracks with their best trick scores, and the switches (with a note on whether times count).
   */
  trialSelect(game) {
    const tall = this.tall, cx = (tall ? TALL_W : STAGE_W) / 2;
    const best = (t) => (game.trialBests[t] ? formatTime(game.trialBests[t]) : '—');
    const score = (t) => (game.stuntBests?.[t] ? `${game.stuntBests[t].toLocaleString('en-US')} pts` : '—');
    const card = ({ x, y, w, h }, big, small, bigSize, smallSize) => {
      this.roundRect(x, y, w, h, tall ? 8 : 6, BUTTON_FILL);
      this.fitText(big, x + w / 2, y + h * 0.14, w - 10, { size: bigSize, weight: '800' });
      this.fitText(small, x + w / 2, y + h * 0.6, w - 8, { size: smallSize, weight: '700', color: small === '—' ? 'rgba(255,255,255,0.6)' : '#fff' });
    };
    const note = { weight: '600', color: 'rgba(255,255,255,0.8)' };
    const stunts = Math.min(STUNTS, game.stunts?.length ?? 0);
    if (tall) {
      this.text('Stages', cx, 14, { size: 22, weight: '800' });
      this.text('Race the clock and your ghost, or score tricks', cx, 44, { ...note, size: 13 });
      for (let i = 0; i < 9; i++) card(tallTrialCard(i), String(i + 1), best(i), 24, 14);
      card(TALL_TRIAL_ALL_CARD, 'All Nine', best(TRIAL_ALL), 16, 13);
      if (stunts) this.text('Stunt Tracks', cx, 344, { size: 15, weight: '700' });
      for (let i = 0; i < stunts; i++) card(tallStuntCard(i), game.stageName(9 + i), score(TRIAL_STUNTS + i), 13, 12);
      this.text(trialNote(game), cx, 500, { ...note, size: 12 });
    } else {
      this.text('Stages', 258, 10, { size: 20, weight: '800' });
      this.text('Race the clock and your best run\'s ghost, or score tricks on the stunt tracks', 258, 36, { ...note, size: 11 });
      for (let i = 0; i < 9; i++) card(trialCard(i), String(i + 1), best(i), 18, 12);
      card(TRIAL_ALL_CARD, 'All Nine', best(TRIAL_ALL), 13, 11);
      if (stunts) this.text('Stunt Tracks', 258, 270, { size: 12.5, weight: '700' });
      for (let i = 0; i < stunts; i++) card(stuntCard(i), game.stageName(9 + i), score(TRIAL_STUNTS + i), 12, 11);
      this.wrapText(trialNote(game), 494, 150, 132, { ...note, size: 10.5 }, 13);
    }
    this.buttons('trialSelect', game);
  }

  /** Sandbox's settings: before a run (with the track and Go!), or during one (Tweaks). Tap a value for a list of all its choices. */
  sandboxScreen(game, screen) {
    const tall = this.tall, cx = (tall ? TALL_W : STAGE_W) / 2, tweaks = screen === 'sandboxTweaks';
    const shadow = null;
    this.text(tweaks ? 'Tweaks' : 'Sandbox', cx, tall ? 16 : 12, { size: tall ? 26 : 22, weight: '900', shadow });
    const sub = tweaks ? 'Changes take effect at once' : 'Set things up, then go wild. Nothing here counts towards High Scores.';
    this.fitText(sub, cx, tall ? 48 : 42, tall ? 330 : 540, { size: tall ? 13 : 11.5, weight: '600', color: 'rgba(255,255,255,0.85)', shadow });
    sandboxRows(tweaks).forEach((row, i) => {
      const R = sbRow(i, tall), V = sbValue(R);
      const label = { size: tall ? 15 : 12, weight: '700', align: 'left', baseline: 'middle', shadow };
      this.fitText(row.name, R.x, R.y + R.h / 2 + 1, R.lw - (row.info ? (tall ? 36 : 26) : 8), label);
      if (row.info) {
        // its (i): a lowercase i in a circle
        const I = sbInfo(R, tall), ctx = this.ctx, cxI = I.x + I.w / 2, cyI = I.y + I.h / 2;
        ctx.save();
        ctx.fillStyle = 'rgba(0,0,0,0.22)'; ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = tall ? 2 : 1.5;
        ctx.beginPath(); ctx.arc(cxI, cyI, tall ? 11.5 : 8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.restore();
        this.text('i', cxI, cyI + 1, { size: tall ? 16 : 12, weight: '800', font: 'Georgia, "Times New Roman", serif', baseline: 'middle' });
      }
      this.roundRect(V.x, V.y, V.w, V.h, 4, 'rgba(0,0,0,0.22)');
      const v = choiceLabel(game, row.key, game.sandbox[row.key]);
      const changed = game.sandbox[row.key] !== row.dflt; // (the track too: anything but Endless)
      this.centredLabel(v, V.x + V.w / 2, V.y + V.h / 2, V.w - 6, { size: tall ? 15 : 12, weight: '800', color: changed ? MILESTONE_GOLD : '#fff' });
    });
    this.buttons(screen, game, false);
    if (game.sandboxInfo) {
      // An open (i) note: what the setting does, over the settings.
      const row = SANDBOX_ROW[game.sandboxInfo];
      this.ctx.fillStyle = 'rgba(0,0,0,0.45)';
      this.ctx.fillRect(-1000, -1000, 4000, 4000);
      const B = sbInfoBox(tall);
      this.roundRect(B.x, B.y, B.w, B.h, 10, BOX_FILL, BOX_EDGE);
      this.text(row.name, cx, B.y + (tall ? 12 : 9), { size: tall ? 19 : 15, weight: '900' });
      this.wrapText(row.info, cx, B.y + (tall ? 48 : 36), B.w - (tall ? 30 : 36), { size: tall ? 15 : 12, weight: '600' }, tall ? 21 : 16.5);
      this.buttons(screen, game, true);
      return;
    }
    const key = game.sandboxPick;
    if (!key) return;
    // The list of choices, over the settings: the one chosen now is ringed in gold.
    this.ctx.fillStyle = 'rgba(0,0,0,0.45)';
    this.ctx.fillRect(-1000, -1000, 4000, 4000);
    const B = pickBox(game, tall, screen);
    this.roundRect(B.x, B.y, B.w, B.h, 10, BOX_FILL, BOX_EDGE);
    this.text(SANDBOX_ROW[key].name, cx, B.y + (tall ? 10 : 7), { size: tall ? 18 : 15, weight: '900' });
    this.buttons(screen, game, true);
    const now = pickRect(game, game.sandbox[key], tall, screen);
    this.ctx.strokeStyle = MILESTONE_GOLD; this.ctx.lineWidth = 2;
    this.ctx.beginPath(); this.ctx.roundRect?.(now.x - 1, now.y - 1, now.w + 2, now.h + 2, 5); this.ctx.stroke();
  }

  /**
   * Sandbox's Hitboxes: what the physics sees. The ground's collision lines (green where the cab
   * can touch them, orange where touching them scrapes it) and, dashed, the line the wheel centres
   * and roof probe really collide with; each truck's wheels and roof probe (all that touches the
   * ground), the circles trucks hit each other with, and a wreck's pieces.
   */
  hitboxes(game, v) {
    const ctx = this.ctx, L = game.levelData, table = game.tileTable, z = game.zoom;
    ctx.save();
    ctx.lineWidth = 2 * z; ctx.lineCap = 'round';
    const x0 = Math.max(0, Math.floor(v.camX / TILE)), x1 = Math.min(L.width - 1, Math.floor((v.camX + this.viewW * z) / TILE));
    const y0 = Math.max(0, Math.floor(v.camY / TILE)), y1 = Math.min(L.height - 1, Math.floor((v.camY + this.viewH * z) / TILE));
    for (let gy = y0; gy <= y1; gy++) for (let gx = x0; gx <= x1; gx++) {
      const d = table[L.tiles[gy][gx]];
      if (!d) continue;
      for (let i = 0; i < d.length; i += 5) {
        ctx.strokeStyle = d[i + 4] === 1 ? 'rgba(80, 255, 120, 0.9)' : 'rgba(255, 150, 40, 0.95)';
        ctx.beginPath();
        ctx.moveTo(gx * TILE + d[i], gy * TILE + d[i + 1]); ctx.lineTo(gx * TILE + d[i + 2], gy * TILE + d[i + 3]);
        ctx.stroke();
      }
    }
    // The line the wheel centres (and the roof probe) really collide with: the ground's lines pushed
    // out by a wheel's radius, their ends joined as the original game joins them. On smooth
    // ground that's the same as the wheels being circles, but at a corner it's cut short: in a V
    // the join sits low, so a wheel settles in and overlaps both sides; over a peak it's a chord,
    // so a wheel cuts into the peak a little. A centre dot on this line is what's really touching.
    const W0 = game.world;
    if (W0?.segs) {
      const vx0 = v.camX - 40, vx1 = v.camX + this.viewW * z + 40, vy0 = v.camY - 40, vy1 = v.camY + this.viewH * z + 40;
      ctx.lineWidth = 1.5 * z; ctx.setLineDash([6 * z, 5 * z]); ctx.strokeStyle = 'rgba(255, 240, 90, 0.85)';
      ctx.beginPath();
      for (const g of W0.segs) {
        if (Math.max(g.x1, g.x2) < vx0 || Math.min(g.x1, g.x2) > vx1 || Math.max(g.y1, g.y2) < vy0 || Math.min(g.y1, g.y2) > vy1) continue;
        ctx.moveTo(g.x1, g.y1); ctx.lineTo(g.x2, g.y2);
      }
      ctx.stroke();
      ctx.setLineDash([]); ctx.lineWidth = 2 * z;
    }
    const dot = (x, y, colour) => { ctx.fillStyle = colour; ctx.beginPath(); ctx.arc(x, y, 3.5 * z, 0, Math.PI * 2); ctx.fill(); };
    const ring = (x, y, rad, colour, dash = false) => {
      ctx.strokeStyle = colour; ctx.setLineDash(dash ? [5 * z, 4 * z] : []);
      ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.stroke();
    };
    // (The wheels and the roof probe collide with the ground's lines pushed out by world.offset, a
    // wheel's radius less 1: so each is, in effect, a circle that size.)
    const R = game.world?.offset ?? game.truck.wheelRadius - 1, T = v.T;
    // What touches the ground (solid): each truck's two wheels, and the probe on the cab's roof
    // (red, on a line from the chassis: a circle as big as a wheel's), which is the only part of
    // the body the ground can touch (touching it scrapes the cab). The body itself has no
    // collision with the ground. Trucks hit each other as circles (dashed, faint): shown only when there are others.
    const cars = [{ T, t: game.truck, s: 1 }];
    // (where they're drawn this frame: between two steps, as the art is, or the rings lag the cars)
    if (game.battle) for (const e of game.battle.bots) if (!e.wreck) cars.push({ T: v.B?.e.get(e.id)?.T || e.truck.T, t: e.truck, s: e.s });
    if (!game.wreck && cars.length > 1) {
      ctx.lineWidth = 1.5 * z;
      for (const c of cars) for (const k of circles(c.T, c.s)) ring(k.x, k.y, k.r, 'rgba(110, 220, 255, 0.5)', true);
      ctx.lineWidth = 2 * z;
    }
    if (game.wreck && v.W) {
      // a wreck's pieces: the wheels, the body box and the bars
      const W = v.W, w = game.wreck;
      for (const h of w.wheels) { ring(W[h.p * 2], W[h.p * 2 + 1], R, 'rgba(255, 240, 90, 0.95)'); dot(W[h.p * 2], W[h.p * 2 + 1], 'rgba(255, 240, 90, 1)'); }
      ctx.setLineDash([]); ctx.strokeStyle = 'rgba(255, 90, 90, 0.95)';
      ctx.beginPath();
      w.body.forEach((i, n) => (n ? ctx.lineTo(W[i * 2], W[i * 2 + 1]) : ctx.moveTo(W[i * 2], W[i * 2 + 1])));
      ctx.closePath(); ctx.stroke();
      for (const b of w.bars) { ctx.beginPath(); ctx.moveTo(W[b.a * 2], W[b.a * 2 + 1]); ctx.lineTo(W[b.b * 2], W[b.b * 2 + 1]); ctx.stroke(); }
    }
    for (const c of (game.wreck ? cars.slice(1) : cars)) {
      const P = c.T, s = c.s;
      for (const k of [2, 4]) { ring(s * P[k], P[k + 1], R, 'rgba(255, 240, 90, 0.95)'); dot(s * P[k], P[k + 1], 'rgba(255, 240, 90, 1)'); }
      // the roof probe: (10, -30) from the chassis, turned with the body (Truck.probeBody)
      // (the body's angle from these same points, as Truck.updateBodyRot has it)
      const a = Math.atan2(P[9] - P[7], P[8] - P[6]), px = 10 * Math.cos(a) + 30 * Math.sin(a) + P[0], py = 10 * Math.sin(a) - 30 * Math.cos(a) + P[1];
      ctx.setLineDash([]); ctx.strokeStyle = 'rgba(255, 90, 90, 0.8)'; ctx.fillStyle = 'rgba(255, 90, 90, 0.95)';
      ctx.beginPath(); ctx.moveTo(s * P[0], P[1]); ctx.lineTo(s * px, py); ctx.stroke();
      ctx.beginPath(); ctx.arc(s * px, py, 3 * z, 0, Math.PI * 2); ctx.fill();
      ring(s * px, py, R, 'rgba(255, 90, 90, 0.9)');
    }
    if (game.critters) this.critterHitboxes(game, v, ring, dot);
    if (game.extras) {
      // Rocks' outlines (ground, as any), and plants' (pink: what trucks and missiles hit; uprooted ones hit nothing)
      ctx.setLineDash([]);
      const outline = (pts, colour, close) => {
        ctx.strokeStyle = colour; ctx.beginPath();
        pts.forEach((p, i) => (i ? ctx.lineTo(...p) : ctx.moveTo(...p)));
        if (close) ctx.closePath();
        ctx.stroke();
      };
      for (const line of game.extras.lines) outline(line.slice(1, -1), 'rgba(255, 150, 40, 0.95)');
      for (const e of game.extras.standing) if (e.kind !== 'rock') outline(e.pts, 'rgba(255, 110, 230, 0.9)', true);
    }
    ctx.restore();
  }

  /**
   * Birds' and tumbleweeds' hitboxes. Magenta, dashed: what hits the truck, which hits them with
   * circles of its own (round its chassis and wheels, also magenta, dashed): they're hit when two
   * magenta circles touch. Yellow, solid: what touches the ground (a bird's is small: it flies
   * close round things; a tumbleweed's is its whole ball, the same circle as its magenta one).
   */
  critterHitboxes(game, v, ring, dot) {
    const ctx = this.ctx, C = game.critters, z = game.zoom, t = v.t ?? 1, HIT = 'rgba(255, 110, 230, 0.9)', GROUND = 'rgba(255, 240, 90, 0.95)';
    const at = (o) => [o.px == null ? o.x : o.px + (o.x - o.px) * t, o.py == null ? o.y : o.py + (o.y - o.py) * t];
    ctx.lineWidth = 1.5 * z;
    if (C.birds.length || C.weeds.length) {
      for (const c of game.wreck ? wreckCircles(game.wreck) : truckCircles(v.T, game.truck.wheelRadius - 1)) ring(c.x, c.y, c.r, HIT, true);
    }
    const birdGround = game.thinWorld.offset, weedGround = game.weedWorld.offset;
    for (const b of C.birds) {
      const [x, y] = at(b);
      if (!b.hit) ring(x, y, CRITTERS.birdRadius, HIT, true);
      ring(x, y, Math.max(birdGround, 1.5 * z), GROUND);
    }
    for (const w of C.weeds) {
      const [x, y] = at(w);
      ring(x, y, CRITTERS.weedRadius, HIT, true);
      ring(x, y, weedGround, GROUND);
      dot(x, y, GROUND);
    }
    ctx.setLineDash([]);
  }

  /** The Stage Editor screen: load a stage to play, or open the editor (in a new tab). */
  /** Classic's screen: what the switches make of it, its two best scores, Start and the switches. */
  classicSelect(game) {
    const tall = this.tall, cx = (tall ? TALL_W : STAGE_W) / 2;
    const about = { weight: '600', color: 'rgba(255,255,255,0.85)' };
    this.text('Classic', cx, 40, { size: tall ? 30 : 26, weight: '900' });
    this.wrapText(classicAbout(game), cx, tall ? 96 : 84, tall ? 320 : 440, { ...about, size: tall ? 15 : 14 }, 19);
    // The two best scores; the one this run would count for in gold.
    const withTricks = game.classicTricks && !game.classicRetro;
    const rows = [['Best', game.best, !withTricks], ['Best with tricks', game.bestPlay, withTricks]];
    const x0 = tall ? 50 : 168, x1 = tall ? 310 : 408, y0 = tall ? 180 : 150, rowH = tall ? 30 : 26, size = tall ? 16 : 14;
    rows.forEach(([label, best, on], i) => {
      const color = on ? MILESTONE_GOLD : 'rgba(255,255,255,0.75)';
      this.text(label, x0, y0 + rowH * i, { size, weight: '700', align: 'left', color });
      this.text(best > 0 ? best.toLocaleString('en-US') : '—', x1, y0 + rowH * i, { size, weight: '800', align: 'right', color });
    });
    this.buttons('classicSelect', game);
    // Under a greyed-out checkbox, why.
    CLASSIC_OPTIONS.forEach(([, , , disabled, why], i) => {
      if (!disabled(game)) return;
      const { y, h } = classicCheck(i, tall);
      this.text(why, cx, y + h + (tall ? 5 : 3), { size: tall ? 12.5 : 10.5, weight: '600', color: 'rgba(255,255,255,0.7)' });
    });
  }

  stageEditor(game) {
    const tall = this.tall, cx = (tall ? TALL_W : STAGE_W) / 2;
    const about = { weight: '600', color: 'rgba(255,255,255,0.85)' };
    this.text('Stage Editor', cx, tall ? 40 : 40, { size: tall ? 28 : 26, weight: '900' });
    this.wrapText('Build your own stages, then play them here.', cx, tall ? 96 : 84, tall ? 320 : 460, { ...about, size: tall ? 15 : 14 }, 19);
    this.wrapText('The editor opens in a new tab. Use Save to Game there, then Load Stage here. You can also load and save stages as files.',
      cx, tall ? 270 : 236, tall ? 320 : 440, { ...about, size: tall ? 14 : 12.5 }, tall ? 19 : 17);
    this.buttons('stageEditor', game);
  }

  /** Load Stage: the stages saved from the editor (or brought in from files), the switches, and Play. */
  stageLoad(game) {
    const tall = this.tall, cx = (tall ? TALL_W : STAGE_W) / 2;
    const note = { weight: '600', color: 'rgba(255,255,255,0.85)' };
    this.text('Load Stage', cx, tall ? 18 : 14, { size: tall ? 24 : 20, weight: '900' });
    if (!game.stages.length) {
      this.wrapText('No stages yet. Make one in the editor and use Save to Game, or load one from a file.', cx, tall ? 140 : 120, tall ? 300 : 360, { ...note, size: tall ? 15 : 13 }, tall ? 20 : 18);
    }
    const pages = Math.ceil(game.stages.length / STAGES_PER_PAGE);
    if (pages > 1) this.text(`${game.stagePage + 1} / ${pages}`, cx, tall ? 399 : 271, { ...note, size: tall ? 15 : 12 });
    this.buttons('stageLoad', game);
    // the stage picked: ringed in gold, and what it is
    const pick = game.stages[game.stagePick];
    const row = game.stagePick - game.stagePage * STAGES_PER_PAGE;
    if (pick && row >= 0 && row < STAGES_PER_PAGE) {
      const b = buttonsFor('stageLoad', tall).find((x) => x.action === `stage:${row}`).rect;
      this.ctx.strokeStyle = MILESTONE_GOLD; this.ctx.lineWidth = 2;
      this.ctx.strokeRect(b.x - 1, b.y - 1, b.w + 2, b.h + 2);
    }
    if (pick) {
      const m = Math.round(pick.width * 2.5);
      const info = `${pick.name}: ${m} m long, ${Number.isFinite(pick.finish) ? 'with a finish line' : 'no finish line (play as long as you like)'}`;
      this.fitText(info, tall ? cx : 270, tall ? 520 : 352, tall ? 330 : 280, { ...note, size: tall ? 13 : 11.5, align: tall ? 'center' : 'center' });
    }
  }

  /**
   * Draw with `draw` (through this.ctx, in stage coordinates) everything inside `rect` ([x, y, w,
   * h], stage px), on a canvas of its own kept under `name`: drawn again only when `key` or the
   * view's scale changes, and copied in every frame. (`draw` must stay inside `rect`, give or
   * take a few px.)
   */
  cachedLayer(name, [x, y, w, h], key, draw) {
    const ctx = this.ctx, M = ctx.getTransform();
    if (M.b || M.c || !(M.a > 0)) { draw(); return; }
    const pad = Math.ceil(4 * M.a);
    const X = Math.round(M.e + x * M.a) - pad, Y = Math.round(M.f + y * M.d) - pad;
    const W = Math.ceil(w * M.a) + 2 * pad, H = Math.ceil(h * M.d) + 2 * pad;
    const full = `${key}|${M.a},${M.d},${(M.e - X) % 1},${(M.f - Y) % 1}`;
    const L = ((this.layers ||= {})[name] ||= { canvas: document.createElement('canvas'), key: null });
    if (L.key !== full) {
      const c = L.canvas;
      if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
      const g = c.getContext('2d');
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, W, H);
      g.setTransform(M.a, 0, 0, M.d, M.e - X, M.f - Y);
      this.ctx = g;
      try { draw(); } finally { this.ctx = ctx; }
      L.key = full;
    }
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(L.canvas, X, Y);
    ctx.restore();
  }

  overlayDim(alpha) {
    this.ctx.fillStyle = `rgba(0,0,0,${alpha})`;
    this.ctx.save();
    this.stageTransform();
    this.ctx.fillRect(0, 0, this.viewW, this.viewH);
    this.ctx.restore();
  }

  gameOver(game) {
    this.overlayDim(0.45);
    let title = game.wrecked ? 'Truck Wrecked' : (game.finished && game.mode === 'campaign' ? 'Well Driven!' : 'Game Over');
    if (game.mode === 'endless') title = 'Nice Run!';
    else if (game.mode === 'practice' && !game.wrecked) title = 'Practice Complete';
    else if (game.mode === 'sandbox' && !game.wrecked) title = 'Finished!';
    else if (game.mode === 'custom' && !game.wrecked) title = 'Stage Complete';
    let lines = game.mode === 'endless'
      ? [`${game.metres} m  ·  ${game.lastScore}`, `Best: ${game.bestEndless} m`]
      : game.mode === 'sandbox' ? [`Time: ${formatTime(game.clock)}`, `Score: ${game.lastScore}`]
      : [`Score: ${game.lastScore}`, game.rules.damage ? `Best: ${game.bestForRules}` : ''];
    let gapColor = null;
    if (game.mode === 'trial' && game.isStunt) {
      // a stunt track: the trick score, and the track's best (kept with damage on)
      const r = game.stuntResult, best = game.stuntBests[game.track];
      if (r?.record) title = 'New Best!';
      lines = [`Score: ${game.lastScore.toLocaleString('en-US')}`, !game.stuntCounts ? 'Practice Mode: score not recorded' : best ? `Best: ${best.toLocaleString('en-US')}` : ''];
    } else if (game.mode === 'trial') {
      const r = game.trialResult, best = game.trialBests[game.track];
      if (!r) lines = ['Did not finish', best ? `Best: ${formatTime(best)}` : ''];
      else if (!r.counts) {
        title = 'Finished';
        lines = [`Time: ${formatTime(r.time)}`, 'Practice Mode: time not recorded'];
      } else {
        title = r.record ? 'New Record!' : 'Finished';
        const gap = r.best === null ? ''
          : r.time < r.best ? `${formatGap(r.best - r.time).slice(1)} s faster than your best`
            : r.time === r.best ? 'Equals your best' : `${formatGap(r.time - r.best).slice(1)} s behind your best`;
        gapColor = r.best === null || r.time === r.best ? null : r.time < r.best ? AHEAD : BEHIND;
        lines = [`Time: ${formatTime(r.time)}`, gap];
      }
    }
    const where = reachedLine(game);
    const hint = this.touchMode ? '' : 'or press Space / Ctrl';
    // The box and everything on it are drawn on a canvas of their own and copied in, drawn again
    // only when something on it changes (the button under the pointer, say): drawn straight onto
    // the game's canvas every frame, its buttons alone halved Chrome's frame rate on a big Mac
    // screen (120 to about 65 fps).
    const box = this.tall ? [20, 10, TALL_W - 40, 310] : [158, 112, 260, 232];
    const shown = buttonsFor('gameOver', this.tall).filter((b) => showing(b, game))
      .map((b) => [typeof b.label === 'function' ? b.label(game, this) : b.label, this.hover === b, b.disabled?.(game)]);
    const key = JSON.stringify([title, where, lines, gapColor, hint, this.tall, shown, this.padHover]);
    this.cachedLayer('gameOver', box, key, () => this.gameOverBox(title, where, lines, gapColor, game));
  }

  /** The game-over box's contents (gameOver() draws them through cachedLayer). */
  gameOverBox(title, where, lines, gapColor, game) {
    const whereStyle = { weight: '700', color: 'rgba(255,255,255,0.85)' };
    const hint = this.touchMode ? '' : 'or press Space / Ctrl';
    const hintStyle = { size: 11, weight: '600', color: 'rgba(255,255,255,0.78)' };
    if (this.tall) {
      const cx = TALL_W / 2;
      this.roundRect(20, 10, TALL_W - 40, 310, 12, BOX_FILL, BOX_EDGE);
      this.fitText(title, cx, 28, 290, { size: 36, weight: '900' });
      if (where) this.fitText(where, cx, 80, 290, { ...whereStyle, size: 17 });
      lines.forEach((l, i) => l && this.fitText(l, cx, 112 + 30 * i, 290, { size: i && gapColor ? 17 : 20, weight: '600', color: i && gapColor ? gapColor : '#fff' }));
      this.buttons('gameOver', game);
      if (hint) this.text(hint, cx, 298, { ...hintStyle, size: 12 });
      return;
    }
    this.roundRect(158, 112, 260, 232, 10, BOX_FILL, BOX_EDGE);
    this.text(title, STAGE_W / 2, 124, { size: 30, weight: '900' });
    if (where) this.fitText(where, STAGE_W / 2, 164, 240, { ...whereStyle, size: 14 });
    lines.forEach((l, i) => l && this.fitText(l, STAGE_W / 2, 188 + 24 * i, 240, { size: i && gapColor ? 14 : 17, weight: '600', color: i && gapColor ? gapColor : '#fff' }));
    this.buttons('gameOver', game);
    if (hint) this.text(hint, STAGE_W / 2, 316, hintStyle);
  }

  paused(game) {
    this.overlayDim(0.3);
    const name = { weight: '700', color: 'rgba(255,255,255,0.9)' };
    const big = { weight: '900' };
    const hint = this.touchMode ? '' : 'Press P or Esc to resume play';
    if (this.tall) {
      const cx = TALL_W / 2;
      this.fitText(runName(game), cx, 24, 340, { ...name, size: 18 });
      this.text('Paused', cx, 52, { ...big, size: 46 });
      if (hint) this.text(hint, cx, 118, { size: 15, weight: '600' });
      this.buttons('paused', game);
      return;
    }
    this.text(runName(game), STAGE_W / 2, 132, { ...name, size: 15 });
    this.text('Paused', STAGE_W / 2, 158, { ...big, size: 36 });
    if (hint) this.text(hint, STAGE_W / 2, 210, { size: 14, weight: '600' });
    this.buttons('paused', game);
  }

  /** Draw a full frame. `v` holds interpolated positions. */
  draw(game, v) {
    this.layout(game);
    if (this.retro) { this.overlay = null; this.drawRetro(game, v); return; }
    // The pause menus (and Sandbox's Tweaks) are drawn on a canvas of their own (`overlayLayer`):
    // worked out first, and while the game is paused, if nothing on screen has changed since
    // the last frame, nothing's drawn at all (the canvas keeps what's on it).
    this.overlay = OVERLAY_SCREENS.has(game.screen) ? this.recordOverlay(game) : null;
    const still = this.overlay && PAUSED_SCREENS.has(game.screen)
      ? `${game.screen}|${this.canvas.width}x${this.canvas.height}|${game.soundBlocked}|${this.overlay.key}` : null;
    if (still && still === this.stillKey) {
      // (keep the smoke's clock going, so it isn't taken for the world not being drawn for a while)
      if (this.smokeT != null) this.smokeT = performance.now() / 1000;
      return;
    }
    this.stillKey = still;
    this.paint(game, v);
  }

  /** Draw an overlay screen into a RecordingContext (record-ctx.js); returns { rec, key }. */
  recordOverlay(game) {
    const rec = (this.recorder ||= new RecordingContext()), real = this.ctx;
    rec.begin();
    this.ctx = rec.ctx;
    try {
      this.stageTransform();
      rec.ctx.beginPath();
      rec.ctx.rect(0, 0, this.viewW, this.viewH);
      rec.ctx.clip();
      this.menuTransform();
      this.overlayScreen(game, game.screen);
    } finally { this.ctx = real; }
    return { rec, key: rec.key() };
  }

  /** The screens drawn over the world through `overlayLayer`. */
  overlayScreen(game, screen) {
    switch (screen) {
      case 'paused': this.paused(game); break;
      case 'pauseOptions': this.pauseOptions(game); break;
      case 'pauseCamera': this.pauseOptions(game, 'pauseCamera'); break;
      case 'sandboxTweaks': this.overlayDim(0.55); this.sandboxScreen(game, 'sandboxTweaks'); break;
    }
  }

  /**
   * The recorded overlay, drawn onto a whole-screen canvas of its own only when it changes, and
   * copied in: drawn straight onto the game's canvas, the pause menu's buttons took Chrome on a
   * 120 Hz Mac down to about 90 fps.
   */
  overlayLayer() {
    const { rec, key } = this.overlay, { width: W, height: H } = this.canvas;
    const L = (this.overlayCanvas ||= { canvas: document.createElement('canvas'), key: null });
    const full = `${key}|${W}x${H}`;
    if (L.key !== full) {
      const c = L.canvas;
      if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
      const g = c.getContext('2d');
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, W, H);
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      rec.replay(g);
      L.key = full;
    }
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(L.canvas, 0, 0);
    ctx.restore();
  }

  /**
   * 2006 Mode: the frame drawn at the original 576x448 into a canvas of its own, then blown up to
   * fill the letterbox with hard pixel edges, as a low-resolution game scaled up looks.
   */
  drawRetro(game, v) {
    const low = (this.low ||= document.createElement('canvas'));
    if (low.width !== STAGE_W || low.height !== STAGE_H) { low.width = STAGE_W; low.height = STAGE_H; }
    const real = { canvas: this.canvas, ctx: this.ctx, scale: this.scale, offX: this.offX, offY: this.offY };
    Object.assign(this, { canvas: low, ctx: low.getContext('2d'), scale: 1, offX: 0, offY: 0 });
    try {
      this.paint(game, v);
      if (game.screen === 'playing' && this.retroPause) this.retroPauseButton(this.retroPause);
    } finally { Object.assign(this, real); }
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(low, this.offX, this.offY, Math.round(STAGE_W * this.scale), Math.round(STAGE_H * this.scale));
  }

  /**
   * 2006 Mode's pause button: the page's own button (main.js leaves it see-through and gives its
   * place, in stage units, and how many stage units a CSS pixel is) drawn into the 576x448 frame,
   * so it comes out in the same big pixels as the rest.
   */
  retroPauseButton({ x, y, w, h, f }) {
    const ctx = this.ctx, cx = x + w / 2, cy = y + h / 2, R = w / 2;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(70, 48, 40, 0.45)'; ctx.fill();
    ctx.beginPath(); ctx.arc(cx, cy, R - Math.max(1, 2 * f) / 2, 0, Math.PI * 2);
    ctx.lineWidth = Math.max(1, 2 * f); ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)'; ctx.stroke();
    // the icon: 22 CSS px across for its 24 units, two bars from 6 to 18 at 9 and 15
    const u = (22 * f) / 24;
    ctx.lineWidth = Math.max(1, 2.6 * u); ctx.lineCap = 'round'; ctx.strokeStyle = '#fff';
    ctx.beginPath();
    for (const bx of [9, 15]) { ctx.moveTo(cx + (bx - 12) * u, cy - 6 * u); ctx.lineTo(cx + (bx - 12) * u, cy + 6 * u); }
    ctx.stroke();
    ctx.restore();
  }

  /** Draw a frame, its layout worked out (into the 576x448 canvas, in 2006 Mode). */
  paint(game, v) {
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    // The menus' backdrop (a plain gradient) fills the whole window, with the page on top.
    if (MENU_SCREENS.has(game.screen)) this.menuBackdrop();
    this.stageTransform();
    ctx.save();
    // Always restore, so a mistake in one screen's drawing can't leave the canvas's state (its
    // text alignment, transform, clip) wrong for every frame after.
    try {
      ctx.beginPath();
      ctx.rect(0, 0, this.viewW, this.viewH);
      ctx.clip();
      if (!MENU_SCREENS.has(game.screen)) this.world(game, v);
      if (game.screen !== 'playing') this.menuTransform();
      switch (game.screen) {
        case 'title': this.title(game, v); break;
        case 'modes': this.modes(game, v); break;
        case 'stats': this.stats(game); break;
        case 'help': this.help(game); break;
        case 'options': this.options(game); break;
        case 'cameraOptions': this.options(game, 'cameraOptions'); break;
        case 'pauseCamera': case 'paused': case 'pauseOptions': case 'sandboxTweaks':
          if (this.overlay) this.overlayLayer(); else this.overlayScreen(game, game.screen);
          break;
        case 'padMap': this.padMap(game); break;
        case 'garage': this.garage(game, v); break;
        case 'classicSelect': this.classicSelect(game); break;
        case 'trialSelect': this.trialSelect(game); break;
        case 'sandbox': this.sandboxScreen(game, 'sandbox'); break;
        case 'sandboxStats': this.stats(game, 'sandboxStats'); break;
        case 'stageEditor': this.stageEditor(game); break;
        case 'stageLoad': this.stageLoad(game); break;
        case 'gameOver': this.gameOver(game); break;
      }
      // Sound is on but the browser hasn't let it start (a controller press doesn't count as
      // the click or key press it waits for): say how to start it.
      if (game.soundBlocked) {
        this.stageTransform();
        this.text('♪ Click or press any key to start the sound', this.viewW / 2, this.viewH - 24,
          { size: 12, weight: '700', color: 'rgba(255,255,255,0.85)', shadow: '#000' });
      }
    } finally {
      ctx.restore();
    }
  }
}
