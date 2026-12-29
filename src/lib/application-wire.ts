/** Response-only allowlists: never rewrite archival/import records to redact a response. */
const scalar = (v: unknown) => typeof v === 'string' || typeof v === 'boolean' || typeof v === 'number' || v === null;
export function wireFields(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(Object.entries(value).filter(([key, v]) => keys.includes(key) && scalar(v)));
}
export function wireQuestion(value: unknown): Record<string, unknown> {
  const row = wireFields(value, ['id','type','prompt','required','helpText','placeholder','minLength','maxLength','min','max','minSelections','maxSelections']);
  if (value && typeof value === 'object' && 'options' in value && Array.isArray(value.options)) {
    row.options = value.options.map(v => typeof v === 'string' ? v : wireFields(v, ['id','label','description']));
  }
  return row;
}
export function wireAnswers(questions: readonly {id?: unknown}[], answers: Record<string, unknown>) {
  const ids = new Set(questions.map(q => q.id));
  return Object.fromEntries(Object.entries(answers).filter(([key, v]) => ids.has(key) && (scalar(v) || (Array.isArray(v) && v.every(x => typeof x === 'string')))));
}
