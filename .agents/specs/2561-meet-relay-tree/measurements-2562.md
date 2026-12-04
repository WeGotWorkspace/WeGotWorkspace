# Relay tree measurements (#2562)

Results of `packages/apps/e2e/meet-relay-tree-measure.spec.ts`, taken on 2026-12-04 while
building issue #2562. The tables are the spec's printed output. Columns: upload in kbps, encode
time in ms per second, viewer picture heights in pixels, and freezes and fallbacks summed over
all viewers.

## Setup

- One Mac on AC power with the lid open, running every browser in the call (Chromium with fake devices, against a development build). In a real call each person has their own computer.
- The spec ran with `WGW_MEET_MEASURE=1`.

## How delay is measured

The probe is in `packages/apps/e2e/helpers/meet-latency.ts`.

- The speaker's fake camera carries a wall-clock barcode in one corner. Each viewer decodes it on every third frame it shows, so delay runs from drawing to display.
- The speaker's microphone beeps at each whole second, and each viewer marks when the beep arrives.
- "Video behind audio" is a viewer's video delay minus its audio delay. Below zero means video arrives before audio.
- This probe differs from the method of the earlier cascade spike, so its numbers don't compare directly with the spike's.

## Run 1: 6 and 10 people, off then on

| people | tree | relays / children | speaker up kbps | speaker encode ms/s | relay up kbps | relay encode ms/s | viewer in kbps | viewer heights | freezes | fallbacks |
|---|---|---|---|---|---|---|---|---|---|---|
| 6 | off | 0 / 0 | 2006.7 | 184.3 | – | – | 421.8 | 540 540 540 540 540 | 0 | 0 |
| 6 | on | 2 / 3 | 1234.6 | 73.3 | 732.5 | 66 | 550.4 | 720 540 720 540 540 | 0 | 0 |
| 10 | off | 0 / 0 | 1839.4 | 6673.6 | – | – | 224.7 | 540 540 540 540 540 540 540 540 540 | 358 | 0 |
| 10 | on | 2 / 7 | 1162.2 | 695.4 | 1322.7 | 1231.8 | 443 | 540 540 540 540 540 720 720 540 540 | 223 | 0 |

| people | tree | video | viewers | delay p50 ms | delay p95 ms | frames | audio p50 ms | video behind audio ms |
|---|---|---|---|---|---|---|---|---|
| 6 | off | direct | 5 | 25 | 45 | 763 | 61 | -33 |
| 6 | on | direct | 2 | 20 | 31 | 302 | 67 | -57 |
| 6 | on | relayed | 3 | 35 | 48 | 450 | 64 | -30 |
| 10 | off | direct | 9 | 100 | 326 | 614 | 156 | -100 |
| 10 | on | direct | 2 | 30 | 98 | 234 | 89 | -63 |
| 10 | on | relayed | 7 | 63 | 238 | 733 | 84 | -23 |

## Repeat at 10 people

It started once the machine load was below 6.

| people | tree | relays / children | speaker up kbps | speaker encode ms/s | relay up kbps | relay encode ms/s | viewer in kbps | viewer heights | freezes | fallbacks |
|---|---|---|---|---|---|---|---|---|---|---|
| 10 | off | 0 / 0 | 2409.2 | 5982.6 | – | – | 298.3 | 540 540 540 540 540 540 540 540 540 | 219 | 0 |
| 10 | on | 2 / 7 | 715.5 | 198.9 | 1511 | 593.5 | 434.7 | 720 540 720 720 720 720 540 720 540 | 0 | 0 |

| people | tree | video | viewers | delay p50 ms | delay p95 ms | frames | audio p50 ms | video behind audio ms |
|---|---|---|---|---|---|---|---|---|
| 10 | off | direct | 9 | 86 | 213 | 847 | 87 | 0 |
| 10 | on | direct | 2 | 21 | 47 | 276 | 86 | -68 |
| 10 | on | relayed | 7 | 35 | 67 | 933 | 90 | -55 |

## Two more 10-person tree-on runs

Each started once the machine load was below 6
(`WGW_MEET_MEASURE_TREES=on WGW_MEET_MEASURE_MAX_LOAD=6`).

### Repeat A

