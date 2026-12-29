/**
 * The files picked in Mail compose, by the attachment id the draft carries (#401). The draft
 * model keeps only name, size and type; the data source uploads the file itself when the
 * message is saved or sent. Kept for the page's life: a draft can be sent much later.
 */
const files = new Map<string, File>();

export function rememberMailAttachmentFile(id: string, file: File): void {
  files.set(id, file);
}

export function mailAttachmentFile(id: string): File | undefined {
  return files.get(id);
}
