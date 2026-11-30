# bootmod3 CustomROM: what it keeps in the DME's memory

An unofficial, community reference of where bootmod3 (ProTuning Freaks) CustomROM keeps its own values in a BMW DME's memory, from read-only observation on cars and from published community code. Not affiliated with or endorsed by bootmod3. Addresses differ per bootmod3 build and can move with updates: check the build (marker) before using any of them. Reading memory (UDS 23) is what this table is for; writing it changes how the engine runs and is at your own risk.

**Data:** [`bm3-memory.json`](bm3-memory.json) (this page is made from it: `node tools/bm3_table.js`).  
**License:** MIT (see LICENSE in this folder): the layouts and the map / burble fields come from "BM3 Live" by ezl0l (idrive7-apps PR #29) as kept in cauliflowermossgrape/idrive7-apps (MIT License, Copyright (c) 2026 cauliflowermossgrape).

## Finding your build

bootmod3 keeps a marker at **`0x807FFE50`** (255 bytes): "BM3_" + a binary block + "~|~" (at byte 68, or 84 on some MG1 builds) + "_"s + "#" + the build token (e.g. R4C9L8S02KTYZ1: the build R4C9L8S02 + 5 characters) + NUL. S58: "#" at byte 101, then build (9) + 5 + "_" + chassis.

Read it with `23 14 80 7F FE 50 <n>, in pieces of 64 bytes or less if refused (some DMEs refuse long reads)`. The build token's first characters name the layout below.

| Control block | DME | Builds |
|---|---|---|
| `0xD001D000` | MEVD17 | `011000` `017000` |
| `0xD0016000` | MEVD17 | `020000` `020001` |
| `0xD001A000` | MEVD17 | `010000` |
| `0x60038000` | MG1 | `F4C900001` `F4C9G5700` `F4C9G5701` `F4C9G5702` `F4C9G5704` `F4C9G5900` `F4C9G5901` `F4C9G5902` `F4C9G5904` `F4C9G5F00` `F4C9G5F01` `F4C9G5F02` `F4C9G5F04` `F4C9G5H00` `F4C9G5H01` `F4C9G5H02` `F4C9G5H04` `F4C9L8A00` `F4C9L8A01` `F4C9L8A02` `F4C9L8A04` `F4C9L8C00` `F4C9L8C01` `F4C9L8C02` `F4C9L8C04` `F4C9L8E00` `F4C9L8E01` `F4C9L8E02` `F4C9L8E04` `F4C9L8G00` `F4C9L8G01` `F4C9L8G02` `F4C9L8G03` `F4C9L8G04` `F4C9L8G06` `F4C9L8J00` `F4C9L8J01` `F4C9L8J02` `F4C9L8J04` `F4C9L8N01` `F4C9L8N02` `F4C9L8N04` `F4C9L8R02` `F4C9L8R03` `F4C9L8R04` `F4C9L8R05` `R4C920000` `R4C920001` `R4C920002` `R4C9A0000` `R4C9F4K00` `R4C9F4K02` `R4C9F4N00` `R4C9F4N02` `R4C9F4P00` `R4C9F4P01` `R4C9F4P02` `R4C9F4P03` `R4C9H5K00` `R4C9H5K02` `R4C9H5N00` `R4C9H5N02` `R4C9H5P00` `R4C9H5P01` `R4C9H5P02` `R4C9H5P03` `R4C9H5S00` `R4C9H5S02` `R4C9H5V00` `R4C9H5V02` `R4C9H5W02` `R4C9H6K00` `R4C9H6K02` `R4C9H6N00` `R4C9H6N02` `R4C9H6P00` `R4C9H6P01` `R4C9H6P02` `R4C9H6P03` `R4C9H6S00` `R4C9H6S02` `R4C9H6V00` `R4C9H6V02` `R4C9H6W02` `R4C9J7100` `R4C9J7102` `R4C9J7500` `R4C9J7501` `R4C9J7502` `R4C9J7503` `R4C9J7504` `R4C9J7505` `R4C9J7900` `R4C9J7902` `R4C9J7A00` `R4C9J7A02` `R4C9J7N00` `R4C9J7N02` `R4C9J7P00` `R4C9J7P01` `R4C9J7P02` `R4C9J7P03` `R4C9J7S00` `R4C9J7S02` `R4C9J7V00` `R4C9J7V02` `R4C9J7W02` `R4C9L8100` `R4C9L8102` `R4C9L8500` `R4C9L8502` `R4C9L8700` `R4C9L8702` `R4C9L8N00` `R4C9L8N02` `R4C9L8P00` `R4C9L8P01` `R4C9L8P02` `R4C9L8P03` `R4C9L8P04` `R4C9L8P05` `R4C9L8S00` `R4C9L8S02` `R4C9L8V00` `R4C9L8V02` `R4C9L8W02` |
| `0x4005E000` | MG1 | `R0C9J9004` `R1C900000` `R1C900001` `R1C900002` `R1C9JD004` |
| `0x50038000` | MG1 | `F4C9G5705` `F4C9G5905` `F4C9G5F05` `F4C9G5H05` `F4C9L8A05` `F4C9L8C05` `F4C9L8E05` `F4C9L8G05` `F4C9L8J05` `F4C9L8N05` `F4C9L8R06` `F4C9L8R07` `F4C9L8Y04` `F4C9L8Y05` |

## Fields

Offsets are from the control block. **confirmed**: used by published code on cars, or seen to follow the value it is named for; **likely**: its value fits the name on at least one car, not yet seen to follow it; **candidate**: one of several places that could be it: needs a change (a fill-up, a map switch) to tell.

| Offset | Size | Type | Name | Unit | DME | Status | Seen | Source |
|---|---|---|---|---|---|---|---|---|
| `+0x006` | 1 | u8 | Active map slot (Map switching writes [slot, 0x01] here (0x006 and 0x007), then reads 0x006 back.) | map - 1 (0 = map 1 .. 3 = map 4) | MEVD17, MG1 | confirmed |  | BM3 Live (ezl0l), Live Adjustments |
| `+0x007` | 1 | u8 | Map switch request (Written as 0x01 with the slot.) | 1 = switch to the slot at 0x006 | MEVD17, MG1 | confirmed |  | BM3 Live (ezl0l), Live Adjustments |
| `+0x029` | 1 | u8 | unknown (reads 10) | % | MG1 | candidate | R4C9L8S02: a steady 10 on the same car (matched bootmod3's Flex Ethanol % (Main) at the time, but never moved); likely a setting, not the ethanol value | Flex Fuel app (this repository), read-only |
| `+0x032` | 2 | u16 / 100 | unknown (reads like an ethanol %) | %? | MG1 | candidate | R4C9L8S02: 9.20 (920) on the same car; steady; the same value as 0x07A | Flex Fuel app (this repository), read-only |
| `+0x039` | 1 | u8 | Flex fuel temperature? | °C | MG1 | likely | R4C9L8S02: 27 while the Flex Fuel Kit app showed about 80 °F (27 °C) | Flex Fuel app (this repository), read-only |
| `+0x07A` | 2 | u16 / 100 | unknown (reads like an ethanol %) | %? | MG1 | candidate | R4C9L8S02: 9.20 (920), the same as 0x032; steady | Flex Fuel app (this repository), read-only |
| `+0x096` | 1 | u8 | Flex Ethanol % (Main) | % | MG1 | likely | R4C9L8S02: E% as a whole number: flips between 9 and 10 while driving, as the car's flex fuel reading (about E9-10) does; the car's owner rates it high confidence. Not yet seen to follow an E85 fill-up (then: confirmed) | Flex Fuel app (this repository), read-only |
| `+0x099` | 1 | u8 | Burbles on | 0 off, 1 on | MEVD17, MG1 | confirmed |  | BM3 Live (ezl0l), Live Adjustments |
| `+0x100` | 24 | s8[24] | Burble timing table (KF_DZWMIN_SPORT_SOT) | raw = -(aggression x 2): aggression 0-12 in 0.5 steps | MG1 | confirmed |  | BM3 Live (ezl0l), Live Adjustments |
| `+0x116` | 24 | s8[24] | Burble timing table (KF_DZWMIN_SPORT_SOT) | raw = -(aggression x 2) | MEVD17 | confirmed |  | BM3 Live (ezl0l), Live Adjustments |

## Adding what you found

1. Read only (UDS `23`). Note your build (the marker's token), your car and DME, the offset, the bytes and what
   bootmod3's app showed at the same moment (its *Active channels list* has the channel names).
2. A field is **confirmed** once it follows the value it's named for through a change: a fill-up for ethanol, a map
   switch for the map, warming up for temperatures. Until then it is **likely** or a **candidate**.
3. Edit `bm3-memory.json` (a new layout, or a field with `builds`, `seen` and `source`), run
   `node tools/bm3_table.js`, and open a pull request. `node tests/test_flex.js` checks the file.

Flex Fuel (`apps/swc_flex`) reads the marker and these blocks to find a car's ethanol value, read-only: its Find
page shows the build, the block and the places that match.
