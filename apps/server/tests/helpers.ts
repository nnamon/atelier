/** A page with the text files that are embedded in it as they were written, also those inside of others. */
export function readable(html: string): string {
  const next = html.replace(/data:[\w/+.-]+(?:;charset=utf-8)?;base64,([\w+/=]+)/g, (_, text: string) => Buffer.from(text, "base64").toString());
  return next === html ? html : readable(next);
}
