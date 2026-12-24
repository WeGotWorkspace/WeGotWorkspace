# Drive tags v2: where to look (#2427)

Changes after Wouter's feedback:

1. Tags use the same component and size as Notes (`lg` chips), in the panel, the rows and the sidebar. The open item's tags use the same "active" colours as Notes.
2. The drive is no longer a chip above the file name: the panel has a plain **Location** row, so the only chips are real tags.
3. The Drive sidebar has a **Tags** section like Notes. Pick a tag to list every item with it across all folders (URL `?view=tag&path=client-a`); pick it again to go back to All Files. The section is one shared component (`TagSidebarSection`) that Notes now uses too.

Screens (real app, local dev stack):

- `v2-01-rows-and-sidebar-tags.jpg`: rows with chips, and the Tags section in the sidebar.
- `v2-02-sidebar-filter-active.jpg`: `client-a` picked: only its two items are listed.
- `v2-03-details-panel.jpg`: panel with a long tag list and the plain Location row.
- `v2-04-details-phone-width.jpg`: the same panel at 375 wide.

Try: pick a tag in the sidebar, click it again, add a tag in the panel (it appears in the sidebar at once), remove the last item of a tag (the tag leaves the sidebar), and check Notes' sidebar tags look unchanged.

Known: with the Details panel open at narrower widths the Name column of the list collapses; seen before any tag existed.
`v1/` holds the first round.

## v3

`v3-01-sidebar-and-panel-same-chips.jpg`: the panel tags now use the same neutral chip as the sidebar Tags section (the lighter "active" style is gone from the panel; a picked sidebar tag keeps its selected style).
