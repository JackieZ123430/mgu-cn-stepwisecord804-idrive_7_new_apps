# iDrive 7 new apps

Apps for the BMW iDrive 7 head unit (MGU), meant to be installed through the
[MGU Store](https://github.com/robertnisipeanu/mgu-store).

| App | Id | Status |
|---|---|---|
| [Flex Fuel](#flex-fuel) | `swc_flex` | ethanol content (E%) from a flex fuel kit, fill-up planner, history. Runs in the emulator; **not run on a car yet** |
| [Cluster](#cluster) | `swc_cluster` | your own gauges on the instrument cluster, in designs you make with the [Cluster designer](#designs) (Circuit, Tri-dial, Sport 3D, Sport, Cockpit, Classic, Track built in; detailed artwork: SVG paths, gradients, text, your own pictures), with the phone's map from Maps on cluster in a map window; needles animated by the cluster and pointed ahead to keep up with the factory ones. Previewed on a computer; **not run on a car yet** |
| [Karaoke](#karaoke) | `swc_karaoke` | the words of the song that plays, line by line in time with it (synced lyrics from LRCLIB), while the car is stopped. Previewed on a computer; **not run on a car yet**: the first run finds out whether the head unit gives the song's details. Lyrics need internet: your phone's, through the Store's Internet uplink |
| [Task Manager](#task-manager) | `swc_tasks` | what uses the head unit's processor and memory, per process and per service or app: CPU now, on average, at its peak; a report to photograph as QR codes. Read only. Checked on a computer's `/proc`; **not run on a car yet** |

The app kit in `kit/` and the install scripts in `deploy/` are copied from
[cauliflowermossgrape/idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps);
`kit/UPSTREAM` names the commit and lists the local changes. See [Licence](#licence).

## Flex Fuel

![Flex Fuel in the live emulator, on sample data](docs/emulator-swc_flex.png)

*Flex Fuel in the live emulator, on sample data.*

Shows your fuel's ethanol content (E%) as the engine unit (DME) reports it, for cars with a flex fuel
kit that feeds the DME: **MHD**, **bootmod3** or any other. Four pages:

- **Ethanol:** E% big, on a 0-100 bar (E10, E30, E50, E85 marked), against your target, the fuel in
  the tank and the last 24 hours.
- **Fill-up:** how much E85 and how much pump fuel (93 octane, ...) to put in to reach your target
  blend with a full tank. It works from the E% measured now, the fuel in the tank (from the car, or
  set with +/- when the car doesn't send it) and your tank size, and accounts for the ethanol in your
  station's E85 (often 70-85 %) and in the pump fuel (E10). Also what E85 only or pump fuel only would
  give. **Litres or US gallons** (setting *Volume unit*).
- **Tank size: Auto or set by hand** (setting *Fuel tank size*). The car doesn't report its tank's
  size, so *Auto* learns it from the fuel level the car reports: after a fill-up (the level held 20 s,
  8 l or more above the level before), the tank holds at least that much. Fill up to full once with
  the ignition on and the app running (open it after filling up). A partial fill-up gives a size too
  small at first, and the next fuller one raises it; it never goes down. Until then, and in *Set by
  hand*, the size set in Settings is used (in your unit; BMW sizes marked). *Relearn* on the Fill-up
  page starts again.

![The Fill-up page in US gallons, with 93 octane](docs/emulator-swc_flex-fillup-gal.png)
- **Fill up:** a full tank (the default), **to an amount** in the tank (for example to 10 gal), or **adding an
  amount** (for example 8 gal). The button on the Fill-up page's right panel switches between them, − and +
  set the amount; the same choices are in Settings (*Fill up*, *Fill amount*, in the volume unit). The planner
  then works out the E85 and pump fuel for that amount, whatever the tank's size.
- **History:** E% over the last 1 to 365 days (setting), lowest and highest.
- **Source:** what the DME answered to each way of asking, with the raw bytes, and whether the DME
  lists PID 52 as supported (OBD `01 40`): that shows whether your tune switched the value on.

**Where E% comes from.** The kit's sensor feeds the DME, and the app asks the DME (address 0x12) in two
standard ways. They are the same for every tune: neither MHD nor bootmod3 documents a way of its own
to read E% (MHD's known requests are controls: `2F 01` map, `2F 02` flap, `2F 03` cooling).

| Source | Request | Reply |
|---|---|---|
| BMW identifier `550D` ("Prozent Alkohol im Kraftstoff") | `22 55 0D` | `62 55 0D xx`: xx × 100 / 255 % |
| OBD-II PID `52` (ethanol fuel %) | `01 52` | `41 52 xx`: xx × 100 / 255 % |

Which of them a tune fills isn't documented. *Auto* uses the first source that answers above 0 %; a source that doesn't answer is asked again
at once, and while the reading is 0 % every source is checked again every 30 s.
**On a bootmod3 car both answered 0 %** while the flex gauge showed E9-10. The app decodes `550D`
exactly as BMW defines it (one byte, × 100/255), so the DME itself says 0: the tune keeps the sensor's
reading in its own memory, which BM3's app logs. That memory can't be read this way (reading only, no
memory access).

**Tried and ruled out: the rev counter.** bootmod3 shows E% on the tachometer while the cruise control
button is held. Version 0.6 read the engine speed the car sends to the head unit at that moment, and found
it stays the real engine speed. bootmod3 moves only the needle the instrument cluster draws, and no other
engine-speed value reaches the head unit. So it can't be read that way.

**The bootmod3 memory reference** ([`docs/bm3-memory`](docs/bm3-memory/README.md)): what bootmod3's
CustomROM keeps where in the DME's memory, per build. It covers the marker, the control block, the map and
burble fields, and the ethanol candidates found here, each marked confirmed, likely or candidate, with
evidence. It's a JSON file anyone can use (MIT), with a page made from it (`node tools/bm3_table.js`).
Flex Fuel's build list is made from it too.

**Finding E% in bootmod3's memory.** bootmod3 keeps E% in its own memory, at an address it doesn't publish.
Apps that switch bootmod3 maps (Live Adjustments, from *BM3 Live* by ezl0l) know where its **control block**
is for each bootmod3 build. They read bootmod3's marker (`0x807FFE50`) to learn the build, and the map
switch sits at the block's start + 6 (`apps/swc_flex/bm3_blocks.js`, from their MIT-licensed table). Flex
Fuel looks for E% in that block, **only reading**:

1. Set **Read E% from › By hand**, then set it to what your flex gauge shows **now**. If it already does,
   press − then +.
2. 15 s later the app reads bootmod3's marker and its block, 1 KB in reads of at most 64 bytes. Every place
   that reads like your gauge value, stored in any of the usual ways, is a candidate. The Source page shows
   how many.
3. **By itself:** while the app is open it re-reads the candidates every few seconds. After about a minute, if
   **exactly one** place moves like a sensor reading, staying within 2.5 % of your gauge value, the app takes
   it, switches to *Auto* and reads it from then on: no tap, no fill-up. Settings never move. If two or more
   places move, it waits. A fill-up's value, or your pick, decides.
   On the one car tried (2022 G20, build R4C9L8S02) it took `+0x096`: a whole-number E% that flips between 9
   and 10 while driving, as the car's flex reading (about E9-10) does. The owner rates it **high confidence**;
   it isn't yet confirmed through an E85 fill-up (a steady `+0x029` reading 10 is likely a setting).
4. **Or pick it yourself:** the **Find** page lists the candidates, likeliest first, with their value right now.
   They're re-read every few seconds while the app is open: a live value (a sensor's reading wobbles a
   little) is marked, settings never move, and one that strays far from your gauge value during that drive is
   dropped. Tap **Use** on the one that follows your flex gauge. The app switches to *Auto* and reads it from
   then on. Wrong? **Start again** there.
5. Or, after your **next fill-up**, set the new value from the gauge. Only places that followed the change are
   kept. When one place is left, after values at least 3 % apart, that's it: the app switches to *Auto* and
   reads that one address from then on (kept across restarts). **Start again** on the Source page forgets
   it all.

The read-only link allows only bootmod3's marker and the known control blocks
(`kit/readonly-diag.js` `opts.memory`): no other memory, no writes, no sessions. It can fail: the DME may
refuse memory reads from the head unit, your bootmod3 build may not be in the table, or E% may not be kept
in that block. The Source page says which.

**Or set the address yourself.** If bootmod3 gives you the address of its *Flex Ethanol %* channel, set it
in `apps/swc_flex/bm3_ram.js` (`address: '0x…'`, `type: null`) on GitHub and update the app. The Source page
then shows every way its bytes could be a percentage; set `type` to the one that matches your gauge. Better
still, bootmod3 could write E% into the DME's standard ethanol value (`550D` / OBD-II PID 52): *Auto* reads
that with no change at all.

**Not possible: the sensor's own CAN frame.** The kit's ethanol analyser sends E% on CAN (ID `0x0EC`, or
`0x0ED`, byte 0 = %) to the DME. The head unit isn't on that bus: it gets only the signals BMW's gateway
passes on, and apps have no raw CAN access.

When every source answers 0 %, the Ethanol page asks whether your flex gauge shows more, and offers
**Set by hand**. **Read E% from › By hand** is the same choice in Settings. You then set E% to what
your gauge shows: with − and + on the page, or in Settings. The fill-up planner and the history use
it. Set it again after each fill-up, or let the planner's *Ends at* value be your new E% once the
fuel has mixed. The Source page keeps showing what the DME answers, in case a tune update starts
filling one of them.

**Safety.** It only reads. Requests go through the kit's `readonly-diag.js`, which refuses anything
but reading requests before they leave the head unit: no writes, no sessions, and memory reads (UDS `23`)
only inside bootmod3's marker and its known control blocks, at most 64 bytes at a time. It asks only
while its screen is shown, every 5 s by default, and stops at once on *Stop all*.
**Close the app while flashing the DME.** History is kept in the app's data folder only while the
app is open.

---

## Cluster

![The Sport 3D design: polished bezels and rings, panels turned towards the driver, a car model, a ledge along the bottom](docs/cluster-sport-3d.png)

**Sport 3D** draws the Sport layout as a real 3D scene, and is the closest to the reference photo:

- **One 3D layer.** It is a single cluster-render 3D model layer (PROTOCOL.md "Mesh geometry") of about 37 parts,
  over a background layer. It uses 2 of the 64 layers an app may have.
- **What's 3D:**
  - polished bezels and rims;
  - a dished rev counter face with raised ticks, which turn red in the red zone;
  - a domed speed disc;
  - gauges with rings that fill;
  - the side panels, raised and turned towards the driver;
  - a car model, the app's own plain one;
  - a ledge along the bottom.
- **Lighting:** a key light, a fill light and studio reflections, worked out in the shader. This needs no
  reflection-map support from the renderer.
- **Text:** every text and icon is drawn in the scene from a distance-field atlas (`glyphs-sdf.wad`). It stays
  sharp at any size and tilts with its panel. Readouts change by uniforms (no new geometry), as in the flat
  designs.
- **Needle:** one part the renderer turns about z, as the flat needles are turned.
- **Cost:** about 33,000 triangle indices in all, against cluster-render's 393,216 for one layer. It is built in
  a fraction of a second, and about 480 KB of geometry is sent once.
- **Matched to the photo.** The places and sizes are measured off the reference photo. The lettering is lighter
  and narrower, the minor ticks fall every 200 rpm, and the needle runs from the disc's edge to the rim.
  **READY** shows at lower left while the engine runs. The Engine data panel is flat, with recessed gauges.
- **Not tested on a car yet.** The preview draws it as cluster-render describes 3D models: a pose is T · R · S,
  and parts draw in the order they are made. On the car, colours, edge smoothing and how fast it draws may
  differ.

![The Sport design: a large rev counter with the speed and gear inside it, engine power and torque on the left, temperatures on the right](docs/cluster-sport.png)

![The Cockpit design with the phone's map between the dials](docs/cluster-cockpit.png)

![The Cockpit Map design: the map large, small dials in the corners](docs/cluster-cockpit-map.png)

| Classic | Track |
|---|---|
| ![The Classic design](docs/cluster-swc_cluster.png) | ![The Track design](docs/cluster-track.png) |

*Built-in designs on the instrument cluster (1920 × 720), drawn on a computer by `tools/cluster_preview.js`
with the app's own shaders: Sport, Cockpit and Cockpit Map (top, with a made-up map where the phone's map shows),
Classic and Track.
The car's renderer may differ a little in colour.*

Your own gauges on the instrument cluster of an iDrive 7 car, in designs you make yourself (see
[Designs](#designs)): dials, readouts and bars for speed, engine speed, gear, coolant, oil and fuel. It draws
through **cluster-render** (from the
[`robertnisipeanu/idrive-apps`](https://github.com/robertnisipeanu/idrive-apps) source in the MGU Store,
installed with it). It is off until you press **Show on the cluster**, and the factory cluster comes back by
itself when the car data stops, the app stops, or *Stop all* is pressed. Cluster-render draws over the factory
gauges, and the factory warning lights and messages stay on top.

**Why custom gauges lag, and what this app does about it.** The factory cluster gets engine and road speed
straight from the car. A custom cluster gets them later: the head unit receives them about 20 times a second,
and what it draws goes over the car's network to the cluster, whose own GPU draws it. cluster-render also sends
changes only 30 times a second. So:

- **The cluster animates the needles.** Each sample replaces the needle's animation with one from where it is
  to where it should be, over the time until the next sample. The cluster plays it at its own frame rate, so
  the needle moves smoothly however the head unit's timers jitter, and one small message goes per sample,
  never per frame. (*Needles moved by: This app* sets each angle directly instead, to compare.)
- **The needles point ahead.** While the value moves steadily (a pull, braking), the needle aims where it will
  be when the animation ends plus the **look-ahead** (50 ms by default). That makes up for the delay. Idle
  jitter isn't amplified, and the prediction is clamped.
- **Little for the cluster's GPU to do.** One small shader per piece, each with a fixed amount of work per
  pixel: a whole dial (face, ticks, numbers, red zone) is one shader. The only picture is the glyph atlas,
  sent once (0.6 MB); after that about 5 KB/s while driving (one small message per needle per sample), well
  inside cluster-render's budget (2000 KB/s or more).

**Tuning the look-ahead.** Set the cluster's centre area to the map view, then turn on **Latency test** on the
Tuning page. It shows one rev counter, on the factory scale, in the map window between the factory dials. Film
both while revving, at 240 fps if your phone can, and compare frame by frame. If this needle trails the factory
one, raise the look-ahead; if it runs ahead, lower it. The Tuning page shows how often the samples come.

**Speedometer.** The car sends its true speed, and factory speedometers read a little high (the law requires
that they never read low). So by default this one shows **true × 1.03 + 1 km/h**: never below the true speed,
and within ECE R39's limit (110 % + 4 km/h). Check it against the factory speedometer and pick *Higher* or
*The true speed* in Settings if needed.

**Settings:** unit (km/h or mph), speedometer scale (260 / 330 km/h, 160 / 200 mph), rev counter scale
(6000-9000 rpm) and red zone (used by dials set to *auto*), fuel tank size, look-ahead, needle drive, and the
layout (the design chosen, or the latency test). The design is picked on the app's **Design** page.

### The phone's map (Maps on cluster)

[Maps on cluster](https://github.com/robertnisipeanu/idrive-apps) (CarPlay or Android Auto's map on the
cluster) still works with these designs:

- A design with a **map window** (Cockpit has one) shows the map in it: the app asks cluster-render to host the
  map there ("hosting from layers"), cluster-render draws it under the design, the background is cut out over it
  once it shows, and its edges fade into the design. Readouts or dials placed after the window draw over it.
  Until the map shows (Maps on cluster not installed, no route app on the phone), the window is filled.
- A design **without** one covers the place the map would show, so the app tells Maps on cluster to draw
  nothing ("hidden" host), which saves its work; turning the design off gives the map back at once.
- A design on the **map window only** (Centre Minimal, the latency test) takes the map's place: use one of the
  others while you want the map.

The app's Cluster page says which of these applies (*Phone map*). Needs cluster-render 0.8.14 or newer (the
app requires 0.8.15), and a waze-on-cluster that follows hosts (robertnisipeanu's does). Not tested on a car
yet.

### Detailed designs: artwork

| Circuit | Tri-dial |
|---|---|
| ![The Circuit design: one large rev counter with the speed inside, a trip panel, power and torque rings, shift lights](docs/cluster-circuit.png) | ![The Tri-dial design: a speedometer, a yellow rev counter in the middle, a vehicle-data dial](docs/cluster-tri-dial.png) |

*Previewed on a computer (`tools/cluster_preview.js`), artwork decoded from its compressed form as the cluster's
GPU will. Both laid out after photos of factory clusters, drawn with this app's own artwork and font only: no
carmaker's name, logo, badge or typeface. Every number on them is live.*

cluster-render gives an app 64 layers, and every gauge piece is one or more (a dial four), which is why detailed
designs ran out: Sport used all 60 the app allows. **Artwork** pieces cost no layer of their own:

- **Path:** any SVG path (`M L H V C S Q T A Z`, absolute or relative): filled (one colour, or a gradient: linear
  at an angle, or radial), outlined, with a glow, holes by the even-odd rule. Curves stay smooth; edges are
  anti-aliased exactly.
- **Label:** text in any size from the app's distance-field glyphs (sharp at any size), any colour, slant,
  spacing, weight and glow. Icons are labels too.
- **Picture:** your own PNG (or any picture the designer can read, saved as PNG in the design file), scaled to its
  box.

Each **run** of artwork pieces, one after another in the list, is drawn into one picture
(`apps/swc_cluster/art2d.js`) when the design is chosen, compressed to ETC2 (`etc2.js`, 1 byte a pixel: a whole
1920 × 720 picture is 1.3 MB of cluster-render's 16 MB), kept on the head unit (the next start shows it at once)
and sent once, as one layer. So a design can have up to 400 pieces, hundreds of them artwork, in at most 8
pictures. What moves (needles, readouts, bars, arcs) stays a layer of its own on top or underneath, as the list
says. Drawing happens in steps with pauses between them, so the needles never wait; a full-screen picture takes a
few seconds the first time. Should the cluster ever refuse the compressed picture, it is sent uncompressed at half
size instead (and the Design page's log says so). The compression follows cluster-render's own ETC2 tool (its
blocks decode exactly as that tool's do, `tests/test_cluster.js`).

- **Circuit:** measured off its photo: one large rev counter scaled 1 to 10 (as the photo; ticks every 200), with
  a brushed face and silver rim, the speed, unit and gear in a black disc inside a grey ring, red from your *Red
  from* setting (set it to 8600 for exactly the photo's red block; 7000 suits a B58), and shift lights that turn
  green then orange in wide blocks behind the numbers as the revs climb; *Driving data* on the left (the time by a
  stopwatch, range, fuel, engine state, the odometer in a red-edged box, thin separators); power and torque in
  dark wells with knurled rings and red arcs on the right; a floor grid in perspective; the dark bottom strip with
  slanted ends over the dial's foot, segmented oil and coolant bars, the time and outside temperature. Where the
  photo shows lap times, a song or phone signal, which the car doesn't report, it shows live values instead. 30
  layers.
- **Tri-dial:** measured off its photo: a speedometer to 300 (fine ticks, thin numbers, a short red needle near
  the rim; odometer, range, time and outside temperature in it) on the left; the yellow rev counter in the middle
  with fine circular lines, olive numbers with 7 and 8 in red, red ticks from 7, white ticks round the rim, a
  black centre with the speed in a yellow box over a honeycomb band, *km/h* between two lines, the gear in a
  white-edged box below; a vehicle dial on the right (a coolant arc, a *Vehicle* header with its red line,
  coolant, oil, fuel, torque and power bars with their values after them, and a fuel arc with the range). 30
  layers.

`tools/make_designs.js` writes both (their tick rings, textures and number positions are computed).

### Designs

![The Cluster designer](docs/designer.png)

**The Cluster designer** makes designs: [open it](https://claude.ai/artifact/FHgDoapEVKZUC5jGs4VdrK) (a private
page of yours; share it from its page), or open `docs/designer.html` from this repository in a browser. It runs
the app's own theme code and shaders, so what it shows is what the cluster draws.

- **Start from** a built-in design (Circuit, Tri-dial, Sport, Classic, Cockpit, Cockpit Map, Track, Centre Minimal) or a blank one.
- **Draws on** the whole cluster (over the factory gauges) or the map window only (1088 × 480 in the middle,
  the factory dials stay; the cluster needs the map view).
- **Pieces:** dials (speed, engine speed, coolant, oil, fuel, torque, power in kW or hp: scale, angles, colours,
  ticks, numbers (from any value, upright or slanted), red zone (and red ticks in it), needle with glow and a
  start ring, cap), readouts (speed, engine speed, gear, unit, temperatures, outside temperature, fuel, range,
  odometer, clock, torque, power, or your own text: fixed-width or proportional letters, slant, CAPITALS, or as a
  percentage), icons (oil, coolant, fuel, gearbox, Bluetooth, phone, battery, arrows, warning: the app's own
  drawings), bars (across or upright, one band or segments, straight or bent), arc gauges (one band or segments),
  shapes (panels, discs and a plain car seen from above: fill or gradient, border, rounded corners, fading ends)
  and a map window. Click a piece to change it; drag to move, arrow keys nudge; later pieces draw on top.
- **Artwork:** **+ Path**, **+ Label** and **+ Picture…** add artwork. **Import SVG…** turns a drawing from Inkscape,
  Figma or Illustrator into artwork: paths, rectangles, circles, ellipses, lines and polygons (with their
  groups' moves, turns and scales, kept as curves), fills and outlines with their opacity, gradients (as two
  colours), text and pictures inside the file, fitted into the cluster. **Make artwork** turns the chosen shape,
  fixed text or icon into artwork; **Make all decoration artwork** does it for the whole design and moves the
  artwork together where nothing else is in the way, so it makes few pictures (Sport: 31 pieces, 60 layers down to
  36, the same look).
- **Reference picture…** lays a photo of the look you want over the cluster, see-through, placed and sized in
  the cluster's pixels, to line pieces up with exactly. It stays on the page, never in the design.
- **Cockpit** and **Cockpit Map** follow the conventions of a virtual cockpit's classic and map views: black
  scales, white numerals and thin red glowing needles; the rev counter on the left (gear in its centre), the
  speedometer on the right (digital speed in its centre); segmented coolant and fuel gauges on the bottom edges;
  outside temperature, time and mileage along the bottom; the phone's map between the dials, or large behind
  smaller dials. They are drawn by this app's own shaders and font: no carmaker's name, logo, typeface or
  artwork.
- **Sport 3D** is built into the app (`apps/swc_cluster/scene3d.js`, `m3d.js`, `shaders3d.js`). The designer
  shows and edits its flat version. A design saved from the designer is flat.
- **Sport** follows the layout of a virtual cockpit's sport view: one large rev counter in the middle (1 at the
  left, numerals in the ring, a red block behind the last ones, a red needle from the inner disc to the rim) with
  the speed and gear in the disc; an *Engine data* panel with power and torque ring gauges on the left; a
  *Vehicle data* panel on the right with oil, coolant, fuel and range around the middle (the car sends no tyre
  pressures the app can read); segmented coolant (50–130 °C) and fuel (R–1/1) gauges at the edges; odometer and
  range along the top; oil and coolant bars, the time and outside temperature along the bottom; slanted
  numerals, red ticks in the red, a plain car between the readings, icons by the values. Power and torque show
  as a percentage of your engine's most: set *Engine's most power* and *Engine's most torque* in the app. Set
  *Rev counter up to* 10000 for a scale to 10. Power is worked out from the engine's torque (FES) and speed: P = T · n / 9549. Same rule: this
  app's own shaders and font, no carmaker's name, badge, typeface or artwork.
- **Pretend car:** sliders for the values, the unit and scales, *Map running* (a made-up map in the window),
  and a demo drive.
- It tells you what it had to fix, and keeps you within cluster-render's limits (400 pieces, 60 layers, 8
  pictures of artwork), and shows how many layers and pictures the design uses.

**Putting a design on the car:** press **Copy** (or **Download .json**), then on GitHub open
`apps/swc_cluster/themes/` on `main`, **Add file › Create new file**, name it `my-design.json` (letters,
digits and dashes) and paste (or **Upload files**), and commit. Update Cluster in the MGU Store, and pick the
design on the app's Design page. A design file is short JSON; `apps/swc_cluster/theme.js` lists every field,
its default and its range. Anything wrong in a file is fixed when it's drawn (a bad colour gets the default, a
number is clamped, an unknown piece is left out) and listed on the Design page; nothing in a file can stop the
app.

**Not tested on a car yet.** Checked on a computer only: the predictor and needles, when the layout shows and
goes, the theme checks, every built-in design against cluster-render's limits, the real cluster-render client
against a fake service (`tests/test_cluster.js`), the designer in Chromium (`tools/test_designer.js`), and
the pictures above. To check on the car: that it shows and goes as it
should, the needles against the factory ones (latency test), the speedometer reading, and that the factory
warnings stay on top.

**Development.** `tools/make_cluster_art.js` draws the glyph atlas (DejaVu Sans Bold) into
`apps/swc_cluster/glyphs.wad`; `tools/cluster_preview.js out.png [full|test] [rpm] [km/h] [gear] [fuel]
[coolant] [design=<id>] [setting=value ...]` draws a design; `tools/build_designer.js` builds
`docs/designer.html` from `tools/designer/` and the app's code (run it after changing them: a test fails
while it's out of date); `tools/test_designer.js` checks the designer in Chromium. The preview, art and
designer tests need Playwright with Chromium (development only).

## Task Manager

![Task Manager in the live emulator, on sample data](docs/emulator-swc_tasks.png)

*Task Manager in the live emulator, on made-up sample data (the names are not the head unit's).*

What uses the head unit's processor and memory, to find out what would be worth turning off (a satellite
radio you don't use, an app that runs in the background) before turning anything off. Four pages:

- **Overview:** the processor in use now and over the last minutes, each core, memory used and available,
  load, how long the head unit has been running, the busiest services now, and what this app's own looking
  costs.
- **Processes:** every process with its CPU now, its **average** while watched, its **peak**, and its memory.
  Sort by any of them; **Freeze** stops the list moving while you read it. A row opens the process: its
  service, user, threads, command line, how long it has run, and its CPU since you opened it.
- **Services:** the same per thing you could turn off as a whole: a **systemd service**, an **app** of the
  app platform (they all run under `oapcontroller`, each as its own user, named from the platform's
  `uids.txt` or the app's `package.json` where this app may read them), or the **kernel**'s own threads. A
  service keeps the CPU of its processes that have ended.
- **Report:** the busiest services and processes over the time watched. **Show as QR codes**: each code is
  plain text a phone's camera reads (no decoder needed), to photograph and send. **Save to a file**: in the
  app's data folder (`/var/opt/public/oap/oap_<uid>/data/report-<date>.txt`).

![The Services page, sorted by average](docs/emulator-swc_tasks-services.png)

**Percentages are of the whole processor**, all its cores together: a process using one core of four in
full shows 25 %. *Now* is since the look before; *average* since the app first saw it (or since **Reset**);
*peak* the highest *now*.

**Watching while you use the car.** It looks every 2 s (setting *Look every*) while its screen is shown,
and by default for 10 minutes after it closes (setting *Keep watching after the screen closes*: off, 10, 30,
60 minutes or until the head unit restarts). Open it, then use navigation, the radio, CarPlay and so on, and
come back: the averages cover all of it. One look reads `/proc/<pid>/stat` for every process (the rest of a
process's details once); the Overview shows what that costs on your head unit.

**Read only.** It reads `/proc` and nothing else (`apps/swc_tasks/procfs.js`): it never stops, pauses or
slows down a process, and sends nothing to the car. If the head unit hides other users' processes from apps
(`/proc` mounted with `hidepid`), only this app's own show, and the Overview says so.

**Not run on a car yet.** Checked on a computer's `/proc` and against a made-up one (`tests/test_tasks.js`).
On the car, check that other processes are visible, and that apps are named (else they show as
`app <uid>`).

## Karaoke

![Karaoke's Lyrics page, previewed on a computer with its demo song](docs/preview-swc_karaoke.png)

*The Lyrics page, previewed on a computer with the app's own made-up demo song.*

The words of the song that plays, line by line, in time with it. Three pages:

- **Lyrics:** the line being sung, big (a long one on two lines), with a bar for how far into it the song is;
  the line before, dimmed, and the next two. Before the first line, a countdown.
- **Song:** what the car says is playing (title, artist, album, length, position, playing or paused), every
  value it sent as it sent it, where the lyrics came from, and whether the head unit reached the internet.
- **Services:** the head unit's media services from its interface catalog, with their fields. This is for
  finding the song's details if the first guess doesn't answer. Scroll it with a finger or the controller.

**The song** comes from the head unit's media state (`HmiMediaState.playerMetadata`, instance `HMI_CID`),
read only. Its layout isn't documented, so `nowplaying.js` takes whatever it sends apart and picks the title,
artist, album, length, position and play state by the names they come under. An install on a car without it
still works: the demo song plays, and the Services page shows what else there is.

**The lyrics** come from [LRCLIB](https://lrclib.net), a free, open database of synced lyrics (no account or
key). One request per song, with only its title, artist, album and length; then the lyrics are kept on the
head unit. Synced lyrics show line by line; plain ones (no times) are spread over the song and marked
*timing approximate*. A song LRCLIB doesn't have is asked about again after a day. No lyrics are kept in this
repository: the demo song's words are written for the app, and the tests use made-up lines.

**Timing.** From the position the car gives, if it gives one; else counted from when the song started.
**Lyrics earlier** and **Lyrics later** (bar buttons) move them by 0.5 s for this song, and **Song restarted**
starts the count again.

**Parked only** (setting, on by default): while the car moves, only the song's title shows, not the lyrics.
Speed comes from `Vehicle2.statusCarSpeed2`, as in the kit's games.

**Internet from your phone.** The head unit doesn't let apps out to the internet by itself, and Android Auto
and CarPlay don't share the phone's internet with it. The MGU Store's **Internet uplink** (mgu-uplink) does,
for the apps that ask for it. Karaoke asks (`"internet": true` in its `app.json`, which the build writes into
its package as `"mguInternet": true`). Once the uplink is installed (the Store: its *Internet uplink* row),
connect one of these:

- **Your phone's hotspot over Wi-Fi:** turn the hotspot on, then in the Store go to Settings → **Wi-Fi**,
  **Use Wi-Fi**, and join it. Wireless Android Auto and CarPlay keep working beside it.
- **An Android phone over USB:** plug it in and turn on Settings → Network → Hotspot & tethering →
  **USB tethering**. While the phone tethers, it isn't an Android Auto device on that cable, so use this with
  wireless Android Auto, or not at all with wired.
- **An iPhone** with Personal Hotspot on (tap **Trust**), or a USB LTE stick.

The Store shows *Online* once connected. Karaoke's **Song** page shows the uplink (*Uplink*: online and over
what) and whether LRCLIB answered (*Internet*). Only Karaoke and the Store's updater go out this way, not the
rest of the head unit. Karaoke looks lrclib.net up through the uplink's DNS servers (from the lease it gets,
`data/uplink.json`), because the head unit's own lookup doesn't reach the internet.

**Not run on a car yet.** Two things only a car can answer, and both show on the **Song** page:

1. **Does the head unit give the song's details?** *Media state* should say *answering*, and the right panel
   lists what it sent. If it says *not available*, or the title stays empty, open **Services** and photograph
   the list: the song is in one of those services under another name.
2. **Does the internet get through?** With the uplink online (*Uplink* says *online*), *Internet* should
   say *reached LRCLIB* after the first song. If it says *not reached*, photograph the page: the reason is on
   it.

---

## How iDrive 7 apps work (from the reference repositories)

| Repository | What it is | What to take from it |
|---|---|---|
| [cauliflowermossgrape/idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps) | the **app kit** (MIT): runtime, build, emulator, GPU renderer `mgu-renderd`, controller gate; 15 apps | **the base to build on**; README sections 6 and 7 are the developer guide |
| [hexlay/idrive7-system-monitor](https://github.com/hexlay/idrive7-system-monitor) | one app (System Monitor) in its own repository, on a copy of that kit | **the layout to copy**: `apps/`, a vendored `kit/` and `mgu-repo.json` |
| [robertnisipeanu/mgu-store](https://github.com/robertnisipeanu/mgu-store) | the Store on the car: sources, updater, deploy tool, renderer | `docs/PUBLISHING.md`: how the Store reads a repository |
| [robertnisipeanu/idrive-apps](https://github.com/robertnisipeanu/idrive-apps) | Maps on cluster (CarPlay/Android Auto map on the instrument cluster) | native C++ tools, `cluster-render`, release/catalog tooling |
| [IterioDev/car-apps](https://github.com/IterioDev/car-apps) | apps plus root **tools** (Comfort, Overlays, Turn View...), mostly iDrive 8 | how apps pair with native tools (`component.json`, systemd units) |

### The pieces

```
 your repo (source only)                    the car
 ─────────────────────────                  ──────────────────────────────────────────────
 apps/<id>/app.json   ──► MGU Store reads ──► builds with kit/tools/build.py + the car's own oap-sdk
 apps/<id>/main.js        mgu-repo.json       ──► BMW app platform (OAP, Node 8) runs main.js
 kit/ (runtime, build)                        ──► the app draws through mgu-renderd (GPU, 60 fps)
```

- **An app is two files:** `apps/<id>/app.json` (what it is: id, signals, screens,
  settings) and `main.js` (what it does). `build.py` generates the BMW package around them
  (RHMI layout, entry point, icon, the 33 locale tables, manifest, permissions).
- **BMW's `oap-sdk` is never committed.** It's proprietary. You extract it from your own
  head unit (`kit/tools/extract_sdk.js`), and the Store builds on the car using the car's copy.
  A `.mgu` you build yourself contains the SDK: keep it for your own car.
- **Runtime is Node 8 on the car** (8.9.4 / 8.16.2). Avoid syntax newer than that: no
  `?.`, `??`, class fields or top-level `await`. `async`/`await` works.
- **Drawing:** a 1600 x 520 canvas per frame (`ctx.canvas`). Page content goes between
  `G.TOP` (44) and `G.BOTTOM` (512). Templates in `kit/runtime/gauges.js`: `panel`, `radial`,
  `bar`, `chart`, `table`, `stat`, `gear`, `shiftLights`, `gmeter`, ...
- **Signals** come over SOME/IP. Declare each one in `app.json`: `r` = read once (needs a
  getter), `s` = subscribe, `w` = write. Mark nice-to-have ones `"_optional"` so a car
  without them can still install the app. `kit/car.js` gives you `rpm`, `speed`, `gLong`,
  `gLat`, `coolant`, `oil`, `gear` and `torque` in real units, and switches to a simulated
  drive when the car sends nothing for 5 s.

### Common signals (scaling as `car.js` applies it)

| Value | Interface · field | Scaling |
|---|---|---|
| Engine speed | `vehicle.CDS` · `statusEngineSpeed2` | × 0.25 rpm |
| Vehicle speed | `vehicle.Vehicle2` · `statusCarSpeed2` | × 0.015625 km/h |
| Coolant / oil temp | `vehicle.CDS` · `statusEngineTemperature` | × 1 − 48 °C |
| Long. / lat. accel | `vehicle.CDS2` · `status{Longitudinal,Lateral}AccelerationMassCenter` | × 0.002 − 65 m/s² |
| Gear | `vehicle.VehicleInformation` · `statusGearboxDrive` | R = 1, N/P = 2, 1st = 3 … |
| Engine torque | `drivingexcitement.FES` · `statusActualValueTorque2` | × 0.5 − 1023.5 Nm, raw 4095 = invalid |

Interface names are prefixed `de.bmw.infotainment.` (Gear's is `de.bmw.infrastructure.`).
There are many more (boost, steering angle, wheel speeds, pedals, TPMS, the battery).
Explore them with `kit/tools/sigdoc.py` against your unit's catalog
(`reference/someip-interfaces.json`, copied from the car, never committed).

### Rules the Store enforces

- **Unique id with your own prefix.** This repository uses `swc_`. BMW's ids (`store`,
  `x_call`, ...) can hide tiles.
- **Unique 4-character `loggingId`.** Already taken: `OA93`–`OA9F`, `OAA0`, `OAA2`, `OAA4`,
  `OASM`, `STOR`, `WOCA`. This repository uses `OANx`.
- **`"mguHmi": ["ID7"]`** (or `["ID7", "ID8"]` once the app is tested on iDrive 8).
- **Native programs ship as tools** (`component.json`), not inside an app.
- **Safety:** games and anything distracting get a `parkedOnly` setting, on by default
  (`require('./kit/parked')`). Never write to car signals (`w`) or run diagnostics while
  driving unless that is the whole point and it has been tested.
- **Apps must never exit on their own.** The platform treats it as a crash and can hide
  the app. Never `kill` an app process on the car; use `systemctl restart oapcontroller`.

---

## Development workflow

You need only Python 3.6+ and Node.js 14+; no npm packages, no Docker.

```sh
node kit/tools/emu.js swc_flex                       # live emulator -> http://localhost:8077
python3 kit/tools/build.py swc_flex --preview-only   # offline build, no SDK (not installable)
node kit/tools/preview.js dist/swc_flex out wait=8 render                       # a PNG of the screen
node kit/tools/preview.js dist/swc_flex out wait=6 render --set theme=ice       # ...with a setting

# with oap-sdk extracted from your car:
scp root@<unit>:'/usr/lib/oap-mainapp/preinstalled_apps/x_call@*.tgz' .
mkdir x_call && tar xzf x_call@*.tgz -C x_call
node kit/tools/extract_sdk.js x_call/javascript/app.js  # writes ./oap-sdk/
python3 kit/tools/build.py swc_flex                     # -> dist/swc_flex@<version>.mgu
```

In the emulator: mouse = touch, the wheel or `[` `]` turns the knob, `Enter` presses it, the
arrow keys push it, `Backspace` is BACK. The side panel feeds a demo drive or manual signal
sliders, and lets you change the settings live. Save a file under `apps/<id>/` and the app is
rebuilt and restarted in about a second. Without `oap-sdk/` the emulator builds an offline
preview (the local change in `kit/UPSTREAM`); upstream it needs the SDK.

**Install on the car through the Store:** MGU Store > Sources > Add source >
`StepwiseCord804/Idrive_7_new_apps`, channel **branch `main`**. The head unit builds each app itself
from the repository (with the car's own SDK), and every commit to `main` that changes an app or the
kit files it uses shows up as an update. Also install `idrive7-renderd`
(and `mgu-inputgate` if the app grabs the controller) from `cauliflowermossgrape/idrive7-apps`.

---

## Tests

```sh
node tests/test_apps.js               # every app in apps/ (or name one: node tests/test_apps.js swc_flex)
node tests/test_flex.js               # Flex Fuel's logic against a fake DME, the fill-up maths, the history
node tests/test_cluster.js            # Cluster: predictor, needles, when it shows, artwork (drawing, ETC2, cache), the client against a fake cluster-render
node tests/test_tasks.js              # Task Manager: reading /proc, CPU now / average / peak per process and service, against a made-up /proc
node tests/test_karaoke.js            # Karaoke: LRC, the song's clock, the media state's picks, LRCLIB (a stand-in) and the cache
```

For each app it checks `app.json` (id and prefix, a free `loggingId`, version, `mguHmi`, the
licence, settings' defaults), that its JavaScript parses, that it builds as an offline preview
with `LICENSE` and `LICENSE.MIT` in the package, and that it starts on the stubbed head unit with
demo data and draws a frame without crashing. Run it on **Node 8** too (the head unit's Node):
that catches syntax the car can't run, such as `?.` and `??`.

CI (`.github/workflows/tests.yml`) runs it on Node 8.9.4, 8.16.2 and 22, plus the kit's own
tests that don't depend on upstream's apps. The kit's other `kit/tools/test_*` files test
upstream apps (Redline, G-Force, Fault Scanner...) that aren't in this repository, so they fail
here with "Cannot find module 'apps/...'". That's expected.

## Next steps

1. **Try the apps on the car:** Flex Fuel (ignition on, its Source page), Cluster (with cluster-render
   from `robertnisipeanu/idrive-apps`; the latency test to tune the look-ahead), Task Manager (its
   Report page after a drive) and Karaoke (its Song page with a song playing).
2. **A new app**: a folder `apps/swc_<name>/` with `app.json` and `main.js` (section 6 of the
   [kit's README](https://github.com/cauliflowermossgrape/idrive7-apps#6-writing-your-own-app) has a
   minimal example), a new `id`, `title`,
   `loggingId` (`OAN6`, ...) and its own `icon.png` (`node kit/tools/make_icon.js <glyph> apps/<id>/icon.png`:
   the car's build doesn't download the icon tool).
3. **Extract `oap-sdk` from your car** and build an installable package, or add this repository
   as a Store source and let the car build it.
4. **Updating the kit:** copy `kit/` and `deploy/` again from a newer upstream commit, then
   apply the changes listed in `kit/UPSTREAM` again, and run the tests.

## Licence

This repository's own code (`apps/`, `tests/`) is **GPL-3.0-or-later** (`LICENSE`), except **Flex Fuel**
(`apps/swc_flex`), which is **MIT** (`apps/swc_flex/LICENSE`, also offered to cauliflowermossgrape/idrive7-apps),
and the bootmod3 memory reference (`docs/bm3-memory`, MIT). Each app package carries its own app's licence.
Anything distributed that is built from it must also be open source under the GPL.

Copied parts keep their licences:

- `kit/` and `deploy/`: **MIT**, by cauliflowermossgrape and contributors (`LICENSE.MIT`).
- Except `kit/renderd` (the GPU renderer, mgu-render by Robert Nisipeanu and IterioDev) and the
  emulator's draw engine (`kit/emu/wasm`, `kit/emu/web/gfx`): **GPL-3.0-or-later**, with their
  own licence files. The controller gate `kit/renderd/inputgate` is MIT.

- `apps/swc_cluster/cluster_render_client.js`: cluster-render's client by Robert Nisipeanu, copied unchanged,
  **MPL-2.0** (`LICENSES/MPL-2.0.txt`; `apps/swc_cluster/NOTICE` says where it's from).
- Cluster's glyph atlas is drawn with DejaVu Sans (Bitstream Vera licence), named in the same NOTICE.

Every app package carries `LICENSE` and `LICENSE.MIT`, because it contains the kit runtime.

Not affiliated with or endorsed by BMW AG.
