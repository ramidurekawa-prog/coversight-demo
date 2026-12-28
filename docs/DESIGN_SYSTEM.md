# Coversight UI system

One scale for the whole app, so every page looks like it came from the same
team. Values live in `app/system.css` (loaded last); colours stay in
`app/theme.css` (Persimmon & Ink). Use these, never a new value beside them. The whole system in one place,
with charts and voice, is `DESIGN.md` at the repo root.

| Part | The rule |
|---|---|
| Type | 13, 15, 17, 20, 25, 28, 36, 44 px. 12 only inside charts. Body 17, labels 13 to 15, card titles 20, page headline 36, hero number 44. |
| Weight | 400 body, 500 labels, 600 titles and figures, 700 hero numbers only. No 800. |
| Case | Sentence case everywhere. No uppercase eyebrows, no letter-spaced labels. |
| Space | 4-px grid: 4, 8, 12, 16, 24, 32, 48. Page column 1200 px with 32 px gutters (16 on a phone). |
| Radius | `--r-ctl` 8 px for buttons, inputs, chips and tiles inside a card. `--r-box` 12 px for cards, panels and dialogs. Pills only for dots and avatars. |
| Elevation | `--shadow-box` on resting surfaces, always with a 1 px border. `--shadow-pop` only for things that float (menus, dialogs, drawers). No glow under buttons, no lift on hover. |
| Colour | Persimmon is the one action and the selected thing. Ink is structure and data. Green good, red problem, amber caution, each with an icon and a word. |
| Words in colour | Persimmon words and links use `--primary-text` (#B34318); #FF8050 is for fills and icons only (2.5:1 as text). Amber words use `--warning-600` (#B97923 is for fills). Green, red and faint text are text-safe as they are. 4.5:1 for words, 3:1 at 24 px and up. |
| Headline first | Context (page, room, period) goes on a quiet line under the headline, never as an eyebrow above it (`PageHead`). |
| Touch | Nothing pressable under 24 px; checkboxes and radios 18 px. |
| Never | Gradients on surfaces, coloured stripes on the edge of a card, sparkle icons for AI, emoji, a second filled button on a page. |
| Motion | 150 ms ease-out on colour, background, border and shadow. Nine named moments may also move ("Motion" below); nothing else does. Nothing moves when the device asks for reduced motion. |
| Tabs | One style: underline tabs (`.cv-pagetabs`). Segmented controls show the chosen option as a white tile with a hairline, never a coloured ring. |
| Figures | Tabular numbers on the whole app (set on `body`). |
| Loading | `.cv-skel` shapes where the content will be, never a blank page or the word "Loading". Heavy work (Covercast, Sous) runs after the first paint and is cached per room. |
| Empty and error | `.cv-empty` for nothing-here-yet; `app/error.tsx` offers Try again first, then a reset. |

## Motion

Motion is there to say something, never to decorate. These are the only
moments that move, all in `components/motion.jsx` and `app/motion.css`. A new
one is added there or not at all, runs once in under 300 ms (the trip to Today
is 520), never holds up a tap, and never shows a figure that is neither the
old one nor the new one.

| Moment | What it says | How |
|---|---|---|
| A button's word changes ("Save", "Saving…") | Still the same button | Automatic on `Button`; `Morph` on a hand-made one |
| Digits roll | This figure changed because of what you just did | `Roll`, only on figures a person is changing with a slider, stepper or tick. Never on load |
| An icon becomes another | The control is in a new state | `IconSwap` |
| Menu lines arrive one after another | Read from the top | CSS, on the menu panel and `.cv-pop` lists |
| A closed panel goes into its button | Where to find it again | Automatic with `useDialogFocus`; not when its own main button closed it |
| Search opens out of its button | This is what that button does | `useGrowFrom` |
| A dot arcs to Today | The job you added is on Today | Automatic on `engine.createTask` |
| A ring fills, then ticks | That step is done | `className="cv-tick"` on a real checkbox, for picking or finishing work, not for settings |
| The edge of Sous's board glows | Sous is working on your answer | `aria-busy` on `.cv-pass`. Only while something is really running |

The shell follows the same rules: the sidebar and top bar sit flush to the
window edge, the top bar carries a small page name (the page's own headline is
the big one), and the AI teammate's button is a normal secondary button.

The nine UX laws (Jakob, Hick, Miller, Fitts, Von Restorff, Doherty, goal
gradient, aesthetic-usability, peak-end) and how each is met are in
`DESIGN.md` under "UX laws".
