# RIFTSONG

A vaporwave side-scroller where your upgrades are the soundtrack. Three
stacks — weapon, armor, and skill — level up from XP shards and each one plays
a layer of the live generative score. The run is endless: each sector gets
harder and the arrangement gets more layered.

## Run it

ES modules need a local server; opening `index.html` directly with `file://`
will not load the game.

```bash
# from this folder
python -m http.server 5173
```

Then open <http://localhost:5173>.

Any static file server works. `npm start` is also provided as a shortcut for
`python -m http.server 5173`.

## Controls

| Key | Action |
| --- | --- |
| A / D or ← / → | Move |
| W / Space / ↑ | Jump; press again midair to double jump |
| K | Use skill |
| P / Esc | Pause |
| M | Mute |
| R | Restart after a run ends |

## How the music works

- The score is in **F# minor** on a 16th-note grid.
- **Every new game rolls a fresh 32-bit music seed**, independent of the
  monster/level seed. It re-rolls integer **112–152 BPM**, progression order
  and starting point, per-stack scales/instruments/motifs, swing, delay,
  reverb, saturation balance, and other per-run production choices.
- Each sector selects a different four-bar loop: **F#m–D–A–E**,
  **F#m–E–D–C#m**, **F#m–Bm–D–C#m**, **F#m–A–E–Bm**, **F#m–D–Bm–C#m**, or
  **F#m–C#m–D–E**. The HUD shows the current progression.
- EDM-first backing: four-on-the-floor kick, claps on 2 and 4, offbeat open
  hats, driving eighth-note bass, and chord stabs.
- Dirty vaporwave production: saturated saw/square synths, filter-swept
  transients, sub-bass reinforcement, kick clicks, and saturated chord stabs.
- **Weapon** = lead motif
- **Armor** = bass + pad
- **Skill** = arpeggio
- Each stack is generated from its own seeded stream, so its musical identity
  stays stable for the run.
- Stack levels gradually raise note density, harmonic colour, and FX/production
  polish; tiers change every 3 levels. The HUD shows each stack's level, XP
  bar, and current combat signature.
- Killing monsters drops **W / A / S shards**; there are no free ground items.
  Shards magnetise to the player; no inventory management, just momentum.
  Normal kills have a **60% drop chance**; tough enemies always drop 2 shards.
- Level-ups rewrite that stack's arrangement immediately, so the song grows
  with the build, one layer at a time.
- **Rhythm-only beat:** attacks landed on the beat do **no extra damage**.
  The beat drives visuals, a combo streak, and resonance; every 4th beat is a
  **DOWNBEAT** flourish. Combo does not multiply damage.
- At 100 resonance the track enters a **CHORUS**: a shimmer layer plays, plus
  **+20% move speed, 20% damage reduction, and 2x skill recovery** for 9s. It
  is not a damage boost.
- **Per-run BPM is normalized:** weapon damage is scaled by `128 / BPM` so a
  faster tempo does not make combat trivially easier.

## Endless sectors

- Clearing the Rift Warden opens a rift portal. Step into it to descend to the
  next sector.
- Each sector rerolls the platform layout and enemy mix while keeping your
  stacks and their levels.
- Enemy HP scales `1.16^(sector-1)`, damage `1 + 0.16(sector-1)` (cap 3.2),
  speed `1 + 0.035(sector-1)` (cap 1.5); the boss gains wider bullet spreads
  and extra adds.
- The audio arrangement opens up slowly with depth; full intensity at sector
  13: offbeat stabs join first, then a high counter-line and busier percussion.
- **Moderate Risk of Rain 1-style pacing:** roughly one stack level per sector
  early, XP cost `round(8 + 5(L-1) + 0.5(L-1)^2)`, then horde size outpaces
  power in deep endless sectors.
- **Survivors-style escalation:** every sector multiplies enemy count by
  **1.5**, rounded up, with no horde-size cap.
- The run ends only when you do. The summary records sector reached and your
  best depth.

## Aesthetic

Vaporwave sunset palette: purple-to-pink sky, striped chrome sun, neon horizon
grid, magenta/cyan platform edges, chrome title treatment, and CRT scanlines.
The renderer uses **16-bit-style pixel art**: pixel-perfect scaling, richer
color shading, dark outlines, separate highlight/shadow bands, and layered
terrain, without changing collision boxes or sprite gameplay sizes.

## Vertical slice

- One scrolling world per sector with randomized one-way platforms and a
  double jump for high routes.
- Eight enemy archetypes: crawler, flyer, brute, spitter, charger, orbiter,
  turret, and the Rift Warden boss.
  - Flyers now chase vertically instead of hovering overhead.
  - Chargers wind up, telegraph, and dash across the ground.
  - Orbiters circle the player and fire while repositioning.
  - Turrets lock on and fire three-shot fans.
- Three persistent stacks replace discrete loot. Only killed monsters drop
  **W / A / S** XP shards that magnetise to the player; no free ground caches.
- **Weapon stack** grows a hybrid kit:
  - Every swing is a melee arc with reach scaling by level, and also fires a
    forward bolt.
  - Levels add more projectiles (up to four), fanning the volley diagonally.
  - Higher levels add homing (L9), piercing (L11), and straight-up/straight-
    down vertical shots (L13).
  - Level 7+ throws a cutting wave; damage scales slowly with level.
  - Strikes are automatic: once every beat at the current per-run BPM, with no
  player trigger; damage is normalized by `128 / BPM`.
- **Armor stack** raises max HP and flat defense, then adds health regen,
  contact thorns, and a visible ward aura.
- **Skill stack** builds a toolkit: nova at level 1, then heal (L2), dash
  (L4), shield (L6), radial bolt bursts (L8), and brief invulnerability (L9).
  Power and radius climb while cooldown falls.
- Boss kills surge XP into all three stacks (`8 + floor(sector/2)` each), then
  open the next sector.
- **Moderate progression:** `xpToNext(L) = round(8 + 5(L-1) + 0.5(L-1)^2)`;
  tiers change every 3 levels; roughly one stack level per sector early.
- Level-ups rewrite the corresponding music layer live, gradually thicken the
  rhythm, and change the player's visual tier.
- Canvas 2D **16-bit-style pixel rendering** at 640x360, scaled in CSS with
  `image-rendering: pixelated`, no smoothing, and no collision-size changes.

## Structure

```text
index.html          page shell
css/style.css       CRT frame, scaling, scanlines
js/main.js          bootstrap
js/game.js          loop, input, level, combat, HUD, screens
js/audio.js         Web Audio generative sequencer and synth
js/items.js         stack progression, stats, and musical-identity generation
js/entities.js      player, enemies, pickups, projectiles, particles
js/theory.js        scales, chords, beat helpers
js/rng.js           seeded RNG utilities
```
