# Voltura Air UI system

## Product character

Voltura Air is quiet, immediate, dependable, and native to its context. Mobile
is a touch-first control surface; Windows is a compact system utility. Familiar
behavior, useful control space, status, and recovery outrank decoration. Accent
communicates selection or activation; the focus color communicates keyboard or
controller focus.

## Experience contract

1. Give each surface one clear job and one dominant next action when needed.
2. Show pending, success, and failure feedback where an action begins.
3. Explain denial, disconnection, unsupported capability, invalid input, and
   failure with the safest useful recovery.
4. Keep frequent controls visible; disclose policy, diagnostics, and uncommon
   settings progressively.
5. Keep primary controls spatially stable and assign content growth to one
   explicit scroll owner.
6. Omit unsupported capability; explain supported but disabled capability.
7. Keep reversible low-risk actions direct. Separate and confirm destructive or
   session-ending actions in proportion to their consequence.

## Tokens and primitives

`assets/ui-tokens.json` owns shared colors, spacing, radii, control sizes,
editable-text typography, and motion. `npm run ui:tokens:generate` produces
React and WPF outputs; generated files are not edited.

Use a token for repeated or meaningful visual choices. Local values are for
intrinsic artwork, one-pixel optical corrections, data-derived geometry, or
platform constraints whose reason is clear. Platform-specific semantic tokens
are allowed when mobile and desktop have different purposes.

The **Theme** picker previews each palette with three bands showing accent,
raised surface, and background in the current color mode. Show the name in
both the picker and the selected control. A custom device accent leaves these
previews unchanged.

The mobile accent may be derived at runtime from one canonical custom seed.
The derived light- and dark-theme roles keep accent text and action labels at
least 4.5:1 against their applicable surfaces, choosing black or white action
text and adjusting only role lightness when needed. The stored seed remains the
user's selected color. Focus, success, warning, and danger tokens remain
semantic and are never remapped by accent customization.

The shared primitive set covers:

- buttons, icon buttons, segmented choices, fields, selects, ranges, switches,
  labels, hints, validation, and settings rows;
- surfaces, cards, notices, headings, stacks, clusters, grids, and page frames;
- disclosures, tabs, mode selection, drawers, sheets, dialogs, scrims, toasts,
  local feedback, and canonical unavailable/error states.

Buttons, segmented choices, checkboxes, range thumbs, and disclosures support
an optional token-driven control-depth treatment. Windows host controls default
to the flat treatment; mobile controls use the effective device setting, whose
global default is enabled and which may be overridden per paired device.
Expanded disclosures invert the depth cue without making dark-theme surfaces
materially darker.

Primitives own visual variants, interaction states, geometry, and accessible
semantics. Features own labels, content, intent, domain state, and composition.
Extend the system explicitly when a needed concept is absent; do not hide a new
primitive in a feature helper.

Composition owns gaps between adjacent elements. Leaf controls do not acquire
margins based on their current siblings. Page insets, overlay offsets,
template-internal geometry, and documented optical corrections are not sibling
gaps.

### Anchored guidance

Anchored guidance is brief education attached to a visible control after a
user-triggered state change—not operation feedback, requested explanation, or
durable recovery.

The shared primitive owns placement, pointer geometry, viewport tracking, and a
non-interactive live region. It follows the visual viewport, observes viewport,
anchor, and hint size changes, chooses the first fitting placement, and clamps
inside safe visible bounds. The feature owns copy and show/dismiss policy.

### Dialogs

Shared dialog owns modal semantics, scrim, focus, dismissal, safe-area/visual
viewport bounds. Feature owns title, body, actions, validation, and presence.

Dialogs use intrinsic height up to the visible maximum; only the body scrolls.
Title, relevant input/validation, and actions remain available when a software
keyboard reduces the viewport. Wide landscape may place content and actions
side by side, but stacks before either becomes unusable. Use a wide variant only
when content needs working width. Provide visible touch dismissal; Escape is a
secondary keyboard path.

## Layout contract

Express relationships, not coordinates:

