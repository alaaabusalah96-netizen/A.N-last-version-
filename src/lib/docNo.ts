/** Document number for display. A document without a number yet is a draft; the internal id is never shown to users. */
export function docNo(no: string | null | undefined, draftLabel = 'مسودة'): string {
  const v = typeof no === 'string' ? no.trim() : '';
  return v || draftLabel;
}
