const PAYLOAD = 'payload'

export function createContentRules({ checker, types }) {
  function contentsOf(type) {
    const elements = types
      .fieldTypes(type, 'readable')
      .map((readable) => types.elementOf(readable, 'ReadableStream'))
    return [...types.fieldTypes(type, PAYLOAD), ...elements]
      .filter((content) => content !== undefined)
      .flatMap(types.intersectedParts)
  }

  function isProved(content, known) {
    if (content.id === known.id) return true
    return checker.getIndexInfosOfType(known).length === 0 && types.accepts(content, known)
  }

  return function claimsContent(target, value) {
    const claims = contentsOf(target).filter(
      (content) =>
        !types.isUnknown(content) &&
        !types.isOpenRecord(content) &&
        !types.isTypeParameter(content),
    )
    if (claims.length === 0) return false
    const known = contentsOf(value)
    return claims.some((content) => !known.some((each) => isProved(content, each)))
  }
}