- intrinsic content stays `auto`; the working region grows;
- only expected growing content scrolls;
- navigation, current status, and action rows stay outside content scrollers
  unless the whole surface is intentionally a document;
- shrinkable grid/flex tracks use `minmax(0, 1fr)` or the platform equivalent;
- normal structure uses Grid, Flexbox, WPF layout, containment, and intrinsic
  sizing; viewport- or anchor-related overlays may position absolutely.

A non-trivial composition must make clear what stays fixed, grows, scrolls,
collapses, or moves into disclosure; its minimum usable size; and long-text or
software-keyboard behavior.

### Mobile viewport and safe area

The shell uses one stable application frame: `svh` in a normal browser, `lvh`
when installed borderless, and `vh` only as fallback. The layout viewport owns
the shell. The visual viewport is reserved for overlays affected by keyboards,
magnification, or transient browser chrome; opening a keyboard does not resize
the whole shell.

Normalize safe-area insets at the shell and consume each edge once. Edge
surfaces may reach the display edge while interactive content receives the
inset internally. Rotation is a size change, not device identity; do not retain
orientation geometry.

### Adaptive composition

Switch from stacked to side-by-side only when every region meets its declared
minimum width. Peers use equal tracks unless the owner states a content
priority. Stack before clipping or overlap. Dynamic collections use intrinsic
or repeating tracks and never assume an item count.

Custom screens use a 12-column responsive outer grid. User-facing panels are
stored as sections; they flow in saved order and wrap. Width choices map to 3,
4, 6, 8, 9, or 12 columns. Two
consecutive 6-column panels share one row at every preview width. Regular and
collapsible button panels use automatic placement or one-to-six visible row
targets. Button rows use intrinsic control widths and a saved Start, Center,
End, Space between, Space around, or Space evenly distribution; Start is the
default. Fill-height button panels retain their intrinsic row height and make
the workspace scroll vertically when the viewport cannot contain every row; row
controls do not shrink below their standard touch targets. A collapsible panel
has a required full-width toggle header and,
when expanded, follows the same content/fill sizing and weight rules as a
regular panel. Folding it in the preview changes the persisted default state;
mobile starts there and permits a local fold or unfold. The Windows editor and
mobile renderer apply the same rules to regular and collapsible trackpad
panels. A standalone volume-slider component uses 3, 6, 9, or 12 columns and
the established volume-control surface. A navigation-ring component uses 6,
8, 9, or 12 columns to retain usable directional and center touch targets and
centers the ring on the established gridded trackpad surface. The center and surrounding
surface accept pointer gestures. Content rows reserve their measured
height; rows containing expanded
fill panels divide the remaining viewport by the row's fill weight. An optional
trackpad fullscreen control overlays the mobile workspace and restores into the
same responsive slot. The editor and mobile renderer share this semantic model
rather than persisting preview
coordinates. Enabling orientation layouts copies the shared geometry, after
which portrait and landscape are peer compositions that independently control
visibility, order, section width, button size, and button row for the same
identified components. Later additions are initially visible only in the active
orientation. The active canvas exposes hidden components through its
**Hidden controls** list. The component palette scrolls independently when
height is constrained, while its Layout and Editing groups reuse the collapsed
compact inspector disclosures.

Editor drag feedback uses a scaled translucent snapshot of the moved component
that preserves the pointer's grab point, alongside a before/after or row drop target. It is
rendered by the application and does not depend on Windows window-drag content
preferences. Selection and the active Add-button row use an accent indication.
All drag operations retain properties-panel Move actions. Component context
menus are content-sized. Orientation-local Hide and shared Delete everywhere
are distinct operations with independent confirmation settings. Destructive
confirmations, selects, and semantic toasts use shared themed primitives.
Success uses the accent treatment; failures use the danger treatment, an error
icon, and assertive accessible status without relying on color alone. The
right inspector uses slim `+`/`−` disclosure rows, provides header-level
expand-all and collapse-all actions, opens generated Name and Label values, and
frames action-dependent fields on one subtle surface.

