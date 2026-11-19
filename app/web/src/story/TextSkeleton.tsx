/**
 * The skeleton of a sentence that arrives later: a flat bar the shape of text. `like` is a sentence of the usual length, set in the bar's own
 * colour so only the bar shows; made of real letters, it wraps onto as many lines as the real sentence will, and what is below does not move
 * when it arrives. Hidden from assistive technology, and not a live region: seven of them at once would be seven announcements. `label`,
 * when given, is read (the opening's verdict, which is the page's lede). Made of spans, so it can sit inside a paragraph.
 */
export function TextSkeleton({ like, label }: { like: string; label?: string }) {
  return (
    <span {...(label ? { role: "status" } : {})}>
      {label ? <span className="sr-only">{label}</span> : null}
      <span aria-hidden className="select-none bg-hair text-hair box-decoration-clone">
        {like}
      </span>
    </span>
  );
}
