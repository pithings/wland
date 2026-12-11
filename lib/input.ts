// wland input: DOM events → engine calls. Pointer events on any surface
// canvas (found through view.surfaceOf, so it works wherever windows are
// mounted) — a finger as the client's touch point when it has a wl_touch,
// else as the pointer —, keyboard through a hidden IME sink, browser
// composition → text input. Motion is forwarded raw; the engine coalesces
// it next to the link (that is where the backpressure signal lives). The
// types below are the contract.

import { ROLE_POPUP, ROLE_TOPLEVEL, type Engine, type Event as WlandEvent } from './engine.ts';
import { EVDEV } from './keymap.ts';
import type { View } from './view.ts';

export interface InputOptions {
  engine: Engine;
  view: View;
  /** Where the hidden IME sink element is appended. */
  container: HTMLElement;
  /** Keyboard focus moved to another toplevel, or was lost. */
  onFocusChange?(): void;
  /** Who decides keyboard focus. Default true, wland: a press in a window
   *  focuses its toplevel, and when the focused one closes, unmaps or is
   *  minimized focus passes to the topmost window left (the window manager
   *  also focuses a window it restores or makes fullscreen; a new window
   *  takes focus through the view, ViewOptions.focusOnMap). False: the
   *  embedder's window manager — only focus() gives it; blur(), or the
   *  focused window going, leaves no window focused. A press is then
   *  forwarded to the app without moving the focus: to focus on press, call
   *  focus() from your own pointerdown listener on the window's frame (it
   *  runs before input's document listener, so the app gets its keyboard
   *  enter before the button, as with true; and inside the press, where the
   *  browser lets the IME sink's focus open the on-screen keyboard). Turn
   *  the view's focusOnMap off with it (createWland does). */
  autoFocus?: boolean;
  /** The clipboard bridge (lib/clipboard.ts). With it, the paste chords
   *  keep the browser's default action, so the browser fires `paste` on the
   *  IME sink, and from a paste chord's press on, key events (and
   *  lock-state syncs, IME text) reach the app only after `paste` ran (from
   *  the paste event, or 300 ms later when none came), so the app reads the
   *  selection the paste set. The copy chords keep their default only while
   *  the bridge has text for the browser's `copy` event (wantsCopy); every
   *  copy/cut event while the desktop has the focus is cancelled, so the
   *  page's own selection is never copied from the desktop. The chords are
   *  the platform's: Ctrl+C/X/V (Ctrl+Insert, Shift+Insert) — on Apple
   *  platforms Cmd+C/X/V, which reach the app as Ctrl+C/X/V (see
   *  clipboardChord). */
  clipboard?: ClipboardHooks;
}

/** What input tells the clipboard bridge (InputOptions.clipboard). */
export interface ClipboardHooks {
  /** A paste event on the IME sink (a paste chord, Shift+Insert, the
   *  browser's Edit menu): the page clipboard's data. */
  paste(data: DataTransfer | null): void;
  /** Whether a copy chord pressed in the desktop now should keep its
   *  browser default (a `copy` event the bridge writes with). False: the
   *  chord is a plain key, no copy event happens. */
  wantsCopy(): boolean;
  /** A copy or cut event while the desktop has the focus: set the data if
   *  there is some to write (true), else leave it (false). The event is
   *  cancelled either way: what the page has selected is not copied. */
  copy(data: DataTransfer | null): boolean;
  /** A user gesture inside the desktop (a key or button press on it),
   *  before it goes to the app: the moment the browser allows a clipboard
   *  write. */
  gesture(): void;
  /** A button press outside the desktop (neither in the container nor on a
   *  surface): the user is elsewhere, though the keyboard focus may have
   *  stayed (a press whose default the page prevents). */
  outside(): void;
  /** Whether the bridge works now (absent: always). False (its link's
   *  relay can't bridge the clipboard): the chords are plain keys, as
   *  without a bridge — no paste hold, no copy default. */
  active?(): boolean;
}

/** Which clipboard chord a keydown is, if any: the keys the browser makes
 *  a paste or copy/cut event of. Elsewhere: Ctrl+V, Ctrl+Shift+V,
 *  Shift+Insert paste; Ctrl+C, Ctrl+Insert copy; Ctrl+X cut. On Apple
 *  platforms Cmd instead of Ctrl (and no Insert chords): there Ctrl+V is no
 *  paste — it goes to the app at once as a plain key — and Cmd+C/X/V reach
 *  the app as Ctrl+C/X/V (createInput), the chords Linux apps know (a
 *  terminal's Ctrl+V is literal-next: it pastes with Ctrl+Shift+V, which
 *  Cmd+Shift+V becomes). (The Apple half follows the browsers' documented
 *  behaviour; it has not run on a Mac.) */
function clipboardChord(ev: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>, apple: boolean): 'paste' | 'copy' | null {
  if (ev.altKey) return null;
  const mod = apple ? ev.metaKey && !ev.ctrlKey : ev.ctrlKey && !ev.metaKey;
  if (mod && ev.code === 'KeyV') return 'paste';
  if (mod && !ev.shiftKey && (ev.code === 'KeyC' || ev.code === 'KeyX')) return 'copy';
  if (apple) return null;
  if (ev.shiftKey && !ev.ctrlKey && !ev.metaKey && ev.code === 'Insert') return 'paste';
  if (mod && !ev.shiftKey && ev.code === 'Insert') return 'copy';
  return null;
}

/** macOS and iOS/iPadOS: Cmd is the clipboard modifier there. */
function applePlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as { userAgentData?: { platform?: string }; platform?: string };
  const p = nav.userAgentData?.platform || nav.platform || '';
  return /^(macOS|Mac|iPhone|iPad|iPod)/i.test(p);
}

/** Why a grab ended (GrabOptions.onEnd). */
export type GrabEndReason =
  /** its pointer's pointerup, or a move showing no button down (a release
   *  the page didn't see) */
  | 'release'
  /** its pointer's pointercancel */
  | 'cancel'
  /** a lostpointercapture for its pointer (an element that captured it
   *  for the grab let go, or left the document) */
  | 'capture'
  /** the window lost focus: the release may happen where the page can't
   *  see it */
  | 'blur'
  /** end() */
  | 'end';

export interface GrabOptions {
  /** Called once when the grab ends, however it ends; `ev` is the event
   *  that ended it, if one did. Runs before the pointer is entered again,
   *  with the grab already inactive. */
  onEnd?(reason: GrabEndReason, ev?: PointerEvent): void;
}

/** A window manager's hold on the pointer (Input.grab). */
export interface PointerGrab {
  /** The pointer it follows (-1: none, see Input.suppress). */
  readonly pointerId: number;
  /** False once it ended (or when it never started: its pointer was not
   *  down). */
  readonly active: boolean;
  /** Its pointer is a finger its app gets as touch (wl_touch): the grab
   *  takes that finger alone — the app's touch points are cancelled, the
   *  pointer is left as it is (no leave at the start, no enter at the end,
   *  a mouse beside goes on reaching the apps). */
  readonly touch: boolean;
  /** Let go; idempotent. `at`: where the pointer is now (client px) — the
   *  surface entered at the end is the one there; for a pointerless grab
   *  (pointerId -1) the page may have seen no pointer event since it began
   *  (an HTML drag: lib/dnd.ts). */
  end(at?: { x: number; y: number }): void;
}