Canonical checks are 360×640 and 390×844 portrait, 640×360 and 844×390
landscape, 1024×768 wide touch, and Windows 920×620 and 1160×760
device-independent pixels. Add boundary sizes only for a real content
constraint; never add device-specific breakpoints.

### Mobile ownership

The app shell owns the frame, normalized safe areas, navigation, global
overlays, and primary content slot. A mode root owns its responsive composition.
Prefer container queries for component composition and viewport queries only
for viewport facts.

Global CSS is limited to tokens, base behavior, shell layout, and shared
primitives. Feature layout stays with its component. Feature details do not
become shell modifiers.

Mode changes keep navigation stable. Activating the selected mode may toggle
mode navigation but keeps the quick selector. Custom screens hide the top and
bottom mode-button rows while retaining the quick selector; selecting a mode
there exits the custom screen. The mode collection is dynamic.
Settings disclosures start collapsed, allow one open section, and minimally
scroll their own region only when the first usable control would be clipped;
keep the focused summary visible and respect reduced motion.

Files uses one panel below 640 CSS pixels and two equal panels at or above that content boundary. The app header and compact selector stay outside the Files viewport; action rows and panel headers stay outside each virtualized list scroller. A feature-owned container query controls panel composition. File lists use native contained touch scrolling, including two-finger scrolling, and the feature does not magnify or transform its workspace. Name, Size, Type, and Modified rows share the header grid; names wrap to two lines before truncating, Modified displays date and time on separate lines, and any compact attribute codes are defined by the panel legend. The `..` navigation entry uses the same flat row treatment as folders while leaving its metadata cells empty. Long press opens Properties for a file, folder, or the current location without taking ownership from a scrolling gesture. Locations and Clipboard are transient menus: touching any other Files control or row dismisses them. The persistent Files footer uses an icon, readable type, and neutral/success/error surface tone instead of debug-sized text. Transient operation errors remain visible for eight seconds and can be dismissed explicitly; transient success feedback remains for four seconds.

Files distinguishes **Open** (launch on the PC and remain in Files) from **View** (launch, then enter PC Screen after host success). This reuses the existing toolbar space and avoids a hidden long-press action competing with Properties. Permission or trust failures remain in Files with direct guidance; Screen Back restores Files.

Screen viewing keeps its responsive stage as the working region. Volume −/+ (only
with local sound on and PC volume supported), Sound,
screenshot, record/stop, and expand/restore actions form one top-right overlay group with
stable ordering and safe-area offsets; their spacing is owned by that
composition. A matching top-left EyeOff/Eye toggle hides or shows volume, Sound,
screenshot, record, Scroll/Zoom, the adjacent ABC/123 device-keyboard actions,
and the fullscreen Enter, Copy, and Paste icons. Fullscreen remains at the top
right. The three keyboard icons sit together at the bottom, wrapping with the
bottom controls when space is tight. Capture panels sit above them in fullscreen.
ABC/123 reuse the Scroll/Zoom pill styling
and send live input through a visually hidden focus target inside the fullscreen
workspace. They show no local text or editor. Keyboard visibility does not drive
layout or overlay positioning; the keyboard may cover content. Hiding controls
also blurs and clears that input target. Hidden
controls leave the focus order. Visibility is local to the open workspace and
survives orientation and fullscreen changes. Zoom reset, mouse/keyboard control,
and capture progress/results remain available. The landscape Back action sits
in the bottom controls row. Sound starts muted for every peer and changes only browser-local
playback. Its active state retains the neutral neighboring-control treatment
except during activation. Record changes to a clear red Stop state and uses one
compact artifact panel for elapsed time, finalization, Save/Share, and Discard.
Sound is locked while a recording is active. If PC sound becomes unavailable, video and controls
remain active and an accessible in-stage notice remains visible in expanded
mode. The bottom zoom-mode and magnification-reset actions share a top edge in
landscape; resetting magnification does not change the selected two-finger mode.
Mobile **Menu → Settings → Screen viewing** shows Sound quality only when the
connected host advertises the effective value and override state. Its selector
uses **Use PC default**, High, Standard, and Low, with concise outcome-focused
descriptions. Diagnostics reuses the authenticated effective value as one
copyable **Sound quality** row; it does not request or poll for that setting.

