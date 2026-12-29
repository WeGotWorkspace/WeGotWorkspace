// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { splitMailHtmlQuote, splitMailTextQuote } from "@/mail-core/src/mail-quote";

describe("splitMailHtmlQuote", () => {
  it("folds Gmail's quote, attribution and all", () => {
    const out = splitMailHtmlQuote(
      '<div dir="ltr">Sounds good!</div><br><div class="gmail_quote"><div class="gmail_attr">On Mon, Sam wrote:</div><blockquote class="gmail_quote">Lunch?</blockquote></div>',
    );
    expect(out.folded).toBe(true);
    expect(out.main).toContain("Sounds good!");
    expect(out.main).not.toContain("Lunch?");
    expect(out.main).not.toContain("wrote");
  });

  it("folds Apple Mail's cite blockquote with the line above it", () => {
    const out = splitMailHtmlQuote(
      '<div>Yes, 12:30.</div><div><br><blockquote type="cite"><div>On 28 Nov 2026, at 09:00, Sam wrote:</div><div>Lunch?</div></blockquote></div>',
    );
    expect(out.folded).toBe(true);
    expect(out.main).toContain("Yes, 12:30.");
    expect(out.main).not.toContain("Lunch?");
  });

  it("folds Outlook's reply header and everything after it", () => {
    const out = splitMailHtmlQuote(
      '<div><p>Thanks, done.</p><div id="appendonsend"></div><hr><div id="divRplyFwdMsg"><b>From:</b> Sam</div><div>Old text</div></div>',
    );
    expect(out.folded).toBe(true);
    expect(out.main).toContain("Thanks, done.");
    expect(out.main).not.toContain("Old text");
    expect(out.main).not.toContain("divRplyFwdMsg");
  });

  it("folds our own reply: an attribution line, then the blockquote", () => {
    const out = splitMailHtmlQuote(
      "<p>See you there.</p><p></p><p>On 28 Nov 2026, Sam de Boer wrote:</p><blockquote><p>Lunch?</p></blockquote>",
    );
    expect(out.folded).toBe(true);
    expect(out.main).toContain("See you there.");
    expect(out.main).not.toContain("Lunch?");
  });

  it("keeps a forward whole, and a message that is only a quote", () => {
    const forward =
      '<div>FYI</div><div class="gmail_quote"><div class="gmail_attr">---------- Forwarded message ---------<br>From: Sam</div><div>The plan</div></div>';
    expect(splitMailHtmlQuote(forward)).toEqual({ main: forward, folded: false });
    const onlyQuote = '<blockquote type="cite">Lunch?</blockquote>';
    expect(splitMailHtmlQuote(onlyQuote).folded).toBe(false);
  });

  it("leaves a message without a quote as it is", () => {
    const html = "<p>Hello</p><blockquote>a famous line</blockquote><p>Bye</p>";
    expect(splitMailHtmlQuote(html)).toEqual({ main: html, folded: false });
  });
});

describe("splitMailTextQuote", () => {
  it("folds from the attribution line on, inside its paragraph too", () => {
    const out = splitMailTextQuote([
      "See you there.",
      "On 28 Nov 2026, Sam de Boer wrote:\n> Lunch?\n> Thursday?",
    ]);
    expect(out).toEqual({ main: ["See you there."], folded: true });
    expect(splitMailTextQuote(["Prima.\nOp 28 nov. 2026 schreef Sam:\n> Lunch?"]).main).toEqual([
      "Prima.",
    ]);
  });

  it("folds a trailing run of > lines and Outlook's original message", () => {
    expect(splitMailTextQuote(["Yes.", "> Lunch?", "> Thursday?"]).main).toEqual(["Yes."]);
    expect(
      splitMailTextQuote(["Done.", "-----Original Message-----\nFrom: Sam\nSent: Monday"]).main,
    ).toEqual(["Done."]);
    expect(splitMailTextQuote(["Done.", "From: Sam <s@x.org>\nSent: Monday\nTo: me"]).main).toEqual(
      ["Done."],
    );
  });

  it("keeps quotes inside the text, forwards and quote-only messages", () => {
    const inline = ["> one point", "My answer to that.", "> another", "And this."];
    expect(splitMailTextQuote(inline).folded).toBe(false);
    expect(
      splitMailTextQuote(["FYI", "---------- Forwarded message ---------\nFrom: Sam"]).folded,
    ).toBe(false);
    expect(splitMailTextQuote(["> Lunch?"]).folded).toBe(false);
  });
});