| people | tree | relays / children | speaker up kbps | speaker encode ms/s | relay up kbps | relay encode ms/s | viewer in kbps | viewer heights | freezes | fallbacks |
|---|---|---|---|---|---|---|---|---|---|---|
| 10 | on | 1 / 1 | 2238.3 | 1371.1 | 923.1 | 502.6 | 431.1 | 540 540 540 540 540 720 540 540 720 | 141 | stall stall stall stall stall stall stall stall stall stall stall stall stall stall |

| people | tree | video | viewers | delay p50 ms | delay p95 ms | frames | audio p50 ms | video behind audio ms |
|---|---|---|---|---|---|---|---|---|
| 10 | on | direct | 4 | 53 | 205 | 491 | 228 | -198 |
| 10 | on | relayed | 5 | 164 | 319 | 574 | 115 | -14 |

### Repeat B

| people | tree | relays / children | speaker up kbps | speaker encode ms/s | relay up kbps | relay encode ms/s | viewer in kbps | viewer heights | freezes | fallbacks |
|---|---|---|---|---|---|---|---|---|---|---|
| 10 | on | 2 / 7 | 1302 | 458.7 | 1341.9 | 948.1 | 461.4 | 540 540 540 720 540 540 540 720 540 | 181 | 0 |

| people | tree | video | viewers | delay p50 ms | delay p95 ms | frames | audio p50 ms | video behind audio ms |
|---|---|---|---|---|---|---|---|---|
| 10 | on | direct | 2 | 28 | 69 | 256 | 137 | -165 |
| 10 | on | relayed | 7 | 39 | 107 | 836 | 84 | -48 |

## All four tree-on runs at 10 people

| run | relays / children at the end | relayed p50 / p95 ms | direct p50 / p95 ms | fallbacks | freezes |
|---|---|---|---|---|---|
| run 1 | 2 / 7 | 63 / 238 | 30 / 98 | 0 | 223 |
| repeat | 2 / 7 | 35 / 67 | 21 / 47 | 0 | 0 |
| repeat A | 1 / 1 | 164 / 319 | 53 / 205 | 14 | 141 |
| repeat B | 2 / 7 | 39 / 107 | 28 / 69 | 0 | 181 |

Tree off at 10 people had direct p50 / p95 of 100 / 326 ms and 86 / 213 ms.

## Reading the 10-person runs

- The 10-person numbers are bound by the host. One Mac runs all ten browsers and their encoders, and freezes show up even in good runs. A start-time load gate does not help once the call is running. In a real call each person has their own computer.
- Run 1: the tree-on call started straight after the tree-off call, while the machine was still overloaded. Relays spent 1232 ms/s encoding.
- Repeat A: relays fell behind, children stalled for more than 1 s and fell back to direct, and the plan shrank to one relay. That is the safety valve working. The call ended close to tree off (direct p95 205 ms against 213–326 ms with the tree off), so it was no worse than having no tree.
- Tree off at 10 people has a worse p95 than the tree-on call measured right after it (326 vs 238 ms relayed in run 1, 213 vs 67 ms relayed in the repeat).
- **The 6-person numbers are the clean signal:** relayed p95 48 ms, direct p95 31–45 ms, no freezes.
- The real check for 10 or more people is #2466, a call on real devices. Whether the switch turns on by default is decided in #2565.

## Before the delay probe

The same spec with Chromium's plain fake camera and no probe.

| people | tree | relays / children | speaker up kbps | speaker encode ms/s | relay up kbps | relay encode ms/s | viewer in kbps | viewer heights | freezes | fallbacks |
|---|---|---|---|---|---|---|---|---|---|---|
| 6 | off | 0 / 0 | 2405.2 | 199.2 | – | – | 501.5 | 540 540 540 540 540 | 0 | 0 |
| 6 | on | 2 / 3 | 1298.7 | 75.1 | 795.5 | 46.7 | 587.7 | 540 540 720 540 720 | 0 | 0 |
| 10 | off | 0 / 0 | 4364.3 | 2056.6 | – | – | 510.5 | 540 540 540 540 540 540 540 540 540 | 9 | 0 |
| 10 | on | 2 / 7 | 1293.6 | 197 | 1868.5 | 348.7 | 580.3 | 540 540 540 540 540 720 540 720 540 | 5 | 0 |
