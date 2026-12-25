import { CALL, DEEPEST_TYPE, REFERENCE } from './constants.mjs'
import { createOverloadRules } from './overloads.mjs'

const CLASS_OR_INTERFACE = 3
const UNIQUE_SYMBOL = '__@'
export const RESULT_CLASSES = new Map([
  ['@sozai/result', ['OKResult', 'ErrorResult', 'AsyncResult']],
  ['@sozai/execution', ['Execution']],
])
const CLASS_NAMES = new Set([...RESULT_CLASSES.values()].flat())

export function createTypeRules({ checker, packageName, ts, TypeFlags }) {
  const lossByType = new Map()
  const classBySymbol = new Map()
  const calledSignatures = createOverloadRules({ checker, TypeFlags, ts })

  function split(type, flags, visited = new Set()) {
    if (visited.has(type.id)) return []
    visited.add(type.id)
    if (type.flags & flags) return type.getTypes().flatMap((part) => split(part, flags, visited))
    if (!(type.flags & TypeFlags.Instantiable)) return [type]

    const constraint = checker.getBaseConstraintOfType(type)
    return constraint == null ? [] : split(constraint, flags, visited)
  }

  const alternatives = (type) => split(type, TypeFlags.Union)
  const parts = (type) => split(type, TypeFlags.Union | TypeFlags.Intersection)

  function ownResultClass(symbol) {
    if (!CLASS_NAMES.has(symbol.name)) return
    const declared = symbol.declarations.some(({ path }) =>
      RESULT_CLASSES.get(packageName(path))?.includes(symbol.name),
    )
    if (declared) return symbol.name
  }

  function inheritedResultClass(type, visited) {
    const declared = type.objectFlags & REFERENCE ? type.getTarget() : type
    if (!(declared.objectFlags & CLASS_OR_INTERFACE)) return
    for (const base of checker.getBaseTypes(declared).flatMap(parts)) {
      const name = resultClass(base, visited)
      if (name !== undefined) return name
    }
  }

  function resultClass(type, visited = new Set()) {
    if (!(type.objectFlags & (CLASS_OR_INTERFACE | REFERENCE))) return
    const symbol = type.getSymbol()
    if (symbol == null || visited.has(symbol)) return
    if (!classBySymbol.has(symbol)) {
      visited.add(symbol)
      classBySymbol.set(symbol, ownResultClass(symbol) ?? inheritedResultClass(type, visited))
    }
    return classBySymbol.get(symbol)
  }

  function carriedType(type, { property, position }) {
    return ownResultClass(type.getSymbol())
      ? checker.getTypeArguments(type).at(position)
      : checker.getTypeOfPropertyOfType(type, property)
  }

  function partLosesResult(type, walk) {
    switch (resultClass(type)) {
      case 'AsyncResult':
      case 'Execution':
        return true
      case 'ErrorResult': {
        const failure = carriedType(type, { property: 'error', position: -1 })
        return failure == null || !(failure.flags & TypeFlags.Never)
      }
      case 'OKResult': {
        const value = carriedType(type, { property: 'value', position: 0 })
        return value != null && findLoss(value, walk)
      }
    }
    if (!(type.flags & TypeFlags.Object)) return false
    const awaited = checker.getAwaitedType(type)
    return awaited != null && findLoss(awaited, walk)
  }

  function findLoss(type, { visited, depth }) {
    if (visited.has(type.id) || depth > DEEPEST_TYPE) return false
    visited.add(type.id)
    return parts(type).some((part) => {
      if (part.id !== type.id && visited.has(part.id)) return false
      visited.add(part.id)
      return partLosesResult(part, { visited, depth: depth + 1 })
    })
  }

  function losesResult(type) {
    if (!lossByType.has(type.id))
      lossByType.set(type.id, findLoss(type, { visited: new Set(), depth: 0 }))
    return lossByType.get(type.id)
  }

  const signaturesOf = (type) =>
    alternatives(type).map((part) => checker.getSignaturesOfType(part, CALL))
  const returnLosesResult = (signature) => losesResult(checker.getReturnTypeOfSignature(signature))
  const returnsResult = (type) => signaturesOf(type).flat().some(returnLosesResult)

  function losesWhenCalled(signatures, expected) {
    const called = calledSignatures(signatures, expected)
    return called.length > 0 && called.every(returnLosesResult)
  }

  const isUnknown = (type) => (type.flags & (TypeFlags.Any | TypeFlags.Unknown)) !== 0

  function returnsUnknown(type) {
    if (isUnknown(type)) return true
    return signaturesOf(type)
      .flat()
      .some((signature) => {
        const returned = checker.getReturnTypeOfSignature(signature)
        const value =
          returned.flags & TypeFlags.Object ? checker.getAwaitedType(returned) : returned
        return value != null && isUnknown(value)
      })
  }

  const isCallable = (type) => signaturesOf(type).flat().length > 0

  function dropsValue(signature) {
    return alternatives(checker.getReturnTypeOfSignature(signature)).every((part) => {
      const value = part.flags & TypeFlags.Object ? checker.getAwaitedType(part) : part
      return value != null && (value.flags & TypeFlags.Void) !== 0
    })
  }

  function losesCallback(type, expected) {
    const targets = signaturesOf(expected).flat()
    if (targets.length === 0 || !targets.every(dropsValue)) return false
    return signaturesOf(type).some((signatures) =>
      targets.some((target) => losesWhenCalled(signatures, target)),
    )
  }

  function losesLibraryCallback(type, expected) {
    const targets = signaturesOf(expected).flat()
    return signaturesOf(type).some((signatures) =>
      targets.length === 0
        ? signatures.length > 0 && signatures.every(returnLosesResult)
        : targets.some((target) => losesWhenCalled(signatures, target)),
    )
  }

  function indexType(type, flag) {
    return checker.getIndexInfosOfType(type).find(({ keyType }) => keyType.flags & flag)?.valueType
  }

  function memberType(type, name) {
    if (name?.startsWith(UNIQUE_SYMBOL)) {
      const member = checker.getPropertiesOfType(type).find((property) => property.name === name)
      return member && checker.getTypeOfSymbol(member)
    }
    const own = name === undefined ? undefined : checker.getTypeOfPropertyOfType(type, name)
    return own ?? indexType(type, TypeFlags.String)
  }

  function isConstant(type) {
    return alternatives(type).every((part) => part.flags & TypeFlags.Unit)
  }

  function mayHave({ type, name, value }) {
    const member = memberType(type, name)
    return (
      member == null || alternatives(value).some((part) => checker.isTypeAssignableTo(part, member))
    )
  }

  function memberTypes({ object, name, constants }) {
    return alternatives(object)
      .filter((part) => constants.every((constant) => mayHave({ type: part, ...constant })))
      .map((part) => memberType(part, name))
      .filter((member) => member != null)
  }

  const elementTypes = (type) =>
    alternatives(type)
      .map((part) => indexType(part, TypeFlags.Number))
      .filter((element) => element != null)

  function isPromiseLike(type) {
    return alternatives(type).some((part) => {
      if (!(part.flags & TypeFlags.Object)) return false
      const awaited = checker.getAwaitedType(part)
      return awaited != null && awaited.id !== part.id
    })
  }

  return {
    elementTypes,
    isCallable,
    isConstant,
    isPromiseLike,
    losesCallback,
    losesLibraryCallback,
    losesResult,
    memberTypes,
    returnsResult,
    returnsUnknown,
  }
}
