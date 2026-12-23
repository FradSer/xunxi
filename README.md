# 寻汐 (Xunxi)

The sea has left for the moon. A child in a glowing jellyfish cap follows the thread of water that still hangs from it, across the dry seabed, and sings the sea back.

A short, nearly wordless walking game in three.js: five chapters, ten to fifteen minutes. It shares its genre and mood with *Journey*; the story, character, world, music and code are its own. There are no asset files: terrain, models, textures and sound are all generated at start.

![Eight moments of the journey, from the first shell to the walk on the moonlit sea](docs/scenes.jpg)

## Run

```sh
pnpm install
pnpm dev      # development server
pnpm build    # type check, then one self-contained file: dist/index.html
```

`dist/index.html` opens by double-click, without a server or network. It needs WebGL 2.

## Controls

| | Keyboard and mouse | Gamepad | Touch |
| --- | --- | --- | --- |
| Walk | WASD or arrows | Left stick | Drag on the left |
| Look | Mouse, or drag if the pointer is free | Right stick | Drag on the right |
| Jump; hold to glide or swim up | Space | A | 跃 |
| Rise again in the air (one pearl) | Space | A | 跃 |
| Sing; hold to reach farther | E, F or left mouse button | X, B or Y | 唱 |
| Pause, chapters, settings | Esc or P | Start | Button at the top right |

Pearls on the rim of the cap are the only gauge. They return on the ground, in water and from the lights along the way.

## Code

- `src/main.ts`: start-up, the frame loop, screens and saved progress.
- `src/story.ts`: chapters, set pieces, guided camera, companions.
- `src/player.ts`, `src/camera.ts`, `src/input.ts`: movement, follow camera, devices.
- `src/traveler.ts`: the traveler, the glowing cap, veil and tentacles.
- `src/gait.ts`, `src/legs.ts`: how the traveler walks. Legs, footprints and step sounds share one gait, counted by distance, so a planted foot does not slip.
- `src/world/`: one file per part of the world. `height.ts` shapes the land; physics and shaders read the same height map.
- `src/shared.ts`: uniforms and the GLSL library that every material uses.
- `src/moods.ts`, `src/post.ts`: light and color along the way, bloom and grading.
- `src/audio.ts`: instruments, score and effects, all Web Audio.

In development `window.G` exposes the running game. With `?step` in the address the loop stands still, and a script can advance it with `G.tick(1 / 60)`.
