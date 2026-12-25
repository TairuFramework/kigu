import { CALL, DEEPEST_TYPE, REFERENCE } from './constants.mjs'

const NO = 0
const MAYBE = 1
const YES = 2
const OPTIONAL = 1 << 24
const ROUNDS = [
  { exact: true, strict: true },
  { exact: true, strict: false },
  { exact: false, strict: true },
  { exact: false, strict: false },
]

export function createOverloadRules({ checker, TypeFlags, ts }) {
  const declarationOf = (parameter) => parameter.valueDeclaration?.resolve()

  function isRequired(parameter) {
    const declaration = declarationOf(parameter)
    if (declaration == null) return true
    return !declaration.dotDotDotToken && !checker.isOptionalParameter(declaration)
  }

  function isSpecialized(signature) {
    return signature
      .getParameters()
      .some((parameter) => declarationOf(parameter)?.type?.kind === ts.SyntaxKind.LiteralType)
  }

  function lacksMember(given, wanted) {
    const apparent = checker.getApparentType(given)
    const isMissing = ({ flags, name }) =>
      !(flags & OPTIONAL) &&
      !name.startsWith('__@') &&
      checker.getPropertyOfType(apparent, name) == null
    if (checker.getPropertiesOfType(wanted).some(isMissing)) return true
    const isCallable = (type) => checker.getSignaturesOfType(type, CALL).length > 0
    return isCallable(wanted) && !isCallable(apparent)
  }

  const argumentsOf = (type) => (type.objectFlags & REFERENCE ? checker.getTypeArguments(type) : [])

  function fitsArguments({ given, wanted, round }) {
    const [from, to] = [argumentsOf(given), argumentsOf(wanted)]
    const isSame = given.getSymbol()?.id === wanted.getSymbol()?.id
    if (!isSame || from.length === 0 || from.length !== to.length) return MAYBE
    if (round.depth === DEEPEST_TYPE) return MAYBE
    const deeper = { ...round, depth: round.depth + 1 }
    return Math.min(
      ...from.map((type, index) => fits({ given: type, wanted: to[index], round: deeper })),
    )
  }

  function fitsParameter({ given, wanted, round }) {
    const { bound } = round
    if (bound.has(wanted.id)) return bound.get(wanted.id) === given.id ? YES : MAYBE
    bound.set(wanted.id, given.id)
    const constraint = checker.getBaseConstraintOfType(wanted)
    return constraint == null ? YES : fits({ given, wanted: constraint, round })
  }

  function fits({ given, wanted, round }) {
    const pair = `${given.id}:${wanted.id}`
    if (!round.answers.has(pair)) {
      round.answers.set(pair, MAYBE)
      round.answers.set(pair, compare({ given, wanted, round }))
    }
    return round.answers.get(pair)
  }

  function compare({ given, wanted, round }) {
    if (wanted.flags & (TypeFlags.Any | TypeFlags.Unknown)) return YES
    if (given.flags & TypeFlags.Any) return round.strict ? NO : YES
    if (checker.isTypeAssignableTo(given, wanted)) return YES
    if (!round.generic) return NO
    if (wanted.flags & TypeFlags.TypeParameter) return fitsParameter({ given, wanted, round })
    if (given.flags & TypeFlags.Union) {
      return Math.min(...given.getTypes().map((type) => fits({ given: type, wanted, round })))
    }
    if (wanted.flags & TypeFlags.Union) {
      return Math.max(...wanted.getTypes().map((type) => fits({ given, wanted: type, round })))
    }
    if (wanted.flags & (TypeFlags.Instantiable | TypeFlags.Intersection)) return MAYBE
    if (!(wanted.flags & TypeFlags.Object) || lacksMember(given, wanted)) return NO
    return fitsArguments({ given, wanted, round })
  }

  function fitsCall(signature, expected, { exact, strict }) {
    const sizeOf = ({ hasRestParameter, parameters }) =>
      hasRestParameter ? Number.POSITIVE_INFINITY : parameters.length
    const passed = sizeOf(expected)
    const taken = sizeOf(signature)
    if (signature.getParameters().filter(isRequired).length > passed) return NO
    if (exact && passed > taken) return NO

    const longest = Math.max(expected.parameters.length, signature.parameters.length)
    const length = Math.min(passed, taken, longest)
    const round = {
      strict,
      answers: new Map(),
      bound: new Map(),
      depth: 0,
      generic: signature.getTypeParameters().length > 0,
    }
    const each = Array.from({ length }, (_, index) =>
      fits({
        given: checker.getParameterType(expected, index),
        wanted: checker.getParameterType(signature, index),
        round,
      }),
    )
    return Math.min(YES, ...each)
  }

  return function calledSignatures(signatures, expected) {
    if (signatures.length < 2) return signatures

    const general = signatures.filter((signature) => !isSpecialized(signature))
    const ordered = [...signatures.filter(isSpecialized), ...general]
    const possible = new Set()
    for (const round of ROUNDS) {
      for (const signature of ordered) {
        const fit = fitsCall(signature, expected, round)
        if (fit !== NO) possible.add(signature)
        if (fit === YES) return [...possible]
      }
    }
    return possible.size > 0 ? [...possible] : signatures
  }
}
