/** Hands `text` to the browser as a file download. */
export function saveFile(filename: string, text: string, type = "text/plain"): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
  // ponytail: WebKit and Gecko can abort a blob download revoked too soon; a minute is ample.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
