import { CALL, REFERENCE } from '../results/constants.mjs'

const CONSTRUCT = 1

export function createInputTypes({ checker, TypeFlags }) {
  const nothing = TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void

  const partsOf = (type, flag) => (type.flags & flag ? type.getTypes() : [type])
  const isUnknown = (type) => (type.flags & TypeFlags.Unknown) !== 0
  const isAny = (type) => (type.flags & TypeFlags.Any) !== 0

  const isPresent = (type) =>
    type != null && !isAny(type) && checker.getNonNullableType(type).id === type.id
  const membersOf = (type) =>
    partsOf(type, TypeFlags.Union).flatMap((part) =>
      partsOf(checker.getBaseConstraintOfType(part) ?? part, TypeFlags.Union),
    )
  const isObjectPart = (type) => (type.flags & (TypeFlags.Object | TypeFlags.Intersection)) !== 0
  const isObject = (type) => type != null && membersOf(type).every(isObjectPart)

  function fieldTypes(type, name) {
    return membersOf(type)
      .filter(isObjectPart)
      .map(
        (part) =>
          checker.getTypeOfPropertyOfType(part, name) ??
          checker.getIndexInfosOfType(part)[0]?.valueType,
      )
      .filter((field) => field != null)
  }

  const isVoid = (type) => (type.flags & TypeFlags.Void) !== 0

  const awaited = (type) => checker.getAwaitedType(type) ?? type
  const isPromise = (type) => awaited(type).id !== type.id

  function memberTypes(type) {
    const fields = checker.getPropertiesOfType(type)
    return [
      ...(fields.length > 0 ? checker.getTypeOfSymbol(fields) : []),
      ...checker.getIndexInfosOfType(type).map(({ valueType }) => valueType),
    ]
  }

  const isCallable = (type) =>
    [CALL, CONSTRUCT].some((kind) => checker.getSignaturesOfType(type, kind).length > 0)

  const isPlainObject = (type) => (type.flags & TypeFlags.Object) !== 0 && !isCallable(type)

  function hasOnlyUnknownFields(type) {
    if (type.flags & TypeFlags.NonPrimitive) return true
    return partsOf(type, TypeFlags.Intersection).every(
      (part) => isPlainObject(part) && memberTypes(part).every(isUnknown),
    )
  }

  function isWithoutClaims(type) {
    if (isUnknown(type)) return true
    return partsOf(type, TypeFlags.Union).every(
      (part) => part.flags & nothing || hasOnlyUnknownFields(part),
    )
  }

  function isUnnarrowedPart(type) {
    if (type.flags & (TypeFlags.Unknown | TypeFlags.NonPrimitive)) return true
    return isPlainObject(type) && memberTypes(type).length === 0
  }

  function isUnnarrowed(type) {
    const parts = partsOf(type, TypeFlags.Union).filter((part) => !(part.flags & nothing))
    return parts.length > 0 && parts.every(isUnnarrowedPart)
  }

  function isOpenRecord(type) {
    const [index, ...others] = checker.getIndexInfosOfType(type)
    return (
      index !== undefined &&
      others.length === 0 &&
      (index.keyType.flags & TypeFlags.String) !== 0 &&
      isUnknown(index.valueType) &&
      checker.getPropertiesOfType(type).length === 0
    )
  }

  function elementOf(type, name) {
    const isNamed = type.objectFlags & REFERENCE && type.getSymbol()?.name === name
    return isNamed ? checker.getTypeArguments(type)[0] : undefined
  }

  function accepts(target, type) {
    if (isAny(target) || isAny(type)) return false
    return checker.isTypeAssignableTo(type, target)
  }

  function acceptsCopy(target, type) {
    if (accepts(target, type)) return true
    const wanted = elementOf(target, 'Array')
    const given = elementOf(type, 'ReadonlyArray')
    return wanted !== undefined && given !== undefined && accepts(wanted, given)
  }

  return {
    accepts,
    acceptsCopy,
    awaited,
    fieldTypes,
    isAny,
    isObject,
    isOpenRecord,
    isPresent,
    isPromise,
    isUnknown,
    isUnnarrowed,
    isVoid,
    isWithoutClaims,
  }
}
