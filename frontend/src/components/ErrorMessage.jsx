/** A general error for a form or page (field errors are shown next to their field). */
export default function ErrorMessage({ message }) {
  if (!message) return null
  return <p className="error" role="alert">{message}</p>
}