export interface Input {
  /** Feed every engine event, after the view (focus dies silently with its
   *  surface and, with autoFocus, passes to the topmost window left; the
   *  IME sink follows the text cursor). */
  handle(event: WlandEvent): void;
  /** InputOptions.autoFocus as created: whether wland moves keyboard focus
   *  on its own (the window manager reads it too). */
  readonly autoFocus: boolean;
  /** Give a toplevel keyboard focus (not a minimized one: restore it
   *  first). */
  focus(conn: number, surface: number): void;
  /** Take keyboard focus from whichever window has it (a keyboard leave):
   *  no window has it until the next focus(). The IME sink lets go of the
   *  page's focus too. */
  blur(): void;
  /** Whether a toplevel holds keyboard focus. */
  focused(conn: number, surface: number): boolean;
  /** Take the pointer from the apps for a window manager's drag (a move or
   *  resize, the embedder's or wland's own) started by a press of pointer
   *  `pointerId`. While any grab is on, pointer events are not forwarded:
   *  the implicit grab (pointer capture on the pressed surface) is let go,
   *  the surface holding the pointer gets a leave and every touch point is
   *  cancelled — unless the press is a finger its app gets as touch: that
   *  grab takes the finger alone (PointerGrab.touch). It ends at that
   *  pointer's release (its pointerup, which is not forwarded either, or a
   *  move showing no button down), its pointercancel, a lostpointercapture
   *  for it (so a pointer capture you take for the drag ending any other
   *  way ends the grab too), the window's blur, or end() — whichever comes
   *  first; then the surface under the pointer is entered again. A pointer
   *  that is not down (its release already seen) gets a grab that is over
   *  at once (`active` false, onEnd not called): a grab cannot outlive its
   *  press. */
  grab(pointerId: number, options?: GrabOptions): PointerGrab;
  /** While on, pointer events and touch are not forwarded. A grab (see
   *  grab(); never a finger-only one) of the pointer pressed last while it
   *  is still down, else of no pointer;
   *  suppress(false) ends it. It ends by itself like any grab: at that
   *  pointer's release, cancel, lost capture or the window's blur (a
   *  pointerless one at the blur only). Prefer grab(). */
  suppress(on: boolean): void;
  /** Remove its document listeners and the IME sink. DOM only: the engine
   *  is not told (dispose the engine as well, or stop feeding it). */
  dispose(): void;
}

const BTN: Record<number, number | undefined> = { 0: 0x110, 1: 0x112, 2: 0x111, 3: 0x113, 4: 0x114 };
const MOUSE_BUTTON_MASK = [1, 4, 2, 8, 16]; // PointerEvent.buttons, in button order
// the keypad keys NumLock turns from navigation into digits
const NUMLOCK_KEYS = new Set(['Numpad0', 'Numpad1', 'Numpad2', 'Numpad3', 'Numpad4', 'Numpad5', 'Numpad6',
  'Numpad7', 'Numpad8', 'Numpad9', 'NumpadDecimal']);

/** The keyboard's lock state as an event shows it (Engine.keyboardLocks),
 *  `was` the state known before. Caps Lock is getModifierState's. NumLock:
 *  a keypad key that NumLock changes says which it is in effect (it typed a
 *  digit: on; navigated: off) — unless Shift is held: the keymap's KEYPAD
 *  type navigates with Shift whatever NumLock is. Any other event can only
 *  say it is on: macOS has no NumLock (getModifierState is false there, yet
 *  the keypad types digits), so a false keeps `was`. The lock keys' own
 *  events change nothing: the core toggles on their press, and browsers
 *  differ on whether that event shows the state before or after. */
function browserLocks(ev: Pick<KeyboardEvent, 'getModifierState' | 'shiftKey'> & { code?: string; key?: string },
  was: { capsLock: boolean; numLock: boolean }): { capsLock: boolean; numLock: boolean } {
  if (typeof ev.getModifierState !== 'function' || ev.code === 'CapsLock' || ev.code === 'NumLock') return was;
  let numLock = was.numLock;
  if (ev.code && NUMLOCK_KEYS.has(ev.code) && typeof ev.key === 'string' && !ev.shiftKey) {
    numLock = /^[0-9.,]$/.test(ev.key);
  } else if (ev.getModifierState('NumLock')) {
    numLock = true;
  }
  return { capsLock: ev.getModifierState('CapsLock'), numLock };
}
/** How long a paste chord's keys wait for the browser's paste event. */
const PASTE_WAIT_MS = 300;
const KEY_CTRL = 29, KEY_SHIFT = 42, KEY_META_LEFT = 125, KEY_META_RIGHT = 126;
const isMeta = (code: number) => code === KEY_META_LEFT || code === KEY_META_RIGHT;
const isShift = (code: number) => code === KEY_SHIFT || code === 54;
// modifiers and locks (their releases do arrive under Cmd on macOS)
const MODIFIERS = new Set([42, 54, 29, 97, 56, 100, 125, 126, 58, 69]);

const now = () => performance.now() >>> 0;

type Focus = { conn: number; surface: number };
type Listener = [type: string, fn: (ev: any) => void, opts?: boolean | AddEventListenerOptions];

