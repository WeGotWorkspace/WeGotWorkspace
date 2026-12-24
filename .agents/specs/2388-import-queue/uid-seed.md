# vCard UID seed (one rule)

A vCard without `UID` gets one derived from its text. The server converter
(`VCardToJsContactConverter`, used by `POST /contacts/import`, `ContactCard/set`
vCard paths and any later import step) and the browser reader use this rule and
no other.

1. Take the card text (one `BEGIN:VCARD … END:VCARD` block).
2. Drop a leading BOM. Turn `\r\n` and `\r` into `\n`.
3. Join folded lines: remove every `\n` that is followed by a space or tab (and that one space or tab).
4. Drop blank lines and every line that starts with `PRODID:`, `PRODID;`, `REV:` or `REV;` (case-insensitive). Tools rewrite those on every export.
5. Right-trim each remaining line. Join the lines with `\n`, no trailing `\n`.
6. `h = sha256(utf8 bytes of that text)` as lower-case hex.
7. UID = `urn:uuid:` + `h[0:8]-h[8:12]-h[12:16]-h[16:20]-h[20:32]`.

No prefix or salt is added to the text. Fixed vector:

```
BEGIN:VCARD\nVERSION:3.0\nFN:No UID Contact\nEND:VCARD
→ urn:uuid:56512f26-d7f8-2042-4def-a385d5b6d56a
```

The same card with `PRODID`, `REV`, CRLF line endings, a BOM, a folded line or
blank lines gives the same UID (`VCardJsContactConverterTest`). Any other change
is another contact. A card that already has a `UID` keeps it.

Notes: the result has the shape of a UUID but is not a version-4 UUID. Cards
imported before this rule (seeded from the whole text, PRODID and REV included)
keep the UID they got; re-importing such a file once creates a second copy.
