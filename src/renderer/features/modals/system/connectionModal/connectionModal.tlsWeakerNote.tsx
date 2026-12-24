/**
 * The weaker-TLS warning of an edit form (`connectionModal.tlsWeaker`): under the TLS mode, and
 * beside Save password, the control it names, so a URL pasted on General shows it there too.
 */
export function TlsWeakerNote({ text, testId }: { text: string | null; testId: string }) {
  if (!text) return null;
  return (
    <p className="text-xs" style={{ color: 'var(--color-warning)' }} data-testid={testId}>
      {text}
    </p>
  );
}