Phone webcam keeps its header, camera controls, and current status fixed and
assigns remaining height to the camera view without making the workspace scroll.
The camera view contains one expand/restore action. Expanded mode uses the whole
application viewport, survives rotation, and restores into the same workspace;
it does not stop or renegotiate the webcam session. The phone camera view mirrors
the local track being sent and is not presented as proof of the decoded Windows
virtual-camera output. **Use microphone** is an unchecked capability-gated control;
selecting it requests browser permission from that gesture. **Mute** appears only
after the permitted audio track is active and does not add another negotiation or
control-message state. Both workspace sizes report a browser-paused microphone
while the user has sound enabled. The user's mute choice survives browser pauses.

### Guided introduction

The introduction highlights real navigation targets without invoking them. Its
interactive spotlight/card primitive is separate from noninteractive hints.
Drawer guidance lives inside the native dialog, outside its content scroller;
the card reserves intrinsic height and the scroller reveals targets above it.
Closely related controls share a stop only while their combined bounds fit.
An accent glow makes the active target visible from the bottom card, with a
stronger halo on the hamburger. The location cue pulses regardless of the
reduced-motion preference; forced colors uses a system-color outline. Focus stays in tour controls and returns on
exit. Resizing repositions the current target without restarting playback. The final stop closes the drawer after
returning its scroll toward the top and highlights visible mode navigation or
the compact selector when mode buttons are hidden.

## Interaction states

| State        | Required outcome                                                             |
| ------------ | ---------------------------------------------------------------------------- |
| Ready        | Primary action and current status are unambiguous.                           |
| Pending      | Repeat activation is bounded and local progress is visible.                  |
| Success      | Local confirmation does not block continued use.                             |
| Empty        | Explain absence and offer a useful next action if one exists.                |
| Disconnected | Control surfaces stop implying control and offer reconnect/pairing recovery. |
| Denied       | Name the responsible permission or policy and recovery path.                 |
| Unsupported  | Omit or mark unavailable according to capability semantics.                  |
| Invalid      | Preserve the value and explain the valid input.                              |
| Failed       | Restore partial state and offer retry or diagnostics.                        |

Model applicable states before layout so recovery is not fitted into a
happy-path-only surface.

## Input, content, and accessibility

Mobile prioritizes touch on phones/tablets; mouse, trackpad, hardware navigation,
and keyboard are compatibility paths. Windows prioritizes keyboard and mouse and
also supports touch. Preserve semantic controls and assistive access.

- Use specific labels and outcome verbs. Revoking remembered pairing is
  **Remove**, not **Disconnect**, and its confirmation states re-pairing impact.
- Buttons use verbs; headings name places or objects; status describes the
  condition without blame.
- Pair color with text, icon, shape, or accessible state. Focus order follows
  visual and task order.
- Static mobile chrome is not selectable; editable and explicitly copyable text
  remains selectable. Editable values use body-sized text of at least `1rem`;
  never disable zoom to avoid browser magnification.
- A blocking dialog with a clear primary action focuses that action, not a
  static heading.
- Touch targets meet the tokenized minimum. Critical instructions/errors wrap;
  compact status may truncate only when the full value remains available.
- Gesture ownership is declared before contact. Tap, scroll, long-press, drag,
  cancellation, and release remain distinct and accessible.

## UI completion by risk

Routine copy, token, and contained fixes proceed with the scoped static/build
gate and focused visual verification. Significant UI—new or substantially
reworked surfaces, layout direction, navigation, or multi-state
interaction—defaults to the root visual checkpoint.

Check only affected states, canonical sizes, themes, focus/input methods,
scrolling, accessibility, and resource ownership. Use focused behavior tests
for changed state or persistence. Use the real browser/WPF engine when unit/DOM
tests cannot represent the boundary. Run `npm run test:ui` only when its real
pairing/smoke workflow is affected. Leave one maintained presentation path.
