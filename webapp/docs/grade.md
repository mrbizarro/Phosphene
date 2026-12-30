# Grade

**Grade** gives a finished clip or film its color. It takes away the look that makes AI video easy to spot, matches the shots to each other, and lets you take the color as far as you like. The original is never changed: you always export a new file.

> **Part of Phosphene Pro.** Without Pro the page shows what Grade does. The Editor's own sliders, its Match colour and its Film look stay free.

## Open a clip {#open}

- Click **Grade** in the left bar and pick a clip, or press **Open a file** for any MP4 or MOV on this Mac.
- On a clip in your gallery: **⋯ → Grade**.
- In the Editor: select a clip and press **Grade** in the clip bar. A finished film opens the same way and Grade finds its shots by itself.
- You can also drop a file anywhere on the page. A video opens, a picture becomes the color to match, and a `.cube` file goes on top as a LUT.

The first time a clip opens, Grade looks for its cuts, people and faces. A long film takes longer. Your work is kept with the clip, so it is there when you come back.

## Grade it for me {#auto}

Press **Grade it for me**. Every shot is graded on its own and the shots are matched to each other. Then you see a list of what was done, and every line opens the tool to change it.

The big number says how much the picture still looks made by AI, from 0 to 100. It counts color that is too loud, glow around things, edges that are too sharp, color that is only orange and blue, a picture without any grain, and dead black areas. It is a guide, not a judge: a film that is meant to glow may keep its glow.

**AI map** (`I`) marks where on the picture that look still is.

## Say what you want {#say}

Type it under the picture, for example *colder, like a rainy night, but keep the faces warm*, and press **Apply**. Each thing you asked for becomes a chip with its own slider, so you can have more or less of it, or take it off. You can write in the language Phosphene is set to, or in English. If Grade does not know a word, it says so.

## Color, Curves and Looks {#color}

- **Color**: wheels for the dark, middle and bright parts, and sliders from **Exposure** to **Skin hue**. Drag inside a wheel for color, and the ring around it for brightness. Choose **This shot** first to change one shot alone.
- **Curves**: brightness, red, green and blue, and curves that change one color: turn it into another, make it stronger, make it darker.
- **Looks**: sixteen finished styles. Drag on the square to mix one, from cool to warm and from soft to hard. **All sixteen** (`L`) shows them on your own picture.
- **LUT** at the top puts a `.cube` file on your grade, or saves your grade as one. A LUT carries the color. Grain, glow and places stay in Phosphene.

## Match {#match}

- **Make every shot match shot …**: pick the shot you like, and the others follow it. Faces stay the same from cut to cut.
- **A picture**: drop any picture, and the clip takes its light and color. Set how much of each.

## Finish {#finish}

The last touches, in two halves. **Take the AI look off**: calm the color, take off the glow, soften edges, open the blacks, natural skin. **Put film on**: grain, red glow around lights, mist, vignette, lens fringe and the slight wobble of film.

If the Editor already puts grain on a film, a graded clip does not get it twice.

## Places {#places}

Change one thing and leave the rest alone. Press on a face, the sky or any color in the picture and drag:

- **up or down** for brighter or darker,
- **sideways** for warmer or colder,
- with **⇧** for stronger or calmer color,
- with **⌥** to take only that color, even on a person.

A version can have six places.

## Before, after and scopes {#compare}

- Hold `B` to see the original. `S` shows both side by side, and you can drag the line between them.
- **Scopes** shows **Parade**, **Waveform**, **Vectorscope** and **Histogram**.
- `D` hides the tools, so you see only the picture.
- **Room light** changes the color of the page around the picture. **Gray** is the one for judging color.
- **Versions** keeps three grades of the same clip, A, B and C.

## Export {#export}

Press **Export**. The file has the size and the sound of the original.

| File | Good for |
|---|---|
| **MP4** | Your gallery and sharing. 10-bit color in a small file |
| **ProRes 422 HQ** | Any other editor. 10-bit, and a big file |
| **ProRes 4444** | More color work later. The biggest file |

Exports wait in the same queue as your renders, one at a time. An MP4 lands in your gallery next to the original. If the clip came from the Editor, press **Put it in the film** when it is ready.

## Good to know {#good-to-know}

- Grade needs little memory: opening and exporting a 4K clip stayed under 1.5 GB in our test on an M4 Max. It needs about 2 GB of free space to open a clip, and tells you when an export needs more.
- Everything happens on your Mac. No clip is uploaded.
- Clips from other apps and cameras work too, as MP4 or MOV.
- Finding people and faces needs macOS 14 or later. On an older macOS everything else works.
- Press **?** in Grade for all its keys.
