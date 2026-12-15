/** An app's long description (plain text from its podway.yaml) with "Podway's Terms" as a real link, so a
 * catalog app whose use is limited by the Terms (Headscale: Terms section 4) can point at them. */
export function catalogIntro(text?: string): React.ReactNode {
  const label = "Podway's Terms";
  if (!text || !text.includes(label)) return text || undefined;
  const i = text.indexOf(label);
  return (
    <>
      {text.slice(0, i)}
      <a href="/terms" className="underline underline-offset-2">{label}</a>
      {text.slice(i + label.length)}
    </>
  );
}
