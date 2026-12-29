# Palsoft brand kit

The holding-company brand shown across Jon's Home Assistant add-ons
(Deye Solar, Power Dashboard, Fish Monitor, Weather, and the rest) - each
add-on keeps its own name and identity; Palsoft appears only as the maker
credit (a small footer line, an About mention, a README header), not as a
replacement for the add-on's own icon/logo.

## The mark

A "P" built from a toggle switch - the stem is the letterform, the bowl is
a switch track, and the accent dot is the knob, sitting in the "on"
position. It's a deliberate nod to what these apps actually do: monitor and
switch things.

## Colors

| Name  | Hex       | Use |
|-------|-----------|-----|
| Ink   | `#151822` | Mark/wordmark on light surfaces; icon-badge background |
| Paper | `#EDEAE2` | Mark/wordmark on dark surfaces |
| Brass | `#C98A3D` | The toggle knob only - the one accent, used sparingly |

Not the warm-cream-plus-terracotta or near-black-plus-neon palettes common
in AI-generated branding - ink/paper/brass was chosen specifically to look
distinct from both, and from Deye Solar's own teal/amber in-app palette, so
the maker credit never looks like "just another screen of the app."

## Type

**DM Sans**, Bold/700, tight letter-spacing (-1 to -2 at display sizes).
Sentence case ("Palsoft"), never tracked-out caps.

## Files in this folder

- `palsoft-mark.png` - the mark on its ink rounded-square badge (512x512).
  Use as a standalone small badge/favicon-style mark.
- `palsoft-mark-transparent.png` - mark only (paper + brass), transparent
  background, for placing on a dark surface.
- `palsoft-mark-transparent-ink.png` - mark only (ink + brass), transparent
  background, for placing on a light surface.
- `palsoft-wordmark-light.png` - mark + "Palsoft" wordmark in ink, for
  light backgrounds (README headers, light-theme UI).
- `palsoft-wordmark-dark.png` - mark + "Palsoft" wordmark in paper, for
  dark backgrounds (dark-theme UI, dark slide/doc backgrounds).

## Applying this to another add-on

1. Copy this `brand/` folder into the add-on's project root as-is.
2. Add the wordmark image near the top of its `README.md` (see Deye
   Solar's README for the exact pattern), with a one-line "*[App name], by
   Palsoft*" credit.
3. Add a small persistent footer credit in the app's own UI - Deye Solar's
   version is an inline SVG redraw of the mark (not an image import) sized
   to ~15px, sitting next to `"[App name], by Palsoft"` text in
   `C.textFaint`, at ~0.6 opacity, shown on every tab. Search Deye Solar's
   `App.jsx` for `Deye Solar, by Palsoft` to find the exact block to copy
   and retitle.
4. Leave the add-on's own `icon.png`/`logo.png` untouched - those stay the
   product's own identity, per the "keep app names, Palsoft is the maker"
   decision this kit was built under.
