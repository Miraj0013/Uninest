/** A labelled input with its validation message underneath. */
export default function FormField({ label, error, id, ...inputProps }) {
  const errorId = error ? `${id}-error` : undefined
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} aria-invalid={error ? 'true' : undefined} aria-describedby={errorId} {...inputProps} />
      {error && <span className="field-error" id={errorId}>{error}</span>}
    </div>
  )
}
