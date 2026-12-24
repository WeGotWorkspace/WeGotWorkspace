# Drive tags: where to look (#2427)

Screens in this folder, taken from the real app on a local dev stack:

1. `01-rows-with-chips.jpg`: list rows show up to two tag chips beside the file name and "+n" for the rest (plan.txt has 12 tags).
2. `02-details-long-tag-list.jpg`: the Details panel with a long tag list wrapping over several lines, and "Add a tag" at the end.
3. `03-details-narrow-width.jpg`: the same panel at phone width (375 wide).
4. `04-details-add-tag.jpg`: a file with one tag in the panel and the add control.

## Steps to try

1. Open Drive in list view and select a file; open the Details panel (button at the top right).
2. Click "Add a tag", type `client-a`, press Enter. The chip shows in the panel and in the row.
3. Try `Client A`: it is refused with a hint (letters a to z and hyphens only).
4. Click the x on a chip: it goes, and the toast offers Undo.
5. Go offline (browser devtools), add a tag: it shows at once; go back online and it reaches the server.
6. A Team file can be tagged by members; Trash files and guest links cannot.

Known: with the Details panel open at narrower widths the Name column of the list collapses; that happens on main too and is not part of this change.
