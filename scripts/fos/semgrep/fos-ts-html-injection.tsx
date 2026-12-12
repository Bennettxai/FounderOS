export function Note({ html, text }: { html: string; text: string }) {
  const el = document.getElementById("note");
  if (el) {
    // ruleid: fos-ts-html-injection
    el.innerHTML = html;
    // ok: fos-ts-html-injection
    el.textContent = text;
    // ok: fos-ts-html-injection
    el.innerHTML = "";
  }
  // ruleid: fos-ts-html-injection
  const raw = <span className="note" dangerouslySetInnerHTML={{ __html: html }} />;
  // ok: fos-ts-html-injection
  const safe = <span className="note">{text}</span>;
  return (
    <div>
      {raw}
      {safe}
    </div>
  );
}
