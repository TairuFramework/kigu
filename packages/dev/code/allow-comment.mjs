export const IGNORED = 'ignored-result'
export const UNCHECKED = 'unchecked-input'
export const ALLOWED = [IGNORED, UNCHECKED].join('|')

const ALLOW = new RegExp(`^// kigu-allow (?<rule>${ALLOWED}): (?<reason>.*)`)
const VISIBLE = /(?!\p{Default_Ignorable_Code_Point})[\p{L}\p{N}]/u

export const isReason = (text) => VISIBLE.test(text)

export function allowedRule(comment) {
  const { rule, reason } = comment.match(ALLOW)?.groups ?? {}
  return rule !== undefined && isReason(reason) ? rule : undefined
}
