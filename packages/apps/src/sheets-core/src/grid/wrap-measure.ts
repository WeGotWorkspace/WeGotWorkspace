// How many lines a wrapped cell needs. A greedy word wrap on measured text, close enough to
// what the browser does for `white-space: pre-wrap; overflow-wrap: anywhere` that the row
// grows to fit (a line more or less is corrected by the next measure, never clipped).

export type Measure = (text: string) => number;

/** Lines `text` takes in a box `width` px wide; a newline always starts a new line. */
export function wrapLines(text: string, width: number, measure: Measure): number {
  if (text === "") return 1;
  const room = Math.max(1, width);
  let lines = 0;
  for (const paragraph of text.split("\n")) {
    lines += paragraphLines(paragraph, room, measure);
  }
  return lines;
}

function paragraphLines(text: string, room: number, measure: Measure): number {
  if (text === "" || measure(text) <= room) return 1;
  let lines = 1;
  let line = "";
  for (const word of text.split(/(?<= )/)) {
    const next = line + word;
    if (line === "" || measure(next.trimEnd()) <= room) {
      line = next;
    } else {
      lines += 1;
      line = word;
    }
    // One word wider than the box breaks anywhere.
    while (measure(line.trimEnd()) > room && line.length > 1) {
      let cut = line.length - 1;
      while (cut > 1 && measure(line.slice(0, cut)) > room) cut -= 1;
      line = line.slice(cut);
      lines += 1;
    }
  }
  return lines;
}