export function createInput(options: InputOptions): Input {
  const { engine, view, container, clipboard } = options;
  const onFocusChange = options.onFocusChange || (() => {});
  const apple = applePlatform();
  const autoFocus = options.autoFocus !== false;
  let active: Focus | null = null; // the toplevel holding keyboard focus

  const isActive = (conn: number, surface: number) => !!active && active.conn === conn && active.surface === surface;
  // document listeners, kept for dispose()
  const listening: Listener[] = [];
  const on = <K extends keyof DocumentEventMap>(type: K, fn: (ev: DocumentEventMap[K]) => void,
    opts?: boolean | AddEventListenerOptions) => {
    document.addEventListener(type, fn, opts);
    listening.push([type, fn, opts]);
  };

  // (transient activation: a user gesture just happened)
  const activation = () => (navigator as { userActivation?: { isActive: boolean } }).userActivation;

  // --- keyboard + IME sink (zwp_text_input_v3) ----------------------------
  // A canvas can't fire composition events, so real keyboard focus lives on
  // one hidden contenteditable. Focusing a toplevel canvas (click, map,
  // raise) redirects here. Plain keys go to evdev; the isComposing /
  // keyCode-229 guard keeps composition keystrokes out of evdev so composed
  // text isn't delivered twice — composition events drive text input.
  //
  // On touch devices a focused contenteditable opens the on-screen keyboard,
  // so the sink keeps inputmode="none" (hardware keys still arrive) and turns
  // the keyboard on only while the focused client has an enabled text input:
  // a press anywhere must not pop a keyboard over a client that takes no text.
  const sink = document.createElement('div');
  sink.contentEditable = 'true';
  sink.inputMode = 'none';
  sink.setAttribute('aria-hidden', 'true');
  Object.assign(sink.style, {
    position: 'fixed', left: '0px', top: '0px', width: '1px', height: '1em',
    opacity: '0', outline: 'none', border: 'none', padding: '0', margin: '0',
    background: 'transparent', color: 'transparent', caretColor: 'transparent',
    whiteSpace: 'pre', overflow: 'hidden', pointerEvents: 'none', zIndex: '40',
    // the view makes the container user-select: none (touch); an editable
    // under it must say text, or WebKit takes no typing
    userSelect: 'text', webkitUserSelect: 'text',
  });
  container.appendChild(sink);

  // the keyboard's lock state as last seen on an event (browserLocks); the
  // core's until then (NumLock on). Synced before every key and at enter.
  let locks = { capsLock: false, numLock: true };
  let locksSeen = false;
  const readLocks = (ev: KeyboardEvent | MouseEvent) => {
    if (typeof ev.getModifierState !== 'function') return;
    locks = browserLocks(ev, locks);
    locksSeen = true;
  };
  // before a key: a lock key's own press toggles in the core instead (and
  // here, to stay in step), its release changes nothing. In order with the
  // keys: while a paste holds them, the sync waits its turn too.
  const syncLocks = (ev?: KeyboardEvent) => {
    if (ev && (ev.code === 'CapsLock' || ev.code === 'NumLock')) {
      if (ev.type === 'keydown') {
        locks = ev.code === 'CapsLock' ? { ...locks, capsLock: !locks.capsLock } : { ...locks, numLock: !locks.numLock };
      }
      return;
    }
    if (!locksSeen) return;
    const { capsLock, numLock } = locks;
    later(() => engine.keyboardLocks(capsLock, numLock));
  };

  // conns whose text input is enabled (zwp_text_input_v3, from the core)
  const textInput = new Set<number>();
  // The on-screen keyboard opens only for a focus made inside a user
  // gesture. An app that enables its text input in answer to the tap
  // (Chromium: a page's field, the omnibox — foot has it on from the enter)
  // does so after the press, outside any gesture: the refocus below then
  // changes the mode without raising the keyboard. `keyboardOwed` has the
  // tap's release (the gesture itself for a touch, usually still to come),
  // or the next tap, do it again.
  let keyboardOwed = false;
  const refocus = () => {
    // browsers re-read inputmode on focus: refocus to show/hide the keyboard
    // (the blur handler sees the sink focused again and keeps the focus)
    sink.blur();
    sink.focus({ preventScroll: true });
  };
  function updateInputMode() {
    const mode = active && textInput.has(active.conn) ? 'text' : 'none';
    if (sink.inputMode === mode) return;
    sink.inputMode = mode;
    keyboardOwed = false;
    if (document.activeElement === sink) {
      refocus();
      keyboardOwed = mode === 'text' && !activation()?.isActive;
    }
  }
  on('pointerup', (ev) => {
    if (!keyboardOwed || ev.pointerType === 'mouse') return;
    keyboardOwed = false;
    if (document.activeElement === sink && sink.inputMode === 'text') refocus();
  }, true);

  function focus(conn: number, surface: number) {
    if (view.window(conn, surface)?.minimized) return; // hidden: the core refuses it too
    if (!isActive(conn, surface)) {
      releasePaste(); // queued keys go to the conn they were typed into
      if (active) {
        if (active.conn !== conn) releaseHeld(); // (another window of the same app keeps them)
        engine.keyboardLeave(active.conn);
      }
      active = { conn, surface };
      syncLocks(); // the enter's modifiers carry the browser's lock state
      engine.keyboardEnter(conn, surface);
      onFocusChange();
    }
    updateInputMode();
    if (document.activeElement !== sink) sink.focus({ preventScroll: true });
  }

  // the embedder takes the keyboard from every window (Input.blur): a leave,
  // and the sink lets go of the page's focus (its blur check then finds
  // nothing to drop)
  function blur() {
    if (active) {
      releasePaste();
      releaseHeld();
      engine.keyboardLeave(active.conn);
      active = null;
      onFocusChange();
    }
    if (document.activeElement === sink) sink.blur();
    updateInputMode();
  }

  // the focused surface or conn went away: drop routing WITHOUT a leave (a
  // leave naming a dead surface kills the client), unless the surface lives
  // on unmapped (`leave`). With autoFocus, focus then passes to the topmost
  // window left, as closing a window does on a desktop: the keyboard was
  // ours (active is cleared when DOM focus leaves the sink), so it stays
  // with us. Without, no window has it until the embedder says.
  function forget(matches: (a: Focus) => boolean, leave = false) {
    if (!active || !matches(active)) return;
    releasePaste();
    if (leave) { releaseHeld(); engine.keyboardLeave(active.conn); }
    active = null;
    const next = autoFocus ? topWindow() : null;
    if (next) return focus(next.conn, next.surface);
    onFocusChange();
    updateInputMode();
  }

  // the mapped window stacked highest: the view keeps the stacking in each
  // window element's z-index (view.raise); among equals, the newest.
  // Minimized windows are passed over.
  function topWindow(): Focus | null {
    let top: Focus | null = null, topZ = -Infinity;
    for (const w of view.windows()) {
      if (w.minimized) continue;
      const z = Number(w.element.style.zIndex) || 0;
      if (z >= topZ) { top = w; topZ = z; }
    }
    return top;
  }

  // a toplevel canvas taking the page's focus (the view's focusOnMap, a
  // click whose default went through, Tab) focuses its window. Without
  // autoFocus it moves no keyboard focus: while a window has it, the sink
  // takes the page's focus back (the keys are still that window's)
  on('focusin', (ev) => {
    const s = view.surfaceOf(ev.target);
    if (!s || s.role !== ROLE_TOPLEVEL) return;
    if (autoFocus) focus(s.conn, s.surface);
    else if (active) sink.focus({ preventScroll: true });
  });

  // focus leaving the sink for something that ISN'T one of our canvases
  // (other page UI, another app) is a real keyboard-focus loss. The microtask
  // lets a canvas→sink redirect settle first.
  sink.addEventListener('blur', () => {
    queueMicrotask(() => {
      const ae = document.activeElement;
      if (ae === sink || view.surfaceOf(ae)) return;
      forgetBrowserKeys();
      if (active) {
        releasePaste();
        releaseHeld();
        engine.keyboardLeave(active.conn);
        active = null;
        onFocusChange();
        updateInputMode();
      }
    });
  });

  // From a paste chord's press until its paste event ran (clipboard),
  // everything keyboard-side the app would see queues here, in order: keys
  // (their repeats and releases too), lock-state syncs, IME text. Chromium
  // fires paste within the keydown's task; Firefox a little later (its
  // parent process handles the shortcut), often after the keyup; with no
  // paste event at all (refused) they go after PASTE_WAIT_MS. A focus
  // change sends them first, to the conn they were typed into.
  let pasteQueue: (() => void)[] | null = null;
  let pasteTimer: ReturnType<typeof setTimeout> | undefined;
  const releasePaste = () => {
    const q = pasteQueue;
    if (!q) return;
    pasteQueue = null;
    clearTimeout(pasteTimer);
    for (const fn of q) fn();
  };
  const later = (fn: () => void) => {
    if (pasteQueue) pasteQueue.push(fn);
    else fn();
  };
  const sendKey = (conn: number, code: number, pressed: boolean) => later(() => engine.key(conn, now(), code, pressed));

  // The keys the app has down: a press adds one, and a release goes to the
  // app only for one of them. Releases the browser never delivers — the
  // window lost focus mid-press (Alt+Tab, Cmd+Tab), macOS's keyups under
  // Cmd — would leave the key down in the app, and the core's modifier
  // state for that conn with it (its next keyboard enter would carry a
  // Ctrl or Super nobody holds): so every one is let go of before the
  // keyboard leaves its conn, when the window loses focus, and (Apple) when
  // Cmd goes up. A release arriving after that is ignored.
  const pressed = new Set<number>();
  const press = (conn: number, code: number) => { pressed.add(code); sendKey(conn, code, true); };
  const unpress = (conn: number, code: number) => { if (pressed.delete(code)) sendKey(conn, code, false); };
  function releaseHeld() {
    const conn = active?.conn;
    if (conn !== undefined) for (const code of pressed) sendKey(conn, code, false);
    pressed.clear();
    cmdKeys.clear();
  }
  // what the browser said is held, unknown once the focus went elsewhere
  function forgetBrowserKeys() {
    metaHeld.clear();
    cmdKeys.clear();
  }

  // Apple platforms. Cmd+C/X/V reach the app as Ctrl+C/X/V, a chord of its
  // own sent whole at the chord's press — Super up (the Cmd press already
  // went to the app), Ctrl down, the key down and up, Ctrl up, Super down
  // again while Cmd is held — so nothing depends on the key's release:
  // macOS browsers fire no keyup for a key released while Cmd is held, and
  // the real one, when it comes, finds the key not pressed. The same rule
  // for every other key pressed with Cmd held (`cmdKeys`): the last Cmd's
  // release lets go of them. `metaHeld`: the Cmd keys the browser has down.
  const metaHeld = new Set<number>(), cmdKeys = new Set<number>();
  function appleChord(conn: number, code: number) {
    const metas = [...pressed].filter(isMeta);
    for (const m of metas) unpress(conn, m);
    sendKey(conn, KEY_CTRL, true);
    sendKey(conn, code, true);
    sendKey(conn, code, false);
    sendKey(conn, KEY_CTRL, false);
    for (const m of metas) if (metaHeld.has(m)) press(conn, m);
  }

  // The character the browser says a key typed, when the Shift keys the app
  // has down would make that key type another one on the app's keymap
  // (engine.keymap()). On-screen keyboards (Android) send "!" as Digit1
  // with no Shift press before it, sometimes with no code at all (then the
  // keymap's key for it, whatever the level); a layout whose Shift+Digit1
  // types "1" has its own keymap say so. Only levels 1–2 of keys Caps Lock
  // leaves alone (not letters), with no AltGr held: the app gets the key at
  // the browser's level, sent whole at the press like appleChord (no
  // release depends on the keyup): Shift down and up around it, or the
  // held Shift keys up and down again around it.
  function levelKey(ev: KeyboardEvent, code: number | undefined): { code: number; level: number } | null {
    if (ev.ctrlKey || ev.metaKey || ev.altKey || typeof ev.key !== 'string') return null;
    const km = engine.keymap();
    if (km.level3 && pressed.has(km.level3)) return null;
    const keys = km.keys(ev.key).filter((k) => k.level < 2 && !k.caps);
    if (!keys.length) return null;
    if (code === undefined) return keys[0]; // no code: its character is all there is
    const k = keys.find((k) => k.code === code);
    return k && (k.level === 1) !== [...pressed].some(isShift) ? k : null;
  }
  // `code` at `level` (0–3: Shift is bit 0, the keymap's AltGr bit 1), the
  // Shift keys held let go of around it when it wants none
  function levelChord(conn: number, code: number, level: number) {
    const shift = (level & 1) !== 0;
    const altgr = level & 2 ? engine.keymap().level3 : 0;
    const shifts = [...pressed].filter(isShift);
    const add = shift && !shifts.length, lift = !shift ? shifts : [];
    const addAltgr = altgr !== 0 && !pressed.has(altgr);
    if (add) sendKey(conn, KEY_SHIFT, true);
    if (addAltgr) sendKey(conn, altgr, true);
    for (const s of lift) unpress(conn, s);
    sendKey(conn, code, true);
    sendKey(conn, code, false);
    if (addAltgr) sendKey(conn, altgr, false);
    if (add) sendKey(conn, KEY_SHIFT, false);
    for (const s of lift) press(conn, s);
  }

  sink.addEventListener('keydown', (ev) => {
    readLocks(ev);
    if (!active || ev.isComposing || ev.keyCode === 229) return; // IME owns it
    clipboard?.gesture();
    const code = EVDEV[ev.code];
    const level = levelKey(ev, code);
    if (level) {
      syncLocks(ev);
      levelChord(active.conn, level.code, level.level);
      ev.preventDefault();
      return;
    }
    if (code !== undefined) {
      const conn = active.conn;
      syncLocks(ev); // first: the app reads the key with the browser's lock state
      const clip = clipboard && (!clipboard.active || clipboard.active()) ? clipboard : null;
      const chord = clip ? clipboardChord(ev, apple) : null;
      if (chord === 'paste' && !pasteQueue) {
        pasteQueue = [];
        pasteTimer = setTimeout(releasePaste, PASTE_WAIT_MS);
      }
      if (isMeta(code)) metaHeld.add(code);
      if (chord && apple) appleChord(conn, code);
      else {
        press(conn, code);
        if (apple && ev.metaKey && !MODIFIERS.has(code)) cmdKeys.add(code);
      }
      // a paste chord keeps its default action (the browser's paste
      // event); a copy chord only while the bridge has text for the copy
      // event — else the browser would copy whatever the page has selected
      if (!(chord === 'paste' || (chord === 'copy' && clip!.wantsCopy()))) ev.preventDefault();
    }
  });
  sink.addEventListener('keyup', (ev) => {
    readLocks(ev);
    if (!active || ev.isComposing) return;
    const code = EVDEV[ev.code];
    if (code === undefined) return;
    ev.preventDefault();
    syncLocks(ev);
    const conn = active.conn;
    if (isMeta(code)) {
      metaHeld.delete(code);
      if (apple && !ev.metaKey) { // the last Cmd went up: what it held up first
        for (const c of cmdKeys) unpress(conn, c);
        cmdKeys.clear();
      }
    }
    unpress(conn, code);
    cmdKeys.delete(code);
  });
  // the window lost focus (another window, Alt/Cmd+Tab): DOM focus stays on
  // the sink and the app keeps its keyboard focus, but the releases of what
  // is held now go to another window — pointer buttons too: every grab ends,
  // every touch point is cancelled
  const onWindowBlur = () => {
    releaseHeld();
    forgetBrowserKeys();
    down.clear();
    cancelTouches();
    releaseMouseButtons();
    mouseDelivered.clear();
    if (captured?.mouse) release();
    for (const g of [...grabs]) endGrab(g, 'blur');
  };
  window.addEventListener('blur', onWindowBlur);
  // on the document: Chromium targets the sink, Firefox the element holding
  // the page's selection (the body: an empty sink holds no caret). While the
  // sink has the focus, any of them is the desktop's.
  if (clipboard) {
    const hooks = clipboard;
    on('paste', (ev) => {
      if (document.activeElement !== sink) return;
      ev.preventDefault(); // nothing lands in the page
      hooks.paste(ev.clipboardData);
      releasePaste();
    });
    // cancelled whatever the bridge sets: with nothing set the clipboard is
    // left as it was, and what the page has selected is never copied from
    // the desktop (Firefox keeps a page selection across a click into it)
    const copy = (ev: ClipboardEvent) => {
      if (document.activeElement !== sink) return;
      ev.preventDefault();
      hooks.copy(ev.clipboardData);
    };
    on('copy', copy);
    on('cut', copy);
  }
  // compositionupdate carries the preedit, compositionend the committed text
  // (empty = cancelled → clear the preedit)
  // (queued behind a paste's keys like they are)
  sink.addEventListener('compositionupdate', (ev) => {
    if (!active) return;
    const conn = active.conn, text = ev.data || '';
    later(() => engine.textInputPreedit(conn, text));
  });
  sink.addEventListener('compositionend', (ev) => {
    if (active) {
      const conn = active.conn, text = ev.data;
      later(() => {
        if (text) engine.textInputCommit(conn, text);
        else engine.textInputPreedit(conn, '');
      });
    }
    sink.textContent = '';
  });
  // Text inserted outside any composition: on-screen keyboards (Android)
  // commit emoji, €, a suggestion's word this way — a keydown with keyCode
  // 229 (skipped above), then this. Keys the keydown listener sent were
  // cancelled there, so the browser inserts nothing for them and no
  // beforeinput comes (no double delivery); composed text is
  // compositionend's (insertCompositionText, isComposing). An app with its
  // text input enabled gets it as commit_string; one without gets what its
  // keymap can type as keys (AltGr levels too), and nothing else.
  sink.addEventListener('beforeinput', (ev: InputEvent) => {
    if (ev.isComposing || ev.inputType !== 'insertText' || !ev.data) return;
    ev.preventDefault(); // nothing lands in the sink
    if (!active) return;
    const conn = active.conn, text = ev.data;
    if (textInput.has(conn)) {
      later(() => engine.textInputCommit(conn, text));
      return;
    }
    const km = engine.keymap();
    for (const ch of text) {
      const k = km.key(ch, locks.capsLock);
      if (k && (k.level < 2 || km.level3)) levelChord(conn, k.code, k.level);
    }
  });
  // what a beforeinput could not cancel (Android's IME commits) is cleared
  // once in, outside a composition (the IME keeps its own text in there)
  sink.addEventListener('input', (ev: InputEvent) => {
    if (!ev.isComposing) sink.textContent = '';
  });

  // --- pointer: delegated, so windows can be mounted anywhere --------------
  // (a finger-only grab holds off its finger alone: touch points below)
  const target = (ev: UIEvent) => (pointerGrabbed() ? null : view.surfaceOf(ev.target));

  // The implicit grab: while a button is held the pressed surface keeps the
  // pointer (a Wayland seat's rule; the browser would hand it to whatever is
  // under it). Pointer capture on the press's target — the canvas or its
  // input region's hit element — makes the browser do it: every event goes
  // to that element, no pointerout fires on the way out (motion goes on in
  // its surface-local px, outside it too), and the boundary events after the
  // last release bring the leave/enter. It is let go where a grab takes the
  // pointer over: a window-manager grab or drag (grab()), and a popup of
  // the pressed client mapping (a popup grab: its surfaces then get the
  // pointer by position, as GTK's press-drag-release menus need).
  let captured: { el: Element; id: number; conn: number; surface: number; mouse: boolean } | null = null;
  // elements whose capture release() let go, until their lostpointercapture
  // came: that one is ours, it ends no grab
  const letGo = new WeakSet<Element>();
  function release() {
    const c = captured;
    captured = null;
    if (!c) return;
    try {
      if (c.el.hasPointerCapture(c.id)) {
        letGo.add(c.el);
        c.el.releasePointerCapture(c.id);
      }
    } catch { /* gone */ }
  }

  // --- grabs (Input.grab): a window manager's drag owns the pointer --------
  // `down`: pointers with a button down (pointerdown → pointerup/cancel, a
  // buttonless move, the window's blur) and where each was last seen; a
  // grab needs its pointer there. The listeners are capture-phase ones on
  // the document, registered before the window manager's (created after
  // input): a grab ends before anyone else sees the event that ends it, so
  // the window manager's own pointerup sees its grab over, and a pointerup
  // that ended one is not forwarded (`swallow`; the app never saw the press
  // as its own: the grab sent it a leave).
  // `ignore`: the implicit grab's element at the start, whose capture may
  // still be on its way out (a capture taken for the drag moved it there).
  // `touch`: a finger-only grab (PointerGrab.touch) — the pointer path goes
  // on beside it, and is neither left nor entered for it.
  interface GrabState {
    pointerId: number; active: boolean; touch: boolean; x: number; y: number; ignore?: Element;
    onEnd?: GrabOptions['onEnd'];
  }
  const down = new Map<number, { x: number; y: number }>();
  const grabs = new Set<GrabState>();
  const swallow = new WeakSet<Event>();
  let lastPressed = -1; // the pointer pressed last (suppress's)
  let lastAt = { x: 0, y: 0 }; // where any pointer was last seen
  let hovered = 0; // the conn the pointer was last entered into (0: none)

  // (fingerOnly false: suppress's, which holds off everything whatever it
  // follows)
  function startGrab(pointerId: number, options: GrabOptions = {}, fingerOnly = true): PointerGrab {
    const at = pointerId < 0 ? lastAt : down.get(pointerId);
    const touch = fingerOnly && touchPath.has(pointerId);
    const g: GrabState = { pointerId, active: !!at, touch, x: at ? at.x : 0, y: at ? at.y : 0, onEnd: options.onEnd };
    const handle: PointerGrab = {
      pointerId,
      touch,
      get active() { return g.active; },
      end: (at) => {
        if (g.active && at) { g.x = at.x; g.y = at.y; }
        endGrab(g, 'end');
      },
    };
    if (!g.active) return handle; // released already: nothing to hold
    if (touch) {
      // a touch point's finger: its app's points end (the core cancelled
      // them already when the app's move/resize named it) and nothing more
      // of the finger is forwarded; its element's capture may move for the
      // drag (Alt+drag's box, an embedder's frame)
      g.ignore = touchPath.get(pointerId);
      const p = points.get(pointerId);
      if (p) cancelTouches(p.conn);
      grabs.add(g);
      return handle;
    }
    // whatever had the pointer lets go: the implicit grab, and the app
    // under the pointer gets its leave (ends its own gesture); touch points
    // are cancelled, held off like the pointer from here
    const left = new Set([captured?.conn, hovered]);
    g.ignore = captured?.el;
    // The following pointerLeave ends the implicit grab.
    mouseHeld.clear();
    release();
    for (const conn of left) if (conn) engine.pointerLeave(conn);
    hovered = 0;
    cancelTouches();
    grabs.add(g);
    return handle;
  }
  function endGrab(g: GrabState, reason: GrabEndReason, ev?: PointerEvent) {
    if (!g.active) return;
    g.active = false;
    grabs.delete(g);
    if (ev) { g.x = ev.clientX; g.y = ev.clientY; }
    try {
      g.onEnd?.(reason, ev);
    } finally {
      // the pointer goes back to whatever surface is under it (not under a
      // lock: no boundary events there, it stays on its surface); a
      // finger-only grab never took it
      if (!g.touch && !pointerGrabbed() && !locked) {
        const t = view.surfaceAt(g.x, g.y);
        if (t) { engine.pointerEnter(t.conn, t.surface, t.x, t.y); hovered = t.conn; }
      }
    }
  }
  const grabsOf = (id: number) => [...grabs].filter((g) => g.pointerId === id);
  const pointerGrabbed = () => {
    for (const g of grabs) if (!g.touch) return true;
    return false;
  };
  on('pointerdown', (ev) => {
    down.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    lastPressed = ev.pointerId;
    lastAt = { x: ev.clientX, y: ev.clientY };
    routeTouch(ev);
  }, true);
  on('pointermove', (ev) => {
    lastAt = { x: ev.clientX, y: ev.clientY };
    for (const g of grabs) if (g.pointerId === ev.pointerId || g.pointerId < 0) { g.x = ev.clientX; g.y = ev.clientY; }
    if (ev.buttons !== 0) {
      if (down.has(ev.pointerId)) down.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      return;
    }
    // no button down: its release went unseen
    down.delete(ev.pointerId);
    for (const g of grabsOf(ev.pointerId)) endGrab(g, 'release', ev);
  }, true);
  on('pointerup', (ev) => {
    down.delete(ev.pointerId);
    const ending = grabsOf(ev.pointerId);
    if (ending.length) swallow.add(ev);
    for (const g of ending) endGrab(g, 'release', ev);
  }, true);
  on('pointercancel', (ev) => {
    down.delete(ev.pointerId);
    for (const g of grabsOf(ev.pointerId)) endGrab(g, 'cancel', ev);
  }, true);
  on('lostpointercapture', (ev) => {
    const el = ev.target as Element;
    if (letGo.has(el)) { letGo.delete(el); return; }
    for (const g of grabsOf(ev.pointerId)) {
      if (g.ignore === el) g.ignore = undefined;
      else endGrab(g, 'capture', ev);
    }
  }, true);
  // suppress(): a grab of the pointer pressed last, or of none
  let suppressing: PointerGrab | null = null;
  function suppress(on: boolean) {
    if (!on) {
      suppressing?.end();
      suppressing = null;
    } else if (!suppressing?.active) {
      suppressing = startGrab(down.has(lastPressed) ? lastPressed : -1, {}, false);
    }
  }
  const local = (ev: MouseEvent) => {
    const r = (ev.target as Element).getBoundingClientRect();
    return [ev.clientX - r.left, ev.clientY - r.top];
  };

  // --- touch (wl_touch): a finger on a client that has a wl_touch ---------
  // Decided per finger at its pointerdown (capture phase, so a grab the
  // window manager starts from the press — Alt+drag — knows it): a touch
  // pointer pressed on a surface whose client has a wl_touch is that
  // client's touch point until its release; pen, mouse and a finger on any
  // other client stay pointers (the emulation every app that works by
  // finger relied on). Never both ways: nothing of a touch-path pointer
  // reaches the pointer path, its boundary events included — `touchPath`
  // lasts until its pointerout (after the up), and a finger's pointerover,
  // which comes before its press decides, waits for it (`overHeld`: the
  // pointer path's press enters then).
  // `points`: the ones forwarded, pointerId → point; a point is bound to
  // the surface it went down on (coordinates local to it all along, also
  // outside it: the press's element captures the finger). Gone at the up,
  // or with all its client's points at a touchCancel: the browser took the
  // gesture (pointercancel), the window's blur, the capture taken away, a
  // grab (a window move took the finger; a pointer grab holds off all).
  // `gone`: its surface was destroyed — no motion, the up still goes (it
  // names no surface) and the id stays taken until then.
  interface TouchPoint { conn: number; surface: number; id: number; el: Element; gone?: boolean }
  const touchPath = new Map<number, Element>(); // pointerId → the element it went down on
  const points = new Map<number, TouchPoint>();
  const overHeld = new Set<number>();
  let enterOwed = -1; // a pointer-path finger whose pointerover was held: its press enters
  function routeTouch(ev: PointerEvent) {
    const id = ev.pointerId;
    enterOwed = overHeld.delete(id) ? id : -1;
    touchPath.delete(id);
    if (ev.pointerType !== 'touch') return;
    for (const t of touchPath.keys()) if (!down.has(t)) touchPath.delete(t); // their pointerout went missing
    const s = view.surfaceOf(ev.target);
    if (s && engine.touchBound(s.conn)) {
      touchPath.set(id, ev.target as Element);
      enterOwed = -1;
    }
  }
  // the lowest id none of the client's points has (browser pointerIds grow
  // without bound)
  function touchSlot(conn: number) {
    const taken = new Set<number>();
    for (const p of points.values()) if (p.conn === conn) taken.add(p.id);
    let id = 0;
    while (taken.has(id)) id++;
    return id;
  }
  // from the surface's hit target as it is now (an input region coming or
  // going swaps it; the press's element may be gone)
  const touchLocal = (p: TouchPoint, ev: MouseEvent) => {
    const r = (view.hitTarget(p.conn, p.surface) ?? p.el).getBoundingClientRect();
    return [ev.clientX - r.left, ev.clientY - r.top];
  };
  // touchCancel for that client's points (every client's: none given),
  // forgotten here too; their fingers stay the touch path's till they lift
  function cancelTouches(conn?: number) {
    const conns = new Set<number>();
    for (const [id, p] of points) {
      if (conn !== undefined && p.conn !== conn) continue;
      points.delete(id);
      conns.add(p.conn);
    }
    for (const c of conns) engine.touchCancel(c);
  }
  function touchDown(ev: PointerEvent, s: { conn: number; surface: number }) {
    const el = ev.target as Element;
    try { el.setPointerCapture(ev.pointerId); } catch { /* not an active pointer */ }
    const p: TouchPoint = { conn: s.conn, surface: s.surface, id: touchSlot(s.conn), el };
    points.set(ev.pointerId, p);
    const [x, y] = touchLocal(p, ev);
    engine.touchDown(p.conn, now(), p.surface, p.id, x, y);
    engine.touchFrame(p.conn);
  }
  on('pointermove', (ev) => {
    const p = points.get(ev.pointerId);
    if (!p || p.gone) return;
    const [x, y] = touchLocal(p, ev);
    engine.touchMotion(p.conn, now(), p.id, x, y);
    engine.touchFrame(p.conn);
  });
  on('pointerup', (ev) => {
    const p = points.get(ev.pointerId);
    if (!p) return;
    points.delete(ev.pointerId);
    engine.touchUp(p.conn, now(), p.id);
    engine.touchFrame(p.conn);
    ev.preventDefault();
  });
  on('pointercancel', (ev) => {
    const p = points.get(ev.pointerId);
    if (p) cancelTouches(p.conn);
  });
  // the press's element lost the capture while the finger is down: taken
  // (an embedder's setPointerCapture) — the finger is someone else's now.
  // An element removed from the document has its loss at the document:
  // the point goes on (its surface may live; 'destroy' says if not).
  on('lostpointercapture', (ev) => {
    const p = points.get(ev.pointerId);
    if (p && ev.target === p.el) cancelTouches(p.conn);
  });

  // --- pointer lock (zwp_pointer_constraints_v1.lock_pointer) -------------
  // The core decides when a lock applies and names its surface in a
  // 'pointer-lock' event; this asks the browser for Pointer Lock on that
  // surface's hit target and reports what the browser does: a grant
  // (pointerlockchange to that element) → pointerLockGranted → the app's
  // `locked`; the lock ending unasked (Esc, the tab losing focus) →
  // pointerLockLost → `unlocked`. Browsers grant only during or shortly
  // after a user gesture and refuse for a while after the user left a lock,
  // so a request is made at once only while the page has transient
  // activation (the press that made the app ask), and otherwise — or after
  // a refusal — at the next press on that surface while it is still wanted.
  // Raw (unaccelerated) movement is asked for where the platform has it.
  let lockWant: { conn: number; surface: number } | null = null; // the core's last 'pointer-lock'
  let locked: { conn: number; surface: number } | null = null;   // granted and reported
  let rawMovement = true; // unadjustedMovement not refused yet (Linux has none)

  function requestLock() {
    const want = lockWant;
    const el = want && view.hitTarget(want.conn, want.surface);
    if (!want || !el || typeof el.requestPointerLock !== 'function') return;
    let p: unknown;
    try {
      p = (el.requestPointerLock as (o?: { unadjustedMovement?: boolean }) => unknown)(
        ...(rawMovement ? [{ unadjustedMovement: true }] : []));
    } catch { return; } // retried at the next press
    if (p && typeof (p as Promise<void>).then === 'function') {
      (p as Promise<void>).catch((e: { name?: string }) => {
        // the same request without the option, still within the gesture's
        // activation; any other refusal waits for the next press
        if (e && e.name === 'NotSupportedError' && rawMovement) {
          rawMovement = false;
          if (lockWant === want) requestLock();
        }
      });
    }
  }
  // let go of the browser's lock (the core no longer wants it: no report)
  function releaseLock() {
    const ours = view.surfaceOf(document.pointerLockElement);
    locked = null;
    if (ours) document.exitPointerLock();
  }
  on('pointerlockchange', () => {
    const s = view.surfaceOf(document.pointerLockElement);
    const want = lockWant;
    if (s && want && s.conn === want.conn && s.surface === want.surface) {
      if (!locked) {
        locked = want;
        engine.pointerLockGranted(want.conn, want.surface);
      }
      return;
    }
    if (locked) {
      const lost = locked;
      locked = null;
      releaseMouseButtons(lost.conn);
      engine.pointerLockLost(lost.conn);
    }
    // one of ours locked that nobody wants (a grant after the withdrawal)
    if (s) document.exitPointerLock();
  });

  // Every forwarded press is paired with its original Wayland connection.
  // Further presses and releases in a chord may arrive as pointermove.
  const mouseHeld = new Map<number, { conn: number; code: number }>();
  const mouseDelivered = new Set<number>();
  function releaseMouseButtons(conn?: number) {
    for (const [button, owner] of mouseHeld) {
      if (conn !== undefined && owner.conn !== conn) continue;
      mouseHeld.delete(button);
      engine.pointerButton(owner.conn, now(), owner.code, false);
    }
  }
  function mouseButton(ev: PointerEvent, surface: { conn: number } | null | undefined) {
    const code = BTN[ev.button], mask = MOUSE_BUTTON_MASK[ev.button];
    if (code === undefined || mask === undefined) return;
    const pressed = (ev.buttons & mask) !== 0;
    let conn: number;
    if (pressed) {
      if (mouseHeld.has(ev.button)) return; // a duplicate must not retire the original gesture
      mouseDelivered.delete(ev.button);
      if (!surface) return;
      conn = surface.conn;
      mouseHeld.set(ev.button, { conn, code });
      mouseDelivered.add(ev.button);
    } else {
      const owner = mouseHeld.get(ev.button);
      if (!owner) return;
      mouseHeld.delete(ev.button);
      conn = owner.conn;
    }
    engine.pointerButton(conn, now(), code, pressed);
    ev.preventDefault();
  }
  on('pointercancel', (ev) => {
    if (ev.pointerType !== 'mouse') return;
    releaseMouseButtons();
    mouseDelivered.clear();
    if (captured?.id === ev.pointerId) release();
  });

  // (no boundary events while the pointer is locked: it stays on its
  // surface; none for a touch point's finger)
  on('pointerover', (ev) => {
    if (touchPath.has(ev.pointerId)) return;
    if (ev.pointerType === 'touch' && !down.has(ev.pointerId)) { overHeld.add(ev.pointerId); return; } // (routeTouch)
    const s = locked ? null : target(ev);
    if (!s) return;
    const [x, y] = local(ev);
    engine.pointerEnter(s.conn, s.surface, x, y);
    hovered = s.conn;
  });
  on('pointerout', (ev) => {
    if (touchPath.has(ev.pointerId)) {
      if (!down.has(ev.pointerId)) touchPath.delete(ev.pointerId); // lifted: its last event
      return;
    }
    if (overHeld.delete(ev.pointerId)) return; // never entered
    const s = locked ? null : target(ev);
    if (!s) return;
    if (ev.pointerType === 'mouse') {
      const next = ev.relatedTarget ? view.surfaceOf(ev.relatedTarget) : view.surfaceAt(ev.clientX, ev.clientY);
      if (!ev.buttons || next?.conn !== s.conn) releaseMouseButtons(s.conn);
    }
    engine.pointerLeave(s.conn);
    if (hovered === s.conn) hovered = 0;
  });
  // every motion carries its relative part (zwp_relative_pointer_v1):
  // movementX/Y, which goes on under Pointer Lock while clientX/Y freeze
  // (so does the position: the lock froze it)
  on('pointermove', (ev) => {
    const s = touchPath.has(ev.pointerId) ? null : target(ev);
    if (s) {
      const [x, y] = local(ev);
      engine.pointerMotion(s.conn, now(), x, y, { dx: ev.movementX || 0, dy: ev.movementY || 0, time: ev.timeStamp * 1000 });
    }
    if (ev.pointerType !== 'mouse') return;
    if (ev.button >= 0) mouseButton(ev, s);
    else if (!ev.buttons && mouseHeld.size) {
      // A buttonless move can be the first event after a missed release.
      // Recover existing ownership only; motion never reconstructs a press.
      releaseMouseButtons();
      if (captured?.id === ev.pointerId) release();
    }
  });
  on('pointerdown', (ev) => {
    readLocks(ev); // what a focus this press makes tells the app
    if (clipboard && !container.contains(ev.target as Node) && !view.surfaceOf(ev.target)) clipboard.outside();
    // (an Alt+drag taken by the window manager or the embedder is a grab
    // by now, or stopped before it got here; a finger-only grab holds off
    // just its finger, so target() doesn't know of it)
    const s = grabsOf(ev.pointerId).length ? null : target(ev);
    const mouse = ev.pointerType === 'mouse';
    if (mouse) {
      releaseMouseButtons();
      mouseDelivered.clear();
    }
    if (!s || (mouse && BTN[ev.button] === undefined)) return;
    const touch = touchPath.has(ev.pointerId);
    // a finger whose pointerover was held for this decision: entered now,
    // as the over would have (before the keyboard's enter)
    if (!touch && enterOwed === ev.pointerId && !locked) {
      const [x, y] = local(ev);
      engine.pointerEnter(s.conn, s.surface, x, y);
      hovered = s.conn;
    }
    enterOwed = -1;
    // a click anywhere in a window focuses its toplevel (autoFocus: else the
    // embedder's call); preventDefault keeps decoration clicks from moving
    // DOM focus off the sink
    const root = view.surfaceOf(view.canvas(s.conn, s.root));
    if (autoFocus && root && root.role === ROLE_TOPLEVEL) focus(s.conn, s.root);
    clipboard?.gesture();
    if (touch) {
      ev.preventDefault();
      return touchDown(ev, s);
    }
    if (mouse) mouseButton(ev, s);
    else {
      const btn = ev.button < 3 ? BTN[ev.button] : undefined;
      if (btn !== undefined) engine.pointerButton(s.conn, now(), btn, true);
      ev.preventDefault();
    }
    const el = ev.target as Element;
    if (captured && !captured.el.isConnected) captured = null; // its surface went (no lostpointercapture at it)
    if (!captured && typeof el.setPointerCapture === 'function') {
      try {
        el.setPointerCapture(ev.pointerId);
        captured = { el, id: ev.pointerId, conn: s.conn, surface: s.surface, mouse };
      } catch { /* not an active pointer */ }
    }
    // a press on a surface whose lock is still wanted: the user gesture
    // the browser grants Pointer Lock in (after a refusal, an Esc, a blur)
    if (lockWant && !locked && lockWant.conn === s.conn && lockWant.surface === s.surface) requestLock();
  });
  // the last button went up (capture ends after pointerup), or the element
  // left the document (then the event goes to the document)
  on('lostpointercapture', (ev) => {
    const c = captured;
    if (!c || ev.pointerId !== c.id || (ev.target !== c.el && c.el.isConnected)) return;
    captured = null;
    if (c.mouse) releaseMouseButtons(c.conn);
  });
  on('pointerup', (ev) => {
    // (a grab's release is the grab's; a touch point's, the touch path's)
    const s = swallow.has(ev) || touchPath.has(ev.pointerId) ? null : target(ev);
    if (ev.pointerType === 'mouse') return mouseButton(ev, s);
    if (!s) return;
    const btn = ev.button < 3 ? BTN[ev.button] : undefined;
    if (btn !== undefined) engine.pointerButton(s.conn, now(), btn, false);
    ev.preventDefault();
  });
  function cancelMouseDefault(ev: MouseEvent) {
    // Capture can move the auxclick's target outside the original surface.
    if (mouseDelivered.has(ev.button)) ev.preventDefault();
  }
  const pointerKind = (ev: MouseEvent) => (ev as Partial<PointerEvent>).pointerType;
  // Some browsers attach side-button navigation to mouseup rather than auxclick.
  // Compatibility events can suppress native behavior, but never send Wayland input.
  on('mouseup', (ev) => {
    if (ev.button === 3 || ev.button === 4) cancelMouseDefault(ev);
  });
  on('auxclick', (ev) => {
    if (!pointerKind(ev) || pointerKind(ev) === 'mouse') cancelMouseDefault(ev);
  });
  on('contextmenu', (ev) => {
    const kind = pointerKind(ev);
    if (kind === 'mouse' || (!kind && ev.button === 2)) cancelMouseDefault(ev);
    else if (view.surfaceOf(ev.target)) ev.preventDefault();
  });
  on('wheel', (ev) => {
    const s = target(ev);
    if (!s) return;
    // WheelEvent delta → axis_value120 (120 per detent). Pixel mode: ~120px
    // = one notch (trackpad deltas stay fractional → smooth); line/page
    // modes scaled to land near a notch. The continuous value is scaled so a
    // detent ≈ 10 surface units. value120 is never 0 for a real scroll.
    const mult = ev.deltaMode === 1 ? 40 : ev.deltaMode === 2 ? 120 : 1;
    const t = now();
    const axis = (n: 0 | 1, delta: number) => {
      let v120 = Math.round(delta * mult);
      if (v120 === 0) v120 = delta > 0 ? 1 : -1;
      engine.pointerAxis(s.conn, t, n, v120 / 12, v120);
    };
    if (ev.deltaY) axis(0, ev.deltaY);
    if (ev.deltaX) axis(1, ev.deltaX);
    ev.preventDefault();
  }, { passive: false });

  function handle(ev: WlandEvent) {
    switch (ev.type) {
      case 'pointer-lock':
        if (ev.surface) {
          if (locked && (locked.conn !== ev.conn || locked.surface !== ev.surface)) releaseLock();
          lockWant = { conn: ev.conn, surface: ev.surface };
          if (!locked && activation()?.isActive !== false) requestLock();
        } else if (lockWant && lockWant.conn === ev.conn) {
          lockWant = null;
          releaseLock();
        }
        break;
      case 'commit':
        // a popup grab replaces the implicit grab (see `captured`)
        if (ev.role === ROLE_POPUP && captured && captured.conn === ev.conn && captured.surface !== ev.surface) release();
        break;
      case 'destroy':
        for (const p of points.values()) if (p.conn === ev.conn && p.surface === ev.surface) p.gone = true;
        forget((a) => a.conn === ev.conn && a.surface === ev.surface);
        break;
      // the window moves or resizes under the app's touch points: they end
      // (the core cancelled them already if the request named one of them;
      // nothing more of them is forwarded either way)
      case 'move': case 'resize': cancelTouches(ev.conn); break;
      // minimized: the core already sent its keyboard leave (the one here
      // is then a no-op) and its pointer leave; focus passes on, and a
      // press held on it lets go
      case 'minimize':
        if (!ev.minimized) break;
        if (captured && captured.conn === ev.conn && view.surfaceOf(captured.el)?.root === ev.surface) release();
        forget((a) => a.conn === ev.conn && a.surface === ev.surface, true);
        break;
      // unmapped (its xdg_toplevel went) while the wl_surface lives on: it
      // gets its leave, and is a window no more
      case 'surface':
        if (ev.role !== ROLE_TOPLEVEL) forget((a) => a.conn === ev.conn && a.surface === ev.surface, true);
        break;
      case 'disconnect':
        for (const [button, owner] of mouseHeld) if (owner.conn === ev.conn) mouseHeld.delete(button);
        textInput.delete(ev.conn);
        if (hovered === ev.conn) hovered = 0;
        for (const [id, p] of points) if (p.conn === ev.conn) points.delete(id); // (no calls for a dead conn)
        forget((a) => a.conn === ev.conn);
        if (lockWant && lockWant.conn === ev.conn) { lockWant = null; releaseLock(); }
        break;
      case 'text-input': {
        if (ev.active) textInput.add(ev.conn); else textInput.delete(ev.conn);
        updateInputMode();
        // put the sink at the text cursor so the OS candidate window shows
        // there; the rect is surface-local to the focused toplevel
        if (!ev.active || !active || active.conn !== ev.conn) break;
        const canvas = view.canvas(active.conn, active.surface);
        if (canvas && (ev.width > 0 || ev.height > 0)) {
          const r = canvas.getBoundingClientRect();
          sink.style.left = `${r.left + ev.x}px`;
          sink.style.top = `${r.top + ev.y}px`;
          sink.style.height = `${Math.max(1, ev.height)}px`;
        }
        break;
      }
    }
  }

  return {
    handle,
    autoFocus,
    focus,
    blur,
    focused: isActive,
    // a grab owns the pointer from its start: the implicit grab ends, so the
    // browser tracks what is under the pointer again (its boundary events
    // land while grabbed; the grab's end enters the surface under it)
    grab: startGrab,
    suppress: (on) => suppress(!!on),
    // DOM only: the engine is not told (dispose it too, or it keeps routing);
    // a grab in progress just ends (no onEnd, no enter)
    dispose() {
      for (const [type, fn, opts] of listening.splice(0)) document.removeEventListener(type, fn, opts);
      window.removeEventListener('blur', onWindowBlur);
      pressed.clear();
      forgetBrowserKeys();
      for (const g of grabs) g.active = false;
      grabs.clear();
      down.clear();
      points.clear();
      touchPath.clear();
      overHeld.clear();
      mouseHeld.clear();
      mouseDelivered.clear();
      release();
      lockWant = null;
      if (locked) releaseLock();
      clearTimeout(pasteTimer);
      pasteQueue = null;
      active = null;
      sink.remove();
    },
  };
}
