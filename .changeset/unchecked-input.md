---
"@kigu/dev": patch
---

`kigu-check-code --input` reports parsed input that is used without a check, as `unchecked-input`. The result of
`JSON.parse`, `json()` and the decoding functions of the stack must go into `unknown` until a guard, `readJSON()` or
`checkInput()` has checked it. An exception is written as `// kigu-allow unchecked-input: <reason>`, which
`kigu-check-comments` accepts too.
