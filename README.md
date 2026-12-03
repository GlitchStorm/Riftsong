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

- The score is in **F# minor**, **128 BPM**, on a 16th-note grid.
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
- Stack levels raise note density, harmonic colour, and FX/production polish.
  The HUD shows each stack's level, XP bar, and current combat signature.
- Killing monsters drops **W / A / S shards**; there are no free ground items.
  Shards magnetise to the player; no inventory management, just momentum.
- Level-ups rewrite that stack's arrangement immediately, so the song grows
  with the build.
- Attacks landed near the beat do extra damage, add resonance, and trigger a
  short musical flourish. Tight **PERFECT** timing hits harder still.
- On-beat hits build a combo that ramps damage up to **+50%**.
- At 100 resonance the track enters a **CHORUS**: the score doubles with a
  shimmer layer and damage gets a boost.

## Endless sectors

- Clearing the Rift Warden opens a rift portal. Step into it to descend to the
  next sector.
- Each sector rerolls the platform layout, enemy mix, and shard caches while
  keeping your stacks and their levels.
- Enemy HP, damage, and speed scale with depth; the boss gains wider bullet
  spreads and extra adds.
- The audio arrangement opens up with depth: offbeat stabs join first, then a
  high counter-line and busier percussion.
- Shard values and enemy density climb with depth, so deeper runs level faster
  and build stranger, richer mixes.
- **Survivors-style escalation:** every sector multiplies enemy count by
  **1.5**, rounded up, with no horde-size cap; monster types and individual
  stat scaling are unchanged.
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
  - Levels add more projectiles (up to six), fanning the volley diagonally.
  - Higher levels add homing, piercing, and straight-up/straight-down vertical
    shots.
  - Level 4+ throws a cutting wave; size and damage keep scaling.
  - Strikes are automatic: once every 128-BPM beat, with no player trigger.
- **Armor stack** raises max HP and flat defense, then adds health regen,
  contact thorns, and a visible ward aura.
- **Skill stack** builds a toolkit: nova at level 1, then heal, dash, shield,
  radial bolt bursts, and brief invulnerability. Power and radius climb while
  cooldown falls.
- Boss kills surge XP into all three stacks, then open the next sector.
- Level-ups rewrite the corresponding music layer live, ramp the combo/perfect
  systems, and change the player's visual tier.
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
