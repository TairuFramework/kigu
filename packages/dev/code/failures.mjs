export class IncompleteError extends Error {
  constructor(findings, { cause }) {
    super(cause.message, { cause })
    this.findings = findings
  }
}

export function closeAfter(run, close) {
  let result
  try {
    result = run()
  } catch (error) {
    try {
      close()
    } catch {}
    throw error
  }
  close()
  return result
}
