# API conversion test fixtures

Curated subsets of upstream interop fixtures for vCard ↔ JSContact and iCalendar ↔ JMAP calendar conversion tests. We do **not** vendor entire upstream repositories.

## Contacts

| Directory | Source | License | Assertion style |
|-----------|--------|---------|-----------------|
| `Contacts/*.vcf` + `*.json` | WGW-authored golden pairs | Project | Strict golden JSON match + round-trip |
| `Contacts/Interop/audriga/` | [audriga/jmap-php-icalendar_vcard](https://github.com/audriga/jmap-php-icalendar_vcard) `tests/resources/` | MIT | Parse + round-trip stability only |

### Audriga subset

Real-world exports from groupware stacks (Horde, Nextcloud, Roundcube, Microsoft Exchange). Filenames match upstream.

## Calendars

| Directory | Source | License | Assertion style |
|-----------|--------|---------|-----------------|
| `Calendars/Fastmail/` | [fastmail/Text-JSCalendar](https://github.com/fastmail/Text-JSCalendar) `testdata/icalendar/` | CPAN (Artistic/GPL) | Key-field golden JSON + ICS round-trip |
| `Calendars/Interop/audriga/` | [audriga/jmap-php-icalendar_vcard](https://github.com/audriga/jmap-php-icalendar_vcard) `tests/resources/` | MIT | Parse + round-trip stability only |

## DKIM

| Directory | Source | License | Assertion style |
|-----------|--------|---------|-----------------|
| `Calendars/Dkim/rfc8463-football.eml` | [RFC 8463](https://www.rfc-editor.org/rfc/rfc8463) Appendix A.3, keys from A.2 | IETF Trust (code components) | Both signatures verify |
| `Calendars/Dkim/reply-*.eml` | WGW-authored iMIP replies signed with [dkimpy](https://launchpad.net/dkimpy) 1.1.8 (RSA 2048 and Ed25519 keys made for this, private keys not kept) | Project | Verify; tampered copies fail |

`dns.json` holds the TXT records the fake resolver serves. The `.eml` files are CRLF byte for byte (`.gitattributes` keeps git from converting them).

## Threads

| Directory | Source | License | Assertion style |
|-----------|--------|---------|-----------------|
| `Threads/*.ics` + `*.json` | WGW-authored: the ICS Chat and Docs stored before #2173 moved them onto the shared thread module, and what they read back | Project | Strict golden bytes (PRODID normalised) + parsed JSON |

The `.ics` files are CRLF byte for byte (`.gitattributes` keeps git from converting them). Regenerate only on purpose, with `WGW_GOLDEN_UPDATE=1`.

## Fastmail normative references

- **Text::JSContact** ([CPAN Text-JSContact](https://metacpan.org/pod/Text::JSContact)) — RFC 9555 figure tests in `t/rfc9555.t` and `t/apple.t`
- **Text::JSCalendar** ([GitHub fastmail/Text-JSCalendar](https://github.com/fastmail/Text-JSCalendar)) — iCalendar golden `.ics` files

WGW keeps its 27 contact golden pairs as primary strict goldens; external fixtures extend coverage per [#160](https://github.com/WeGotWorkspace/wegotworkspace/issues/160) (parent [#137](https://github.com/WeGotWorkspace/wegotworkspace/issues/137)).

## Versions

| File | Source | License | Assertion style |
|------|--------|---------|-----------------|
| `versions/line-diff-vectors.json` | WGW-authored conformance vectors for the version history edit script (Epic #2399, spec § Edit script format). Scripts are the output of the store spike's `LineDiff` (`spike/version-history-store` 7d177a6f5) with the spec's line split | Project | PHPUnit (`LineDiffVectorsTest`) and Vitest (`src/lib/versions/line-diff.vectors.test.ts`) run the same file |

Strings are the file content as UTF-8; JSON keeps CR, LF and U+2028 exact. `defaults` holds `maxEdits` (`DIFF_EDIT_CAP`), `maxDiffBytes` (`MAX_DIFF_BYTES`) and `budgetMs` (`DIFF_BUDGET_MS`); a vector may override `maxEdits` or `maxDiffBytes`.

- **`diff`**: `diff(base, target)` must return exactly `script`, op for op, so the PHP and TS ports keep the same tie-breaking. `script: null` means no script: store a keyframe. That happens when the edit count (deleted plus inserted lines) of the shortest script is over `maxEdits`, or when the base or the target has more than `maxDiffBytes` bytes (then no diff runs). Applying `script` to `base` must give content whose sha256 is `sha256`.
- **`apply`**: `valid: true` vectors must apply to content with that `sha256`; `valid: false` vectors must be refused. A valid script has `v: 1`; ops `k`/`d` with a positive integer count, `i` with at least one non-empty line; no two adjacent ops of one type; LF only at the end of a line; only the last line of the result without LF; and it consumes every base line. A diff puts `d` before `i` in one hunk, but an applier also accepts `i` before `d`.

Change a vector only on purpose, and in both implementations at once.
